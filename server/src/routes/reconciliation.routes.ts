import { Router, Response } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middleware/async.middleware';
import { createError } from '../middleware/error.middleware';
import { requireAuth } from '../middleware/auth.middleware';
import { ReconciliationMonth, IInvoiceRow } from '../models/ReconciliationMonth.model';
import { QBOToken } from '../models/QBOToken.model';
import { qboService } from '../services/qbo.service';
import {
  recalcInvoice,
  createManualInvoice,
  refetchInvoiceFromQBO, getRowKey } from '../services/reconciliation.service';
import { ApprovalRecord } from '../models/ApprovalRecord.model';
import { generateReconciliationExcel } from '../services/excelExport.service';
import { env } from '../config/env';
import { AuthenticatedRequest, Company, SessionGroup } from '../types';

const router = Router();

router.use(requireAuth);

const startSchema = z.object({
  company: z.enum(['york_region', 'consulting']),
  month: z.string().min(1),
  year: z.string().regex(/^\d{4}$/),
});

const notesSchema = z.object({
  billingNotesHtml: z.string(),
});

const approveSchema = z.object({
  approvedBy: z.string().min(1),
  notes: z.string().optional(),
});

const invoiceUpdateSchema = z.object({
  sessionGroups: z.array(
    z.object({
      sessionLength: z.number(),
      sessionDates: z.array(z.string()),
    }),
  ).optional(),
  notes: z.string().optional(),
  practitioner: z.string().min(1).optional(),
  rate: z.number().positive().optional(),
  noSessions: z.boolean().optional(),
});

const manualInvoiceSchema = z.object({
  clientName: z.string().min(1, 'clientName required'),
  practitioner: z.string().min(1, 'practitioner required'),
  serviceType: z.string().min(1, 'serviceType required'),
  rate: z.number().positive('rate must be > 0'),
  isInsurance: z.boolean().optional(),
});

function isApproved(status: string): boolean {
  return status === 'approved';
}

function buildApprovalSnapshot(doc: InstanceType<typeof ReconciliationMonth>) {
  const totalBilled = doc.invoices.reduce((s, inv) => s + inv.amountBilled, 0);
  const totalActual = doc.invoices.reduce((s, inv) => s + inv.actualAmount, 0);
  const totalDelta = Math.round((totalActual - totalBilled) * 100) / 100;

  return {
    totalBilled: Math.round(totalBilled * 100) / 100,
    totalActual: Math.round(totalActual * 100) / 100,
    totalDelta,
    actionsRequired: {
      additionalCharges: doc.invoices.filter((i) => i.action === 'additional_charge').length,
      creditMemos: doc.invoices.filter((i) => i.action === 'credit_memo').length,
      noChange: doc.invoices.filter((i) => i.action === 'no_change').length,
    },
  };
}

// ─── POST /api/reconciliation/start ──────────────────────────────────────────

router.post(
  '/start',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const result = startSchema.safeParse(req.body);
    if (!result.success) {
      throw createError(result.error.errors[0].message, 400);
    }

    const { company, month, year } = result.data;

    const tokenDoc = await QBOToken.findByCompany(company as Company);
    if (!tokenDoc) {
      throw createError(`QBO not connected for ${company} — connect it in Settings`, 400);
    }

    const invoices = await qboService.fetchInvoicesForMonth(tokenDoc, month, year);

    const doc = await ReconciliationMonth.create({
      month,
      year,
      company,
      status: 'in_progress',
      billingNotesHtml: '',
      invoices,
    });

    res.status(201).json({
      success: true,
      data: { reconciliationMonthId: doc.id },
    });
  }),
);

// ─── GET /api/reconciliation/history ─────────────────────────────────────────

router.get(
  '/history',
  asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
    const docs = await ReconciliationMonth.find(
      {},
      {
        month: 1,
        year: 1,
        company: 1,
        status: 1,
        approvedBy: 1,
        approvedAt: 1,
        createdAt: 1,
        'invoices.delta': 1,
      },
    ).sort({ year: -1, createdAt: -1 });

    res.json({ success: true, data: { history: docs } });
  }),
);

// ─── GET /api/reconciliation/:id ─────────────────────────────────────────────

router.get(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);

    res.json({ success: true, data: { reconciliation: doc } });
  }),
);

// ─── PATCH /api/reconciliation/:id/notes ─────────────────────────────────────

router.patch(
  '/:id/notes',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (isApproved(doc.status)) throw createError('Approved reconciliations are locked', 403);

    const result = notesSchema.safeParse(req.body);
    if (!result.success) throw createError('billingNotesHtml is required', 400);

    doc.billingNotesHtml = result.data.billingNotesHtml;
    await doc.save();

    res.json({ success: true, data: { billingNotesHtml: doc.billingNotesHtml } });
  }),
);

// ─── POST /api/reconciliation/:id/invoice (manual) ───────────────────────────────────────

router.post(
  '/:id/invoice',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (isApproved(doc.status)) throw createError('Approved reconciliations are locked', 403);

    const result = manualInvoiceSchema.safeParse(req.body);
    if (!result.success) throw createError(result.error.errors[0].message, 400);

    const newInvoice = createManualInvoice(result.data);
    doc.invoices.push(newInvoice as IInvoiceRow);
    await doc.save();

    const created = doc.invoices[doc.invoices.length - 1];
    res.status(201).json({ success: true, data: { invoice: created } });
  }),
);

// ─── POST /api/reconciliation/:id/approve ────────────────────────────────────

router.post(
  '/:id/approve',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (isApproved(doc.status)) throw createError('Already approved', 409);

    const result = approveSchema.safeParse(req.body);
    if (!result.success) throw createError(result.error.errors[0].message, 400);

    // Guard: reject if any non-excluded invoices are awaiting data
    const awaitingCount = doc.invoices.filter((inv) => inv.action === 'awaiting_data' && !inv.excluded).length;
    if (awaitingCount > 0) {
      throw createError(
        `Cannot approve: ${awaitingCount} invoice${awaitingCount > 1 ? 's' : ''} still awaiting session data`,
        422,
      );
    }

    const { approvedBy, notes } = result.data;
    const approvedAt = new Date();

    // Build approval record snapshot before mutating the reconciliation
    const snapshot = buildApprovalSnapshot(doc);

    const record = await ApprovalRecord.create({
      reconciliationMonthId: doc._id,
      action: 'approved',
      approvedBy,
      approvedAt,
      ...snapshot,
      notes: notes ?? '',
    });

    // Lock the reconciliation only after the audit record is durably written
    doc.status = 'approved';
    doc.approvedBy = approvedBy;
    doc.approvedAt = approvedAt;
    await doc.save();

    res.status(201).json({ success: true, data: { approval: record } });
  }),
);

// ─── POST /api/reconciliation/:id/unapprove ──────────────────────────────────

router.post(
  '/:id/unapprove',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (!isApproved(doc.status)) throw createError('Reconciliation is not approved', 409);

    const performedBy = `${req.user!.firstName} ${req.user!.lastName}`;
    const snapshot = buildApprovalSnapshot(doc);

    await ApprovalRecord.create({
      reconciliationMonthId: doc._id,
      action: 'unapproved',
      approvedBy: performedBy,
      approvedAt: new Date(),
      ...snapshot,
      notes: '',
    });

    doc.status = 'in_progress';
    doc.approvedBy = undefined;
    doc.approvedAt = undefined;
    await doc.save();

    res.json({ success: true, data: { reconciliation: doc } });
  }),
);

// ─── POST /api/reconciliation/:id/invoice/:rowKey/refetch ─────────────────

router.post(
  '/:id/invoice/:rowKey/refetch',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (isApproved(doc.status)) throw createError('Approved reconciliations are locked', 403);

    const invoice = doc.invoices.find((inv) => getRowKey(inv) === req.params.rowKey);
    if (!invoice) throw createError(`Invoice ${req.params.rowKey} not found`, 404);
    if (invoice.isManual) throw createError('Cannot refetch a manual invoice from QBO', 400);

    const tokenDoc = await QBOToken.findByCompany(doc.company as Company);
    if (!tokenDoc) {
      throw createError(`QBO not connected for ${doc.company} — connect it in Settings`, 400);
    }

    const updated = await refetchInvoiceFromQBO(doc, req.params.rowKey, tokenDoc, env.DEFAULT_SUPERVISOR);
    await doc.save();

    // Refetch may re-key, add or flag several rows of the invoice; return them all.
    const invoices = doc.invoices.filter((inv) => !inv.isManual && inv.invoiceNo === updated.invoiceNo);
    res.json({ success: true, data: { invoice: updated, invoices } });
  }),
);

// ─── PATCH /api/reconciliation/:id/invoice/:rowKey ─────────────────────────

router.patch(
  '/:id/invoice/:rowKey',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (isApproved(doc.status)) throw createError('Approved reconciliations are locked', 403);

    const result = invoiceUpdateSchema.safeParse(req.body);
    if (!result.success) throw createError(result.error.errors[0].message, 400);

    const invoice = doc.invoices.find((inv) => getRowKey(inv) === req.params.rowKey);
    if (!invoice) throw createError(`Invoice ${req.params.rowKey} not found`, 404);

    const { sessionGroups, notes, practitioner, rate, noSessions } = result.data;

    // Notes belong to the invoice: save them on every line of a multi-line QBO invoice.
    if (notes !== undefined) {
      const lines = invoice.isManual
        ? [invoice]
        : doc.invoices.filter((inv) => !inv.isManual && inv.invoiceNo === invoice.invoiceNo);
      for (const line of lines) line.notes = notes;
    }

    recalcInvoice({
      invoice,
      sessionGroups: sessionGroups as SessionGroup[] | undefined,
      practitioner,
      rate,
      noSessions,
      supervisorDetails: env.DEFAULT_SUPERVISOR,
      month: doc.month,
    });

    await doc.save();
    res.json({ success: true, data: { invoice } });
  }),
);

// ─── PATCH /api/reconciliation/:id/invoice/:rowKey/exclude ────────────────

router.patch(
  '/:id/invoice/:rowKey/exclude',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (isApproved(doc.status)) throw createError('Approved reconciliations are locked', 403);

    const invoice = doc.invoices.find((inv) => getRowKey(inv) === req.params.rowKey);
    if (!invoice) throw createError(`Invoice ${req.params.rowKey} not found`, 404);

    invoice.excluded = Boolean(req.body.excluded);
    await doc.save();

    res.json({ success: true, data: { invoice } });
  }),
);

// ─── DELETE /api/reconciliation/:id/invoice/:rowKey (manual only) ─────────

router.delete(
  '/:id/invoice/:rowKey',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    if (isApproved(doc.status)) throw createError('Approved reconciliations are locked', 403);

    const idx = doc.invoices.findIndex((inv) => getRowKey(inv) === req.params.rowKey);
    if (idx === -1) throw createError(`Invoice ${req.params.rowKey} not found`, 404);
    if (!doc.invoices[idx].isManual) {
      throw createError('Only manual invoices can be deleted; QBO invoices can be excluded', 400);
    }

    doc.invoices.splice(idx, 1);
    await doc.save();

    res.json({ success: true });
  }),
);

// ─── DELETE /api/reconciliation/:id ──────────────────────────────────────────

router.delete(
  '/:id',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);
    await doc.deleteOne();
    res.json({ success: true });
  }),
);

// ─── GET /api/reconciliation/:id/export ──────────────────────────────────────

router.get(
  '/:id/export',
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const doc = await ReconciliationMonth.findById(req.params.id);
    if (!doc) throw createError('Reconciliation not found', 404);

    const buffer = await generateReconciliationExcel(doc, env.DEFAULT_SUPERVISOR);
    const filename = `Evoke_Sync_${doc.company}_${doc.month}_${doc.year}.xlsx`;

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }),
);

export default router;

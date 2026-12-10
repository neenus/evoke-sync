import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../app';
import { makeInvoice, makeReconciliation } from '../../__tests__/helpers';
import { qboService } from '../../services/qbo.service';
import { QBOToken } from '../../models/QBOToken.model';
import { ReconciliationMonth } from '../../models/ReconciliationMonth.model';
import { ApprovalRecord } from '../../models/ApprovalRecord.model';

vi.mock('@nr/auth-middleware', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    req.user = {
      _id: 'user-1',
      firstName: 'Test',
      lastName: 'User',
      email: 'test@example.com',
      role: 'admin',
      appAccess: ['evoke_sync'],
      isActive: true,
    };
    next();
  },
}));

async function seedToken() {
  return QBOToken.create({
    company: 'york_region',
    companyId: 'realm-1',
    companyName: 'Test Company',
    environment: 'sandbox',
    tokenData: {
      token_type: 'bearer',
      access_token: 'test-access',
      refresh_token: 'test-refresh',
      expires_in: 3600,
      x_refresh_token_expires_in: 8726400,
    },
    accessTokenExpiry: new Date(Date.now() + 3600_000),
    refreshTokenExpiry: new Date(Date.now() + 86400_000 * 90),
  });
}

describe('PATCH /api/reconciliation/:id/invoice/:invoiceNo', () => {
  it('applies practitioner override and sets practitionerOverridden', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '1', practitioner: 'Old', isInsurance: true, serviceType: 'Reading Remediation' }),
    ]);

    const res = await request(app)
      .patch(`/api/reconciliation/${doc.id}/invoice/1`)
      .send({ practitioner: 'New Person', sessionGroups: [{ sessionLength: 60, sessionDates: ['1', '2'] }] });

    expect(res.status).toBe(200);
    expect(res.body.data.invoice.practitioner).toBe('New Person');
    expect(res.body.data.invoice.practitionerOverridden).toBe(true);
    expect(res.body.data.invoice.sessionGroups[0].qboDescription).toContain('New Person');
  });

  it('targets a multi-line row by its composite rowKey', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '1', rowKey: '1:1', lineId: '1', rate: 100 }),
      makeInvoice({ invoiceNo: '1', rowKey: '1:2', lineId: '2', rate: 50 }),
    ]);

    const res = await request(app)
      .patch(`/api/reconciliation/${doc.id}/invoice/${encodeURIComponent('1:2')}`)
      .send({ rate: 75 });

    expect(res.status).toBe(200);
    expect(res.body.data.invoice.rowKey).toBe('1:2');
    expect(res.body.data.invoice.rate).toBe(75);

    const reloaded = await ReconciliationMonth.findById(doc.id);
    expect(reloaded!.invoices[0].rate).toBe(100);
    expect(reloaded!.invoices[1].rate).toBe(75);
  });

  it('marks an invoice as no sessions and credits the full amount', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '7', amountBilled: 300 })]);

    const res = await request(app)
      .patch(`/api/reconciliation/${doc.id}/invoice/7`)
      .send({ noSessions: true });

    expect(res.status).toBe(200);
    expect(res.body.data.invoice.noSessions).toBe(true);
    expect(res.body.data.invoice.delta).toBe(-300);
    expect(res.body.data.invoice.action).toBe('credit_memo');
  });

  it('applies rate override and recomputes actualAmount', async () => {
    const doc = await makeReconciliation([
      makeInvoice({
        invoiceNo: '1',
        rate: 100,
        amountBilled: 500,
        sessionGroups: [],
      }),
    ]);

    const res = await request(app)
      .patch(`/api/reconciliation/${doc.id}/invoice/1`)
      .send({ rate: 150, sessionGroups: [{ sessionLength: 60, sessionDates: ['1', '2', '3', '4'] }] });

    expect(res.status).toBe(200);
    expect(res.body.data.invoice.rate).toBe(150);
    expect(res.body.data.invoice.actualHours).toBe(4);
    expect(res.body.data.invoice.actualAmount).toBe(600);
    expect(res.body.data.invoice.delta).toBe(100);
    expect(res.body.data.invoice.action).toBe('additional_charge');
  });

  it('returns 403 on approved reconciliation', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '1' })], 'approved');

    const res = await request(app)
      .patch(`/api/reconciliation/${doc.id}/invoice/1`)
      .send({ rate: 200, sessionGroups: [] });

    expect(res.status).toBe(403);
  });
});

describe('POST /api/reconciliation/:id/invoice', () => {
  it('creates a manual invoice and returns 201', async () => {
    const doc = await makeReconciliation([]);

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice`)
      .send({
        clientName: 'New Student',
        practitioner: 'Jane Doe',
        serviceType: 'Reading Remediation',
        rate: 120,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.invoice.isManual).toBe(true);
    expect(res.body.data.invoice.invoiceNo).toMatch(/^MANUAL-\d+$/);
    expect(res.body.data.invoice.clientName).toBe('New Student');
    expect(res.body.data.invoice.practitioner).toBe('Jane Doe');
    expect(res.body.data.invoice.rate).toBe(120);
    expect(res.body.data.invoice.amountBilled).toBe(0);
  });

  it('returns 400 when required fields are missing', async () => {
    const doc = await makeReconciliation([]);

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice`)
      .send({ clientName: 'Only This' });

    expect(res.status).toBe(400);
  });

  it('returns 403 on approved reconciliation', async () => {
    const doc = await makeReconciliation([], 'approved');

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice`)
      .send({
        clientName: 'X',
        practitioner: 'Y',
        serviceType: 'Reading Remediation',
        rate: 100,
      });

    expect(res.status).toBe(403);
  });
});

describe('PATCH notes on a multi-line invoice', () => {
  it('saves the note on every line of the invoice and nowhere else', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:1', lineId: '1', notes: 'old' }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:2', lineId: '2' }),
      makeInvoice({ invoiceNo: '9990', rowKey: '9990', notes: 'other invoice' }),
    ]);

    const res = await request(app)
      .patch(`/api/reconciliation/${doc.id}/invoice/${encodeURIComponent('9989:2')}`)
      .send({ notes: 'invoice note' });

    expect(res.status).toBe(200);
    const saved = await ReconciliationMonth.findById(doc.id);
    expect(saved!.invoices.map((i) => i.notes)).toEqual(['invoice note', 'invoice note', 'other invoice']);
  });

  it('keeps notes per row for manual invoices', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: 'MANUAL-1', rowKey: 'MANUAL-1', isManual: true }),
      makeInvoice({ invoiceNo: 'MANUAL-2', rowKey: 'MANUAL-2', isManual: true }),
    ]);

    await request(app).patch(`/api/reconciliation/${doc.id}/invoice/MANUAL-1`).send({ notes: 'only me' });

    const saved = await ReconciliationMonth.findById(doc.id);
    expect(saved!.invoices.map((i) => i.notes)).toEqual(['only me', '']);
  });
});

describe('POST /api/reconciliation/:id/invoice/:invoiceNo/refetch', () => {
  it('overwrites QBO-source fields and returns updated invoice', async () => {
    await seedToken();
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '1001', clientName: 'Old', rate: 80, amountBilled: 400 }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({
        invoiceNo: '1001',
        clientName: 'New',
        rate: 100,
        amountBilled: 500,
        description: 'fresh',
      }),
    ]);

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice/1001/refetch`);

    expect(res.status).toBe(200);
    expect(res.body.data.invoice.clientName).toBe('New');
    expect(res.body.data.invoice.rate).toBe(100);
    expect(res.body.data.invoice.amountBilled).toBe(500);
    vi.restoreAllMocks();
  });

  it('returns 400 when called on a manual invoice', async () => {
    await seedToken();
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: 'MANUAL-1', isManual: true }),
    ]);

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice/MANUAL-1/refetch`);

    expect(res.status).toBe(400);
  });

  it('warns without excluding when QBO returns no invoice', async () => {
    await seedToken();
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '999' }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([]);

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice/999/refetch`);

    expect(res.status).toBe(200);
    expect(res.body.data.invoice.excluded).toBe(false);
    expect(res.body.data.invoice.parseWarnings.some((w: string) => w.includes('not found'))).toBe(true);
    vi.restoreAllMocks();
  });

  it('imports every current line when a single-line invoice became multi-line', async () => {
    await seedToken();
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989', lineId: '1', notes: 'keep me' }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:1', lineId: '1', rate: 42.5, amountBilled: 212.5 }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:2', lineId: '2', rate: 85, amountBilled: 340 }),
    ]);

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice/9989/refetch`);

    expect(res.status).toBe(200);
    expect(res.body.data.invoice.rowKey).toBe('9989:1');
    expect(res.body.data.invoice.excluded).toBe(false);
    expect(res.body.data.invoice.notes).toBe('keep me');
    expect(res.body.data.invoices.map((i: { rowKey: string }) => i.rowKey)).toEqual(['9989:1', '9989:2']);

    const saved = await ReconciliationMonth.findById(doc.id);
    expect(saved!.invoices.map((i) => i.rowKey)).toEqual(['9989:1', '9989:2']);
    vi.restoreAllMocks();
  });

  it('returns 403 on approved reconciliation', async () => {
    await seedToken();
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '1' })], 'approved');

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice/1/refetch`);

    expect(res.status).toBe(403);
  });

  it('returns 400 when QBO is not connected for the company', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '1' })]);

    const res = await request(app)
      .post(`/api/reconciliation/${doc.id}/invoice/1/refetch`);

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/QBO not connected/i);
  });
});

describe('DELETE /api/reconciliation/:id/invoice/:invoiceNo', () => {
  it('deletes a manual invoice and returns 200', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: 'MANUAL-1', isManual: true }),
      makeInvoice({ invoiceNo: '1001', isManual: false }),
    ]);

    const res = await request(app)
      .delete(`/api/reconciliation/${doc.id}/invoice/MANUAL-1`);

    expect(res.status).toBe(200);
    const refreshed = await ReconciliationMonth.findById(doc.id);
    expect(refreshed?.invoices.find((i) => i.invoiceNo === 'MANUAL-1')).toBeUndefined();
    expect(refreshed?.invoices.find((i) => i.invoiceNo === '1001')).toBeDefined();
  });

  it('returns 400 when called on a non-manual invoice', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '1001', isManual: false })]);

    const res = await request(app)
      .delete(`/api/reconciliation/${doc.id}/invoice/1001`);

    expect(res.status).toBe(400);
  });

  it('returns 403 on approved reconciliation', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: 'MANUAL-1', isManual: true })], 'approved');

    const res = await request(app)
      .delete(`/api/reconciliation/${doc.id}/invoice/MANUAL-1`);

    expect(res.status).toBe(403);
  });
});

describe('POST /api/reconciliation/:id/unapprove', () => {
  it('returns 404 when reconciliation does not exist', async () => {
    const res = await request(app).post('/api/reconciliation/000000000000000000000000/unapprove');
    expect(res.status).toBe(404);
  });

  it('returns 409 when reconciliation is not approved', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '1' })], 'in_progress');

    const res = await request(app).post(`/api/reconciliation/${doc.id}/unapprove`);

    expect(res.status).toBe(409);
  });

  it('reverts status to in_progress, clears approval fields, and returns the updated doc', async () => {
    const doc = await makeReconciliation(
      [makeInvoice({ invoiceNo: '1', action: 'no_change' })],
      'approved',
    );
    doc.approvedBy = 'Neenus';
    doc.approvedAt = new Date();
    await doc.save();

    const res = await request(app).post(`/api/reconciliation/${doc.id}/unapprove`);

    expect(res.status).toBe(200);
    expect(res.body.data.reconciliation.status).toBe('in_progress');
    expect(res.body.data.reconciliation.approvedBy).toBeUndefined();
    expect(res.body.data.reconciliation.approvedAt).toBeUndefined();

    const refreshed = await ReconciliationMonth.findById(doc.id);
    expect(refreshed?.status).toBe('in_progress');
    expect(refreshed?.approvedBy).toBeUndefined();
    expect(refreshed?.approvedAt).toBeUndefined();
  });

  it('creates an ApprovalRecord with action "unapproved" using the authenticated user\'s name', async () => {
    const doc = await makeReconciliation(
      [makeInvoice({ invoiceNo: '1', action: 'no_change', amountBilled: 500, actualAmount: 500 })],
      'approved',
    );

    const res = await request(app).post(`/api/reconciliation/${doc.id}/unapprove`);

    expect(res.status).toBe(200);
    const records = await ApprovalRecord.find({ reconciliationMonthId: doc.id });
    expect(records).toHaveLength(1);
    expect(records[0].action).toBe('unapproved');
    expect(records[0].approvedBy).toBe('Test User');
    expect(records[0].totalBilled).toBe(500);
    expect(records[0].totalActual).toBe(500);
  });

  it('preserves the prior approve record so both approve and unapprove events exist', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '1' })], 'approved');
    await ApprovalRecord.create({
      reconciliationMonthId: doc.id,
      action: 'approved',
      approvedBy: 'Neenus',
      approvedAt: new Date(),
      totalBilled: 100,
      totalActual: 100,
      totalDelta: 0,
      actionsRequired: { additionalCharges: 0, creditMemos: 0, noChange: 1 },
      notes: '',
    });

    const res = await request(app).post(`/api/reconciliation/${doc.id}/unapprove`);

    expect(res.status).toBe(200);
    const records = await ApprovalRecord.find({ reconciliationMonthId: doc.id }).sort({ createdAt: 1 });
    expect(records).toHaveLength(2);
    expect(records[0].action).toBe('approved');
    expect(records[1].action).toBe('unapproved');
  });
});

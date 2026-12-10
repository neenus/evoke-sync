import { IInvoiceRow, ISessionGroup, IReconciliationMonthDocument } from '../models/ReconciliationMonth.model';
import { InvoiceAction, InvoiceRow, SessionGroup } from '../types';
import { generateDescription } from './descriptionGenerator.service';
import { qboService, getRowKey } from './qbo.service';
import { invoiceNote } from './invoiceGroups';

export { getRowKey };
import { IQBOTokenDocument } from '../models/QBOToken.model';

export interface RecalcInput {
  invoice: IInvoiceRow;
  sessionGroups?: SessionGroup[];
  practitioner?: string;
  rate?: number;
  noSessions?: boolean;
  supervisorDetails: string;
  month: string;
}

export function recalcInvoice(input: RecalcInput): void {
  const { invoice, sessionGroups, practitioner, rate, noSessions, supervisorDetails, month } = input;

  if (practitioner !== undefined) {
    invoice.practitioner = practitioner;
    invoice.practitionerOverridden = true;
  }

  if (rate !== undefined) {
    invoice.rate = rate;
  }

  if (noSessions !== undefined) {
    invoice.noSessions = noSessions;
  }

  if (sessionGroups !== undefined) {
    invoice.sessionGroups = sessionGroups.map((sg) => ({
      sessionLength: sg.sessionLength,
      sessionDates: [...sg.sessionDates].sort((a, b) => parseInt(a) - parseInt(b)),
      qboDescription: '',
    })) as ISessionGroup[];
  }

  for (const sg of invoice.sessionGroups) {
    sg.qboDescription = invoice.isInsurance
      ? generateDescription({
          serviceType: invoice.serviceType,
          practitionerName: invoice.practitioner,
          supervisorDetails,
          sessionLength: sg.sessionLength,
          sessionDates: sg.sessionDates,
          month,
        })
      : '';
  }

  const actualHours = invoice.sessionGroups.reduce((sum, sg) => {
    return sum + (sg.sessionLength / 60) * sg.sessionDates.length;
  }, 0);

  invoice.actualHours = Math.round(actualHours * 100) / 100;

  // Applying real session hours supersedes a "no sessions" flag.
  if (invoice.actualHours > 0) invoice.noSessions = false;

  if (invoice.noSessions) {
    // Client was invoiced but no sessions took place: credit the full amount.
    invoice.actualAmount = 0;
    invoice.delta = Math.round(-invoice.amountBilled * 100) / 100;
    invoice.action = invoice.delta < 0 ? 'credit_memo' : 'no_change';
    return;
  }

  invoice.actualAmount = Math.round(invoice.actualHours * invoice.rate * 100) / 100;
  invoice.delta = Math.round((invoice.actualAmount - invoice.amountBilled) * 100) / 100;

  const action: InvoiceAction =
    invoice.actualHours === 0
      ? 'awaiting_data'
      : invoice.delta === 0
        ? 'no_change'
        : invoice.delta > 0
          ? 'additional_charge'
          : 'credit_memo';

  invoice.action = action;
}

export interface ManualInvoiceInput {
  clientName: string;
  practitioner: string;
  serviceType: string;
  rate: number;
  isInsurance?: boolean;
}

export function createManualInvoice(input: ManualInvoiceInput): InvoiceRow {
  const invoiceNo = `MANUAL-${Date.now()}`;
  return {
    invoiceNo,
    rowKey: invoiceNo,
    clientName: input.clientName.trim(),
    practitioner: input.practitioner.trim(),
    serviceType: input.serviceType,
    hoursBilled: 0,
    rate: input.rate,
    amountBilled: 0,
    isInsurance: input.isInsurance ?? false,
    actualHours: 0,
    actualAmount: 0,
    delta: 0,
    action: 'awaiting_data',
    sessionGroups: [],
    parseWarnings: [],
    notes: '',
    excluded: false,
    noSessions: false,
    description: '',
    isManual: true,
    practitionerOverridden: false,
  };
}

/** Warnings an older refetch wrote when it excluded a row by itself. */
function isRefetchAutoExcludeWarning(w: string): boolean {
  return w.includes('not found in QBO on') && w.includes('auto-excluded');
}

function addWarning(row: IInvoiceRow, warning: string): void {
  if (!row.parseWarnings.includes(warning)) row.parseWarnings.push(warning);
}

/** Copy QBO-sourced fields onto a row, keeping the user's sessions, notes, exclusion and overrides. */
function applyQBOFields(row: IInvoiceRow, fresh: InvoiceRow): void {
  row.rowKey = fresh.rowKey;
  row.lineId = fresh.lineId;
  row.clientName = fresh.clientName;
  row.serviceType = fresh.serviceType;
  row.hoursBilled = fresh.hoursBilled;
  row.rate = fresh.rate;
  row.amountBilled = fresh.amountBilled;
  row.billedSessions = fresh.billedSessions;
  row.billedSessionLength = fresh.billedSessionLength;
  row.isInsurance = fresh.isInsurance;
  row.description = fresh.description;

  if (!row.practitionerOverridden) {
    row.practitioner = fresh.practitioner;
  }

  // An earlier refetch could exclude a row on its own when it failed to match the
  // line. The line is in QBO, so undo that exclusion. A row the user excluded
  // carries no such warning and stays excluded.
  if (row.parseWarnings.some(isRefetchAutoExcludeWarning)) {
    row.parseWarnings = row.parseWarnings.filter((w) => !isRefetchAutoExcludeWarning(w));
    row.excluded = false;
  }
}

/**
 * Refresh a QBO invoice in place from QBO's current state.
 *
 * The whole invoice is refreshed, not only the requested row, because its line
 * layout may have changed since the pull (e.g. a single-line invoice edited into
 * two lines). Existing rows are matched to the current lines by rowKey, then by
 * QBO line id, then (legacy rows saved without a line id) by service type. Lines
 * with no existing row are inserted after the invoice's rows. Rows whose line is
 * gone get a warning only: a refetch never excludes a row by itself.
 *
 * Returns the requested row (its rowKey may have changed, e.g. `9989` → `9989:1`).
 */
export async function refetchInvoiceFromQBO(
  doc: IReconciliationMonthDocument,
  rowKey: string,
  tokenDoc: IQBOTokenDocument,
  supervisorDetails: string,
): Promise<IInvoiceRow> {
  const target = doc.invoices.find((inv) => getRowKey(inv) === rowKey);
  if (!target) throw new Error(`Invoice ${rowKey} not found in reconciliation`);
  if (target.isManual) throw new Error('Cannot refetch a manual invoice from QBO');

  const invoiceNo = target.invoiceNo;
  const today = new Date().toISOString().slice(0, 10);
  const freshRows = await qboService.fetchInvoiceByNumber(tokenDoc, invoiceNo);
  const siblings = doc.invoices.filter((inv) => !inv.isManual && inv.invoiceNo === invoiceNo);

  if (freshRows.length === 0) {
    for (const row of siblings) {
      addWarning(
        row,
        `Invoice ${invoiceNo} not found in QBO on ${today} — row left unchanged; ` +
          'exclude it if the invoice was deleted',
      );
    }
    return target;
  }

  const unmatched = [...freshRows];
  const take = (pred: (r: InvoiceRow) => boolean): InvoiceRow | undefined => {
    const idx = unmatched.findIndex(pred);
    return idx === -1 ? undefined : unmatched.splice(idx, 1)[0];
  };

  const matches = new Map<IInvoiceRow, InvoiceRow>();
  for (const row of siblings) {
    const fresh = take((r) => getRowKey(r) === getRowKey(row));
    if (fresh) matches.set(row, fresh);
  }
  // Same QBO line, different key: the invoice changed between single- and multi-line.
  for (const row of siblings) {
    if (matches.has(row) || !row.lineId) continue;
    const fresh = take((r) => r.lineId === row.lineId);
    if (fresh) matches.set(row, fresh);
  }
  // Legacy rows saved before line ids were stored.
  for (const row of siblings) {
    if (matches.has(row) || row.lineId) continue;
    const fresh = take((r) => r.serviceType === row.serviceType) ?? take(() => true);
    if (fresh) matches.set(row, fresh);
  }

  const lineCount = freshRows.length;
  for (const row of siblings) {
    const fresh = matches.get(row);
    if (fresh) {
      const previousKey = getRowKey(row);
      applyQBOFields(row, fresh);
      if (getRowKey(fresh) !== previousKey) {
        addWarning(
          row,
          `Invoice ${invoiceNo} now has ${lineCount} line${lineCount === 1 ? '' : 's'} in QBO ` +
            `(refetched ${today}) — check this row's session groups belong to this line`,
        );
      }
    } else {
      addWarning(
        row,
        `Invoice ${invoiceNo} line ${row.lineId ?? '?'} is no longer in QBO (checked ${today}) — ` +
          'row left unchanged; exclude it if it should not be reconciled',
      );
    }
    recalcInvoice({ invoice: row, supervisorDetails, month: doc.month });
  }

  if (unmatched.length > 0) {
    // New lines are for the same client; carry over a practitioner the user chose.
    const chosen = siblings.find((r) => r.practitionerOverridden);
    const note = invoiceNote(siblings);
    const newRows: InvoiceRow[] = unmatched.map((fresh) => ({
      ...fresh,
      notes: note,
      ...(chosen ? { practitioner: chosen.practitioner, practitionerOverridden: true } : {}),
      parseWarnings: [
        ...fresh.parseWarnings,
        `Line ${fresh.lineId ?? '?'} of invoice ${invoiceNo} added from QBO on ${today}`,
      ],
    }));

    const lastSiblingIdx = Math.max(...siblings.map((r) => doc.invoices.indexOf(r)));
    doc.invoices.splice(lastSiblingIdx + 1, 0, ...(newRows as IInvoiceRow[]));

    for (const fresh of newRows) {
      const inserted = doc.invoices.find((inv) => getRowKey(inv) === getRowKey(fresh));
      if (inserted) recalcInvoice({ invoice: inserted, supervisorDetails, month: doc.month });
    }
  }

  return target;
}

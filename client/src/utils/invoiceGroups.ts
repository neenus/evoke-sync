/**
 * Group reconciliation rows (one per QBO sales line) into invoices for display
 * and export. Pure functions with no model imports.
 * Copy of server/src/services/invoiceGroups.ts (tested there) — keep the two in sync.
 */

export type InvoiceAction = 'no_change' | 'additional_charge' | 'credit_memo' | 'awaiting_data';

export interface GroupableRow {
  invoiceNo: string;
  rowKey?: string;
  clientName: string;
  isManual: boolean;
  excluded: boolean;
  hoursBilled: number;
  amountBilled: number;
  actualHours: number;
  actualAmount: number;
  delta: number;
  action: InvoiceAction;
}

export interface InvoiceGroup<T extends GroupableRow> {
  /** invoiceNo for QBO invoices; the row key for manual rows, which never group. */
  key: string;
  invoiceNo: string;
  clientName: string;
  isManual: boolean;
  lines: T[];
  /** 1-based position of each of `lines` among all of the invoice's lines. */
  lineNumbers: number[];
  /** Lines this invoice has across all rows, including ones outside `lines`. */
  totalLines: number;
}

export interface InvoiceTotals {
  hoursBilled: number;
  amountBilled: number;
  actualHours: number;
  actualAmount: number;
  delta: number;
  action: InvoiceAction;
  /** Every line is excluded. */
  excluded: boolean;
}

function groupKey(row: GroupableRow): string {
  return row.isManual ? row.rowKey || row.invoiceNo : row.invoiceNo;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Group rows into invoices, in first-appearance order. `allRows` sets `totalLines`. */
export function groupInvoiceLines<T extends GroupableRow>(rows: T[], allRows: T[] = rows): InvoiceGroup<T>[] {
  const lineCounts = new Map<string, number>();
  const positions = new Map<T, number>();
  for (const row of allRows) {
    const n = (lineCounts.get(groupKey(row)) ?? 0) + 1;
    lineCounts.set(groupKey(row), n);
    positions.set(row, n);
  }

  const groups = new Map<string, InvoiceGroup<T>>();
  for (const row of rows) {
    const key = groupKey(row);
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        invoiceNo: row.invoiceNo,
        clientName: row.clientName,
        isManual: row.isManual,
        lines: [],
        lineNumbers: [],
        totalLines: 0,
      };
      groups.set(key, group);
    }
    group.lines.push(row);
    group.lineNumbers.push(positions.get(row) ?? group.lines.length);
  }
  for (const group of groups.values()) {
    group.totalLines = Math.max(lineCounts.get(group.key) ?? 0, group.lines.length);
  }
  return [...groups.values()];
}

/** Invoice-level result over its included lines. */
export function invoiceTotals(lines: GroupableRow[]): InvoiceTotals {
  const included = lines.filter((l) => !l.excluded);
  const sum = (pick: (l: GroupableRow) => number) => round2(included.reduce((s, l) => s + pick(l), 0));
  const delta = sum((l) => l.delta);
  const action: InvoiceAction = included.some((l) => l.action === 'awaiting_data')
    ? 'awaiting_data'
    : delta === 0
      ? 'no_change'
      : delta > 0
        ? 'additional_charge'
        : 'credit_memo';

  return {
    hoursBilled: sum((l) => l.hoursBilled),
    amountBilled: sum((l) => l.amountBilled),
    actualHours: sum((l) => l.actualHours),
    actualAmount: sum((l) => l.actualAmount),
    delta,
    action,
    excluded: included.length === 0,
  };
}

/**
 * The invoice's note. Notes are saved on every line of an invoice; lines saved
 * before that may still hold different notes, which are joined.
 */
export function invoiceNote(lines: { notes?: string }[]): string {
  const notes = [...new Set(lines.map((l) => (l.notes ?? '').trim()).filter(Boolean))];
  return notes.join('\n\n');
}

import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { generateReconciliationExcel } from '../excelExport.service';
import { makeInvoice, makeReconciliation } from '../../__tests__/helpers';

async function load(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return wb;
}

function rowValues(ws: ExcelJS.Worksheet): string[][] {
  const out: string[][] = [];
  ws.eachRow((row) => {
    const vals = (row.values as ExcelJS.CellValue[]).slice(1).map((v) => (v == null ? '' : String(v)));
    out.push(vals);
  });
  return out;
}

const line1 = {
  invoiceNo: '9989', rowKey: '9989:1', lineId: '1', clientName: 'Alexis Goodman', practitioner: 'Jane Doe',
  serviceType: 'Academic Strategies - Other', hoursBilled: 2.5, rate: 85, amountBilled: 212.5,
  actualHours: 2.5, actualAmount: 212.5, delta: 0, action: 'no_change' as const,
  sessionGroups: [{ sessionLength: 30, sessionDates: ['2', '9', '16', '23', '30'], qboDescription: 'desc 30' }],
};
const line2 = {
  ...line1, rowKey: '9989:2', lineId: '2', hoursBilled: 4, amountBilled: 340,
  actualHours: 3, actualAmount: 255, delta: -85, action: 'credit_memo' as const,
  sessionGroups: [{ sessionLength: 60, sessionDates: ['4', '11', '18'], qboDescription: 'desc 60' }],
};

describe('generateReconciliationExcel multi-line invoices', () => {
  it('shows a multi-line invoice as an invoice row followed by its line rows', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ ...line1, notes: 'invoice note' }),
      makeInvoice({ invoiceNo: '9990', rowKey: '9990', clientName: 'Sam Lee', practitioner: 'Jane Doe', amountBilled: 100, actualAmount: 100, delta: 0, action: 'no_change' }),
      makeInvoice({ ...line2, notes: 'invoice note' }),
    ]);
    const wb = await load(await generateReconciliationExcel(doc, 'Supervisor'));

    const rows = rowValues(wb.getWorksheet('Jane Doe')!);
    const inv = rows.findIndex((r) => r[0] === '9989');
    expect(inv).toBeGreaterThan(-1);
    expect(rows[inv][1]).toBe('Alexis Goodman');
    expect(rows[inv][2]).toBe('(2 lines)');
    expect(rows[inv].slice(4, 11)).toEqual(['6.5', '', '$552.50', '5.5', '$467.50', '$-85.00', '🔴 Credit Memo']);
    // The note belongs to the invoice: on the invoice row only.
    expect(rows[inv][13]).toBe('invoice note');
    expect(rows[inv + 1][13] ?? '').toBe('');
    expect(rows[inv + 2][13] ?? '').toBe('');
    expect(rows[inv + 1][0]).toBe('  Line 1');
    expect(rows[inv + 1][2]).toBe('Academic Strategies - Other');
    expect(rows[inv + 1][9]).toBe('$0.00');
    expect(rows[inv + 1][11]).toContain('30min');
    expect(rows[inv + 2][0]).toBe('  Line 2');
    expect(rows[inv + 2][9]).toBe('$-85.00');
    expect(rows.find((r) => r[0] === '9990')?.[1]).toBe('Sam Lee');
    // Totals count lines once, not the invoice row too.
    expect(rows.find((r) => r[0] === 'TOTALS')?.[6]).toBe('$652.50');

    const summary = rowValues(wb.getWorksheet('✅ SUMMARY')!);
    const sInv = summary.findIndex((r) => r[1] === '9989');
    expect(summary[sInv][3]).toBe('(2 lines)');
    expect(summary[sInv + 1][1]).toBe('  Line 1');
    expect(summary[sInv + 2][1]).toBe('  Line 2');
    expect(summary.find((r) => r[0] === 'GRAND TOTAL')?.[5]).toBe('$652.50');
  });

  it('labels lines split across practitioners as "Line X of N"', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ ...line1, practitioner: 'Jane Doe' }),
      makeInvoice({ ...line2, practitioner: 'John Roe' }),
    ]);
    const wb = await load(await generateReconciliationExcel(doc, 'Supervisor'));
    const rows = rowValues(wb.getWorksheet('John Roe')!);
    const inv = rows.findIndex((r) => r[0] === '9989');
    expect(rows[inv][2]).toBe('(1 of 2 lines)');
    expect(rows[inv + 1][0]).toBe('  Line 2 of 2');
  });
});

import { describe, it, expect } from 'vitest';
import { groupInvoiceLines, invoiceTotals, invoiceNote } from '../invoiceGroups';
import { makeInvoice } from '../../__tests__/helpers';

describe('groupInvoiceLines', () => {
  it('groups lines of one QBO invoice in first-appearance order', () => {
    const rows = [
      makeInvoice({ invoiceNo: '9988', rowKey: '9988' }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:1', lineId: '1', clientName: 'Alexis Goodman' }),
      makeInvoice({ invoiceNo: '9990', rowKey: '9990' }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:2', lineId: '2', clientName: 'Alexis Goodman' }),
    ];
    const groups = groupInvoiceLines(rows);
    expect(groups.map((g) => g.key)).toEqual(['9988', '9989', '9990']);
    expect(groups[1].lines.map((l) => l.rowKey)).toEqual(['9989:1', '9989:2']);
    expect(groups[1].clientName).toBe('Alexis Goodman');
    expect(groups[1].totalLines).toBe(2);
    expect(groups[1].lineNumbers).toEqual([1, 2]);
    expect(groups[0].totalLines).toBe(1);
  });

  it('groups legacy rows without rowKey by invoiceNo', () => {
    const groups = groupInvoiceLines([makeInvoice({ invoiceNo: '7001', rowKey: undefined })]);
    expect(groups[0].key).toBe('7001');
  });

  it('never groups manual rows together', () => {
    const groups = groupInvoiceLines([
      makeInvoice({ invoiceNo: 'MANUAL-1', rowKey: 'MANUAL-1', isManual: true }),
      makeInvoice({ invoiceNo: 'MANUAL-2', rowKey: 'MANUAL-2', isManual: true }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0].isManual).toBe(true);
  });

  it('counts lines of the invoice outside the grouped subset', () => {
    const all = [
      makeInvoice({ invoiceNo: '4655', rowKey: '4655:1', lineId: '1', practitioner: 'A' }),
      makeInvoice({ invoiceNo: '4655', rowKey: '4655:2', lineId: '2', practitioner: 'B' }),
    ];
    const groups = groupInvoiceLines(all.filter((r) => r.practitioner === 'B'), all);
    expect(groups[0].lines).toHaveLength(1);
    expect(groups[0].totalLines).toBe(2);
    expect(groups[0].lineNumbers).toEqual([2]);
  });
});

describe('invoiceTotals', () => {
  const line = (o: Parameters<typeof makeInvoice>[0]) => makeInvoice(o);

  it('sums included lines and takes the action from the net delta', () => {
    const t = invoiceTotals([
      line({ hoursBilled: 2.5, amountBilled: 212.5, actualHours: 2.5, actualAmount: 212.5, delta: 0, action: 'no_change' }),
      line({ hoursBilled: 4, amountBilled: 340, actualHours: 3, actualAmount: 255, delta: -85, action: 'credit_memo' }),
      line({ hoursBilled: 9, amountBilled: 900, delta: 100, action: 'additional_charge', excluded: true }),
    ]);
    expect(t).toEqual({
      hoursBilled: 6.5, amountBilled: 552.5, actualHours: 5.5, actualAmount: 467.5,
      delta: -85, action: 'credit_memo', excluded: false,
    });
  });

  it('is awaiting data while any included line awaits data', () => {
    const t = invoiceTotals([
      line({ delta: 50, action: 'additional_charge' }),
      line({ delta: -100, action: 'awaiting_data' }),
    ]);
    expect(t.action).toBe('awaiting_data');
  });

  it('is no change when line deltas cancel out', () => {
    const t = invoiceTotals([
      line({ delta: 42.5, action: 'additional_charge' }),
      line({ delta: -42.5, action: 'credit_memo' }),
    ]);
    expect(t.action).toBe('no_change');
    expect(t.delta).toBe(0);
  });

  it('marks the invoice excluded when every line is excluded', () => {
    const t = invoiceTotals([line({ excluded: true }), line({ excluded: true })]);
    expect(t.excluded).toBe(true);
    expect(t.amountBilled).toBe(0);
  });
});

describe('invoiceNote', () => {
  it('returns the shared note once', () => {
    expect(invoiceNote([{ notes: 'call parent' }, { notes: 'call parent' }])).toBe('call parent');
  });

  it('joins different notes saved on separate lines before notes were per invoice', () => {
    expect(invoiceNote([{ notes: 'first' }, { notes: '' }, { notes: 'second' }])).toBe('first\n\nsecond');
  });

  it('is empty when no line has a note', () => {
    expect(invoiceNote([{ notes: '' }, { notes: '  ' }])).toBe('');
  });
});

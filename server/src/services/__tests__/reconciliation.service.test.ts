import { describe, it, expect, vi } from 'vitest';
import { recalcInvoice, createManualInvoice, refetchInvoiceFromQBO } from '../reconciliation.service';
import { makeInvoice, makeReconciliation } from '../../__tests__/helpers';
import type { IInvoiceRow } from '../../models/ReconciliationMonth.model';
import { qboService } from '../qbo.service';
import { IQBOTokenDocument } from '../../models/QBOToken.model';

const fakeTokenDoc = {} as unknown as IQBOTokenDocument;

function asMutableInvoice(): IInvoiceRow {
  return makeInvoice() as unknown as IInvoiceRow;
}

describe('recalcInvoice', () => {
  it('recomputes actualAmount and delta when rate is overridden', () => {
    const invoice = asMutableInvoice();
    invoice.amountBilled = 1000;
    invoice.sessionGroups = [
      { sessionLength: 60, sessionDates: ['1', '2', '3', '4', '5'], qboDescription: '' },
    ] as IInvoiceRow['sessionGroups'];

    recalcInvoice({
      invoice,
      rate: 120,
      supervisorDetails: 'Test Supervisor',
      month: 'April',
    });

    expect(invoice.rate).toBe(120);
    expect(invoice.actualHours).toBe(5);
    expect(invoice.actualAmount).toBe(600);
    expect(invoice.delta).toBe(-400);
    expect(invoice.action).toBe('credit_memo');
  });

  it('sets practitionerOverridden and regenerates description on practitioner override', () => {
    const invoice = asMutableInvoice();
    invoice.isInsurance = true;
    invoice.practitioner = 'Old Name';
    invoice.serviceType = 'Reading Remediation';
    invoice.sessionGroups = [
      { sessionLength: 60, sessionDates: ['1', '2'], qboDescription: 'old desc' },
    ] as IInvoiceRow['sessionGroups'];

    recalcInvoice({
      invoice,
      practitioner: 'New Name',
      supervisorDetails: 'Your Supervising Clinician Name, Credentials',
      month: 'April',
    });

    expect(invoice.practitioner).toBe('New Name');
    expect(invoice.practitionerOverridden).toBe(true);
    expect(invoice.sessionGroups[0].qboDescription).toContain('New Name');
    expect(invoice.sessionGroups[0].qboDescription).toContain('April');
  });

  it('noSessions credits the full billed amount and leaves awaiting_data', () => {
    const invoice = asMutableInvoice();
    invoice.amountBilled = 450;
    invoice.sessionGroups = [] as unknown as IInvoiceRow['sessionGroups'];

    recalcInvoice({ invoice, noSessions: true, supervisorDetails: 'X', month: 'April' });

    expect(invoice.noSessions).toBe(true);
    expect(invoice.actualHours).toBe(0);
    expect(invoice.actualAmount).toBe(0);
    expect(invoice.delta).toBe(-450);
    expect(invoice.action).toBe('credit_memo');

    recalcInvoice({ invoice, noSessions: false, supervisorDetails: 'X', month: 'April' });
    expect(invoice.action).toBe('awaiting_data');
  });

  it('applying real session hours clears noSessions', () => {
    const invoice = asMutableInvoice();
    invoice.amountBilled = 100;
    invoice.rate = 100;
    invoice.noSessions = true;

    recalcInvoice({
      invoice,
      sessionGroups: [{ sessionLength: 60, sessionDates: ['3'], qboDescription: '' }],
      supervisorDetails: 'X',
      month: 'April',
    });

    expect(invoice.noSessions).toBe(false);
    expect(invoice.actualHours).toBe(1);
    expect(invoice.action).toBe('no_change');
  });

  it('preserves existing values when no overrides are passed', () => {
    const invoice = asMutableInvoice();
    invoice.rate = 150;
    invoice.practitioner = 'Original';
    invoice.amountBilled = 750;
    invoice.sessionGroups = [
      { sessionLength: 60, sessionDates: ['1', '2', '3', '4', '5'], qboDescription: '' },
    ] as IInvoiceRow['sessionGroups'];

    recalcInvoice({
      invoice,
      supervisorDetails: 'Test Supervisor',
      month: 'April',
    });

    expect(invoice.rate).toBe(150);
    expect(invoice.practitioner).toBe('Original');
    expect(invoice.practitionerOverridden).toBe(false);
    expect(invoice.actualAmount).toBe(750);
    expect(invoice.delta).toBe(0);
    expect(invoice.action).toBe('no_change');
  });

  it('transitions action correctly across delta zero/positive/negative', () => {
    const invoice = asMutableInvoice();
    invoice.amountBilled = 600;
    invoice.rate = 100;
    invoice.sessionGroups = [
      { sessionLength: 60, sessionDates: ['1', '2', '3', '4', '5', '6'], qboDescription: '' },
    ] as IInvoiceRow['sessionGroups'];

    recalcInvoice({ invoice, supervisorDetails: 'X', month: 'April' });
    expect(invoice.action).toBe('no_change');

    recalcInvoice({
      invoice,
      sessionGroups: [{ sessionLength: 60, sessionDates: ['1', '2', '3', '4', '5', '6', '7'], qboDescription: '' }],
      supervisorDetails: 'X',
      month: 'April',
    });
    expect(invoice.action).toBe('additional_charge');

    recalcInvoice({
      invoice,
      sessionGroups: [{ sessionLength: 60, sessionDates: ['1', '2'], qboDescription: '' }],
      supervisorDetails: 'X',
      month: 'April',
    });
    expect(invoice.action).toBe('credit_memo');

    recalcInvoice({
      invoice,
      sessionGroups: [],
      supervisorDetails: 'X',
      month: 'April',
    });
    expect(invoice.action).toBe('awaiting_data');
  });
});

describe('createManualInvoice', () => {
  it('returns a row with isManual true and zeroed billed/actual fields', () => {
    const inv = createManualInvoice({
      clientName: 'Alex Smith',
      practitioner: 'Jane Doe',
      serviceType: 'Reading Remediation',
      rate: 150,
    });

    expect(inv.isManual).toBe(true);
    expect(inv.invoiceNo).toMatch(/^MANUAL-\d+$/);
    expect(inv.clientName).toBe('Alex Smith');
    expect(inv.practitioner).toBe('Jane Doe');
    expect(inv.rate).toBe(150);
    expect(inv.hoursBilled).toBe(0);
    expect(inv.amountBilled).toBe(0);
    expect(inv.actualHours).toBe(0);
    expect(inv.actualAmount).toBe(0);
    expect(inv.delta).toBe(0);
    expect(inv.action).toBe('awaiting_data');
    expect(inv.excluded).toBe(false);
    expect(inv.isInsurance).toBe(false);
    expect(inv.practitionerOverridden).toBe(false);
    expect(inv.sessionGroups).toEqual([]);
    expect(inv.parseWarnings).toEqual([]);
    expect(inv.notes).toBe('');
    expect(inv.description).toBe('');
  });

  it('honors isInsurance when supplied', () => {
    const inv = createManualInvoice({
      clientName: 'A',
      practitioner: 'B',
      serviceType: 'Math Remediation',
      rate: 100,
      isInsurance: true,
    });
    expect(inv.isInsurance).toBe(true);
  });

  it('produces unique invoiceNo across rapid successive calls', async () => {
    const a = createManualInvoice({ clientName: 'A', practitioner: 'B', serviceType: 'X', rate: 1 });
    await new Promise((r) => setTimeout(r, 2));
    const b = createManualInvoice({ clientName: 'A', practitioner: 'B', serviceType: 'X', rate: 1 });
    expect(a.invoiceNo).not.toBe(b.invoiceNo);
  });
});

describe('refetchInvoiceFromQBO', () => {
  it('overwrites QBO-source fields and preserves user work on success', async () => {
    const doc = await makeReconciliation([
      makeInvoice({
        invoiceNo: '1001',
        clientName: 'Old',
        rate: 80,
        amountBilled: 400,
        notes: 'my note',
        sessionGroups: [{ sessionLength: 60, sessionDates: ['1', '2'], qboDescription: '' }],
      }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({
        invoiceNo: '1001',
        clientName: 'New',
        practitioner: 'New Practitioner',
        serviceType: 'Math Remediation',
        hoursBilled: 5,
        rate: 100,
        amountBilled: 500,
        isInsurance: true,
        description: 'fresh QBO desc',
      }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '1001', fakeTokenDoc, 'Test Supervisor');

    expect(updated.clientName).toBe('New');
    expect(updated.rate).toBe(100);
    expect(updated.amountBilled).toBe(500);
    expect(updated.description).toBe('fresh QBO desc');
    expect(updated.notes).toBe('my note');
    expect(updated.sessionGroups.length).toBe(1);
    vi.restoreAllMocks();
  });

  it('preserves practitioner when practitionerOverridden is true', async () => {
    const doc = await makeReconciliation([
      makeInvoice({
        invoiceNo: '1002',
        practitioner: 'Manual Override',
        practitionerOverridden: true,
      }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '1002', practitioner: 'QBO Detected' }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '1002', fakeTokenDoc, 'X');
    expect(updated.practitioner).toBe('Manual Override');
    expect(updated.practitionerOverridden).toBe(true);
    vi.restoreAllMocks();
  });

  it('overwrites practitioner when practitionerOverridden is false', async () => {
    const doc = await makeReconciliation([
      makeInvoice({
        invoiceNo: '1003',
        practitioner: 'Old',
        practitionerOverridden: false,
      }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '1003', practitioner: 'Fresh' }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '1003', fakeTokenDoc, 'X');
    expect(updated.practitioner).toBe('Fresh');
    vi.restoreAllMocks();
  });

  it('warns but does not exclude when QBO returns no invoice', async () => {
    const doc = await makeReconciliation([makeInvoice({ invoiceNo: '1004', rate: 80 })]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([]);

    const updated = await refetchInvoiceFromQBO(doc, '1004', fakeTokenDoc, 'X');
    expect(updated.excluded).toBe(false);
    expect(updated.rate).toBe(80);
    expect(updated.parseWarnings.some((w) => w.includes('not found in QBO'))).toBe(true);
    vi.restoreAllMocks();
  });

  it('refetches the matching line of a multi-line invoice by rowKey', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '2001', rowKey: '2001:1', lineId: '1', serviceType: 'Social Work', rate: 100 }),
      makeInvoice({ invoiceNo: '2001', rowKey: '2001:2', lineId: '2', serviceType: 'Reading Remediation', rate: 90 }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '2001', rowKey: '2001:1', lineId: '1', serviceType: 'Social Work', rate: 110 }),
      makeInvoice({ invoiceNo: '2001', rowKey: '2001:2', lineId: '2', serviceType: 'Reading Remediation', rate: 95 }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '2001:2', fakeTokenDoc, 'X');
    expect(updated.rate).toBe(95);
    expect(updated.serviceType).toBe('Reading Remediation');
    // The whole invoice is refreshed, so sibling lines pick up QBO changes too.
    expect(doc.invoices[0].rate).toBe(110);
    expect(doc.invoices).toHaveLength(2);
    vi.restoreAllMocks();
  });

  it('warns but does not exclude a row whose line no longer exists in QBO', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '2002', rowKey: '2002:3', lineId: '3', rate: 70 }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '2002', rowKey: '2002:1', lineId: '1' }),
      makeInvoice({ invoiceNo: '2002', rowKey: '2002:2', lineId: '2' }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '2002:3', fakeTokenDoc, 'X');
    expect(updated.excluded).toBe(false);
    expect(updated.rate).toBe(70);
    expect(updated.parseWarnings.some((w) => w.includes('line 3'))).toBe(true);
    // The lines that are in QBO now are imported.
    expect(doc.invoices.map((i) => i.rowKey)).toEqual(['2002:3', '2002:1', '2002:2']);
    vi.restoreAllMocks();
  });

  it('splits a row pulled as single-line when the invoice now has several lines', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '9988', rowKey: '9988' }),
      makeInvoice({
        invoiceNo: '9989',
        rowKey: '9989',
        lineId: '1',
        practitioner: 'Chosen Practitioner',
        practitionerOverridden: true,
        notes: 'my note',
        hoursBilled: 6.5,
        rate: 85,
        amountBilled: 552.5,
        sessionGroups: [{ sessionLength: 30, sessionDates: ['3', '10'], qboDescription: '' }],
      }),
      makeInvoice({ invoiceNo: '9990', rowKey: '9990' }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:1', lineId: '1', practitioner: 'Unknown', hoursBilled: 5, rate: 42.5, amountBilled: 212.5 }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:2', lineId: '2', practitioner: 'Unknown', hoursBilled: 4, rate: 85, amountBilled: 340 }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '9989', fakeTokenDoc, 'X');

    expect(updated.rowKey).toBe('9989:1');
    expect(updated.excluded).toBe(false);
    expect(updated.rate).toBe(42.5);
    expect(updated.amountBilled).toBe(212.5);
    expect(updated.notes).toBe('my note');
    expect(updated.practitioner).toBe('Chosen Practitioner');
    expect(updated.sessionGroups).toHaveLength(1);
    expect(updated.actualHours).toBe(1);
    expect(updated.parseWarnings.some((w) => w.includes('auto-excluded'))).toBe(false);

    expect(doc.invoices.map((i) => i.rowKey)).toEqual(['9988', '9989:1', '9989:2', '9990']);
    const added = doc.invoices[2];
    expect(added.rate).toBe(85);
    expect(added.amountBilled).toBe(340);
    expect(added.excluded).toBe(false);
    expect(added.practitioner).toBe('Chosen Practitioner');
    expect(added.sessionGroups).toHaveLength(0);
    expect(added.action).toBe('awaiting_data');
    vi.restoreAllMocks();
  });

  it('is idempotent: refetching a split invoice again adds no duplicate rows', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989', lineId: '1' }),
    ]);
    const fresh = [
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:1', lineId: '1' }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:2', lineId: '2' }),
    ];
    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue(fresh);

    await refetchInvoiceFromQBO(doc, '9989', fakeTokenDoc, 'X');
    await refetchInvoiceFromQBO(doc, '9989:2', fakeTokenDoc, 'X');

    expect(doc.invoices.map((i) => i.rowKey)).toEqual(['9989:1', '9989:2']);
    vi.restoreAllMocks();
  });

  it('matches a legacy row saved without rowKey or lineId to a line of the same service', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '9991', rowKey: undefined, lineId: undefined, serviceType: 'Math Remediation', notes: 'keep' }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '9991', rowKey: '9991:1', lineId: '1', serviceType: 'Reading Remediation' }),
      makeInvoice({ invoiceNo: '9991', rowKey: '9991:2', lineId: '2', serviceType: 'Math Remediation' }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '9991', fakeTokenDoc, 'X');
    expect(updated.rowKey).toBe('9991:2');
    expect(updated.notes).toBe('keep');
    expect(doc.invoices.map((i) => i.rowKey)).toEqual(['9991:2', '9991:1']);
    vi.restoreAllMocks();
  });

  it('collapses a multi-line row back to single-line when the invoice now has one line', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '3001', rowKey: '3001:1', lineId: '1', notes: 'line one' }),
      makeInvoice({ invoiceNo: '3001', rowKey: '3001:2', lineId: '2' }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '3001', rowKey: '3001', lineId: '1', amountBilled: 300 }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '3001:2', fakeTokenDoc, 'X');
    expect(doc.invoices[0].rowKey).toBe('3001');
    expect(doc.invoices[0].notes).toBe('line one');
    expect(doc.invoices[0].amountBilled).toBe(300);
    expect(updated.rowKey).toBe('3001:2');
    expect(updated.excluded).toBe(false);
    expect(updated.parseWarnings.some((w) => w.includes('line 2'))).toBe(true);
    vi.restoreAllMocks();
  });

  it('undoes an earlier refetch auto-exclusion once the line is matched', async () => {
    const doc = await makeReconciliation([
      makeInvoice({
        invoiceNo: '9989',
        rowKey: '9989',
        lineId: '1',
        excluded: true,
        parseWarnings: [
          'Invoice 9989 line 1 not found in QBO on 2026-12-10 (invoice now has 2 lines) — auto-excluded; start a new pull to import all lines',
          'unrelated warning',
        ],
      }),
    ]);

    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:1', lineId: '1' }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:2', lineId: '2' }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '9989', fakeTokenDoc, 'X');
    expect(updated.excluded).toBe(false);
    expect(updated.parseWarnings).toContain('unrelated warning');
    expect(updated.parseWarnings.some((w) => w.includes('auto-excluded'))).toBe(false);
    vi.restoreAllMocks();
  });

  it('keeps a row the user excluded excluded after refetch', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '4001', rowKey: '4001', excluded: true }),
    ]);
    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '4001', rowKey: '4001' }),
    ]);

    const updated = await refetchInvoiceFromQBO(doc, '4001', fakeTokenDoc, 'X');
    expect(updated.excluded).toBe(true);
    vi.restoreAllMocks();
  });

  it('copies per-session billing fields and clears them for an hourly line', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '5001', rowKey: '5001:1', lineId: '1' }),
      makeInvoice({ invoiceNo: '5001', rowKey: '5001:2', lineId: '2', billedSessions: 4, billedSessionLength: 60 }),
    ]);
    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '5001', rowKey: '5001:1', lineId: '1', hoursBilled: 2.5, rate: 85, billedSessions: 5, billedSessionLength: 30 }),
      makeInvoice({ invoiceNo: '5001', rowKey: '5001:2', lineId: '2', hoursBilled: 4, rate: 85 }),
    ]);

    await refetchInvoiceFromQBO(doc, '5001:1', fakeTokenDoc, 'X');
    expect(doc.invoices[0].billedSessions).toBe(5);
    expect(doc.invoices[0].billedSessionLength).toBe(30);
    expect(doc.invoices[1].billedSessions).toBeUndefined();
    expect(doc.invoices[1].billedSessionLength).toBeUndefined();
    vi.restoreAllMocks();
  });

  it('gives lines added on refetch the invoice note', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989', lineId: '1', notes: 'invoice note' }),
    ]);
    vi.spyOn(qboService, 'fetchInvoiceByNumber').mockResolvedValue([
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:1', lineId: '1' }),
      makeInvoice({ invoiceNo: '9989', rowKey: '9989:2', lineId: '2' }),
    ]);

    await refetchInvoiceFromQBO(doc, '9989', fakeTokenDoc, 'X');
    expect(doc.invoices.map((i) => i.notes)).toEqual(['invoice note', 'invoice note']);
    vi.restoreAllMocks();
  });

  it('throws when called on a manual invoice', async () => {
    const doc = await makeReconciliation([
      makeInvoice({ invoiceNo: 'MANUAL-1', isManual: true }),
    ]);

    await expect(
      refetchInvoiceFromQBO(doc, 'MANUAL-1', fakeTokenDoc, 'X'),
    ).rejects.toThrow(/manual/i);
  });

  it('throws when invoice is not found in the reconciliation', async () => {
    const doc = await makeReconciliation([]);

    await expect(
      refetchInvoiceFromQBO(doc, 'NOPE', fakeTokenDoc, 'X'),
    ).rejects.toThrow(/not found/i);
  });
});

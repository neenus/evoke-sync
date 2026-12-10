import { useState, useEffect } from 'react';
import axios from 'axios';
import { InvoiceRow } from '../../types';
import { formatCAD, formatDelta } from '../../utils/formatters';
import { getRowKey, rowKeyParam } from '../../utils/invoiceRow';
import { InvoiceGroup, invoiceTotals, invoiceNote } from '../../utils/invoiceGroups';
import { ConfirmModal } from '../shared/ConfirmModal';
import { ReconciliationRow, ACTION_LABEL, ACTION_STYLE } from './ReconciliationRow';

interface Props {
  group: InvoiceGroup<InvoiceRow>;
  reconciliationId: string;
  readOnly: boolean;
  expandedRowKey: string | null;
  onToggleRow: (rowKey: string) => void;
  practitionerOptions: string[];
  onUpdate: (updated: InvoiceRow) => void;
  onRefresh: () => void;
}

/**
 * One invoice in Step 4. Single-line and manual invoices render as a plain row;
 * a multi-line QBO invoice renders a header with invoice totals and one row per line.
 */
export function InvoiceGroupCard({
  group, reconciliationId, readOnly, expandedRowKey, onToggleRow, practitionerOptions, onUpdate, onRefresh,
}: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [refetchError, setRefetchError] = useState('');
  const [open, setOpen] = useState(false);
  const note = invoiceNote(group.lines);
  const [noteDraft, setNoteDraft] = useState(note);
  const [noteError, setNoteError] = useState('');

  useEffect(() => setNoteDraft(note), [note]);

  const rowProps = (inv: InvoiceRow) => ({
    invoice: inv,
    reconciliationId,
    readOnly,
    expanded: expandedRowKey === getRowKey(inv),
    onToggle: () => onToggleRow(getRowKey(inv)),
    practitionerOptions,
    onUpdate,
    onRefresh,
  });

  if (group.totalLines === 1) {
    const [inv] = group.lines;
    return <ReconciliationRow key={getRowKey(inv)} {...rowProps(inv)} />;
  }

  const t = invoiceTotals(group.lines);
  const linesLabel = group.lines.length === group.totalLines
    ? `${group.totalLines} lines`
    : `${group.lines.length} of ${group.totalLines} lines`;
  const deltaStyle = t.delta > 0 ? 'text-orange-600' : t.delta < 0 ? 'text-red-600' : 'text-gray-500';

  // Notes belong to the invoice: the server saves them on every line.
  async function saveNote() {
    if (noteDraft === note) return;
    setNoteError('');
    try {
      await axios.patch(
        `/api/reconciliation/${reconciliationId}/invoice/${rowKeyParam(group.lines[0])}`,
        { notes: noteDraft },
        { withCredentials: true },
      );
      onRefresh();
    } catch (err) {
      const msg = axios.isAxiosError(err) ? err.response?.data?.error : 'Saving notes failed';
      setNoteError(String(msg ?? 'Saving notes failed'));
    }
  }

  async function refetch() {
    setConfirmOpen(false);
    setRefetchError('');
    try {
      await axios.post(
        `/api/reconciliation/${reconciliationId}/invoice/${rowKeyParam(group.lines[0])}/refetch`,
        {},
        { withCredentials: true },
      );
      onRefresh();
    } catch (err) {
      const msg = axios.isAxiosError(err) ? err.response?.data?.error : 'Refetch failed';
      setRefetchError(String(msg ?? 'Refetch failed'));
    }
  }

  return (
    <div className={`border rounded-lg ${t.excluded ? 'border-gray-100 bg-gray-50 opacity-60' : 'border-gray-300 bg-white'}`}>
      {confirmOpen && (
        <ConfirmModal
          title="Refetch from QBO"
          message="Refetch this invoice from QBO? All of its lines are refreshed and any lines added in QBO are imported. Your session groups, notes, and exclusion status will be preserved."
          confirmLabel="Refetch"
          onConfirm={refetch}
          onCancel={() => setConfirmOpen(false)}
        />
      )}

      <div
        className={`flex items-center px-4 py-3 bg-gray-50 cursor-pointer hover:bg-gray-100 ${open ? 'rounded-t-lg border-b border-gray-200' : 'rounded-lg'}`}
        onClick={() => setOpen((o) => !o)}
      >
        <div className="flex-1 grid grid-cols-6 gap-2 text-sm items-center">
          <span className={`font-semibold col-span-2 ${t.excluded ? 'line-through text-gray-400' : 'text-gray-900'}`}>
            {group.clientName}
            <span className="ml-2 text-xs font-normal text-gray-500">#{group.invoiceNo} · {linesLabel}</span>
            {note && <span title="Has notes" className="text-xs text-blue-500 ml-2">📝</span>}
          </span>
          <span className="text-xs text-gray-500">Billed {formatCAD(t.amountBilled)}</span>
          <span className="text-gray-600">{t.hoursBilled}h → {t.actualHours}h</span>
          <span className={`font-semibold ${t.excluded ? 'text-gray-400' : deltaStyle}`}>
            {t.excluded ? '—' : formatDelta(t.delta)}
          </span>
          {t.excluded ? (
            <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-gray-200 text-gray-500 justify-self-start">
              ⊘ Excluded
            </span>
          ) : (
            <span className={`text-xs px-2 py-0.5 rounded-full font-semibold justify-self-start ${ACTION_STYLE[t.action]}`}>
              {ACTION_LABEL[t.action]}
            </span>
          )}
        </div>
        {!readOnly && (
          <button
            onClick={(e) => { e.stopPropagation(); setConfirmOpen(true); }}
            className="text-xs ml-3 shrink-0 px-2 py-1 bg-blue-50 text-blue-700 rounded hover:bg-blue-100"
            title="Refetch all lines of this invoice from QBO"
          >
            🔄 Refetch
          </button>
        )}
        <span className="text-gray-400 ml-2">{open ? '▲' : '▼'}</span>
      </div>

      {refetchError && <p className="px-4 pt-2 text-xs text-red-600">{refetchError}</p>}

      {open && (
      <div className="p-2 pl-6 space-y-2">
        <div className="px-2 pt-1">
          <label className="text-xs text-gray-500">Invoice notes (private — not synced to QBO)</label>
          <textarea
            value={noteDraft}
            disabled={readOnly}
            onChange={(e) => setNoteDraft(e.target.value)}
            onBlur={saveNote}
            rows={2}
            className="w-full mt-1 border border-gray-300 rounded px-2 py-1 text-sm disabled:bg-gray-100"
            placeholder="Optional notes for this invoice"
          />
          {noteError && <p className="text-xs text-red-600">{noteError}</p>}
        </div>
        {group.lines.map((inv, idx) => (
          <ReconciliationRow
            key={getRowKey(inv)}
            {...rowProps(inv)}
            showRefetch={false}
            showNotes={false}
            lineLabel={
              group.lines.length === group.totalLines
                ? `Line ${group.lineNumbers[idx]}`
                : `Line ${group.lineNumbers[idx]} of ${group.totalLines}`
            }
          />
        ))}
      </div>
      )}
    </div>
  );
}

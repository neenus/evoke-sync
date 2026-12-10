import { useState } from 'react';
import axios from 'axios';
import { InvoiceRow } from '../../types';
import { formatCAD, formatDelta } from '../../utils/formatters';
import { getRowKey, rowKeyParam } from '../../utils/invoiceRow';
import { InvoiceGroup, invoiceTotals } from '../../utils/invoiceGroups';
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

      <div className="flex items-center px-4 py-3 bg-gray-50 rounded-t-lg border-b border-gray-200">
        <div className="flex-1 grid grid-cols-6 gap-2 text-sm items-center">
          <span className={`font-semibold col-span-2 ${t.excluded ? 'line-through text-gray-400' : 'text-gray-900'}`}>
            {group.clientName}
            <span className="ml-2 text-xs font-normal text-gray-500">#{group.invoiceNo} · {linesLabel}</span>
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
            onClick={() => setConfirmOpen(true)}
            className="text-xs ml-3 shrink-0 px-2 py-1 bg-blue-50 text-blue-700 rounded hover:bg-blue-100"
            title="Refetch all lines of this invoice from QBO"
          >
            🔄 Refetch
          </button>
        )}
      </div>

      {refetchError && <p className="px-4 pt-2 text-xs text-red-600">{refetchError}</p>}

      <div className="p-2 pl-6 space-y-2">
        {group.lines.map((inv, idx) => (
          <ReconciliationRow
            key={getRowKey(inv)}
            {...rowProps(inv)}
            showRefetch={false}
            lineLabel={
              group.lines.length === group.totalLines
                ? `Line ${group.lineNumbers[idx]}`
                : `Line ${group.lineNumbers[idx]} of ${group.totalLines}`
            }
          />
        ))}
      </div>
    </div>
  );
}

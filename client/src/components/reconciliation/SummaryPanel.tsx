import { InvoiceRow } from '../../types';
import { formatCAD, formatDelta, actionLabel } from '../../utils/formatters';
import { getRowKey } from '../../utils/invoiceRow';
import { groupInvoiceLines, invoiceTotals } from '../../utils/invoiceGroups';

interface Props {
  invoices: InvoiceRow[];
}

export function SummaryPanel({ invoices }: Props) {
  const totalBilled = invoices.reduce((s, i) => s + i.amountBilled, 0);
  const totalActual = invoices.reduce((s, i) => s + i.actualAmount, 0);
  const totalDelta = totalActual - totalBilled;

  // Counts are per invoice: a multi-line QBO invoice counts once, with its combined result.
  const groups = groupInvoiceLines(invoices);
  const invoiceActions = groups.map((g) => invoiceTotals(g.lines)).filter((t) => !t.excluded).map((t) => t.action);
  const counts = {
    awaiting_data: invoiceActions.filter((a) => a === 'awaiting_data').length,
    additional_charge: invoiceActions.filter((a) => a === 'additional_charge').length,
    credit_memo: invoiceActions.filter((a) => a === 'credit_memo').length,
    no_change: invoiceActions.filter((a) => a === 'no_change').length,
  };

  const deltaClass = (delta: number) =>
    delta > 0 ? 'text-orange-600' : delta < 0 ? 'text-red-600' : 'text-gray-500';

  return (
    <div className="space-y-6">
      {/* Aggregate totals */}
      <div className="grid grid-cols-3 gap-4">
        {[
          { label: 'Total Billed', value: formatCAD(totalBilled), color: 'text-gray-900' },
          { label: 'Total Actual', value: formatCAD(totalActual), color: 'text-gray-900' },
          {
            label: 'Net Delta',
            value: formatDelta(Math.round(totalDelta * 100) / 100),
            color: totalDelta > 0 ? 'text-orange-600' : totalDelta < 0 ? 'text-red-600' : 'text-green-600',
          },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-white rounded-xl border border-gray-200 p-4 text-center">
            <p className="text-xs text-gray-500 mb-1">{label}</p>
            <p className={`text-xl font-bold ${color}`}>{value}</p>
          </div>
        ))}
      </div>

      {/* Action counts */}
      <div className="grid grid-cols-4 gap-3">
        {(Object.entries(counts) as [string, number][]).map(([action, count]) => (
          <div key={action} className="bg-white rounded-lg border border-gray-200 p-3 text-center">
            <p className="text-2xl font-bold text-gray-800">{count}</p>
            <p className="text-xs text-gray-500 mt-0.5">{actionLabel(action)}</p>
          </div>
        ))}
      </div>

      {/* Invoice table */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-gray-50 text-left text-xs text-gray-500 uppercase">
              <th className="px-3 py-2">Practitioner</th>
              <th className="px-3 py-2">Client</th>
              <th className="px-3 py-2">Billed</th>
              <th className="px-3 py-2">Actual</th>
              <th className="px-3 py-2">Delta</th>
              <th className="px-3 py-2">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {groups.map((group) => {
              if (group.totalLines === 1) {
                const [inv] = group.lines;
                return (
                  <tr key={getRowKey(inv)} className="hover:bg-gray-50">
                    <td className="px-3 py-2 font-medium">{inv.practitioner}</td>
                    <td className="px-3 py-2">{inv.clientName}</td>
                    <td className="px-3 py-2">{formatCAD(inv.amountBilled)}</td>
                    <td className="px-3 py-2">{formatCAD(inv.actualAmount)}</td>
                    <td className={`px-3 py-2 font-medium ${deltaClass(inv.delta)}`}>{formatDelta(inv.delta)}</td>
                    <td className="px-3 py-2">{actionLabel(inv.action)}</td>
                  </tr>
                );
              }
              const t = invoiceTotals(group.lines);
              const practitioners = [...new Set(group.lines.map((l) => l.practitioner))];
              return [
                <tr key={group.key} className="bg-gray-50 font-semibold">
                  <td className="px-3 py-2">{practitioners.length === 1 ? practitioners[0] : '(multiple)'}</td>
                  <td className="px-3 py-2">
                    {group.clientName}
                    <span className="ml-2 text-xs font-normal text-gray-500">#{group.invoiceNo} · {group.totalLines} lines</span>
                  </td>
                  <td className="px-3 py-2">{formatCAD(t.amountBilled)}</td>
                  <td className="px-3 py-2">{formatCAD(t.actualAmount)}</td>
                  <td className={`px-3 py-2 ${deltaClass(t.delta)}`}>{formatDelta(t.delta)}</td>
                  <td className="px-3 py-2">{t.excluded ? 'Excluded' : actionLabel(t.action)}</td>
                </tr>,
                ...group.lines.map((inv, idx) => (
                  <tr key={getRowKey(inv)} className="hover:bg-gray-50 text-gray-600">
                    <td className="px-3 py-1.5 pl-6 text-xs">{practitioners.length === 1 ? '' : inv.practitioner}</td>
                    <td className="px-3 py-1.5 pl-6 text-xs">Line {group.lineNumbers[idx]} · {inv.serviceType}</td>
                    <td className="px-3 py-1.5 text-xs">{formatCAD(inv.amountBilled)}</td>
                    <td className="px-3 py-1.5 text-xs">{formatCAD(inv.actualAmount)}</td>
                    <td className={`px-3 py-1.5 text-xs ${deltaClass(inv.delta)}`}>{formatDelta(inv.delta)}</td>
                    <td className="px-3 py-1.5 text-xs">{inv.excluded ? 'Excluded' : actionLabel(inv.action)}</td>
                  </tr>
                )),
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

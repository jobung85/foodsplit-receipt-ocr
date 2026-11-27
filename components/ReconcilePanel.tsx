'use client';

import { useMemo, useState } from 'react';
import {
  ReconcileWarning,
  TOLERANCE_ABS,
  TOLERANCE_PCT,
  combineReceipts,
  parseReceiptData,
  reconcile,
} from '@/lib/reconcile';
import { PickOrder, selectPicked } from '@/lib/scanPick';

export interface StoredReceipt {
  id: string;
  session_id: string;
  uploaded_by: string | null;
  data: string;
  dismissed: number;
  /** JSON array of items picked from this scan; null for receipts scanned before pick tracking. */
  picked?: string | null;
  created_at: string;
}

function rawItemCount(data: string): number {
  try {
    const obj = JSON.parse(data);
    return Array.isArray(obj?.items) ? obj.items.length : 0;
  } catch {
    return 0;
  }
}

interface OrderLike {
  id?: string;
  item_name: string;
  price: number; // line total
  quantity?: number | null;
  unit_price?: number | null;
}

function toPickOrder(o: OrderLike): PickOrder {
  const qty = Math.max(1, Number(o.quantity) || 1);
  const lineTotal = Number(o.price) || 0;
  const unit = o.unit_price != null ? Number(o.unit_price) : lineTotal / qty;
  return { id: o.id, itemName: o.item_name, quantity: qty, unitPrice: unit, lineTotal };
}

/** Receipt figures limited to the lines picked from the scan, following the current orders. */
function selectedOf(r: StoredReceipt, orders: PickOrder[]) {
  const parsed = parseReceiptData(r.data);
  if (!parsed) return null;
  return selectPicked(parsed, rawItemCount(r.data), r.picked, orders);
}

const toleranceText = `Differences up to ${TOLERANCE_ABS.toFixed(2)} or ${(TOLERANCE_PCT * 100).toFixed(1)}% (whichever is larger) are treated as rounding.`;

export function ReconcileWarnings({
  warnings,
  formatCurrency,
  emptyText = 'Matches the receipt.',
}: {
  warnings: ReconcileWarning[];
  formatCurrency: (n: number) => string;
  emptyText?: string;
}) {
  const fmt = (w: ReconcileWarning, v: number | null) =>
    v === null ? '—' : w.isCount ? String(v) : formatCurrency(v);
  const fmtDiff = (w: ReconcileWarning) => {
    if (w.diff === null) return '—';
    const sign = w.diff > 0 ? '+' : w.diff < 0 ? '−' : '';
    return `${sign}${w.isCount ? Math.abs(w.diff) : formatCurrency(Math.abs(w.diff))}`;
  };

  if (!warnings.length) {
    return (
      <div className="bg-green-50 border border-green-100 rounded-xl px-3 py-2 text-xs text-green-700">
        ✓ {emptyText}
      </div>
    );
  }

  return (
    <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 space-y-2">
      <p className="font-semibold">
        ⚠️ {warnings.length} difference{warnings.length === 1 ? '' : 's'} vs receipt
        <span className="font-normal text-amber-700"> — informational only, nothing is blocked.</span>
      </p>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="text-amber-700 text-left">
              <th className="py-1 pr-2 font-medium">Item / field</th>
              <th className="py-1 pr-2 font-medium text-right">Receipt</th>
              <th className="py-1 pr-2 font-medium text-right">App</th>
              <th className="py-1 font-medium text-right">Diff</th>
            </tr>
          </thead>
          <tbody>
            {warnings.map((w) => (
              <tr key={w.key} className="border-t border-amber-100 align-top">
                <td className="py-1 pr-2">
                  <span className="font-medium">{w.label}</span>
                  <span className="block text-amber-700">{w.message}</span>
                </td>
                <td className="py-1 pr-2 text-right whitespace-nowrap">{fmt(w, w.receiptValue)}</td>
                <td className="py-1 pr-2 text-right whitespace-nowrap">{fmt(w, w.appValue)}</td>
                <td className="py-1 text-right whitespace-nowrap font-semibold">{fmtDiff(w)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-amber-700">{toleranceText}</p>
    </div>
  );
}

export default function SessionReconcile({
  sessionId,
  requesterId,
  isHost,
  receipts,
  orders,
  taxRate,
  serviceRate,
  formatCurrency,
  onChanged,
}: {
  sessionId: string;
  requesterId: string | null;
  isHost: boolean;
  receipts: StoredReceipt[];
  orders: OrderLike[];
  taxRate: number;
  serviceRate: number;
  formatCurrency: (n: number) => string;
  onChanged: () => Promise<void> | void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  const active = receipts.filter((r) => !r.dismissed);
  const current = useMemo(() => orders.map(toPickOrder), [orders]);
  const selections = active.map((r) => selectedOf(r, current));
  const anyPartial = selections.some((s) => s?.partial && s.selectedLines > 0);
  const nothingSelected = active.length > 0 && selections.every((s) => !s?.data);
  const warnings = useMemo(() => {
    const parsed = active
      .map((r) => selectedOf(r, current)?.data)
      .filter(Boolean) as NonNullable<ReturnType<typeof parseReceiptData>>[];
    const combined = combineReceipts(parsed);
    if (!combined) return [];
    return reconcile(combined, current, taxRate, serviceRate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(active.map((r) => [r.id, r.picked ?? null])), current, taxRate, serviceRate]);

  if (!receipts.length) return null;

  const canEdit = (r: StoredReceipt) =>
    !!requesterId && (isHost || r.uploaded_by === requesterId);

  async function act(r: StoredReceipt, method: 'PATCH' | 'DELETE', dismissed?: boolean) {
    setBusy(r.id);
    setError('');
    try {
      const res = await fetch(`/api/sessions/${sessionId}/receipts/${r.id}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requesterId, dismissed }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Could not update receipt');
        return;
      }
      await onChanged();
    } catch {
      setError('Network error. Try again.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="bg-white rounded-3xl shadow-lg p-6 border border-amber-100 space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-gray-800">🧾 Receipt check</h2>
        <p className="text-xs text-gray-500">
          Compares the items you picked from a scan with the orders in this session. Scanned items nobody picked are left out.
        </p>
      </div>

      {active.length > 0 && nothingSelected ? (
        <p className="text-xs text-gray-500">No scanned items picked yet — pick items in the scan card to check them here.</p>
      ) : active.length > 0 ? (
        <>
          <ReconcileWarnings
            warnings={warnings}
            formatCurrency={formatCurrency}
            emptyText="Orders match the selected receipt items."
          />
          {anyPartial && (
            <p className="text-xs text-gray-500">
              Only some receipt lines were picked, so the receipt&apos;s tax, service and grand total aren&apos;t compared.
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-gray-500">All receipt checks are dismissed.</p>
      )}

      <ul className="space-y-1">
        {receipts.map((r, idx) => {
          const data = parseReceiptData(r.data);
          const sel = selectedOf(r, current);
          const picked = sel && !sel.legacy ? sel.data?.items ?? [] : null;
          return (
            <li key={r.id} className="text-xs text-gray-600">
              <div className="flex items-center justify-between gap-2">
              <span className={r.dismissed ? 'line-through text-gray-400' : ''}>
                Receipt {idx + 1} ·{' '}
                {sel && !sel.legacy
                  ? `${sel.selectedLines} of ${sel.totalLines} lines selected`
                  : `${data?.items.length ?? 0} lines`}
                {data?.total != null ? ` · total ${formatCurrency(data.total)}` : ''}
              </span>
              {canEdit(r) && (
                <span className="flex gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busy === r.id}
                    onClick={() => act(r, 'PATCH', !r.dismissed)}
                    className="text-amber-700 hover:underline disabled:opacity-50"
                  >
                    {r.dismissed ? 'Restore' : 'Dismiss'}
                  </button>
                  <button
                    type="button"
                    disabled={busy === r.id}
                    onClick={() => act(r, 'DELETE')}
                    className="text-red-500 hover:underline disabled:opacity-50"
                  >
                    Remove
                  </button>
                </span>
              )}
              </div>
              {picked && picked.length > 0 && !r.dismissed && (
                <ul className="mt-1 ml-3 space-y-0.5 text-gray-500">
                  {picked.map((it, i) => (
                    <li key={i}>
                      {it.quantity}× {it.name} · {formatCurrency(it.lineTotal)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="text-red-500 text-xs">{error}</p>}
    </div>
  );
}

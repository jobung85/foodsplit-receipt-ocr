'use client';

import { useMemo, useRef, useState } from 'react';
import { ReceiptData, parseReceiptData } from '@/lib/reconcile';
import { parsePriceInput } from '@/lib/priceInput';
import { Allocation, addUnit, rebalance, removeUnit, splitEvenly, toBulkItems, pickerLabels } from '@/lib/scanPick';
import {
  ImagePrepError,
  httpErrorMessage,
  networkErrorMessage,
  prepareImageForUpload,
  readJsonSafe,
} from '@/lib/clientImage';

interface Participant {
  id: string;
  name: string;
}

interface ScannedLine {
  /** Index in the scan result's items array (sent back as receiptLine). */
  line: number;
  name: string;
  quantity: number;
  unitPrice: number;
  /** OCR was unsure about this row (low confidence or qty × price ≠ line total). */
  lowConfidence: boolean;
  reason?: string;
}

interface Draft {
  line: number;
  name: string;
  quantity: number;
  /** Text so the price box can be cleared/typed freely on mobile. */
  price: string;
  alloc: Allocation;
}

interface Uncertain {
  subtotal: boolean;
  tax: boolean;
  service: boolean;
  total: boolean;
}

interface Props {
  sessionId: string;
  requesterId: string;
  participants: Participant[];
  formatCurrency: (n: number) => string;
  taxRate: number;
  serviceRate: number;
  onSaved: () => Promise<void> | void;
}

export default function ReceiptScan({
  sessionId,
  requesterId,
  participants,
  formatCurrency,
  taxRate,
  serviceRate,
  onSaved,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [lines, setLines] = useState<ScannedLine[] | null>(null);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [uncertain, setUncertain] = useState<Uncertain | null>(null);
  // Receipt row stored by /scan; discarded if nothing gets picked from it.
  const [pendingReceiptId, setPendingReceiptId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  /** Units already added from this scan, per scanned line. */
  const [added, setAdded] = useState<Record<number, number>>({});

  const addedCount = Object.keys(added).length;
  const nameOf = (id: string) => participants.find((p) => p.id === id)?.name ?? 'Someone';

  const filtered = useMemo(() => {
    if (!lines) return [];
    const q = search.trim().toLowerCase();
    return q ? lines.filter((l) => l.name.toLowerCase().includes(q)) : lines;
  }, [lines, search]);
  const labels = pickerLabels(lines?.length ?? 0, filtered.length, search, addedCount);

  function discardPendingReceipt() {
    if (!pendingReceiptId) return;
    const id = pendingReceiptId;
    setPendingReceiptId(null);
    fetch(`/api/sessions/${sessionId}/receipts/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requesterId }),
    }).catch(() => {});
  }

  /** Close the picker. The receipt is only kept (for Receipt check) if something was picked. */
  function finish() {
    if (!addedCount) discardPendingReceipt();
    resetReview();
  }

  function resetReview() {
    setLines(null);
    setReceipt(null);
    setUncertain(null);
    setPendingReceiptId(null);
    setDraft(null);
    setSearch('');
    setAdded({});
    setNotice('');
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(null);
    if (fileRef.current) fileRef.current.value = '';
  }

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setError('');
    if (!file) return;

    if (!addedCount) discardPendingReceipt();
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPreviewUrl(URL.createObjectURL(file));
    setLines(null);
    setReceipt(null);
    setUncertain(null);
    setPendingReceiptId(null);
    setDraft(null);
    setSearch('');
    setAdded({});
    setNotice('');
    setScanning(true);

    try {
      let upload: File;
      try {
        upload = await prepareImageForUpload(file);
      } catch (err) {
        setError(err instanceof ImagePrepError ? err.message : 'Could not read this image.');
        return;
      }

      const form = new FormData();
      form.append('image', upload);
      form.append('requesterId', requesterId);

      let res: Response;
      try {
        res = await fetch(`/api/sessions/${sessionId}/scan`, {
          method: 'POST',
          body: form,
        });
      } catch {
        setError(networkErrorMessage('Upload'));
        return;
      }
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setError(httpErrorMessage(res.status, data.error, 'Scan'));
        return;
      }

      const mapped: ScannedLine[] = (Array.isArray(data.items) ? data.items : [])
        .map((it: any, idx: number) => ({
          line: idx,
          name: String(it?.name || '').trim(),
          quantity: Math.max(1, Math.floor(Number(it?.quantity) || 1)),
          unitPrice: Number(it?.unitPrice) || 0,
          lowConfidence: !!it?.lowConfidence,
          reason: typeof it?.reason === 'string' ? it.reason : undefined,
        }))
        .filter((l: ScannedLine) => l.name);
      setLines(mapped);
      setReceipt(parseReceiptData(data));
      setUncertain({
        subtotal: !!data.uncertain?.subtotal,
        tax: !!data.uncertain?.tax,
        service: !!data.uncertain?.service,
        total: !!data.uncertain?.total,
      });
      setPendingReceiptId(data.receiptId ?? null);
    } catch {
      setError('Something went wrong while reading the scan result. Try again.');
    } finally {
      setScanning(false);
    }
  }

  function pick(lineValue: string) {
    setError('');
    setNotice('');
    if (!lineValue || !lines) {
      setDraft(null);
      return;
    }
    const l = lines.find((x) => String(x.line) === lineValue);
    if (!l) return;
    // Prefill with what's left on the receipt for this line (at least 1).
    const left = Math.max(1, l.quantity - (added[l.line] ?? 0));
    setDraft({
      line: l.line,
      name: l.name,
      quantity: left,
      price: String(l.unitPrice),
      alloc: { [requesterId]: left },
    });
  }

  function setQty(q: number) {
    setDraft((d) => {
      if (!d) return d;
      const quantity = Math.min(999, Math.max(1, Math.floor(q) || 1));
      return { ...d, quantity, alloc: rebalance(d.alloc, quantity, requesterId) };
    });
  }

  const pickedLine = draft && lines ? lines.find((l) => l.line === draft.line) : null;
  const draftPriceParsed = draft ? parsePriceInput(draft.price) : null;
  const draftPrice = draftPriceParsed ?? NaN;
  const draftPriceOk = draftPriceParsed !== null;
  const assigned = draft ? Object.entries(draft.alloc).filter(([, n]) => n > 0) : [];

  async function addPick() {
    if (!draft) return;
    setError('');
    setNotice('');
    const name = draft.name.trim();
    if (!name) {
      setError('Give the item a name.');
      return;
    }
    if (!draftPriceOk) {
      setError('Enter a valid unit price.');
      return;
    }
    const items = toBulkItems(name, draftPrice, draft.alloc);
    if (!items.length) {
      setError('Assign the item to at least one person.');
      return;
    }

    setSaving(true);
    try {
      let res: Response;
      try {
        res = await fetch(`/api/sessions/${sessionId}/orders/bulk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requesterId,
            items,
            ...(pendingReceiptId ? { receiptId: pendingReceiptId, receiptLine: draft.line } : {}),
          }),
        });
      } catch {
        setError(networkErrorMessage('Saving'));
        return;
      }
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setError(httpErrorMessage(res.status, data.error, 'Saving'));
        return;
      }
      setAdded((a) => ({ ...a, [draft.line]: (a[draft.line] ?? 0) + draft.quantity }));
      setNotice(
        `Added ${draft.quantity}× ${name} → ${items.map((i) => `${nameOf(i.participantId)} ${i.quantity}`).join(', ')}`
      );
      setDraft(null);
      await onSaved();
    } catch {
      setError('Something went wrong while saving. Try again.');
    } finally {
      setSaving(false);
    }
  }

  function figure(label: string, value: number | null, unsure: boolean | undefined) {
    const warn = unsure && value != null;
    return (
      <>
        <span className={warn ? 'text-amber-700 font-medium' : ''}>{label}</span>
        <span
          className={`text-right ${warn ? 'text-amber-700 font-semibold' : ''}`}
          title={warn ? 'OCR was not sure about this value — check it against the receipt' : undefined}
        >
          {value != null ? formatCurrency(value) : '—'}
          {warn ? ' ⚠' : ''}
        </span>
      </>
    );
  }

  const stepBtn =
    'w-9 h-9 rounded-lg border border-gray-200 bg-white text-lg font-semibold text-gray-700 disabled:opacity-40';

  return (
    <div className="bg-white rounded-3xl shadow-lg p-6 border border-orange-100">
      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
        <h2 className="text-lg font-semibold text-gray-800">📷 Scan receipt / menu</h2>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          capture="environment"
          className="hidden"
          onChange={onFileChange}
        />
        <button
          type="button"
          disabled={scanning || saving}
          onClick={() => fileRef.current?.click()}
          className="bg-orange-50 hover:bg-orange-100 text-orange-700 font-semibold px-4 py-2 rounded-xl text-sm border border-orange-200 transition disabled:opacity-50"
        >
          {scanning ? 'Scanning…' : lines ? 'Scan another' : 'Upload or take photo'}
        </button>
      </div>
      <p className="text-xs text-gray-500 mb-3">
        Photos (JPEG, PNG, WebP; HEIC where the browser supports it) are shrunk on your device and read by the app&apos;s own OCR service. Pick an item from the list, set how many and the price, choose who it&apos;s for, then add it. Only items you pick are added and shown in the receipt check — values marked ⚠ were hard to read.
      </p>

      {previewUrl && (
        <div className="mb-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={previewUrl} alt="Receipt preview" className="max-h-40 rounded-xl border border-gray-100 object-contain bg-gray-50 w-full" />
        </div>
      )}

      {scanning && (
        <div className="flex items-center gap-3 text-sm text-gray-500 py-4">
          <div className="w-5 h-5 border-2 border-orange-400 border-t-transparent rounded-full animate-spin" />
          Reading items from the image…
        </div>
      )}

      {lines && (
        <div className="space-y-3">
          {receipt && (
            <div className="bg-gray-50 border border-gray-100 rounded-xl px-3 py-2 text-xs text-gray-600 grid grid-cols-2 gap-x-3 gap-y-0.5">
              {figure('Receipt subtotal', receipt.subtotal, uncertain?.subtotal)}
              {figure('Receipt tax', receipt.taxAmount, uncertain?.tax)}
              {figure('Receipt service', receipt.serviceAmount, uncertain?.service)}
              {figure('Receipt total', receipt.total, uncertain?.total)}
              <span className="col-span-2 text-gray-400 pt-1">
                Tax/service are not auto-applied — the session uses {taxRate}% tax and {serviceRate}% service (Host Settings).
              </span>
              {receipt.notes && <span className="col-span-2">{receipt.notes}</span>}
            </div>
          )}

          <div className="space-y-2">
            <label className="block text-sm font-medium text-gray-700" htmlFor="scan-pick">
              {labels.heading}
            </label>
            {lines.length > 6 && (
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search items…"
                className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm"
                aria-describedby="scan-pick-count"
              />
            )}
            {search.trim() && (
              <p id="scan-pick-count" aria-live="polite" className={`text-xs ${filtered.length ? 'text-gray-500' : 'text-amber-700'}`}>
                {labels.noMatch ?? `${filtered.length} of ${lines.length} items match`}
              </p>
            )}
            <select
              id="scan-pick"
              value={draft ? String(draft.line) : ''}
              onChange={(e) => pick(e.target.value)}
              disabled={saving}
              className="w-full text-sm rounded-lg border border-gray-200 px-3 py-2.5 bg-white"
            >
              <option value="">
                {labels.placeholder}
              </option>
              {filtered.map((l) => (
                <option key={l.line} value={String(l.line)}>
                  {added[l.line] ? '✓ ' : ''}
                  {l.lowConfidence ? '⚠ ' : ''}
                  {l.name} — {formatCurrency(l.unitPrice)}
                  {l.quantity > 1 ? ` ×${l.quantity}` : ''}
                  {added[l.line] ? ` (${added[l.line]} added)` : ''}
                </option>
              ))}
            </select>
          </div>

          {draft && (
            <div
              className={`rounded-xl border p-3 space-y-3 ${
                pickedLine?.lowConfidence ? 'border-amber-300 bg-amber-50' : 'border-gray-200 bg-gray-50'
              }`}
            >
              {pickedLine?.lowConfidence && (
                <p className="text-xs text-amber-700">
                  ⚠ OCR was unsure about this line{pickedLine.reason ? ` — ${pickedLine.reason}` : ''}. Check the name and price.
                </p>
              )}
              <div>
                <label className="block text-xs text-gray-500 mb-1">Item name</label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Amount</label>
                  <div className="flex items-center gap-1">
                    <button type="button" className={stepBtn} disabled={draft.quantity <= 1} onClick={() => setQty(draft.quantity - 1)}>
                      −
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min="1"
                      max="999"
                      value={draft.quantity}
                      onChange={(e) => setQty(parseInt(e.target.value, 10))}
                      className="w-14 px-2 py-2 rounded-lg border border-gray-200 text-sm text-center"
                    />
                    <button type="button" className={stepBtn} disabled={draft.quantity >= 999} onClick={() => setQty(draft.quantity + 1)}>
                      +
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-gray-500 mb-1">Price each</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="e.g. 12000"
                    value={draft.price}
                    onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                    className={`w-full px-3 py-2 rounded-lg border text-sm ${draftPriceOk ? 'border-gray-200' : 'border-red-300'}`}
                  />
                </div>
              </div>

              {draft.quantity === 1 ? (
                <div>
                  <label className="block text-xs text-gray-500 mb-1">For</label>
                  <select
                    value={assigned[0]?.[0] ?? requesterId}
                    onChange={(e) => setDraft({ ...draft, alloc: { [e.target.value]: 1 } })}
                    className="w-full text-sm rounded-lg border border-gray-200 px-3 py-2 bg-white"
                  >
                    {participants.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.id === requesterId ? ' (me)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-gray-500">Who gets them? (units each)</span>
                    {participants.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({ ...draft, alloc: splitEvenly(participants.map((p) => p.id), draft.quantity) })
                        }
                        className="text-xs text-orange-600 font-medium hover:underline"
                      >
                        Split evenly
                      </button>
                    )}
                  </div>
                  {participants.map((p) => {
                    const n = draft.alloc[p.id] ?? 0;
                    const isMe = p.id === requesterId;
                    return (
                      <div key={p.id} className="flex items-center justify-between gap-2 bg-white rounded-lg border border-gray-100 px-2 py-1">
                        <span className={`text-sm ${n > 0 ? 'text-gray-800 font-medium' : 'text-gray-400'}`}>
                          {p.name}
                          {isMe ? ' (me)' : ''}
                        </span>
                        {isMe ? (
                          <span className="text-sm text-gray-600 pr-2" title="You get whatever isn't given to others">
                            {n} <span className="text-xs text-gray-400">(rest)</span>
                          </span>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              className={stepBtn}
                              disabled={n <= 0}
                              onClick={() => setDraft({ ...draft, alloc: removeUnit(draft.alloc, p.id, requesterId) })}
                            >
                              −
                            </button>
                            <span className="w-6 text-center text-sm">{n}</span>
                            <button
                              type="button"
                              className={stepBtn}
                              disabled={(draft.alloc[requesterId] ?? 0) <= 0}
                              onClick={() => setDraft({ ...draft, alloc: addUnit(draft.alloc, p.id, requesterId) })}
                            >
                              +
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <p className="text-xs text-gray-500">
                Line total:{' '}
                <span className="font-semibold text-orange-600">
                  {formatCurrency(draftPriceOk ? draftPrice * draft.quantity : 0)}
                </span>
                {assigned.length > 1 ? ` · ${assigned.length} people` : ''}
              </p>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  className="flex-1 border border-gray-200 text-gray-600 font-semibold py-2.5 rounded-xl hover:bg-white transition"
                >
                  Clear
                </button>
                <button
                  type="button"
                  disabled={saving || !draftPriceOk}
                  onClick={addPick}
                  className="flex-[2] bg-orange-500 hover:bg-orange-600 disabled:bg-orange-300 text-white font-semibold py-2.5 rounded-xl transition"
                >
                  {saving ? 'Adding…' : 'Add order'}
                </button>
              </div>
            </div>
          )}

          {notice && <p className="text-xs text-green-700 bg-green-50 border border-green-100 rounded-xl px-3 py-2">✓ {notice}</p>}

          <button
            type="button"
            disabled={saving}
            onClick={finish}
            className="w-full border border-gray-200 text-gray-600 font-semibold py-3 rounded-xl hover:bg-gray-50 transition disabled:opacity-50"
          >
            {addedCount ? 'Done' : 'Cancel'}
          </button>
        </div>
      )}

      {error && <p className="text-red-500 text-sm mt-3">{error}</p>}
    </div>
  );
}

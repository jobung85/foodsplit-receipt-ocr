// Pure helpers for the scanned-item picker (ReceiptScan) and the
// "only selected items" receipt check. Shared by client, server and tests.
import { ReceiptData, ReceiptLine, normalizeName } from './reconcile';

/** One pick recorded on a scanned receipt (session_receipts.picked JSON array). */
export interface ReceiptPick {
  /** Index of the scanned line in the receipt's raw items array. */
  line: number;
  /** Item name as added (user may have corrected the OCR text). */
  name: string;
  /** Total units added by this pick (all assignees together). */
  quantity: number;
  /** Unit price as added (user may have fixed the OCR price). */
  unitPrice: number;
  /**
   * Orders created by this pick. When present, Receipt check follows those orders: the picked
   * quantity/price/name are their CURRENT values, and the pick disappears once all are deleted.
   * Missing on picks saved before order linking (matched by name instead, see resolvePicks).
   */
  orderIds?: string[];
}

/** A session order as Receipt check sees it. */
export interface PickOrder {
  id?: string;
  itemName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

/** Units per participant id. Always sums to the picked quantity. */
export type Allocation = Record<string, number>;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Keep the allocation summing to `qty`. The `me` participant holds the
 * remainder; if the others already exceed `qty`, everything goes back to `me`.
 */
export function rebalance(alloc: Allocation, qty: number, me: string): Allocation {
  const q = Math.max(1, Math.floor(qty));
  const others = Object.entries(alloc).filter(([id, n]) => id !== me && n > 0);
  const othersSum = others.reduce((s, [, n]) => s + n, 0);
  if (othersSum > q) return { [me]: q };
  const next: Allocation = {};
  for (const [id, n] of others) next[id] = n;
  next[me] = q - othersSum;
  return next;
}

/** Give one more unit to `pid`, taken from `me`'s remainder. No-op if `me` has none left. */
export function addUnit(alloc: Allocation, pid: string, me: string): Allocation {
  if (pid === me) return alloc;
  const mine = alloc[me] ?? 0;
  if (mine <= 0) return alloc;
  return { ...alloc, [pid]: (alloc[pid] ?? 0) + 1, [me]: mine - 1 };
}

/** Take one unit from `pid` and hand it back to `me`. */
export function removeUnit(alloc: Allocation, pid: string, me: string): Allocation {
  if (pid === me) return alloc;
  const cur = alloc[pid] ?? 0;
  if (cur <= 0) return alloc;
  return { ...alloc, [pid]: cur - 1, [me]: (alloc[me] ?? 0) + 1 };
}

/** Split `qty` as evenly as possible across `ids` (earlier ids get the extra units). */
export function splitEvenly(ids: string[], qty: number): Allocation {
  const q = Math.max(1, Math.floor(qty));
  const list = ids.length ? ids : [];
  const out: Allocation = {};
  if (!list.length) return out;
  const base = Math.floor(q / list.length);
  let extra = q - base * list.length;
  for (const id of list) {
    out[id] = base + (extra > 0 ? 1 : 0);
    if (extra > 0) extra--;
  }
  return out;
}

/** Bulk-order rows for one pick: one order per participant with at least one unit. */
export function toBulkItems(name: string, unitPrice: number, alloc: Allocation) {
  return Object.entries(alloc)
    .filter(([, n]) => n > 0)
    .map(([participantId, n]) => ({
      participantId,
      itemName: name.trim(),
      price: unitPrice,
      quantity: Math.floor(n),
    }));
}

/** Parse the session_receipts.picked column. null/undefined = legacy receipt (no pick tracking). */
export function parsePicks(raw: unknown): ReceiptPick[] | null {
  if (raw === null || raw === undefined || raw === '') return null;
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .map((p: any) => ({
      line: Math.floor(Number(p?.line)),
      name: String(p?.name ?? '').trim(),
      quantity: Math.max(1, Math.floor(Number(p?.quantity) || 1)),
      unitPrice: Number(p?.unitPrice) || 0,
      ...(Array.isArray(p?.orderIds)
        ? { orderIds: p.orderIds.filter((x: unknown) => typeof x === 'string' && x) as string[] }
        : {}),
    }))
    .filter((p) => p.name && Number.isFinite(p.line) && p.line >= 0);
}

function fromOrders(line: number, linked: PickOrder[]): ReceiptPick {
  const quantity = linked.reduce((n, o) => n + o.quantity, 0);
  const total = linked.reduce((n, o) => n + o.lineTotal, 0);
  return {
    line,
    name: linked[0].itemName,
    quantity,
    unitPrice: quantity > 0 ? round2(total / quantity) : 0,
  };
}

/**
 * Make picks follow the session's current orders.
 * - Linked picks (orderIds): quantity = sum of the linked orders' current quantities, unit price
 *   = their current average, name = current order name. All linked orders deleted → pick dropped.
 * - Older picks without orderIds: matched to orders with the same name (not already claimed by a
 *   linked pick); all such picks of one name become one pick with those orders' current totals.
 *   If no order has that name any more (renamed or deleted), the stored pick is kept as it was.
 * Without `orders`, picks are returned unchanged.
 */
export function resolvePicks(picks: ReceiptPick[], orders?: PickOrder[] | null): ReceiptPick[] {
  if (!orders) return picks;
  const byId = new Map(orders.filter((o) => o.id).map((o) => [o.id as string, o]));
  const claimed = new Set<string>();
  for (const p of picks) for (const id of p.orderIds ?? []) claimed.add(id);

  const out: ReceiptPick[] = [];
  const legacyDone = new Set<string>();
  for (const p of picks) {
    if (p.orderIds && p.orderIds.length) {
      const linked = p.orderIds.map((id) => byId.get(id)).filter((o): o is PickOrder => !!o);
      if (linked.length) out.push(fromOrders(p.line, linked));
      continue;
    }
    const key = normalizeName(p.name);
    if (legacyDone.has(key)) continue;
    const matches = orders.filter((o) => !(o.id && claimed.has(o.id)) && normalizeName(o.itemName) === key);
    if (!matches.length) {
      out.push(p);
      continue;
    }
    legacyDone.add(key);
    out.push(fromOrders(p.line, matches));
  }
  return out;
}

export interface SelectedReceipt {
  /** Receipt figures restricted to the selected lines (null = nothing selected). */
  data: ReceiptData | null;
  /** Distinct scanned lines picked. */
  selectedLines: number;
  /** Lines the OCR found on the receipt. */
  totalLines: number;
  /** True when only some lines were picked, so receipt-wide tax/service/total are not compared. */
  partial: boolean;
  /** Legacy receipt from before pick tracking — everything counts as selected. */
  legacy: boolean;
}

/**
 * Receipt check only looks at what was picked from the scan.
 * Picked lines use the quantity and price the user confirmed (their fix of the OCR), and follow
 * later edits/deletes of the orders the pick created when `orders` is given (resolvePicks).
 * When every line was picked, the receipt's own subtotal/tax/service/total are kept;
 * otherwise subtotal = sum of picked lines and tax/service/total checks are skipped.
 */
export function selectPicked(
  receipt: ReceiptData,
  rawItemCount: number,
  picksRaw: unknown,
  orders?: PickOrder[] | null
): SelectedReceipt {
  const stored = parsePicks(picksRaw);
  const picks = stored === null ? null : resolvePicks(stored, orders);
  const totalLines = Math.max(rawItemCount, receipt.items.length);
  if (picks === null) {
    return { data: receipt, selectedLines: receipt.items.length, totalLines, partial: false, legacy: true };
  }
  const lines = new Set(picks.map((p) => p.line));
  if (!picks.length) {
    return { data: null, selectedLines: 0, totalLines, partial: totalLines > 0, legacy: false };
  }
  const items: ReceiptLine[] = picks.map((p) => ({
    name: p.name,
    quantity: p.quantity,
    unitPrice: p.unitPrice,
    lineTotal: round2(p.unitPrice * p.quantity),
  }));
  const partial = lines.size < totalLines;
  const sum = round2(items.reduce((s, i) => s + i.lineTotal, 0));
  return {
    data: partial
      ? { items, subtotal: sum, taxAmount: null, serviceAmount: null, total: null }
      : { ...receipt, items },
    selectedLines: lines.size,
    totalLines,
    partial,
    legacy: false,
  };
}

/** Picker header/placeholder text for the scan item list, reflecting the search filter. */
export function pickerLabels(total: number, matched: number, query: string, addedCount = 0) {
  const q = query.trim();
  const added = addedCount ? `, ${addedCount} added` : '';
  if (!q) return { heading: `Pick an item (${total} found${added})`, placeholder: '— Choose an item —', noMatch: null as string | null };
  return {
    heading: `Pick an item (${matched} of ${total} match${added})`,
    placeholder: matched
      ? `— Choose from ${matched} match${matched === 1 ? '' : 'es'} —`
      : `No items match "${q}"`,
    noMatch: matched ? null : `No items match "${q}"`,
  };
}

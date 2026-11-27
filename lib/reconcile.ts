// Non-blocking receipt reconciliation. Pure functions shared by client and server.
// Warnings are informational only: nothing here should ever prevent an action.

export interface ReceiptLine {
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export interface ReceiptData {
  items: ReceiptLine[];
  subtotal: number | null;
  taxAmount: number | null;
  serviceAmount: number | null;
  total: number | null;
  currencyHint?: string | null;
  notes?: string | null;
}

export interface ReconcileOrder {
  itemName: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

export type WarningKind =
  | 'item_price'
  | 'item_qty'
  | 'item_total'
  | 'missing_order'
  | 'extra_order'
  | 'subtotal'
  | 'tax'
  | 'service'
  | 'total';

export interface ReconcileWarning {
  key: string;
  kind: WarningKind;
  label: string;
  receiptValue: number | null;
  appValue: number | null;
  diff: number | null; // appValue - receiptValue
  message: string;
  isCount?: boolean; // quantities, not money
}

/**
 * Rounding tolerance: a money difference is ignored when
 * |app - receipt| <= max(0.50, 0.5% of the receipt value).
 * Quantities must match exactly.
 */
export const TOLERANCE_ABS = 0.5;
export const TOLERANCE_PCT = 0.005;

export function tolerance(receiptValue: number): number {
  return Math.max(TOLERANCE_ABS, Math.abs(receiptValue) * TOLERANCE_PCT);
}

export function moneyMatches(appValue: number, receiptValue: number): boolean {
  return Math.abs(appValue - receiptValue) <= tolerance(receiptValue);
}

export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function parseReceiptData(raw: unknown): ReceiptData | null {
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const items: ReceiptLine[] = Array.isArray(obj.items)
    ? obj.items
        .map((it: any) => {
          const quantity = Math.max(1, Math.floor(num(it?.quantity) ?? 1));
          const unitPrice = num(it?.unitPrice) ?? 0;
          const lineTotal = num(it?.lineTotal) ?? unitPrice * quantity;
          return { name: String(it?.name ?? '').trim(), quantity, unitPrice, lineTotal };
        })
        .filter((it: ReceiptLine) => it.name)
    : [];
  return {
    items,
    subtotal: num(obj.subtotal),
    taxAmount: num(obj.taxAmount),
    serviceAmount: num(obj.serviceAmount),
    total: num(obj.total),
    currencyHint: obj.currencyHint ?? null,
    notes: obj.notes ?? null,
  };
}

/** Merge several receipts from one session into one set of figures. */
export function combineReceipts(list: ReceiptData[]): ReceiptData | null {
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const sumOrNull = (vals: (number | null)[], nullIfAnyMissing: boolean) => {
    if (vals.every((v) => v === null)) return null;
    if (nullIfAnyMissing && vals.some((v) => v === null)) return null;
    return round2(vals.reduce<number>((s, v) => s + (v ?? 0), 0));
  };
  return {
    items: list.flatMap((r) => r.items),
    subtotal: round2(
      list.reduce((s, r) => s + (r.subtotal ?? r.items.reduce((a, i) => a + i.lineTotal, 0)), 0)
    ),
    taxAmount: sumOrNull(list.map((r) => r.taxAmount), false),
    serviceAmount: sumOrNull(list.map((r) => r.serviceAmount), false),
    total: sumOrNull(list.map((r) => r.total), true),
  };
}

interface Group {
  name: string;
  qty: number;
  total: number;
}

function groupBy<T>(rows: T[], name: (r: T) => string, qty: (r: T) => number, total: (r: T) => number) {
  const map = new Map<string, Group>();
  for (const r of rows) {
    const key = normalizeName(name(r));
    if (!key) continue;
    const g = map.get(key);
    if (g) {
      g.qty += qty(r);
      g.total += total(r);
    } else {
      map.set(key, { name: name(r).trim(), qty: qty(r), total: total(r) });
    }
  }
  return map;
}

/**
 * Compare app orders against receipt figures.
 * Items are matched by normalized name (case/punctuation-insensitive) and
 * aggregated, so the same dish split across several people still matches.
 */
export function reconcile(
  receipt: ReceiptData,
  orders: ReconcileOrder[],
  taxRate: number,
  serviceRate: number
): ReconcileWarning[] {
  const warnings: ReconcileWarning[] = [];
  const rItems = groupBy(receipt.items, (i) => i.name, (i) => i.quantity, (i) => i.lineTotal);
  const oItems = groupBy(orders, (o) => o.itemName, (o) => o.quantity, (o) => o.lineTotal);

  for (const [key, r] of Array.from(rItems.entries())) {
    const o = oItems.get(key);
    if (!o) {
      warnings.push({
        key: `missing:${key}`,
        kind: 'missing_order',
        label: r.name,
        receiptValue: round2(r.total),
        appValue: null,
        diff: null,
        message: `On the receipt (${r.qty}× = ${round2(r.total)}) but no matching order in the app.`,
      });
      continue;
    }
    const rUnit = r.qty > 0 ? r.total / r.qty : r.total;
    const oUnit = o.qty > 0 ? o.total / o.qty : o.total;
    let flagged = false;
    if (o.qty !== r.qty) {
      flagged = true;
      warnings.push({
        key: `qty:${key}`,
        kind: 'item_qty',
        label: r.name,
        receiptValue: r.qty,
        appValue: o.qty,
        diff: o.qty - r.qty,
        isCount: true,
        message: `Quantity differs: receipt ${r.qty}, app ${o.qty}.`,
      });
    }
    if (!moneyMatches(oUnit, rUnit)) {
      flagged = true;
      warnings.push({
        key: `price:${key}`,
        kind: 'item_price',
        label: r.name,
        receiptValue: round2(rUnit),
        appValue: round2(oUnit),
        diff: round2(oUnit - rUnit),
        message: 'Price per item differs from the receipt.',
      });
    }
    if (!flagged && !moneyMatches(o.total, r.total)) {
      warnings.push({
        key: `total:${key}`,
        kind: 'item_total',
        label: r.name,
        receiptValue: round2(r.total),
        appValue: round2(o.total),
        diff: round2(o.total - r.total),
        message: 'Line total differs from the receipt.',
      });
    }
  }

  for (const [key, o] of Array.from(oItems.entries())) {
    if (rItems.has(key)) continue;
    warnings.push({
      key: `extra:${key}`,
      kind: 'extra_order',
      label: o.name,
      receiptValue: null,
      appValue: round2(o.total),
      diff: null,
      message: `Ordered in the app (${o.qty}× = ${round2(o.total)}) but not found on the receipt.`,
    });
  }

  const appSubtotal = orders.reduce((s, o) => s + o.lineTotal, 0);
  const receiptSubtotal =
    receipt.subtotal ?? receipt.items.reduce((s, i) => s + i.lineTotal, 0);

  if (!moneyMatches(appSubtotal, receiptSubtotal)) {
    warnings.push({
      key: 'subtotal',
      kind: 'subtotal',
      label: 'Subtotal',
      receiptValue: round2(receiptSubtotal),
      appValue: round2(appSubtotal),
      diff: round2(appSubtotal - receiptSubtotal),
      message:
        receipt.subtotal === null
          ? 'App subtotal differs from the sum of receipt lines.'
          : 'App subtotal differs from the receipt subtotal.',
    });
  }

  const appTax = appSubtotal * (taxRate / 100);
  if (receipt.taxAmount !== null && !moneyMatches(appTax, receipt.taxAmount)) {
    const implied = receiptSubtotal > 0 ? round2((receipt.taxAmount / receiptSubtotal) * 100) : null;
    warnings.push({
      key: 'tax',
      kind: 'tax',
      label: `Tax (${taxRate}%)`,
      receiptValue: round2(receipt.taxAmount),
      appValue: round2(appTax),
      diff: round2(appTax - receipt.taxAmount),
      message: `Tax amount differs.${implied !== null ? ` Receipt implies about ${implied}%.` : ''}`,
    });
  }

  const appService = appSubtotal * (serviceRate / 100);
  if (receipt.serviceAmount !== null && !moneyMatches(appService, receipt.serviceAmount)) {
    const implied =
      receiptSubtotal > 0 ? round2((receipt.serviceAmount / receiptSubtotal) * 100) : null;
    warnings.push({
      key: 'service',
      kind: 'service',
      label: `Service charge (${serviceRate}%)`,
      receiptValue: round2(receipt.serviceAmount),
      appValue: round2(appService),
      diff: round2(appService - receipt.serviceAmount),
      message: `Service charge differs.${implied !== null ? ` Receipt implies about ${implied}%.` : ''}`,
    });
  }

  const appTotal = appSubtotal + appTax + appService;
  if (receipt.total !== null && !moneyMatches(appTotal, receipt.total)) {
    warnings.push({
      key: 'total',
      kind: 'total',
      label: 'Grand total',
      receiptValue: round2(receipt.total),
      appValue: round2(appTotal),
      diff: round2(appTotal - receipt.total),
      message: 'App grand total differs from the receipt total.',
    });
  }

  return warnings;
}

// Turns bill_ocr rows (lines + confidences) into receipt line items and totals.
// Heuristic, tuned for Indonesian receipts (25.000 / 25,000 / Rp / 12k / 12rb / "2 x 15.000" / qty prefixes),
// also handles simple English/US formats ($3.49). Anything doubtful is flagged lowConfidence /
// uncertain so the review step can highlight it — the user always edits before saving.

export type OcrBox = number[][]; // 4 corner points [[x, y], ...] in image pixels

export interface OcrSegment {
  text: string;
  confidence: number;
  box?: OcrBox;
}

export interface OcrLine {
  text: string;
  confidence: number;
  min_confidence?: number;
  low_confidence?: boolean;
  box?: OcrBox;
  /** Text boxes the OCR service merged into this row, left → right (used for multi-column menus). */
  segments?: OcrSegment[];
}

export interface OcrField {
  value: string | number | null;
  uncertain?: boolean;
  reason?: string;
}

export interface OcrResult {
  lines: OcrLine[];
  mean_confidence?: number;
  fields?: { merchant?: OcrField; date?: OcrField; total?: OcrField };
}

export interface ParsedItem {
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  lowConfidence: boolean;
  reason?: string;
  source: string; // raw OCR text the item came from
}

export interface ParsedReceipt {
  items: ParsedItem[];
  subtotal: number | null;
  taxAmount: number | null;
  serviceAmount: number | null;
  total: number | null;
  uncertain: { subtotal: boolean; tax: boolean; service: boolean; total: boolean };
  currencyHint: string | null;
  merchant: string | null;
  date: string | null;
  notes: string | null;
  meanConfidence: number | null;
}

const DEFAULT_MIN_CONF = 0.5;
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- numbers

const CURRENCY_PREFIX = /^(?:rp\.?|idr|rm|usd|\$)/i;

/**
 * Parse one money-looking token. '.' or ',' followed by exactly 3 digits = thousands
 * separator; a final separator followed by 1–2 digits = decimals.
 * "25.000" → 25000, "25,000" → 25000, "25.000,00" → 25000, "1,234.50" → 1234.5, "0.56" → 0.56
 */
/** Thousands shorthand used on Indonesian menus: "12k", "12K", "12rb", "12ribu" (optionally "rb."). */
const THOUSANDS_SUFFIX = /(?:k|rb|ribu)\.?$/i;

/**
 * "12k" → 12000, "8.5k" / "8,5k" → 8500, "Rp12rb" → 12000, "1.25k" → 1250.
 * With a thousands suffix the separator is always a decimal point (nobody writes "12.000k").
 * Returns null when the token has no suffix or isn't a plain number before it.
 */
export function parseThousands(raw: string): number | null {
  let s = raw.trim();
  if (!THOUSANDS_SUFFIX.test(s)) return null;
  s = s.replace(THOUSANDS_SUFFIX, '').trim();
  s = s.replace(CURRENCY_PREFIX, '').trim();
  const m = s.match(/^(\d{1,4})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const value = Number(`${m[1]}.${m[2] ?? '0'}`) * 1000;
  if (!Number.isFinite(value) || value <= 0) return null;
  return round2(value);
}

export function parseNumber(raw: string): number | null {
  const k = parseThousands(raw.replace(/^@/, ''));
  if (k !== null) return k;
  const dollar = /^\(?-?\$/.test(raw.trim());
  let s = raw.trim().replace(CURRENCY_PREFIX, '').trim();
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith('-')) {
    neg = true;
    s = s.slice(1);
  }
  if (s.endsWith('-')) {
    neg = true;
    s = s.slice(0, -1);
  }
  s = s.replace(CURRENCY_PREFIX, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  if (!/^(\d{1,3}([.,]\d{3})*([.,]\d{1,2})?|\d+([.,]\d{1,2})?)$/.test(s)) return null;
  // "$2.969" (US fuel price): with a $ sign a lone '.' is always the decimal point.
  if (dollar && /^\d+\.\d+$/.test(s)) return neg ? -Number(s) : Number(s);
  const m = s.match(/[.,](\d{1,2})$/);
  let value: number;
  if (m) {
    const intPart = s.slice(0, s.length - m[0].length).replace(/[.,]/g, '');
    value = Number(`${intPart}.${m[1]}`);
  } else {
    value = Number(s.replace(/[.,]/g, ''));
  }
  if (!Number.isFinite(value)) return null;
  return neg ? -value : value;
}

type Tok =
  | { kind: 'money'; value: number; unitMarked: boolean; raw: string }
  | { kind: 'int'; value: number; raw: string }
  | { kind: 'qtyx'; value: number; raw: string } // "2x" / "x2"
  | { kind: 'x'; raw: string } // "x" / "@"
  | { kind: 'cur'; raw: string } // bare "Rp"
  | { kind: 'word'; raw: string };

function tokenize(text: string): Tok[] {
  const cleaned = text
    .replace(/\(?\d{1,2}(?:[.,]\d{1,2})?\s*%\)?/g, ' ') // drop percentages like "11%" / "(10%)"
    .replace(/\b(rp\.?|idr)(?=\d)/gi, '$1 ') // "Rp25.000" → "Rp 25.000"
    .replace(/\b(rp\.?|idr)\s*(\d{1,3}) (\d{3})(?![\d.,])/gi, '$1 $2.$3') // OCR dropped the dot: "Rp 52 000"
    .replace(/(\d)\s+(k|rb|ribu)\b\.?(?![\w.,])/gi, '$1$2') // "12 rb" / "12 k" → "12rb" / "12k"
    .replace(/(\d)\s*[xX×]\s*(?=[@\d])/g, '$1 x ') // "2x15.000" → "2 x 15.000"
    .replace(/@\s*/g, '@');
  const out: Tok[] = [];
  for (let raw of cleaned.split(/\s+/)) {
    if (!raw) continue;
    raw = raw.replace(/[:;]+$/, '');
    if (!raw) continue;
    if (/^(rp\.?|idr|rm|\$)$/i.test(raw)) {
      out.push({ kind: 'cur', raw });
      continue;
    }
    if (/^[xX×@]$/.test(raw)) {
      out.push({ kind: 'x', raw });
      continue;
    }
    let m = raw.match(/^(\d{1,3})[xX×]$/) || raw.match(/^[xX×](\d{1,3})$/);
    if (m) {
      out.push({ kind: 'qtyx', value: Number(m[1]), raw });
      continue;
    }
    if (/^[1-9]\d{0,2}$/.test(raw)) {
      out.push({ kind: 'int', value: Number(raw), raw });
      continue;
    }
    const unitMarked = raw.startsWith('@');
    const body = unitMarked ? raw.slice(1) : raw.replace(/,$/, '');
    // Money needs a separator or a currency prefix — bare integers are qty/phone/ids.
    if (/[.,]/.test(body) || CURRENCY_PREFIX.test(body) || unitMarked || THOUSANDS_SUFFIX.test(body)) {
      const v = parseNumber(body);
      if (v !== null) {
        out.push({ kind: 'money', value: v, unitMarked, raw });
        continue;
      }
    }
    out.push({ kind: 'word', raw });
  }
  return out;
}

// ---------------------------------------------------------------- keywords

const RX = {
  subtotal: /\bSUB\s*-?\s*TOT(?:AL|L)\b|\bSUBTTL\b/i,
  service: /\b(SERVICE|SERVIS|SVC|SRV|S\/C|S\.C|SC|LAYANAN)\b/i,
  tax: /\b(PPN|PB\s*-?\s*1|PBJT|PAJAK|TAX|VAT|GST)\b/i,
  totalExclude: /TOTAL\s*(ITEM|QTY|DISKON|DISC|HEMAT)|JUMLAH\s*(ITEM|BARANG|QTY)|\bITEMS?\b\s*$/i,
  payment: /\b(TUNAI|CASH|KEMBALI(AN)?|CHANGE|DEBIT|KREDIT|CREDIT|CARD|KARTU|QRIS|OVO|GOPAY|DANA|SHOPEEPAY|EDC|BAYAR|BAYARAN|PAID|PAYMENT)\b/i,
  discount: /\b(DISKON|DISC|DISCOUNT|POTONGAN|PROMO|VOUCHER|HEMAT)\b/i,
  skip: /\b(TELP|TEL|PHONE|NPWP|KASIR|CASHIER|MEJA|TABLE|PAX|STRUK|INVOICE|BILL\s*NO|NO\.?\s*NOTA|TANGGAL|TGL|DATE|WAKTU|JAM|WWW|TERIMA\s*KASIH|THANK)\b/i,
};
const TOTAL_KEYS: [RegExp, number][] = [
  [/\bGRAND\s*TOTAL\b/i, 5],
  [/\bTOTAL\s*(BAYAR|BELANJA|TAGIHAN|PEMBAYARAN|HARGA|AKHIR)\b/i, 4],
  [/\b(AMOUNT|BALANCE)\s*DUE\b/i, 4],
  [/\bJUMLAH\b/i, 3],
  [/\bTOTAL\b/i, 3],
  [/\bTAGIHAN\b/i, 2],
];

type Kind = 'subtotal' | 'service' | 'tax' | 'total' | 'payment' | 'discount' | null;

function classify(text: string): { kind: Kind; prio: number } {
  if (RX.subtotal.test(text)) return { kind: 'subtotal', prio: 0 };
  if (RX.service.test(text)) return { kind: 'service', prio: 0 };
  if (RX.tax.test(text) && !/GRAND\s*TOTAL|\bTOTAL\b.*\b(INCL?|TERMASUK|INCLUDING)\b/i.test(text)) return { kind: 'tax', prio: 0 };
  if (!RX.totalExclude.test(text)) {
    const prio = Math.max(0, ...TOTAL_KEYS.filter(([rx]) => rx.test(text)).map(([, p]) => p));
    if (prio > 0 && !(RX.payment.test(text) && !/TOTAL|JUMLAH|TAGIHAN|DUE/i.test(text))) {
      return { kind: 'total', prio };
    }
  }
  if (RX.payment.test(text)) return { kind: 'payment', prio: 0 };
  if (RX.discount.test(text)) return { kind: 'discount', prio: 0 };
  return { kind: null, prio: 0 };
}

function isLow(line: OcrLine, minConf: number): boolean {
  if (typeof line.low_confidence === 'boolean') return line.low_confidence;
  return (line.min_confidence ?? line.confidence) < minConf;
}

function hasLetters(s: string): boolean {
  return /[A-Za-zÀ-ÿ]{2,}/.test(s);
}

function lastMoney(toks: Tok[]): number | null {
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i];
    if (t.kind === 'money') return t.value;
  }
  return null;
}

function cleanName(words: string[]): string {
  return words
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–:.*#]+|[\s\-–:.*#,]+$/g, '')
    .trim();
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.005);
}

interface LineParse {
  name: string;
  qty: number | null;
  moneys: Tok[];
  tail: Tok[];
}

function splitLine(toks: Tok[]): LineParse {
  // Numeric tail = maximal suffix made only of money/int/qty/x/currency tokens.
  let start = toks.length;
  while (start > 0 && toks[start - 1].kind !== 'word') start--;
  // Keep a lone leading int in the name if the whole line is "<int> <word>..." with no tail.
  const head = toks.slice(0, start);
  const tail = toks.slice(start);
  let qty: number | null = null;

  // Qty prefix in the name: "2 Nasi Goreng", "2x Nasi Goreng", "2 x Nasi Goreng".
  const words = head.map((t) => t.raw);
  if (head.length >= 2) {
    const h0 = head[0];
    if (h0.kind === 'qtyx' && hasLetters(words.slice(1).join(' '))) {
      qty = h0.value;
      words.shift();
    } else if (h0.kind === 'int' && h0.value > 0 && h0.value < 100) {
      if (head[1].kind === 'x' && head.length >= 3) {
        qty = h0.value;
        words.splice(0, 2);
      } else if (head[1].kind === 'word' && hasLetters(head[1].raw)) {
        qty = h0.value;
        words.shift();
      }
    }
  }
  // Qty suffix inside the name, e.g. "Ayam Pop x2" where OCR merged it into the words region.
  const last = words[words.length - 1];
  const sm = last ? last.match(/^(?:[xX×](\d{1,3})|(\d{1,3})[xX×])$/) : null;
  if (sm && qty === null) {
    qty = Number(sm[1] || sm[2]);
    words.pop();
  }
  const moneys = tail.filter((t) => t.kind === 'money');
  return { name: cleanName(words), qty, moneys, tail };
}

function itemFromTail(
  p: LineParse
): { qty: number; unit: number; total: number; reason?: string } | null {
  const moneys = p.moneys.filter((t) => t.kind === 'money') as Extract<Tok, { kind: 'money' }>[];
  if (!moneys.length) return null;
  if (moneys.some((m) => m.value <= 0)) return null; // discounts / negative lines
  let qty = p.qty;
  let unitHint = false;
  // Qty inside the tail: "2 x 15.000", "2 @15.000", "x2", "2x", or a lone small int before prices.
  for (let i = 0; i < p.tail.length; i++) {
    const t = p.tail[i];
    if (t.kind === 'qtyx' && qty === null) qty = t.value;
    if (t.kind === 'int' && qty === null) {
      const next = p.tail[i + 1];
      if (next && (next.kind === 'x' || next.kind === 'money')) {
        qty = t.value;
        if (next.kind === 'x' || (next.kind === 'money' && next.unitMarked)) unitHint = true;
      }
    }
    if (t.kind === 'x' && p.tail[i + 1]?.kind === 'money') unitHint = true;
    if (t.kind === 'money' && t.unitMarked) unitHint = true;
  }
  if (moneys.length >= 2) {
    const unit = moneys[moneys.length - 2].value;
    const total = moneys[moneys.length - 1].value;
    if (qty === null) {
      const q = unit > 0 ? total / unit : 0;
      if (q >= 1 && Math.abs(q - Math.round(q)) < 0.02) {
        return { qty: Math.round(q), unit, total };
      }
      return { qty: 1, unit: total, total, reason: 'two prices on one line; used the last one' };
    }
    if (!close(qty * unit, total)) {
      return { qty, unit, total, reason: `qty × price (${round2(qty * unit)}) ≠ line total (${total})` };
    }
    return { qty, unit, total };
  }
  const m = moneys[0].value;
  const q = qty ?? 1;
  if (unitHint) return { qty: q, unit: m, total: round2(q * m) };
  return { qty: q, unit: round2(m / q), total: m };
}

// ---------------------------------------------------------------- multi-column menus

interface Seg {
  text: string;
  conf: number;
  x0: number;
  x1: number;
  yc: number;
  h: number;
  kind: 'money' | 'name' | 'item' | 'other';
  value?: number;
}

function toSeg(seg: OcrSegment): Seg | null {
  const b = seg.box;
  if (!b || b.length < 4 || typeof seg.text !== 'string' || !seg.text.trim()) return null;
  const xs = b.map((p) => Number(p[0]));
  const ys = b.map((p) => Number(p[1]));
  if (![...xs, ...ys].every(Number.isFinite)) return null;
  const text = seg.text.trim();
  const toks = tokenize(text);
  const moneys = toks.filter((t) => t.kind === 'money') as Extract<Tok, { kind: 'money' }>[];
  let kind: Seg['kind'] = 'other';
  let value: number | undefined;
  if (moneys.length === 1 && toks.every((t) => t.kind === 'money' || t.kind === 'cur')) {
    kind = 'money';
    value = moneys[0].value;
  } else if (hasLetters(text) && !moneys.length) kind = 'name';
  else if (hasLetters(text) && moneys.length) kind = 'item';
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  return {
    text,
    conf: typeof seg.confidence === 'number' ? seg.confidence : 1,
    x0: Math.min(...xs),
    x1: Math.max(...xs),
    yc: (y0 + y1) / 2,
    h: Math.max(1, y1 - y0),
    kind,
    value,
  };
}

/** A row reads name → price → name → price: two or more dishes side by side. */
function isMultiColumnRow(segs: Seg[]): boolean {
  let pairs = 0;
  let sawName = false;
  for (const g of [...segs].sort((a, b) => a.x0 - b.x0)) {
    if (g.kind === 'name') sawName = true;
    else if (g.kind === 'money' && sawName) {
      pairs++;
      sawName = false;
    }
  }
  return pairs >= 2;
}

/**
 * Menus print dishes in two (or more) columns, and the OCR service merges each printed row
 * into one line: "Sate Ayam Rp 15.000 Nasi Goreng Jawa Rp 15.000". When the text boxes show
 * that layout on at least two rows, pair every price box with the nearest dish-name box to its
 * left (one-to-one, closest first) instead of reading line by line. Headers such as MAKANAN /
 * MINUMAN have no price, so they are never paired and drop out. Returns null for normal receipts.
 */
export function parseMultiColumn(lines: OcrLine[], minConf = DEFAULT_MIN_CONF): ParsedItem[] | null {
  const rows = lines.map((l) => (l.segments || []).map(toSeg).filter((g): g is Seg => g !== null));
  if (rows.filter(isMultiColumnRow).length < 2) return null;
  const segs = rows.flat();
  const names = segs.filter((g) => g.kind === 'name' && classify(g.text).kind === null && !RX.skip.test(g.text));
  const prices = segs.filter((g) => g.kind === 'money' && (g.value ?? 0) > 0);

  // Candidate pairs: name ends left of the price and sits on (about) the same printed line.
  const cands: { name: Seg; price: Seg; cost: number }[] = [];
  for (const price of prices) {
    for (const name of names) {
      const h = Math.max(name.h, price.h);
      const gap = price.x0 - name.x1;
      const dy = Math.abs(price.yc - name.yc);
      if (gap < -0.5 * h || dy > h) continue;
      cands.push({ name, price, cost: dy / h + Math.max(0, gap) / (3 * h) });
    }
  }
  cands.sort((a, b) => a.cost - b.cost);
  const used = new Set<Seg>();
  const pairs: { name: Seg; price: Seg }[] = [];
  for (const c of cands) {
    if (used.has(c.name) || used.has(c.price)) continue;
    used.add(c.name);
    used.add(c.price);
    pairs.push(c);
  }

  const items: (ParsedItem & { _y: number; _x: number })[] = [];
  for (const { name, price } of pairs) {
    const p = splitLine(tokenize(name.text));
    if (!hasLetters(p.name)) continue;
    const qty = Math.max(1, p.qty ?? 1);
    const low = Math.min(name.conf, price.conf) < minConf;
    items.push({
      name: p.name,
      quantity: qty,
      unitPrice: round2(price.value!),
      lineTotal: round2(price.value! * qty),
      lowConfidence: low,
      reason: low ? 'low OCR confidence' : undefined,
      source: `${name.text} ${price.text}`,
      _y: name.yc,
      _x: name.x0,
    });
  }
  // Name and price already in one box ("Es Teh Rp 10.000").
  for (const g of segs) {
    if (g.kind !== 'item' || classify(g.text).kind !== null || RX.skip.test(g.text)) continue;
    const p = splitLine(tokenize(g.text));
    const parsed = itemFromTail(p);
    if (!parsed || !hasLetters(p.name)) continue;
    const low = g.conf < minConf || !!parsed.reason;
    items.push({
      name: p.name,
      quantity: Math.max(1, Math.round(parsed.qty)),
      unitPrice: round2(parsed.unit),
      lineTotal: round2(parsed.total),
      lowConfidence: low,
      reason: parsed.reason ?? (low ? 'low OCR confidence' : undefined),
      source: g.text,
      _y: g.yc,
      _x: g.x0,
    });
  }
  if (!items.length) return null;
  items.sort((a, b) => a._y - b._y || a._x - b._x);
  return items.map(({ _y, _x, ...it }) => it);
}

// ---------------------------------------------------------------- main

export function parseReceipt(ocr: OcrResult, minConf = DEFAULT_MIN_CONF): ParsedReceipt {
  const lines = (ocr.lines || []).filter((l) => l && typeof l.text === 'string' && l.text.trim());
  const items: ParsedItem[] = [];
  const notes: string[] = [];
  let subtotal: number | null = null;
  let tax: number | null = null;
  let service: number | null = null;
  let total: number | null = null;
  let totalPrio = 0;
  const unc = { subtotal: false, tax: false, service: false, total: false };
  let inSummary = false;
  let pending: { name: string; line: OcrLine } | null = null;
  const fullText = lines.map((l) => l.text).join('\n');

  // Multi-column menu (dishes side by side): pair prices to names by box position.
  const menuItems = parseMultiColumn(lines, minConf);
  if (menuItems) {
    const merchant = ocr.fields?.merchant?.value;
    return {
      items: menuItems,
      subtotal: null,
      taxAmount: null,
      serviceAmount: null,
      total: null,
      uncertain: { subtotal: false, tax: false, service: false, total: false },
      currencyHint: /\b(rp\.?|idr)/i.test(fullText) ? 'IDR' : null,
      merchant: typeof merchant === 'string' ? merchant : null,
      date: null,
      notes: 'Read as a multi-column menu: each price was matched to the dish name beside it. No total on a menu.',
      meanConfidence: typeof ocr.mean_confidence === 'number' ? ocr.mean_confidence : null,
    };
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.text.trim();
    const toks = tokenize(text);
    const { kind, prio } = classify(text);
    const low = isLow(line, minConf);

    if (kind === 'subtotal' || kind === 'tax' || kind === 'service' || kind === 'total') {
      pending = null;
      let amount = lastMoney(toks);
      let lowAmt = low;
      if (amount === null && i + 1 < lines.length) {
        const nextToks = tokenize(lines[i + 1].text);
        if (!hasLetters(lines[i + 1].text.replace(/\b(rp\.?|idr)\b/gi, ''))) {
          amount = lastMoney(nextToks);
          lowAmt = lowAmt || isLow(lines[i + 1], minConf);
        }
      }
      // A keyword line with no amount (e.g. a "Qty Item Harga Jumlah" column header) is not a summary row.
      if (amount === null || amount < 0) continue;
      inSummary = true;
      if (kind === 'subtotal') {
        if (subtotal === null) {
          subtotal = amount;
          unc.subtotal = lowAmt;
        }
      } else if (kind === 'tax') {
        if (tax !== null) notes.push('Several tax lines found; amounts were added together.');
        tax = round2((tax ?? 0) + amount);
        unc.tax = unc.tax || lowAmt;
      } else if (kind === 'service') {
        service = round2((service ?? 0) + amount);
        unc.service = unc.service || lowAmt;
      } else if (prio >= totalPrio) {
        total = amount;
        totalPrio = prio;
        unc.total = lowAmt;
      }
      continue;
    }
    if (kind === 'payment' || inSummary) {
      pending = null;
      continue;
    }
    if (kind === 'discount') {
      if (lastMoney(toks) !== null) notes.push(`Discount line not applied: "${text}"`);
      pending = null;
      continue;
    }
    if (RX.skip.test(text)) {
      pending = null;
      continue;
    }

    const p = splitLine(toks);
    const parsed = itemFromTail(p);
    if (!parsed) {
      // Possible name line whose prices are on the next row ("Es Jeruk" / "3 x 8.000  24.000").
      pending = hasLetters(text) && !p.moneys.length ? { name: p.name || text, line } : null;
      if (p.moneys.some((m) => m.kind === 'money' && m.value < 0)) {
        notes.push(`Negative amount ignored: "${text}"`);
      }
      continue;
    }
    let name = p.name;
    let lowConf = low;
    let source = text;
    if (!hasLetters(name)) {
      if (!pending) {
        pending = null;
        continue; // amounts with no name and nothing above — not an item
      }
      name = pending.name;
      lowConf = lowConf || isLow(pending.line, minConf);
      source = `${pending.line.text} / ${text}`;
    }
    pending = null;
    items.push({
      name,
      quantity: Math.max(1, Math.round(parsed.qty)),
      unitPrice: round2(parsed.unit),
      lineTotal: round2(parsed.total),
      lowConfidence: lowConf || !!parsed.reason,
      reason: parsed.reason ?? (lowConf ? 'low OCR confidence' : undefined),
      source,
    });
  }

  // Fall back to bill_ocr's own total guess when no keyword line was parsed here.
  const ft = ocr.fields?.total;
  if (total === null && ft && typeof ft.value === 'number') {
    total = ft.value;
    unc.total = true;
    notes.push(`Total taken from OCR guess${ft.reason ? ` (${ft.reason})` : ''}.`);
  } else if (total !== null && ft?.uncertain && typeof ft.value === 'number' && close(ft.value, total)) {
    unc.total = true;
  }

  let currencyHint: string | null = null;
  if (/\b(rp\.?|idr)/i.test(fullText)) currencyHint = 'IDR';
  else if (/\bRM\s?\d/.test(fullText)) currencyHint = 'MYR';
  else if (/\$\s?\d/.test(fullText)) currencyHint = 'USD';

  if (!items.length) notes.push('No line items recognised — add them manually.');
  const itemSum = round2(items.reduce((s, it) => s + it.lineTotal, 0));
  if (subtotal !== null && items.length && !close(itemSum, subtotal)) {
    unc.subtotal = true;
    notes.push(`Parsed items add up to ${itemSum}, receipt subtotal is ${subtotal} — some lines may be missed or misread.`);
  }

  const merchant = ocr.fields?.merchant?.value;
  const date = ocr.fields?.date?.value;
  return {
    items,
    subtotal,
    taxAmount: tax,
    serviceAmount: service,
    total,
    uncertain: unc,
    currencyHint,
    merchant: typeof merchant === 'string' ? merchant : null,
    date: typeof date === 'string' ? date : null,
    notes: notes.length ? notes.join(' ') : null,
    meanConfidence: typeof ocr.mean_confidence === 'number' ? ocr.mean_confidence : null,
  };
}

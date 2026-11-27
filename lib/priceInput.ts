// Parse a price typed by a person: "12000", "12.000", "12,000", "12.5", "12k", "8,5k", "12rb", "Rp 12rb".
// Shared by the order forms and the scan picker so they all accept the same shorthand.
import { parseNumber } from './receiptParser';

/** Returns the price, or null when the text isn't a valid non-negative amount. */
export function parsePriceInput(raw: string): number | null {
  const s = raw.trim().replace(/\s+/g, '');
  if (!s) return null;
  const v = parseNumber(s);
  if (v === null || !Number.isFinite(v) || v < 0) return null;
  return v;
}

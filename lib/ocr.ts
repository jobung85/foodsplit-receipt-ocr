// Client for the self-hosted OCR service (ocr-service/, RapidOCR + PP-OCRv5, offline).
// The service returns OCR rows; lib/receiptParser turns them into items/totals.
import { parseReceipt, OcrResult, ParsedReceipt } from './receiptParser';

/** Image types the OCR service decodes (OpenCV) — no HEIC/GIF. */
export const OCR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export type ScanResult = ParsedReceipt & { engine: string };

export function ocrConfigured(): { ok: true } | { ok: false; error: string } {
  if (!process.env.OCR_SERVICE_URL) {
    return {
      ok: false,
      error: 'Receipt scanning is not configured. Set OCR_SERVICE_URL to the running ocr-service (see README).',
    };
  }
  return { ok: true };
}

export async function scanReceipt(image: Buffer, mimeType: string): Promise<ScanResult> {
  const cfg = ocrConfigured();
  if (!cfg.ok) throw new Error(cfg.error);
  const base = process.env.OCR_SERVICE_URL!.replace(/\/+$/, '');
  const timeoutMs = Number(process.env.OCR_TIMEOUT_MS) || 60000;
  const headers: Record<string, string> = { 'Content-Type': mimeType };
  // Private Hugging Face Space: the HF gateway needs Authorization for the HF token, so the
  // app-level secret moves to X-OCR-Key. Without OCR_HF_TOKEN, keep the plain Bearer form.
  if (process.env.OCR_HF_TOKEN) {
    headers.Authorization = `Bearer ${process.env.OCR_HF_TOKEN}`;
    if (process.env.OCR_SERVICE_TOKEN) headers['X-OCR-Key'] = process.env.OCR_SERVICE_TOKEN;
  } else if (process.env.OCR_SERVICE_TOKEN) {
    headers.Authorization = `Bearer ${process.env.OCR_SERVICE_TOKEN}`;
  }

  const url = `${base}/ocr`;
  const body = new Uint8Array(image) as unknown as BodyInit;
  // One automatic retry on a plain network failure (connection reset / refused while the host
  // restarts or wakes up) or a 502/503 from its gateway. Never retried: other HTTP errors (4xx etc.)
  // and timeouts. Both attempts share the one timeout budget so the route stays within maxDuration.
  const RETRY_DELAY_MS = 1500;
  const MIN_RETRY_BUDGET_MS = 15000;
  const started = Date.now();
  let res: Response | undefined;
  for (let attempt = 1; ; attempt++) {
    const budget = timeoutMs - (Date.now() - started);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), budget);
    let failure: string | null = null;
    try {
      res = await fetch(url, { method: 'POST', headers, body, signal: ctrl.signal, cache: 'no-store' });
      if (res.status !== 502 && res.status !== 503) break;
      failure = `HTTP ${res.status}`;
    } catch (err: any) {
      const timedOut = err?.name === 'AbortError';
      console.error(`[ocr] attempt ${attempt} ${timedOut ? 'timed out' : 'network error'}: ${describeFetchError(err)}`);
      if (timedOut) throw new Error(`OCR service timed out after ${Math.round(timeoutMs / 1000)}s.`);
      failure = 'network';
      res = undefined;
    } finally {
      clearTimeout(timer);
    }
    const remaining = timeoutMs - (Date.now() - started) - RETRY_DELAY_MS;
    if (attempt >= 2 || remaining < MIN_RETRY_BUDGET_MS) {
      if (failure === 'network') throw new Error(`Could not reach the OCR service at ${base}. Is it running?`);
      break; // 502/503 response: reported below
    }
    console.warn(`[ocr] retrying in ${RETRY_DELAY_MS}ms after ${failure} (attempt ${attempt})`);
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
  }
  if (!res) throw new Error(`Could not reach the OCR service at ${base}. Is it running?`);
  if (!res.ok) {
    let msg = `OCR service error (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error) msg += `: ${body.error}`;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const ocr = (await res.json()) as OcrResult & { engine?: string };
  return { ...parseReceipt(ocr), engine: ocr.engine || 'ocr-service' };
}

/** "TypeError: fetch failed (cause: ECONNRESET socket hang up)" — undici hides the real reason in err.cause. */
function describeFetchError(err: any): string {
  const parts = [`${err?.name || 'Error'}: ${err?.message || String(err)}`];
  const cause = err?.cause;
  if (cause) {
    const code = cause.code || cause.errno;
    parts.push(`cause: ${[code, cause.message].filter(Boolean).join(' ')}`);
  }
  return parts.join(' | ');
}

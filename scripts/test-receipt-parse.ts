// Tests for lib/receiptParser.ts (money tokens incl. 12k / 12rb), lib/priceInput.ts and the
// OCR client's retry behaviour (lib/ocr.ts, fetch mocked).
// Run: npm run test:parse
import assert from 'node:assert/strict';
import { parseNumber, parseReceipt, OcrLine } from '../lib/receiptParser';
import { parsePriceInput } from '../lib/priceInput';
import fs from 'node:fs';
import path from 'node:path';

const FIX = path.join(__dirname, 'fixtures');
const fixture = (f: string) => JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8'));

const queue: [string, () => void | Promise<void>][] = [];
function test(name: string, fn: () => void | Promise<void>) {
  queue.push([name, fn]);
}
const lines = (...texts: string[]): { lines: OcrLine[] } => ({ lines: texts.map((text) => ({ text, confidence: 0.95 })) });
const items = (...texts: string[]) =>
  parseReceipt(lines(...texts)).items.map((i) => [i.name, i.quantity, i.unitPrice, i.lineTotal]);

test('existing number formats still parse', () => {
  assert.equal(parseNumber('25.000'), 25000);
  assert.equal(parseNumber('25,000'), 25000);
  assert.equal(parseNumber('25.000,00'), 25000);
  assert.equal(parseNumber('1,234.50'), 1234.5);
  assert.equal(parseNumber('0.56'), 0.56);
  assert.equal(parseNumber('Rp25.000'), 25000);
  assert.equal(parseNumber('$2.969'), 2.969);
  assert.equal(parseNumber('(5.000)'), -5000);
  assert.equal(parseNumber('abc'), null);
  assert.equal(parseNumber('kopi'), null);
});

test('thousands suffix: k / rb / ribu', () => {
  assert.equal(parseNumber('12k'), 12000);
  assert.equal(parseNumber('12K'), 12000);
  assert.equal(parseNumber('8.5k'), 8500);
  assert.equal(parseNumber('8,5k'), 8500);
  assert.equal(parseNumber('1.25k'), 1250);
  assert.equal(parseNumber('12rb'), 12000);
  assert.equal(parseNumber('12RB'), 12000);
  assert.equal(parseNumber('12rb.'), 12000);
  assert.equal(parseNumber('12ribu'), 12000);
  assert.equal(parseNumber('Rp12k'), 12000);
  assert.equal(parseNumber('Rp.12rb'), 12000);
  assert.equal(parseNumber('@12k'), 12000);
  assert.equal(parseNumber('k'), null);
  assert.equal(parseNumber('12.000.000k'), null);
});

test('receipt lines with k / rb prices', () => {
  assert.deepEqual(items('Nasi Goreng 12k'), [['Nasi Goreng', 1, 12000, 12000]]);
  assert.deepEqual(items('Es Teh 8.5k'), [['Es Teh', 1, 8500, 8500]]);
  assert.deepEqual(items('Es Jeruk 8,5k'), [['Es Jeruk', 1, 8500, 8500]]);
  assert.deepEqual(items('Mie Ayam 12rb'), [['Mie Ayam', 1, 12000, 12000]]);
  assert.deepEqual(items('Mie Ayam 12 rb'), [['Mie Ayam', 1, 12000, 12000]]);
  assert.deepEqual(items('Bakso 15 k'), [['Bakso', 1, 15000, 15000]]);
  assert.deepEqual(items('Soto 20ribu'), [['Soto', 1, 20000, 20000]]);
  assert.deepEqual(items('Soto 20 ribu'), [['Soto', 1, 20000, 20000]]);
  assert.deepEqual(items('Kopi Susu Rp12k'), [['Kopi Susu', 1, 12000, 12000]]);
  assert.deepEqual(items('Kopi Susu Rp 12k'), [['Kopi Susu', 1, 12000, 12000]]);
  assert.deepEqual(items('Teh Manis 2 @12k 24k'), [['Teh Manis', 2, 12000, 24000]]);
  assert.deepEqual(items('Teh Manis 2x12k 24k'), [['Teh Manis', 2, 12000, 24000]]);
  assert.deepEqual(items('2x Ayam Bakar 25k'), [['Ayam Bakar', 2, 12500, 25000]]);
  assert.deepEqual(items('Es Jeruk', '3 x 8k  24k'), [['Es Jeruk', 3, 8000, 24000]]);
  // A word that merely starts with k after a number is not a suffix.
  assert.deepEqual(items('Paket 2 kopi 25.000'), [['Paket 2 kopi', 1, 25000, 25000]]);
});

test('existing receipt formats unchanged', () => {
  assert.deepEqual(items('Nasi Goreng 25.000'), [['Nasi Goreng', 1, 25000, 25000]]);
  assert.deepEqual(items('2 Nasi Goreng 50.000'), [['Nasi Goreng', 2, 25000, 50000]]);
  assert.deepEqual(items('Es Teh 2 x 5.000 10.000'), [['Es Teh', 2, 5000, 10000]]);
  assert.deepEqual(items('Ayam Pop x2 30,000'), [['Ayam Pop', 2, 15000, 30000]]);
  assert.deepEqual(items('Kopi Rp 18.000'), [['Kopi', 1, 18000, 18000]]);
  const r = parseReceipt(lines('Nasi Goreng 25k', 'Es Teh 5rb', 'Subtotal 30k', 'PB1 10% 3k', 'Total 33k'));
  assert.equal(r.subtotal, 30000);
  assert.equal(r.taxAmount, 3000);
  assert.equal(r.total, 33000);
  assert.equal(r.items.length, 2);
});

test('price inputs accept shorthand', () => {
  assert.equal(parsePriceInput('12000'), 12000);
  assert.equal(parsePriceInput('12.000'), 12000);
  assert.equal(parsePriceInput('12,000'), 12000);
  assert.equal(parsePriceInput('12.5'), 12.5);
  assert.equal(parsePriceInput('0'), 0);
  assert.equal(parsePriceInput('12k'), 12000);
  assert.equal(parsePriceInput('8,5k'), 8500);
  assert.equal(parsePriceInput('12 rb'), 12000);
  assert.equal(parsePriceInput(' Rp 12rb '), 12000);
  assert.equal(parsePriceInput(''), null);
  assert.equal(parsePriceInput('-5'), null);
  assert.equal(parsePriceInput('abc'), null);
});

test('multi-column menu: 30 dishes, each with its own price, headers ignored', () => {
  // Real OCR output (Hostless service) of a phone photo of the Dapur Larana menu:
  // 3 sections x 2 columns; the service merges each printed row across both columns.
  const r = parseReceipt(fixture('ocr-menu-dapur-larana.json'));
  const got = Object.fromEntries(r.items.map((i) => [i.name, i.unitPrice]));
  const expected: Record<string, number> = {
    'Sate Ayam': 15000, 'Nasi Goreng Jawa': 15000, 'Sate Kambing': 20000, 'Nasi Goreng Spesial': 20000,
    'Bakso Lengkap': 18000, 'Nasi Goreng Mawut': 18000, 'Nasi Lalapan Ayam': 17000, 'Nasi Telor Dadar': 17000,
    'Nasi Lalopan Lele': 13000, // OCR misreads "Lalapan" here; the price is what matters
    'Nasi Tahu Tempe': 15000, 'Nasi Tumpeng': 70000, 'Nasi Sambel Cumi': 12000,
    'Air Mineral': 5000, 'Kopi Susu': 5000, 'Es Teh': 10000, 'Susu Murni': 10000, 'Es Jeruk': 10000,
    'Coklat Hangat': 10000, 'Jus Jambu': 15000, 'Kopi Karamel': 15000, 'Jus Alpukat': 17000, 'Vanila Latte': 17000,
    'Tempe Goreng': 5000, 'Dimsum': 19000, 'Kentang Goreng': 10000, 'Batagor': 10000,
    'Pisang Goreng': 10000, 'Cimol': 10000, 'Siomay': 15000, 'Tela-tela': 15000,
  };
  assert.equal(r.items.length, 30);
  assert.deepEqual(got, expected);
  assert.ok(r.items.every((i) => i.quantity === 1 && i.lineTotal === i.unitPrice));
  for (const h of ['MAKANAN', 'MINUMAN', 'CAMILAN', 'DAPUR', 'LARANA']) {
    assert.ok(!r.items.some((i) => i.name.toUpperCase().includes(h)), `${h} is not an item`);
  }
  assert.equal(r.total, null, 'a menu has no total (no "largest Rp amount" guess)');
});

test('real receipt fixtures parse exactly as before the menu change', () => {
  const expected = fixture('expected-receipts.json') as Record<string, unknown>;
  assert.ok(Object.keys(expected).length >= 6);
  for (const [f, want] of Object.entries(expected)) {
    const r = parseReceipt(fixture(f));
    const got = {
      items: r.items.map((i) => [i.name, i.quantity, i.unitPrice, i.lineTotal]),
      subtotal: r.subtotal, tax: r.taxAmount, service: r.serviceAmount, total: r.total,
    };
    assert.deepEqual(got, want, f);
  }
});

test('single-column receipt with boxes is not treated as a menu', () => {
  const box = (x0: number, y: number, x1: number) => [[x0, y], [x1, y], [x1, y + 20], [x0, y + 20]];
  const row = (y: number, name: string, price: string) => ({
    text: `${name} ${price}`, confidence: 0.99,
    segments: [{ text: name, confidence: 0.99, box: box(10, y, 200) }, { text: price, confidence: 0.99, box: box(400, y, 480) }],
  });
  const r = parseReceipt({ lines: [row(0, 'Nasi Goreng', '25.000'), row(30, 'Es Teh', '5.000'), row(60, 'TOTAL', '30.000')] });
  assert.equal(r.items.length, 2);
  assert.equal(r.total, 30000);
});

// ---------------------------------------------------------------- OCR retry (fetch mocked)

const OK_BODY = { lines: [{ text: 'Nasi Goreng 12k', confidence: 0.9 }] };
function netErr(code: string) {
  return Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('socket hang up'), { code }) });
}
async function withFetch(impl: (n: number) => Promise<Response>, fn: (calls: () => number) => Promise<void>) {
  const realFetch = globalThis.fetch;
  const realErr = console.error;
  const realWarn = console.warn;
  const logs: string[] = [];
  let n = 0;
  globalThis.fetch = (async () => impl(++n)) as typeof fetch;
  console.error = (...a: unknown[]) => logs.push(a.join(' '));
  console.warn = (...a: unknown[]) => logs.push(a.join(' '));
  try {
    await fn(() => n);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realErr;
    console.warn = realWarn;
  }
  return logs;
}
process.env.OCR_SERVICE_URL = 'https://ocr.example';

test('ocr: one retry after a network error, cause logged', async () => {
  const { scanReceipt } = await import('../lib/ocr');
  const logs = await withFetch(
    async (n) => {
      if (n === 1) throw netErr('ECONNRESET');
      return new Response(JSON.stringify(OK_BODY), { status: 200 });
    },
    async (calls) => {
      const r = await scanReceipt(Buffer.from('x'), 'image/jpeg');
      assert.equal(calls(), 2);
      assert.equal(r.items[0].unitPrice, 12000);
    }
  );
  assert.ok(logs.some((l) => l.includes('ECONNRESET')), 'logs the underlying cause code');
});

test('ocr: gives up after the second network error', async () => {
  const { scanReceipt } = await import('../lib/ocr');
  await withFetch(
    async () => {
      throw netErr('ECONNREFUSED');
    },
    async (calls) => {
      await assert.rejects(scanReceipt(Buffer.from('x'), 'image/jpeg'), /Could not reach the OCR service/);
      assert.equal(calls(), 2);
    }
  );
});

test('ocr: no retry on 4xx or timeout', async () => {
  const { scanReceipt } = await import('../lib/ocr');
  await withFetch(
    async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }),
    async (calls) => {
      await assert.rejects(scanReceipt(Buffer.from('x'), 'image/jpeg'), /OCR service error \(401\): unauthorized/);
      assert.equal(calls(), 1);
    }
  );
  await withFetch(
    async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
    async (calls) => {
      await assert.rejects(scanReceipt(Buffer.from('x'), 'image/jpeg'), /timed out after 60s/);
      assert.equal(calls(), 1);
    }
  );
});

test('ocr: 503 while restarting is retried once', async () => {
  const { scanReceipt } = await import('../lib/ocr');
  await withFetch(
    async (n) =>
      n === 1 ? new Response('busy', { status: 503 }) : new Response(JSON.stringify(OK_BODY), { status: 200 }),
    async (calls) => {
      await scanReceipt(Buffer.from('x'), 'image/jpeg');
      assert.equal(calls(), 2);
    }
  );
});

// Run one at a time: the OCR tests swap globalThis.fetch.
(async () => {
  let passed = 0;
  let failed = 0;
  for (const [name, fn] of queue) {
    try {
      await fn();
      passed++;
      console.log(`ok - ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL - ${name}\n`, err);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
})();

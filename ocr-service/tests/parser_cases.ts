// Unit cases for lib/receiptParser on hand-written OCR rows.  Run: npx -y tsx ocr-service/tests/parser_cases.ts
import { parseNumber, parseReceipt, OcrLine } from '../../lib/receiptParser';

let fail = 0;
function check(label: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `  got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`);
}
const L = (text: string, conf = 0.98): OcrLine => ({ text, confidence: conf, min_confidence: conf, low_confidence: conf < 0.5 });
const items = (rows: OcrLine[]) => parseReceipt({ lines: rows }).items.map((i) => [i.name, i.quantity, i.unitPrice, i.lineTotal]);

check('25.000', parseNumber('25.000'), 25000);
check('25,000', parseNumber('25,000'), 25000);
check('Rp25.000', parseNumber('Rp25.000'), 25000);
check('Rp 1.250.000,00', parseNumber('Rp 1.250.000,00'), 1250000);
check('1,234.50', parseNumber('1,234.50'), 1234.5);
check('$3.49', parseNumber('$3.49'), 3.49);
check('(5.000)', parseNumber('(5.000)'), -5000);
check('abc', parseNumber('abc'), null);

check('2 x 15.000 30.000', items([L('Nasi Goreng 2 x 15.000 30.000')]), [['Nasi Goreng', 2, 15000, 30000]]);
check('2x15.000 no total', items([L('Nasi Goreng 2x15.000')]), [['Nasi Goreng', 2, 15000, 30000]]);
check('qty prefix 3 Item', items([L('3 Es Teh Manis Rp 15.000')]), [['Es Teh Manis', 3, 5000, 15000]]);
check('qty prefix 2x Item', items([L('2x Ayam Geprek 36.000')]), [['Ayam Geprek', 2, 18000, 36000]]);
check('suffix x2', items([L('Ayam Pop x2 44.000')]), [['Ayam Pop', 2, 22000, 44000]]);
check('@ unit', items([L('Kopi Susu 2 @25,000 50,000')]), [['Kopi Susu', 2, 25000, 50000]]);
check('unit+total infers qty', items([L('Sate Ayam 30.000 90.000')]), [['Sate Ayam', 3, 30000, 90000]]);
check('name then qty row', items([L('Es Jeruk'), L('3 x 8.000 24.000')]), [['Es Jeruk', 3, 8000, 24000]]);
check('keeps 5kg in name', items([L('Beras Pandan 5kg Rp 78.500')]), [['Beras Pandan 5kg', 1, 78500, 78500]]);
check('phone/date not items', items([L('Telp 021-555 1234'), L('12/03/2026 19:05'), L('Teh 5.000')]), [['Teh', 1, 5000, 5000]]);

const r = parseReceipt({
  lines: [L('Mie Goreng 25.000'), L('Es Teh 5.000', 0.42), L('Sub Total 30.000'), L('Service Charge 5% 1.500'), L('PB1 10% 3.000', 0.4),
    L('Diskon Member (2.000)'), L('Total Bayar Rp 34.500'), L('Tunai 50.000'), L('Kembali 15.500')],
});
check('summary fields', [r.subtotal, r.serviceAmount, r.taxAmount, r.total], [30000, 1500, 3000, 34500]);
check('low-confidence carried to item', r.items.map((i) => i.lowConfidence), [false, true]);
check('uncertain tax flagged', r.uncertain, { subtotal: false, tax: true, service: false, total: false });
const m = parseReceipt({ lines: [L('Bakso 10.000'), L('Teh 5.000'), L('SUBTOTAL 16.000'), L('TOTAL 16.000')] });
check('subtotal ≠ items → uncertain', m.uncertain.subtotal, true);
const q = parseReceipt({ lines: [L('Nasi 3 x 10.000 25.000')] });
check('qty×price mismatch flagged', [q.items[0].lowConfidence, !!q.items[0].reason], [true, true]);
const fb = parseReceipt({ lines: [L('Nasi 10.000')], fields: { total: { value: 10000, uncertain: true, reason: 'guess' } } });
check('falls back to OCR total, uncertain', [fb.total, fb.uncertain.total], [10000, true]);

console.log(fail ? `\n${fail} FAILED` : '\nall parser cases passed');
process.exit(fail ? 1 : 0);

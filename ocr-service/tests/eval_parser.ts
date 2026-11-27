// End-to-end check: image -> OCR service -> lib/receiptParser -> compare with ground truth.
// Usage (service running):  npx -y tsx ocr-service/tests/eval_parser.ts [--url http://127.0.0.1:8080] DIR [DIR...]
// A DIR with ground_truth.json is scored; without one, the parsed result is just printed.
import * as fs from 'fs';
import * as path from 'path';
import { parseReceipt, ParsedReceipt, OcrResult } from '../../lib/receiptParser';

interface GtItem { name: string; quantity: number; unitPrice: number; lineTotal: number }
interface Gt { items: GtItem[]; subtotal: number | null; taxAmount: number | null; serviceAmount: number | null; total: number | null }

const args = process.argv.slice(2);
let url = process.env.OCR_SERVICE_URL || 'http://127.0.0.1:8080';
const dirs: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--url') url = args[++i];
  else dirs.push(args[i]);
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

// share-format ground truth (tests/synthetic from make_synthetic.py): items are the rows between the dashed lines.
function fromLines(g: { lines: string[]; total: number; lang: string }): Gt {
  const money = (s: string) => (s.startsWith('$') ? Number(s.slice(1).replace(/,/g, '')) : Number(s.replace(/^Rp\s*/, '').replace(/\./g, '')));
  const rx = /^(.*?)\s+(Rp [\d.]+|\$[\d,.]+)$/;
  const dash = g.lines.map((l, i) => (/^-{5,}$/.test(l) ? i : -1)).filter((i) => i >= 0);
  const items: GtItem[] = [];
  for (const l of g.lines.slice(dash[0] + 1, dash[1])) {
    const m = l.match(rx);
    if (m) items.push({ name: m[1], quantity: 1, unitPrice: money(m[2]), lineTotal: money(m[2]) });
  }
  const find = (re: RegExp) => {
    const l = g.lines.find((x) => re.test(x));
    const m = l && l.match(rx);
    return m ? money(m[2]) : null;
  };
  return { items, subtotal: find(/^SUBTOTAL/), taxAmount: find(/^(PPN|TAX)/), serviceAmount: null, total: g.total };
}

function norm(s: string) { return s.toLowerCase().replace(/[^a-z0-9]/g, ''); }
function lev(a: string, b: string): number {
  const d: number[] = [];
  for (let j = 0; j <= b.length; j++) d[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}
function nameOk(a: string, b: string) {
  const x = norm(a), y = norm(b);
  return x === y || lev(x, y) <= Math.max(1, Math.floor(y.length * 0.15));
}
const eq = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 0.005);

async function ocr(file: string): Promise<OcrResult> {
  const res = await fetch(`${url}/ocr`, {
    method: 'POST',
    headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()], ...(process.env.OCR_SERVICE_TOKEN ? { Authorization: `Bearer ${process.env.OCR_SERVICE_TOKEN}` } : {}) },
    body: fs.readFileSync(file),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as OcrResult;
}

const T = { images: 0, gtItems: 0, itemsExact: 0, itemsNameOnly: 0, extra: 0, flaggedWrong: 0, wrongTotal: 0, flaggedItems: 0,
  fields: { subtotal: [0, 0], taxAmount: [0, 0], serviceAmount: [0, 0], total: [0, 0] } as Record<string, number[]>, allRight: 0 };

function score(file: string, r: ParsedReceipt, gt: Gt) {
  T.images++;
  const used = new Set<number>();
  const problems: string[] = [];
  let exact = 0;
  for (const g of gt.items) {
    T.gtItems++;
    const idx = r.items.findIndex((it, i) => !used.has(i) && nameOk(it.name, g.name));
    if (idx < 0) { problems.push(`missing "${g.name}"`); continue; }
    used.add(idx);
    const it = r.items[idx];
    if (it.quantity === g.quantity && eq(it.unitPrice, g.unitPrice) && eq(it.lineTotal, g.lineTotal)) { T.itemsExact++; exact++; }
    else {
      T.itemsNameOnly++;
      if (it.lowConfidence) T.flaggedWrong++; else T.wrongTotal++;
      problems.push(`"${g.name}" got ${it.quantity}×${it.unitPrice}=${it.lineTotal} want ${g.quantity}×${g.unitPrice}=${g.lineTotal}${it.lowConfidence ? ' (flagged)' : ''}`);
    }
  }
  r.items.forEach((it, i) => { if (it.lowConfidence) T.flaggedItems++; if (!used.has(i)) { T.extra++; problems.push(`extra "${it.name}" ${it.lineTotal}`); } });
  let fieldsOk = true;
  for (const k of ['subtotal', 'taxAmount', 'serviceAmount', 'total'] as const) {
    T.fields[k][1]++;
    if (eq(r[k], gt[k])) T.fields[k][0]++;
    else { fieldsOk = false; problems.push(`${k} got ${r[k]} want ${gt[k]}`); }
  }
  const all = fieldsOk && exact === gt.items.length && r.items.length === gt.items.length;
  if (all) T.allRight++;
  console.log(`${all ? 'OK  ' : 'FAIL'} ${file}${problems.length ? '  — ' + problems.join('; ') : ''}`);
}

(async () => {
  for (const dir of dirs) {
    const gtPath = path.join(dir, 'ground_truth.json');
    const gtAll = fs.existsSync(gtPath) ? JSON.parse(fs.readFileSync(gtPath, 'utf8')) : null;
    const files = fs.readdirSync(dir).filter((f) => MIME[path.extname(f).toLowerCase()]).sort();
    console.log(`\n== ${dir} (${files.length} images${gtAll ? '' : ', no ground truth'})`);
    for (const f of files) {
      let r: ParsedReceipt;
      try { r = parseReceipt(await ocr(path.join(dir, f))); } catch (e) { console.log(`ERR  ${f}: ${(e as Error).message}`); continue; }
      if (!gtAll) {
        console.log(`-- ${f}: ${r.items.length} items, subtotal ${r.subtotal}, tax ${r.taxAmount}, service ${r.serviceAmount}, total ${r.total}${r.uncertain.total ? ' (uncertain)' : ''}`);
        for (const it of r.items) console.log(`     ${it.lowConfidence ? '⚠' : ' '} ${it.quantity} × ${it.unitPrice} = ${it.lineTotal}  ${it.name}`);
        if (r.notes) console.log(`     notes: ${r.notes}`);
        continue;
      }
      const g = gtAll[f];
      if (!g) continue;
      score(f, r, g.items ? (g as Gt) : fromLines(g));
    }
  }
  if (T.images) {
    console.log(`\n== Summary over ${T.images} scored images`);
    console.log(`receipts fully correct (all items + all 4 summary fields): ${T.allRight}/${T.images}`);
    console.log(`items exactly right: ${T.itemsExact}/${T.gtItems}; found but numbers wrong: ${T.itemsNameOnly} (${T.flaggedWrong} of them flagged low-confidence); extra items: ${T.extra}`);
    for (const k of Object.keys(T.fields)) console.log(`${k}: ${T.fields[k][0]}/${T.fields[k][1]}`);
    console.log(`items flagged low-confidence: ${T.flaggedItems}`);
  }
})();

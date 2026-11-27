// Tests for lib/scanPick.ts (item picker allocation + "only selected" receipt check).
// Run: npm run test:pick
import assert from 'node:assert/strict';
import { addUnit, parsePicks, pickerLabels, rebalance, removeUnit, resolvePicks, selectPicked, splitEvenly, toBulkItems } from '../lib/scanPick';
import { parseReceiptData, reconcile } from '../lib/reconcile';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}
const sum = (a: Record<string, number>) => Object.values(a).reduce((s, n) => s + n, 0);

test('allocation always sums to quantity; me keeps the rest', () => {
  let a = rebalance({}, 3, 'me');
  assert.deepEqual(a, { me: 3 });
  a = addUnit(a, 'bob', 'me');
  a = addUnit(a, 'ann', 'me');
  assert.deepEqual(a, { me: 1, bob: 1, ann: 1 });
  a = addUnit(a, 'bob', 'me');
  assert.equal(a.me, 0);
  assert.deepEqual(addUnit(a, 'ann', 'me'), a, 'cannot give more than the amount');
  a = removeUnit(a, 'bob', 'me');
  assert.deepEqual(a, { me: 1, bob: 1, ann: 1 });
  assert.equal(sum(rebalance(a, 5, 'me')), 5);
  assert.deepEqual(rebalance({ me: 0, bob: 3 }, 2, 'me'), { me: 2 }, 'shrinking below others resets to me');
});

test('split evenly and bulk rows', () => {
  assert.deepEqual(splitEvenly(['a', 'b', 'c'], 4), { a: 2, b: 1, c: 1 });
  assert.equal(sum(splitEvenly(['a', 'b'], 1)), 1);
  assert.deepEqual(toBulkItems(' Nasi ', 25000, { a: 2, b: 0, c: 1 }), [
    { participantId: 'a', itemName: 'Nasi', price: 25000, quantity: 2 },
    { participantId: 'c', itemName: 'Nasi', price: 25000, quantity: 1 },
  ]);
});

const raw = {
  items: [
    { name: 'Nasi Goreng', quantity: 2, unitPrice: 25000, lineTotal: 50000 },
    { name: 'Es Teh', quantity: 3, unitPrice: 5000, lineTotal: 15000 },
    { name: 'Sate', quantity: 1, unitPrice: 30000, lineTotal: 30000 },
  ],
  subtotal: 95000,
  taxAmount: 9500,
  serviceAmount: null,
  total: 104500,
};
const receipt = parseReceiptData(raw)!;

test('legacy receipt (picked NULL) keeps all lines', () => {
  const s = selectPicked(receipt, 3, null);
  assert.equal(s.legacy, true);
  assert.equal(s.data, receipt);
});

test('nothing picked → nothing to check', () => {
  const s = selectPicked(receipt, 3, '[]');
  assert.equal(s.data, null);
  assert.equal(s.selectedLines, 0);
});

test('partial pick: unpicked lines never show; totals are skipped', () => {
  const picked = JSON.stringify([{ line: 0, name: 'Nasi Goreng', quantity: 2, unitPrice: 26000 }]);
  const s = selectPicked(receipt, 3, picked);
  assert.equal(s.partial, true);
  assert.equal(s.selectedLines, 1);
  assert.deepEqual(s.data!.items.map((i) => i.name), ['Nasi Goreng']);
  assert.equal(s.data!.subtotal, 52000);
  assert.equal(s.data!.taxAmount, null);
  assert.equal(s.data!.total, null);
  // Orders: Nasi split 1+1 between two people at the fixed price → no warnings at all.
  const orders = [
    { itemName: 'Nasi Goreng', quantity: 1, unitPrice: 26000, lineTotal: 26000 },
    { itemName: 'nasi goreng', quantity: 1, unitPrice: 26000, lineTotal: 26000 },
  ];
  assert.deepEqual(reconcile(s.data!, orders, 10, 0), []);
  // Unpicked "Es Teh"/"Sate" must not appear as missing.
  const w = reconcile(s.data!, orders.slice(0, 1), 10, 0);
  assert.ok(w.every((x) => !/Es Teh|Sate/.test(x.label)));
  assert.ok(w.some((x) => x.kind === 'item_qty'));
});

test('all lines picked keeps receipt tax/total; repeated picks aggregate', () => {
  const picked = [
    { line: 0, name: 'Nasi Goreng', quantity: 1, unitPrice: 25000 },
    { line: 0, name: 'Nasi Goreng', quantity: 1, unitPrice: 25000 },
    { line: 1, name: 'Es Teh', quantity: 3, unitPrice: 5000 },
    { line: 2, name: 'Sate', quantity: 1, unitPrice: 30000 },
  ];
  const s = selectPicked(receipt, 3, JSON.stringify(picked));
  assert.equal(s.partial, false);
  assert.equal(s.selectedLines, 3);
  assert.equal(s.data!.taxAmount, 9500);
  assert.equal(s.data!.total, 104500);
  const orders = picked.map((p) => ({ itemName: p.name, quantity: p.quantity, unitPrice: p.unitPrice, lineTotal: p.quantity * p.unitPrice }));
  assert.deepEqual(reconcile(s.data!, orders, 10, 0), []);
});

// --- Receipt check follows the current orders (edit / delete / split) ---
const kentangReceipt = parseReceiptData({
  items: [
    { name: 'Kentang Goreng', quantity: 2, unitPrice: 10000, lineTotal: 20000 },
    { name: 'Es Teh', quantity: 1, unitPrice: 5000, lineTotal: 5000 },
  ],
  subtotal: 25000, taxAmount: null, serviceAmount: null, total: 25000,
})!;
const ord = (id: string, itemName: string, quantity: number, unitPrice: number) => ({ id, itemName, quantity, unitPrice, lineTotal: quantity * unitPrice });

test('linked pick follows an edited order: qty 2 → 1 gives 1 vs 1, no difference', () => {
  const picked = JSON.stringify([{ line: 0, name: 'Kentang Goreng', quantity: 2, unitPrice: 10000, orderIds: ['o1'] }]);
  const orders = [ord('o1', 'Kentang Goreng', 1, 10000)];
  const s = selectPicked(kentangReceipt, 2, picked, orders);
  assert.equal(s.data!.items[0].quantity, 1);
  assert.equal(s.data!.subtotal, 10000);
  assert.deepEqual(reconcile(s.data!, orders, 0, 0), []);
});

test('linked pick follows edited price and name', () => {
  const picked = JSON.stringify([{ line: 0, name: 'Kentang Goreng', quantity: 2, unitPrice: 10000, orderIds: ['o1'] }]);
  const orders = [ord('o1', 'Kentang Goreng Besar', 2, 12000)];
  const s = selectPicked(kentangReceipt, 2, picked, orders);
  assert.deepEqual(s.data!.items, [{ name: 'Kentang Goreng Besar', quantity: 2, unitPrice: 12000, lineTotal: 24000 }]);
  assert.deepEqual(reconcile(s.data!, orders, 0, 0), []);
});

test('deleting the linked order un-picks the line (no "missing" warning)', () => {
  const picked = JSON.stringify([
    { line: 0, name: 'Kentang Goreng', quantity: 2, unitPrice: 10000, orderIds: ['o1'] },
    { line: 1, name: 'Es Teh', quantity: 1, unitPrice: 5000, orderIds: ['o2'] },
  ]);
  const orders = [ord('o2', 'Es Teh', 1, 5000)];
  const s = selectPicked(kentangReceipt, 2, picked, orders);
  assert.equal(s.selectedLines, 1);
  assert.equal(s.partial, true);
  assert.deepEqual(s.data!.items.map((i) => i.name), ['Es Teh']);
  assert.deepEqual(reconcile(s.data!, orders, 0, 0), []);
  // All linked orders gone → nothing left to check.
  assert.equal(selectPicked(kentangReceipt, 2, picked, []).data, null);
});

test('split pick: picked qty = sum of the linked orders\' current quantities', () => {
  const picked = JSON.stringify([{ line: 0, name: 'Kentang Goreng', quantity: 2, unitPrice: 10000, orderIds: ['a', 'b'] }]);
  const both = [ord('a', 'Kentang Goreng', 1, 10000), ord('b', 'Kentang Goreng', 1, 10000)];
  assert.equal(selectPicked(kentangReceipt, 2, picked, both).data!.items[0].quantity, 2);
  const edited = [ord('a', 'Kentang Goreng', 2, 10000), ord('b', 'Kentang Goreng', 1, 10000)];
  const s = selectPicked(kentangReceipt, 2, picked, edited);
  assert.equal(s.data!.items[0].quantity, 3);
  assert.equal(s.data!.subtotal, 30000);
  assert.deepEqual(reconcile(s.data!, edited, 0, 0), []);
  // One of the two deleted → only the remaining one counts.
  const one = [ord('b', 'Kentang Goreng', 1, 10000)];
  assert.equal(selectPicked(kentangReceipt, 2, picked, one).data!.items[0].quantity, 1);
});

test('manually typed order (not from a pick) still shows as not on the receipt', () => {
  const picked = JSON.stringify([{ line: 0, name: 'Kentang Goreng', quantity: 1, unitPrice: 10000, orderIds: ['o1'] }]);
  const orders = [ord('o1', 'Kentang Goreng', 1, 10000), ord('m1', 'Kentang Goreng', 1, 10000), ord('m2', 'Ayam Bakar', 1, 30000)];
  const s = selectPicked(kentangReceipt, 2, picked, orders);
  assert.equal(s.data!.items[0].quantity, 1); // the manual same-name order is NOT absorbed
  const w = reconcile(s.data!, orders, 0, 0);
  assert.ok(w.some((x) => x.kind === 'extra_order' && /Ayam Bakar/.test(x.label)));
  assert.ok(w.some((x) => x.kind === 'item_qty' && /Kentang/.test(x.label)));
});

test('older picks without orderIds follow same-name orders; kept as-is when none match', () => {
  const legacy = [
    { line: 0, name: 'Kentang Goreng', quantity: 1, unitPrice: 10000 },
    { line: 0, name: 'Kentang Goreng', quantity: 1, unitPrice: 10000 },
    { line: 1, name: 'Es Teh', quantity: 1, unitPrice: 5000 },
  ];
  const orders = [ord('x', 'kentang goreng', 1, 10000)];
  const r = resolvePicks(legacy, orders);
  assert.deepEqual(r, [
    { line: 0, name: 'kentang goreng', quantity: 1, unitPrice: 10000 },
    { line: 1, name: 'Es Teh', quantity: 1, unitPrice: 5000 },
  ]);
  // No orders given → stored picks unchanged (old behaviour).
  assert.deepEqual(resolvePicks(legacy, undefined), legacy);
  const s = selectPicked(kentangReceipt, 2, JSON.stringify(legacy), orders);
  assert.equal(s.data!.items.find((i) => /kentang/i.test(i.name))!.quantity, 1);
});

test('legacy receipt (picked NULL) unaffected by orders', () => {
  const s = selectPicked(kentangReceipt, 2, null, [ord('o1', 'Kentang Goreng', 1, 10000)]);
  assert.equal(s.legacy, true);
  assert.equal(s.data, kentangReceipt);
});

test('parsePicks keeps orderIds, drops junk ids', () => {
  assert.deepEqual(parsePicks('[{"line":0,"name":"a","quantity":1,"unitPrice":1,"orderIds":["x",3,"",null,"y"]}]'), [
    { line: 0, name: 'a', quantity: 1, unitPrice: 1, orderIds: ['x', 'y'] },
  ]);
});

test('picker labels reflect the search filter', () => {
  assert.deepEqual(pickerLabels(31, 31, ''), { heading: 'Pick an item (31 found)', placeholder: '— Choose an item —', noMatch: null });
  assert.equal(pickerLabels(31, 31, '   ', 2).heading, 'Pick an item (31 found, 2 added)');
  const m = pickerLabels(31, 3, ' goreng ');
  assert.equal(m.heading, 'Pick an item (3 of 31 match)');
  assert.equal(m.placeholder, '— Choose from 3 matches —');
  assert.equal(m.noMatch, null);
  assert.equal(pickerLabels(31, 1, 'teh').placeholder, '— Choose from 1 match —');
  const z = pickerLabels(31, 0, 'ya', 1);
  assert.equal(z.heading, 'Pick an item (0 of 31 match, 1 added)');
  assert.equal(z.placeholder, 'No items match "ya"');
  assert.equal(z.noMatch, 'No items match "ya"');
});

test('parsePicks tolerates junk', () => {
  assert.equal(parsePicks(null), null);
  assert.deepEqual(parsePicks('not json'), []);
  assert.deepEqual(parsePicks('[{"line":-1,"name":"x"},{"line":1,"name":""},{"line":2,"name":"ok","quantity":"2","unitPrice":"3"}]'), [
    { line: 2, name: 'ok', quantity: 2, unitPrice: 3 },
  ]);
});

console.log(`\n${passed} tests passed`);

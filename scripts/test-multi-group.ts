// One person in several sharing groups: per-person totals and join without overwriting a group.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { groupMembers, personTotals, sameGroup, type GroupBill } from '../lib/split';

const dir = mkdtempSync(join(tmpdir(), 'fs-multi-group-'));
process.env.TURSO_DATABASE_URL = `file:${join(dir, 'test.db')}`;
delete process.env.TURSO_AUTH_TOKEN;

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`ok - ${name}`);
  } catch (e) {
    failed++;
    console.log(`not ok - ${name}`);
    console.error(e);
  }
}
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.005, `${a} != ${b}`);
const fee = 1 + 11 / 100 + 5 / 100;

// Production session "Kebuli Jordan" (read-only copy of its data).
const kebuli: GroupBill[] = [
  { id: 'g1', name: 'Jonathan', partySize: 3, sharedNames: ['Jonathan', 'Fela Feli', 'Aileen'], subtotal: 547000, total: 547000 * fee },
  { id: 'g2', name: 'Ivan 1', partySize: 1, sharedNames: ['Ivan 1'], subtotal: 7000, total: 7000 * fee },
];
const sum = (xs: { total: number }[]) => xs.reduce((s, x) => s + x.total, 0);

function req(body: unknown) {
  return new Request('http://localhost/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as any;
}

async function main() {
  await test('example session as stored: 4 people, shares add up to the grand total', () => {
    const p = personTotals(kebuli);
    assert.deepEqual(p.map((x) => x.name), ['Jonathan', 'Fela Feli', 'Aileen', 'Ivan 1']);
    near(p[0].total, 211506.6667);
    near(p[1].total, 211506.6667);
    near(p[3].total, 8120);
    near(sum(p), 642640);
  });

  await test('Fela Feli in two groups: both shares summed, no double counting', () => {
    const groups: GroupBill[] = [kebuli[0], { ...kebuli[1], partySize: 2, sharedNames: ['Ivan 1', 'fela  feli'] }];
    const p = personTotals(groups);
    const fela = p.find((x) => x.name === 'Fela Feli')!;
    assert.equal(fela.shares.length, 2);
    near(fela.shares[0].total, 211506.6667);
    near(fela.shares[1].total, 4060);
    near(fela.total, 215566.6667);
    near(p.find((x) => x.name === 'Ivan 1')!.total, 4060);
    assert.equal(p.length, 4); // same person, not a 5th entry
    near(sum(p), 642640);
    near(sum(groups), 642640);
  });

  await test('host in two groups (e.g. a second group added under the same name)', () => {
    const groups: GroupBill[] = [
      kebuli[0],
      { id: 'g3', name: 'Jonathan', partySize: 2, sharedNames: ['Jonathan', 'Ivan 1'], subtotal: 20000, total: 20000 * fee },
      kebuli[1],
    ];
    const p = personTotals(groups);
    const jo = p.find((x) => x.name === 'Jonathan')!;
    assert.equal(jo.shares.length, 2);
    near(jo.total, 211506.6667 + 11600);
    near(p.find((x) => x.name === 'Ivan 1')!.total, 11600 + 8120);
    near(sum(p), sum(groups));
  });

  await test('older rows with missing names still split over the party size', () => {
    const g: GroupBill = { id: 'x', name: 'Bob', partySize: 3, sharedNames: [], subtotal: 300, total: 300 };
    assert.deepEqual(groupMembers(g), ['Bob', "Bob's guest 2", "Bob's guest 3"]);
    const p = personTotals([g]);
    assert.equal(p.length, 3);
    near(sum(p), 300);
    assert.deepEqual(groupMembers({ ...g, partySize: 2, sharedNames: ['Bob', 'Ann', 'Extra'] }), ['Bob', 'Ann']);
  });

  await test('sameGroup compares size and names (case/order-insensitive)', () => {
    const stored = { name: 'Jonathan', partySize: 3, sharedNames: ['Jonathan', 'Fela Feli', 'Aileen'] };
    assert.equal(sameGroup(stored, { partySize: 3, names: ['jonathan', 'Aileen', 'Fela Feli'] }), true);
    assert.equal(sameGroup(stored, { partySize: 2, names: ['Jonathan', 'Ivan'] }), false);
    assert.equal(sameGroup({ name: 'Ivan', partySize: 1, sharedNames: [] }, { partySize: 1, names: ['ivan'] }), true);
  });

  const sessions = await import('../app/api/sessions/route');
  const joinRoute = await import('../app/api/sessions/[id]/join/route');
  const { getDb } = await import('../lib/db');
  const rows = async (sid: string) =>
    (await getDb().execute({ sql: 'SELECT * FROM participants WHERE session_id = ? ORDER BY joined_at, rowid', args: [sid] })).rows as any[];

  const created = await (await sessions.POST(req({ name: 'Kebuli', hostName: 'Jonathan', partySize: 3, names: ['Jonathan', 'Fela Feli', 'Aileen'] }))).json();
  const sid = created.id;
  const ctx = { params: { id: sid } };

  await test('joining a different group under an existing name no longer overwrites it (409)', async () => {
    const res = await joinRoute.POST(req({ partySize: 2, names: ['Jonathan', 'Ivan'] }), ctx);
    assert.equal(res.status, 409);
    const d = await res.json();
    assert.equal(d.conflict, true);
    assert.match(d.error, /Fela Feli, Aileen/);
    const r = await rows(sid);
    assert.equal(r.length, 1);
    assert.equal(Number(r[0].party_size), 3); // group 1 intact
  });

  await test('"Continue as that" rejoins the existing row unchanged', async () => {
    const res = await joinRoute.POST(req({ partySize: 2, names: ['Jonathan', 'Ivan'], mode: 'rejoin' }), ctx);
    assert.equal(res.status, 200);
    const d = await res.json();
    assert.equal(d.id, created.host.id);
    assert.equal(d.isHost, true);
    assert.equal(d.partySize, 3);
    assert.equal(Number((await rows(sid))[0].party_size), 3);
  });

  await test('same group again rejoins directly (no prompt)', async () => {
    const res = await joinRoute.POST(req({ partySize: 3, names: ['Jonathan', 'Aileen', 'Fela Feli'] }), ctx);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).id, created.host.id);
  });

  await test('"Add as another sharing group" keeps group 1 and adds group 2', async () => {
    const res = await joinRoute.POST(req({ partySize: 2, names: ['Jonathan', 'Ivan'], mode: 'newGroup' }), ctx);
    assert.equal(res.status, 201);
    const d = await res.json();
    assert.notEqual(d.id, created.host.id);
    assert.equal(d.isHost, false);
    const r = await rows(sid);
    assert.equal(r.length, 2);
    assert.equal(r[0].shared_names, '["Jonathan","Fela Feli","Aileen"]');
    assert.equal(r[1].shared_names, '["Jonathan","Ivan"]');
    const s = (await getDb().execute({ sql: 'SELECT host_id FROM sessions WHERE id = ?', args: [sid] })).rows[0] as any;
    assert.equal(s.host_id, created.host.id); // host unchanged
  });

  await test('newGroup needs 2+ people; new names join as before', async () => {
    let res = await joinRoute.POST(req({ partySize: 1, name: 'Jonathan', mode: 'newGroup' }), ctx);
    assert.equal(res.status, 400);
    res = await joinRoute.POST(req({ partySize: 2, names: ['Fela Feli', 'Ivan'] }), ctx);
    assert.equal(res.status, 201); // Fela Feli has no row of her own: a new group, as before
    assert.equal((await rows(sid)).length, 3);
  });

  rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();

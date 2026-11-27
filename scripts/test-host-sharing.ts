// Host can share a menu like anyone else: create-session sharing, join, and self-edit of sharing.
// Runs the real route handlers against a throwaway local SQLite file.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseParty, parsePartyEdit, partySizeOf, resizeNames, sharingNameErrors, OWN_NAME_ERROR, DUPLICATE_NAME_ERROR } from '../lib/party';
import { groupDisplayName, groupMembers, ownerOnce, personTotals } from '../lib/split';

const dir = mkdtempSync(join(tmpdir(), 'fs-host-share-'));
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

function req(body: unknown) {
  return new Request('http://localhost/x', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as any;
}

async function main() {
  await test('parseParty: alone, shared, errors; old clients (no partySize) = alone', () => {
    assert.deepEqual(parseParty({ name: ' Jo ' }), { partySize: 1, names: ['Jo'], sharedNamesJson: null });
    assert.deepEqual(parseParty({ partySize: 2, names: ['Jo', ' Ana '] }), {
      partySize: 2, names: ['Jo', 'Ana'], sharedNamesJson: '["Jo","Ana"]',
    });
    assert.ok('error' in parseParty({ partySize: 3, names: ['Jo', 'Ana'] }));
    assert.ok('error' in parseParty({ partySize: 0, name: 'Jo' }));
    assert.ok('error' in parseParty({ partySize: 51, name: 'Jo' }));
    assert.ok('error' in parseParty({}));
  });

  await test('parsePartyEdit keeps the participant\'s own name first', () => {
    const r = parsePartyEdit('Host', { partySize: 2, names: ['Someone Else', 'Ana'] });
    assert.ok(!('error' in r));
    assert.deepEqual((r as any).names, ['Host', 'Ana']);
    assert.deepEqual((parsePartyEdit('Host', { partySize: 1 }) as any).names, ['Host']);
  });

  await test('form helpers', () => {
    assert.equal(partySizeOf('alone', '9'), 1);
    assert.equal(partySizeOf('shared', ''), 2);
    assert.equal(partySizeOf('shared', '99'), 50);
    assert.deepEqual(resizeNames(['a'], 3), ['a', '', '']);
    assert.deepEqual(resizeNames(['a', 'b'], 1), ['a']);
  });


  await test('sharingNameErrors flags own name and duplicates (case/space-insensitive)', () => {
    assert.deepEqual(sharingNameErrors('Jonathan', ['Ana', 'Budi']), [null, null]);
    assert.deepEqual(sharingNameErrors('Jonathan', [' jonathan ', 'Ana']), [OWN_NAME_ERROR, null]);
    assert.deepEqual(sharingNameErrors('Jonathan', ['JONATHAN', 'Ana', 'ana ', 'Fela  Feli', 'fela feli']),
      [OWN_NAME_ERROR, null, DUPLICATE_NAME_ERROR, null, DUPLICATE_NAME_ERROR]);
    assert.deepEqual(sharingNameErrors('Jonathan', ['', 'Ana']), [null, null]);
    assert.deepEqual(sharingNameErrors('', ['Ana', '']), [null, null]);
  });

  await test('parseParty / parsePartyEdit refuse own name or a repeated name (seat count must stay right)', () => {
    assert.ok('error' in parseParty({ partySize: 3, names: ['Jonathan', 'jonathan', 'Ana'] }));
    assert.ok('error' in parseParty({ partySize: 3, names: ['Jonathan', 'Ana', ' ANA'] }));
    assert.ok('error' in parsePartyEdit('Jonathan', { partySize: 2, names: ['x', 'Jonathan'] }));
    assert.ok(!('error' in parseParty({ partySize: 3, names: ['Jonathan', 'Ivan1', 'Ivan2'] })));
  });

  await test('saved data with the owner typed twice shows the owner once; money still splits by seat count', () => {
    // Shape of session 4ba32ec0…: host typed his own name in the first "who else" field.
    const shared = ['Jonathan', 'Jonathan', 'Ian', 'Yona', 'Ivan1', 'Ivan2', 'Shan', 'Louis', 'Fela', 'Feli'];
    assert.deepEqual(ownerOnce('Jonathan', shared), ['Jonathan', 'Ian', 'Yona', 'Ivan1', 'Ivan2', 'Shan', 'Louis', 'Fela', 'Feli']);
    assert.equal(groupDisplayName('Jonathan', 10, shared), 'Jonathan, Ian, Yona, Ivan1, Ivan2, Shan, Louis, Fela, Feli + 1 unnamed seat');
    assert.equal(groupDisplayName('jonathan', 10, ['JONATHAN ', ...shared.slice(1)]).toLowerCase().split('jonathan').length - 1, 1);
    assert.equal(groupDisplayName('Ana', 2, ['Ana', 'Budi']), 'Ana, Budi');
    assert.equal(groupDisplayName('Ana', 1, ['Ana']), 'Ana');
    const g = { id: 'g1', name: 'Jonathan', partySize: 10, sharedNames: shared, subtotal: 506000 - 7000, total: (506000 - 7000) * 1.16 };
    const solo = { id: 'g2', name: 'Ivan 1', partySize: 1, sharedNames: [], subtotal: 7000, total: 7000 * 1.16 };
    assert.equal(groupMembers(g).length, 10);
    const people = personTotals([g, solo]);
    const jon = people.filter((p) => p.key === 'jonathan');
    assert.equal(jon.length, 1);
    assert.equal(jon[0].shares.length, 1);
    assert.ok(Math.abs(jon[0].total - g.total / 10) < 1e-6, 'Jonathan pays one seat, not two');
    const sum = people.reduce((s, p) => s + p.total, 0);
    assert.ok(Math.abs(sum - (g.total + solo.total)) < 1e-6, 'per-person totals still add up to the grand total');
  });

  const sessions = await import('../app/api/sessions/route');
  const joinRoute = await import('../app/api/sessions/[id]/join/route');
  const partRoute = await import('../app/api/sessions/[id]/participants/[participantId]/route');
  const { getDb } = await import('../lib/db');
  const row = async (id: string) =>
    (await getDb().execute({ sql: 'SELECT * FROM participants WHERE id = ?', args: [id] })).rows[0] as any;

  let sessionId = '';
  let hostId = '';

  await test('host can create a session already sharing a menu', async () => {
    const res = await sessions.POST(req({ name: 'Lunch', hostName: 'Jonathan', partySize: 2, names: ['ignored', 'Ana'] }));
    assert.equal(res.status, 201);
    const d = await res.json();
    sessionId = d.id;
    hostId = d.host.id;
    assert.equal(d.host.isHost, true);
    assert.equal(d.host.partySize, 2);
    assert.deepEqual(d.host.sharedNames, ['Jonathan', 'Ana']);
    const r = await row(hostId);
    assert.equal(Number(r.party_size), 2);
    assert.equal(r.shared_names, '["Jonathan","Ana"]');
    assert.equal(r.name, 'Jonathan');
  });

  await test('old create request (no partySize) still makes the host order alone', async () => {
    const res = await sessions.POST(req({ name: 'Old', hostName: 'Bob' }));
    assert.equal(res.status, 201);
    const d = await res.json();
    assert.equal(d.host.partySize, 1);
    const r = await row(d.host.id);
    assert.equal(Number(r.party_size), 1);
    assert.equal(r.shared_names, null);
  });

  let guestId = '';
  await test('guests still join alone or shared (unchanged)', async () => {
    const res = await joinRoute.POST(req({ partySize: 2, names: ['Cici', 'Dodi'] }), { params: { id: sessionId } });
    assert.equal(res.status, 201);
    const d = await res.json();
    guestId = d.id;
    assert.equal(d.isHost, false);
    assert.deepEqual(d.sharedNames, ['Cici', 'Dodi']);
  });

  await test('host can change their own sharing after joining (alone → 3 people → alone)', async () => {
    const ctx = { params: { id: sessionId, participantId: hostId } };
    let res = await partRoute.PATCH(req({ requesterId: hostId, partySize: 3, names: ['Jonathan', 'Ana', 'Budi'] }), ctx);
    assert.equal(res.status, 200);
    let d = await res.json();
    assert.equal(d.isHost, true);
    assert.deepEqual(d.sharedNames, ['Jonathan', 'Ana', 'Budi']);
    assert.equal(Number((await row(hostId)).party_size), 3);
    res = await partRoute.PATCH(req({ requesterId: hostId, partySize: 1, names: ['Jonathan'] }), ctx);
    d = await res.json();
    assert.equal(d.partySize, 1);
    const r = await row(hostId);
    assert.equal(Number(r.party_size), 1);
    assert.equal(r.shared_names, null);
    // Host status untouched.
    const s = (await getDb().execute({ sql: 'SELECT host_id FROM sessions WHERE id = ?', args: [sessionId] })).rows[0] as any;
    assert.equal(s.host_id, hostId);
  });

  await test('guests can edit their own sharing too', async () => {
    const res = await partRoute.PATCH(req({ requesterId: guestId, partySize: 1, names: ['Cici'] }), { params: { id: sessionId, participantId: guestId } });
    assert.equal(res.status, 200);
    assert.equal(Number((await row(guestId)).party_size), 1);
  });

  await test('nobody (not even the host) can edit someone else\'s sharing', async () => {
    let res = await partRoute.PATCH(req({ requesterId: hostId, partySize: 2, names: ['Cici', 'X'] }), { params: { id: sessionId, participantId: guestId } });
    assert.equal(res.status, 403);
    res = await partRoute.PATCH(req({ requesterId: guestId, partySize: 2, names: ['Jonathan', 'X'] }), { params: { id: sessionId, participantId: hostId } });
    assert.equal(res.status, 403);
    assert.equal(Number((await row(guestId)).party_size), 1);
  });

  await test('edit validates names and refuses banned names and closed sessions', async () => {
    const ctx = { params: { id: sessionId, participantId: hostId } };
    let res = await partRoute.PATCH(req({ requesterId: hostId, partySize: 3, names: ['Jonathan', 'Ana'] }), ctx);
    assert.equal(res.status, 400);
    await getDb().execute({ sql: "INSERT INTO session_bans (id, session_id, name) VALUES ('b1', ?, 'Troll')", args: [sessionId] });
    res = await partRoute.PATCH(req({ requesterId: hostId, partySize: 2, names: ['Jonathan', 'troll'] }), ctx);
    assert.equal(res.status, 403);
    await getDb().execute({ sql: 'UPDATE sessions SET is_closed = 1 WHERE id = ?', args: [sessionId] });
    res = await partRoute.PATCH(req({ requesterId: hostId, partySize: 2, names: ['Jonathan', 'Ana'] }), ctx);
    assert.equal(res.status, 403);
  });

  rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main();

// Selection-logic test for lib/attachmentCleanup.ts.
// Run: npm run test:cleanup   (npx -y tsx scripts/test-attachment-cleanup.ts)
import assert from 'node:assert/strict';
import {
  CleanupCandidate,
  cutoffFor,
  parseDbTime,
  selectAttachmentsToDelete,
} from '../lib/attachmentCleanup';

const now = new Date('2026-10-29T12:00:00Z');
let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

function pad(n: number) {
  return String(n).padStart(3, '0');
}
function row(id: string, created: string, sessionCreated: string | null, event: string | null = null): CleanupCandidate {
  return { id, created_at: created, session_created_at: sessionCreated, session_event_time: event };
}

test('parses SQLite UTC and ISO timestamps', () => {
  assert.equal(parseDbTime('2026-08-29 12:00:00'), Date.parse('2026-08-29T12:00:00Z'));
  assert.equal(parseDbTime('2026-08-29T19:00'), Date.parse('2026-08-29T19:00:00Z'));
  assert.equal(parseDbTime('2026-08-29T12:00:00+07:00'), Date.parse('2026-08-29T05:00:00Z'));
  assert.equal(parseDbTime('garbage'), null);
  assert.equal(parseDbTime(null), null);
});

test('cutoff is 2 calendar months back', () => {
  assert.equal(new Date(cutoffFor(now)).toISOString(), '2026-08-29T12:00:00.000Z');
});

test('expires photos of sessions older than 2 months, keeps newer ones', () => {
  const sel = selectAttachmentsToDelete(
    [
      row('old', '2026-08-01 10:00:00', '2026-08-01 09:00:00'),
      row('edge-keep', '2026-08-29 12:00:00', '2026-08-29 12:00:00'),
      row('new', '2026-10-01 10:00:00', '2026-10-01 09:00:00'),
    ],
    now
  );
  assert.deepEqual(sel.expired, ['old']);
  assert.deepEqual(sel.overflow, []);
  assert.equal(sel.remainingAfter, 2);
});

test('later event_time keeps an old session alive', () => {
  const sel = selectAttachmentsToDelete(
    [row('planned', '2026-07-01 10:00:00', '2026-07-01 09:00:00', '2026-10-20T19:00')],
    now
  );
  assert.deepEqual(sel.expired, []);
});

test('missing session falls back to attachment created_at', () => {
  const sel = selectAttachmentsToDelete(
    [row('orphan-old', '2026-06-01 10:00:00', null), row('orphan-new', '2026-10-28 10:00:00', null)],
    now
  );
  assert.deepEqual(sel.expired, ['orphan-old']);
});

test('no overflow below 190', () => {
  const rows = Array.from({ length: 189 }, (_, i) => row(`p${pad(i)}`, new Date(Date.parse('2026-10-01T00:00:00Z') + i * 60_000).toISOString(), '2026-10-01 00:00:00'));
  const sel = selectAttachmentsToDelete(rows, now);
  assert.equal(sel.overflow.length, 0);
  assert.equal(sel.remainingAfter, 189);
});

test('at 190 deletes oldest until 180 remain', () => {
  const rows: CleanupCandidate[] = [];
  for (let i = 0; i < 190; i++) {
    const t = new Date(Date.parse('2026-10-01T00:00:00Z') + i * 60_000).toISOString();
    rows.push(row(`p${pad(i)}`, t, '2026-10-01 00:00:00'));
  }
  rows.reverse(); // input order must not matter
  const sel = selectAttachmentsToDelete(rows, now);
  assert.equal(sel.overflow.length, 10);
  assert.deepEqual(sel.overflow, Array.from({ length: 10 }, (_, i) => `p${pad(i)}`));
  assert.equal(sel.remainingAfter, 180);
});

test('expired photos are removed first; cap applies to what is left', () => {
  const rows: CleanupCandidate[] = [];
  for (let i = 0; i < 15; i++) rows.push(row(`old${pad(i)}`, '2026-07-01 00:00:00', '2026-07-01 00:00:00'));
  for (let i = 0; i < 192; i++) {
    const t = new Date(Date.parse('2026-10-01T00:00:00Z') + i * 60_000).toISOString();
    rows.push(row(`n${pad(i)}`, t, '2026-10-01 00:00:00'));
  }
  const sel = selectAttachmentsToDelete(rows, now);
  assert.equal(sel.expired.length, 15);
  assert.equal(sel.overflow.length, 12); // 192 kept → trim to 180
  assert.deepEqual(sel.overflow, Array.from({ length: 12 }, (_, i) => `n${pad(i)}`));
  assert.equal(sel.remainingAfter, 180);
});

test('185 left after expiry is under the 190 trigger: no trim', () => {
  const rows: CleanupCandidate[] = [];
  for (let i = 0; i < 15; i++) rows.push(row(`old${pad(i)}`, '2026-07-01 00:00:00', '2026-07-01 00:00:00'));
  for (let i = 0; i < 185; i++) rows.push(row(`n${pad(i)}`, '2026-10-01 00:00:00', '2026-10-01 00:00:00'));
  const sel = selectAttachmentsToDelete(rows, now);
  assert.equal(sel.expired.length, 15);
  assert.equal(sel.overflow.length, 0);
  assert.equal(sel.remainingAfter, 185);
});

test('idempotent: re-running on the survivors selects nothing', () => {
  const rows: CleanupCandidate[] = [];
  for (let i = 0; i < 195; i++) {
    const t = new Date(Date.parse('2026-10-01T00:00:00Z') + i * 60_000).toISOString();
    rows.push(row(`p${pad(i)}`, t, '2026-10-01 00:00:00'));
  }
  const first = selectAttachmentsToDelete(rows, now);
  const gone = new Set(first.expired.concat(first.overflow));
  const second = selectAttachmentsToDelete(rows.filter((r) => !gone.has(r.id)), now);
  assert.deepEqual(second.expired, []);
  assert.deepEqual(second.overflow, []);
});

console.log(`\n${passed} tests passed`);

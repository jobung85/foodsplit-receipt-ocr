// Automatic clean-up of session photo attachments.
//
// Rules (see README → "Automatic photo clean-up"):
//  1. Age: a photo is deleted once its session is older than 2 calendar months.
//     The session's age is measured from the LATER of the session's created_at and its
//     event_time (so a session planned far ahead keeps its photos until 2 months after the
//     event). If the session row no longer exists, the photo's own created_at is used.
//  2. Total cap: when the whole app holds 190 or more photos (after rule 1), the oldest
//     photos (by upload time) are deleted until 180 remain, so the total stays under 200.
//
// The file in storage (Vercel Blob via del(), or S3) is deleted first; the DB row is removed
// only when that succeeded, so a failed delete is retried on the next run. Deleting an
// already-missing object succeeds on both backends, which makes every run idempotent.
import { getDb, initSchema } from '@/lib/db';
import { deleteImageStrict } from '@/lib/storage';

export const MAX_AGE_MONTHS = 2;
export const CAP_HIGH_WATER = 190; // start trimming when the total reaches this
export const CAP_LOW_WATER = 180; // ...and trim down to this
export const HARD_LIMIT = 200; // never store this many

export interface CleanupCandidate {
  id: string;
  created_at: string | null; // attachment upload time
  session_created_at: string | null; // null when the session row is missing
  session_event_time: string | null;
}

export interface CleanupSelection {
  expired: string[]; // ids, oldest first
  overflow: string[]; // ids, oldest first
  remainingAfter: number; // photos left if every delete succeeds
}

/** Parse SQLite `datetime('now')` ("YYYY-MM-DD HH:MM:SS", UTC) or ISO strings. */
export function parseDbTime(value: string | null | undefined): number | null {
  if (!value) return null;
  let s = String(value).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) s = s.replace(' ', 'T');
  // No zone given (SQLite timestamps, <input type="datetime-local"> values): treat as UTC.
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/.test(s)) {
    s = s.length === 10 ? `${s}T00:00:00Z` : `${s}Z`;
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

export function cutoffFor(now: Date, months = MAX_AGE_MONTHS): number {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.getTime();
}

/** The timestamp a photo's age is measured from (see rule 1). */
export function sessionReferenceTime(c: CleanupCandidate): number | null {
  const attachment = parseDbTime(c.created_at);
  if (c.session_created_at === null && c.session_event_time === null) return attachment;
  const created = parseDbTime(c.session_created_at);
  const event = parseDbTime(c.session_event_time);
  const known = [created, event].filter((t): t is number => t !== null);
  return known.length ? Math.max.apply(null, known) : attachment;
}

function byAgeAsc(a: CleanupCandidate, b: CleanupCandidate): number {
  const ta = parseDbTime(a.created_at) ?? 0;
  const tb = parseDbTime(b.created_at) ?? 0;
  return ta - tb || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Pure selection logic: which photos to delete. */
export function selectAttachmentsToDelete(
  rows: CleanupCandidate[],
  now: Date = new Date(),
  opts: { maxAgeMonths?: number; highWater?: number; lowWater?: number } = {}
): CleanupSelection {
  const highWater = opts.highWater ?? CAP_HIGH_WATER;
  const lowWater = opts.lowWater ?? CAP_LOW_WATER;
  const cutoff = cutoffFor(now, opts.maxAgeMonths ?? MAX_AGE_MONTHS);

  const sorted = rows.slice().sort(byAgeAsc);
  const expired: string[] = [];
  const kept: CleanupCandidate[] = [];
  for (const r of sorted) {
    const ref = sessionReferenceTime(r);
    if (ref !== null && ref < cutoff) expired.push(r.id);
    else kept.push(r);
  }

  const overflow: string[] = [];
  if (kept.length >= highWater) {
    const excess = kept.length - lowWater;
    for (let i = 0; i < excess; i++) overflow.push(kept[i].id);
  }

  return { expired, overflow, remainingAfter: kept.length - overflow.length };
}

export interface CleanupResult {
  scanned: number;
  expired: number;
  overflow: number;
  deleted: number;
  failed: number;
  remaining: number;
}

/** Load every attachment, delete what the rules select, and log the counts. */
export async function runAttachmentCleanup(reason: string, now: Date = new Date()): Promise<CleanupResult> {
  const db = getDb();
  await initSchema();

  const res = await db.execute(`
    SELECT a.id, a.url, a.pathname, a.created_at,
           s.created_at AS session_created_at, s.event_time AS session_event_time,
           s.id AS session_exists
    FROM session_attachments a
    LEFT JOIN sessions s ON s.id = a.session_id
  `);

  const byId: Record<string, { url: string; pathname: string }> = {};
  const rows: CleanupCandidate[] = res.rows.map((r) => {
    const id = String(r.id);
    byId[id] = { url: String(r.url ?? ''), pathname: String(r.pathname ?? '') };
    const exists = r.session_exists !== null && r.session_exists !== undefined;
    return {
      id,
      created_at: r.created_at == null ? null : String(r.created_at),
      // Missing session: both null → falls back to the photo's created_at.
      session_created_at: exists ? (r.session_created_at == null ? '' : String(r.session_created_at)) : null,
      session_event_time: exists && r.session_event_time != null ? String(r.session_event_time) : null,
    };
  });

  const sel = selectAttachmentsToDelete(rows, now);
  let deleted = 0;
  let failed = 0;
  for (const id of sel.expired.concat(sel.overflow)) {
    const target = byId[id];
    try {
      await deleteImageStrict(target.url || target.pathname);
    } catch (err) {
      failed++;
      console.error(`[attachment-cleanup] storage delete failed for ${id}; row kept for retry`, err);
      continue;
    }
    await db.execute({ sql: 'DELETE FROM session_attachments WHERE id = ?', args: [id] });
    deleted++;
  }

  const result: CleanupResult = {
    scanned: rows.length,
    expired: sel.expired.length,
    overflow: sel.overflow.length,
    deleted,
    failed,
    remaining: rows.length - deleted,
  };
  console.log(`[attachment-cleanup] ${reason}: ${JSON.stringify(result)}`);
  return result;
}

// "Ordering alone" vs "sharing a menu" for one participant row. Shared by the create-session,
// join and edit-sharing routes so the host (created with the session) gets the same options
// as people who join later.

export const MAX_PARTY = 50;

export type PartyResult = { partySize: number; names: string[]; sharedNamesJson: string | null } | { error: string };

/**
 * Validate `{ partySize, names | name }`. partySize 1 → one name (ordering alone);
 * partySize 2–50 → exactly that many non-empty names, the first being the participant.
 * Missing partySize means 1, so old clients keep working.
 */
export function parseParty(body: { partySize?: unknown; name?: unknown; names?: unknown }): PartyResult {
  let partySize = Number(body.partySize ?? 1);
  if (!Number.isFinite(partySize) || partySize < 1 || partySize > MAX_PARTY) {
    return { error: `partySize must be between 1 and ${MAX_PARTY}` };
  }
  partySize = Math.floor(partySize);

  let raw: string[] = [];
  if (Array.isArray(body.names)) {
    raw = body.names.map((n) => (typeof n === 'string' ? n.trim() : '')).filter(Boolean);
  } else if (typeof body.name === 'string' && body.name.trim()) {
    raw = [body.name.trim()];
  }

  if (partySize === 1) {
    if (raw.length === 0) return { error: 'Name is required' };
    return { partySize: 1, names: [raw[0]], sharedNamesJson: null };
  }
  if (raw.length !== partySize) {
    return { error: `Enter exactly ${partySize} names (one for each person sharing the menu).` };
  }
  const nameErrors = sharingNameErrors(raw[0], raw.slice(1));
  const firstError = nameErrors.find(Boolean);
  if (firstError) {
    return { error: `${firstError} Each person sharing the menu must be listed once (you're counted already).` };
  }
  return { partySize, names: raw, sharedNamesJson: JSON.stringify(raw) };
}

/**
 * Editing an existing participant's sharing (PATCH /participants/[id]). `names` is the full list;
 * the first entry is always forced to the participant's current name, so their row name and
 * identity never change through this route.
 */
export function parsePartyEdit(currentName: string, body: { partySize?: unknown; names?: unknown }): PartyResult {
  const list = Array.isArray(body.names) ? body.names.slice(1) : [];
  return parseParty({ partySize: body.partySize, names: [currentName, ...list] });
}

/** Grow/shrink a list of name inputs to `n`, keeping what was typed. */
export function resizeNames(prev: string[], n: number): string[] {
  const size = Math.max(0, Math.floor(n));
  if (prev.length === size) return prev;
  if (prev.length < size) return [...prev, ...Array(size - prev.length).fill('')];
  return prev.slice(0, size);
}

/** Party size for the sharing form: 1 when alone, else the typed size clamped to 2–50. */
export function partySizeOf(mode: 'alone' | 'shared', sizeInput: string): number {
  return mode === 'alone' ? 1 : Math.min(MAX_PARTY, Math.max(2, parseInt(sizeInput, 10) || 2));
}

/** Case/whitespace-insensitive key for comparing names typed by people. */
export function nameKey(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export const OWN_NAME_ERROR = "That's you, you're already counted.";
export const DUPLICATE_NAME_ERROR = 'This name is already listed.';

/**
 * Per-field problems with the "who else is sharing" names: a name equal to the participant's own
 * name (they're already a seat) or repeated among the others. Empty fields aren't flagged here.
 * Returns one entry per field: an error message or null.
 */
export function sharingNameErrors(ownName: string, others: string[]): (string | null)[] {
  const own = nameKey(ownName || '');
  const seen = new Set<string>();
  return others.map((n) => {
    const k = nameKey(n || '');
    if (!k) return null;
    if (own && k === own) return OWN_NAME_ERROR;
    if (seen.has(k)) return DUPLICATE_NAME_ERROR;
    seen.add(k);
    return null;
  });
}

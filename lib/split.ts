// Per-person totals across sharing groups. A "group" is one participant row: it orders as one
// menu and its total is split equally among its party (lib/party.ts). The same person may be
// listed in several groups (e.g. a big shared dish with friends and a drink with someone else),
// so a person's total is the sum of their equal share in every group they're in.
// Pure: shared by the Bill Summary and tests.

export interface GroupBill {
  id: string;
  /** Row name (the person who joined / owns the group). */
  name: string;
  partySize: number;
  /** Names stored with the group; may be empty/short for older rows. */
  sharedNames: string[];
  /** Group subtotal before tax/service. */
  subtotal: number;
  /** Group total including tax/service. */
  total: number;
}

export interface PersonShare {
  groupId: string;
  /** "Jonathan, Fela Feli, Aileen" or the solo name. */
  groupLabel: string;
  partySize: number;
  subtotal: number;
  total: number;
}

export interface PersonTotal {
  key: string;
  name: string;
  subtotal: number;
  total: number;
  shares: PersonShare[];
}

export function personKey(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Members of a group, one entry per seat; unnamed seats get a placeholder tied to the group. */
export function groupMembers(g: GroupBill): string[] {
  const size = Math.max(1, Math.floor(g.partySize || 1));
  if (size === 1) return [g.name];
  const named = ownerOnce(g.name, g.sharedNames).slice(0, size);
  if (!named.length) named.push(g.name);
  const out = [...named];
  for (let i = out.length; i < size; i++) out.push(`${g.name}'s guest ${i + 1}`);
  return out;
}

/**
 * Stored names with the owner listed once. Older rows could hold the owner twice (the owner typed
 * their own name in a "who else" field); the extra copy is dropped here so they aren't shown or
 * charged twice. The seat itself stays (split is by partySize) and shows as an unnamed seat.
 */
export function ownerOnce(owner: string, names: string[]): string[] {
  const ownKey = personKey(owner || '');
  let ownerSeen = false;
  const out: string[] = [];
  for (const raw of names) {
    const n = (raw || '').trim();
    if (!n) continue;
    if (ownKey && personKey(n) === ownKey) {
      if (ownerSeen) continue;
      ownerSeen = true;
    }
    out.push(n);
  }
  return out;
}

/** Group card title: names (owner once) plus a note for seats without a name. */
export function groupDisplayName(owner: string, partySize: number, sharedNames: string[]): string {
  const size = Math.max(1, Math.floor(partySize || 1));
  if (size === 1) return owner;
  const names = ownerOnce(owner, sharedNames).slice(0, size);
  if (!names.length) return owner;
  const unnamed = size - names.length;
  return names.join(', ') + (unnamed > 0 ? ` + ${unnamed} unnamed seat${unnamed > 1 ? 's' : ''}` : '');
}

export function groupLabel(g: GroupBill): string {
  return Math.max(1, g.partySize) > 1 ? groupMembers(g).join(', ') : g.name;
}

/**
 * Sum each person's share over every group they belong to. Order: first appearance.
 * Every seat of every group gets total/partySize, so the person totals add up to the sum of the
 * group totals (the grand total) — nothing is counted twice or dropped.
 */
export function personTotals(groups: GroupBill[]): PersonTotal[] {
  const map = new Map<string, PersonTotal>();
  for (const g of groups) {
    const members = groupMembers(g);
    const size = members.length;
    const label = groupLabel(g);
    for (const m of members) {
      const key = personKey(m);
      let p = map.get(key);
      if (!p) {
        p = { key, name: m, subtotal: 0, total: 0, shares: [] };
        map.set(key, p);
      }
      const existing = p.shares.find((s) => s.groupId === g.id);
      if (existing) {
        // Same name listed twice in one group: two seats, two shares.
        existing.subtotal += g.subtotal / size;
        existing.total += g.total / size;
      } else {
        p.shares.push({ groupId: g.id, groupLabel: label, partySize: size, subtotal: g.subtotal / size, total: g.total / size });
      }
      p.subtotal += g.subtotal / size;
      p.total += g.total / size;
    }
  }
  return Array.from(map.values());
}

/** True when the stored group matches a join request (same size and same names). */
export function sameGroup(
  stored: { partySize: number; sharedNames: string[]; name: string },
  req: { partySize: number; names: string[] }
): boolean {
  if (Math.max(1, stored.partySize) !== req.partySize) return false;
  if (req.partySize === 1) return true;
  const a = (stored.sharedNames.length ? stored.sharedNames : [stored.name]).map(personKey).sort();
  const b = req.names.map(personKey).sort();
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

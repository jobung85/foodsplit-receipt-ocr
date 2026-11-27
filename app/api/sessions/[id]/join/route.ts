import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { v4 as uuidv4 } from 'uuid';
import { parseParty } from '@/lib/party';
import { sameGroup } from '@/lib/split';

function storedNames(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && !!n.trim()) : [];
  } catch {
    return [];
  }
}

interface Params {
  params: { id: string };
}

async function isNameBanned(db: ReturnType<typeof getDb>, sessionId: string, name: string) {
  const result = await db.execute({
    sql: 'SELECT id FROM session_bans WHERE session_id = ? AND LOWER(name) = LOWER(?)',
    args: [sessionId, name.trim()],
  });
  return result.rows.length > 0;
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json();
    const party = parseParty(body);
    if ('error' in party) {
      return NextResponse.json({ error: party.error }, { status: 400 });
    }
    const { partySize, names, sharedNamesJson } = party;
    const primaryName = names[0];

    const db = getDb();
    await initSchema();

    const sessionResult = await db.execute({
      sql: 'SELECT * FROM sessions WHERE id = ?',
      args: [params.id],
    });

    if (sessionResult.rows.length === 0) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const session = sessionResult.rows[0];

    if (session.is_closed) {
      return NextResponse.json({ error: 'This session has been closed by the host.' }, { status: 403 });
    }

    for (const name of names) {
      if (await isNameBanned(db, params.id, name)) {
        return NextResponse.json(
          { error: `"${name}" is banned from this session and cannot rejoin.` },
          { status: 403 }
        );
      }
    }

    const existingResult = await db.execute({
      sql: 'SELECT * FROM participants WHERE session_id = ? AND LOWER(name) = LOWER(?) ORDER BY joined_at ASC',
      args: [params.id, primaryName],
    });

    // mode: undefined (normal join) | 'rejoin' (continue as the existing row, unchanged)
    //       | 'newGroup' (keep the existing row and add this as another sharing group).
    const mode = body.mode === 'rejoin' || body.mode === 'newGroup' ? body.mode : undefined;

    if (mode === 'newGroup' && partySize < 2) {
      return NextResponse.json({ error: 'A new sharing group needs at least 2 people.' }, { status: 400 });
    }

    if (existingResult.rows.length > 0 && mode !== 'newGroup') {
      const existing = existingResult.rows[0];
      const stored = {
        name: String(existing.name),
        partySize: Math.max(1, Number(existing.party_size ?? 1)),
        sharedNames: storedNames(existing.shared_names),
      };
      if (!mode && !sameGroup(stored, { partySize, names })) {
        // Joining with a different group under a name that's already here used to overwrite that
        // group (losing it from the Bill Summary). Ask instead: continue as it, or add a new group.
        return NextResponse.json(
          {
            error: `"${stored.name}" is already in this session${stored.partySize > 1 ? ` (sharing a menu with ${stored.sharedNames.filter((n) => n.toLowerCase() !== stored.name.toLowerCase()).join(', ') || `${stored.partySize - 1} others`})` : ' (ordering alone)'}.`,
            conflict: true,
            existing: stored,
          },
          { status: 409 }
        );
      }
      const isHost = session.host_id === existing.id;
      return NextResponse.json({
        id: existing.id,
        name: stored.name,
        sessionId: params.id,
        isHost,
        partySize: stored.partySize,
        sharedNames: stored.partySize > 1 ? stored.sharedNames : [stored.name],
      });
    }

    const id = uuidv4();
    await db.execute({
      sql: 'INSERT INTO participants (id, session_id, name, party_size, shared_names) VALUES (?, ?, ?, ?, ?)',
      args: [id, params.id, primaryName, partySize, sharedNamesJson],
    });

    let isHost = false;
    if (!session.host_id) {
      await db.execute({
        sql: 'UPDATE sessions SET host_id = ? WHERE id = ?',
        args: [id, params.id],
      });
      isHost = true;
    }

    return NextResponse.json(
      {
        id,
        name: primaryName,
        sessionId: params.id,
        isHost,
        partySize,
        sharedNames: partySize > 1 ? names : [primaryName],
      },
      { status: 201 }
    );
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

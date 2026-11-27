import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { v4 as uuidv4 } from 'uuid';
import { parsePartyEdit } from '@/lib/party';

interface Params {
  params: { id: string; participantId: string };
}

function parseSharedNames(raw: unknown): string[] {
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((n): n is string => typeof n === 'string' && !!n.trim()).map((n) => n.trim());
      }
    } catch {
      /* ignore */
    }
  }
  return [];
}

async function banNames(db: ReturnType<typeof getDb>, sessionId: string, names: string[]) {
  for (const name of names) {
    const trimmed = name.trim();
    if (!trimmed) continue;
    const existing = await db.execute({
      sql: 'SELECT id FROM session_bans WHERE session_id = ? AND LOWER(name) = LOWER(?)',
      args: [sessionId, trimmed],
    });
    if (existing.rows.length > 0) continue;
    await db.execute({
      sql: 'INSERT INTO session_bans (id, session_id, name) VALUES (?, ?, ?)',
      args: [uuidv4(), sessionId, trimmed],
    });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json().catch(() => ({}));
    const { requesterId, ban = false } = body;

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

    const participantResult = await db.execute({
      sql: 'SELECT * FROM participants WHERE id = ? AND session_id = ?',
      args: [params.participantId, params.id],
    });

    if (participantResult.rows.length === 0) {
      return NextResponse.json({ error: 'Participant not found' }, { status: 404 });
    }

    const participant = participantResult.rows[0];

    const isSelf = requesterId === params.participantId;
    const isHost = requesterId === session.host_id;

    if (!isSelf && !isHost) {
      return NextResponse.json({ error: 'Only the host or the participant themselves can do this.' }, { status: 403 });
    }

    if (ban && !isHost) {
      return NextResponse.json({ error: 'Only the host can ban a participant.' }, { status: 403 });
    }

    if (ban && isSelf) {
      return NextResponse.json({ error: 'You cannot ban yourself.' }, { status: 400 });
    }

    const namesToBan = ban
      ? [String(participant.name), ...parseSharedNames(participant.shared_names)]
      : [];

    if (params.participantId === session.host_id) {
      const others = await db.execute({
        sql: 'SELECT id FROM participants WHERE session_id = ? AND id != ? ORDER BY joined_at ASC LIMIT 1',
        args: [params.id, params.participantId],
      });
      const newHostId = others.rows.length > 0 ? others.rows[0].id : null;
      await db.execute({
        sql: 'UPDATE sessions SET host_id = ? WHERE id = ?',
        args: [newHostId, params.id],
      });
    }

    if (ban) {
      await banNames(db, params.id, namesToBan);
    }

    await db.execute({
      sql: 'DELETE FROM orders WHERE participant_id = ? AND session_id = ?',
      args: [params.participantId, params.id],
    });
    await db.execute({
      sql: 'DELETE FROM participants WHERE id = ?',
      args: [params.participantId],
    });

    return NextResponse.json({ success: true, banned: !!ban });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * Change your own "ordering alone / sharing a menu" setting after joining. Everyone can do this
 * for themselves, including the host, whose row is created with the session and so never sees
 * the join form. Self only: this is not a host power over other people's rows.
 */
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json().catch(() => ({}));
    const { requesterId } = body;

    if (!requesterId || requesterId !== params.participantId) {
      return NextResponse.json({ error: 'You can only change your own sharing.' }, { status: 403 });
    }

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

    const participantResult = await db.execute({
      sql: 'SELECT * FROM participants WHERE id = ? AND session_id = ?',
      args: [params.participantId, params.id],
    });
    if (participantResult.rows.length === 0) {
      return NextResponse.json({ error: 'Participant not found' }, { status: 404 });
    }
    const participant = participantResult.rows[0];

    const party = parsePartyEdit(String(participant.name), body);
    if ('error' in party) {
      return NextResponse.json({ error: party.error }, { status: 400 });
    }

    for (const name of party.names.slice(1)) {
      const banned = await db.execute({
        sql: 'SELECT id FROM session_bans WHERE session_id = ? AND LOWER(name) = LOWER(?)',
        args: [params.id, name],
      });
      if (banned.rows.length > 0) {
        return NextResponse.json({ error: `"${name}" is banned from this session.` }, { status: 403 });
      }
    }

    await db.execute({
      sql: 'UPDATE participants SET party_size = ?, shared_names = ? WHERE id = ?',
      args: [party.partySize, party.sharedNamesJson, params.participantId],
    });

    return NextResponse.json({
      id: params.participantId,
      name: party.names[0],
      partySize: party.partySize,
      sharedNames: party.names,
      isHost: session.host_id === params.participantId,
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

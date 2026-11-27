import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { v4 as uuidv4 } from 'uuid';
import { parseParty } from '@/lib/party';

export async function GET() {
  try {
    const db = getDb();
    await initSchema();

    const result = await db.execute(`
      SELECT
        s.id,
        s.name,
        s.tax_rate,
        s.service_rate,
        s.budget,
        s.is_closed,
        s.host_id,
        s.event_time,
        s.created_at,
        (SELECT COUNT(*) FROM participants p WHERE p.session_id = s.id) AS participant_count,
        (SELECT COUNT(*) FROM orders o WHERE o.session_id = s.id) AS order_count,
        (SELECT COALESCE(SUM(o.price), 0) FROM orders o WHERE o.session_id = s.id) AS subtotal
      FROM sessions s
      ORDER BY s.created_at DESC
    `);

    return NextResponse.json({ sessions: result.rows });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { name, taxRate = 0, serviceRate = 0, eventTime = null, budget = null, hostName } = body;

    if (!name || typeof name !== 'string' || name.trim() === '') {
      return NextResponse.json({ error: 'Session name is required' }, { status: 400 });
    }

    if (!hostName || typeof hostName !== 'string' || hostName.trim() === '') {
      return NextResponse.json({ error: 'Your name is required' }, { status: 400 });
    }

    // The host can share a menu too, same as people who join later. No partySize = alone (old clients).
    const party = parseParty({ partySize: body.partySize, names: Array.isArray(body.names) ? [hostName, ...body.names.slice(1)] : undefined, name: hostName });
    if ('error' in party) {
      return NextResponse.json({ error: party.error }, { status: 400 });
    }

    const db = getDb();
    await initSchema();

    const sessionId = uuidv4();
    const hostId = uuidv4();
    const trimmedHostName = hostName.trim();

    await db.execute({
      sql: `INSERT INTO sessions (id, name, tax_rate, service_rate, event_time, budget, host_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [sessionId, name.trim(), Number(taxRate), Number(serviceRate), eventTime ?? null, budget !== null ? Number(budget) : null, hostId],
    });

    await db.execute({
      sql: 'INSERT INTO participants (id, session_id, name, party_size, shared_names) VALUES (?, ?, ?, ?, ?)',
      args: [hostId, sessionId, trimmedHostName, party.partySize, party.sharedNamesJson],
    });

    return NextResponse.json({
      id: sessionId,
      name: name.trim(),
      taxRate,
      serviceRate,
      eventTime,
      budget,
      host: {
        id: hostId,
        name: trimmedHostName,
        sessionId,
        isHost: true,
        partySize: party.partySize,
        sharedNames: party.names,
      },
    }, { status: 201 });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

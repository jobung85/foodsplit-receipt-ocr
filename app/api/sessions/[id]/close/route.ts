import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';

interface Params {
  params: { id: string };
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json();
    const { requesterId } = body;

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

    if (session.host_id !== requesterId) {
      return NextResponse.json({ error: 'Only the host can close the session.' }, { status: 403 });
    }

    const newState = session.is_closed ? 0 : 1;

    await db.execute({
      sql: 'UPDATE sessions SET is_closed = ? WHERE id = ?',
      args: [newState, params.id],
    });

    return NextResponse.json({ success: true, is_closed: newState });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

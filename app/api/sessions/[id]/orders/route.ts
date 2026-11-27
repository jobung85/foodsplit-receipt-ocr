import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { v4 as uuidv4 } from 'uuid';

interface Params {
  params: { id: string };
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json();
    const { participantId, itemName, price } = body;
    let quantity = Number(body.quantity ?? 1);

    if (!participantId || !itemName || price === undefined) {
      return NextResponse.json({ error: 'participantId, itemName, and price are required' }, { status: 400 });
    }

    if (typeof price !== 'number' || price < 0) {
      return NextResponse.json({ error: 'Price must be a non-negative number' }, { status: 400 });
    }

    if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
      return NextResponse.json({ error: 'Quantity must be between 1 and 999' }, { status: 400 });
    }
    quantity = Math.floor(quantity);

    const unitPrice = price;
    const lineTotal = Math.round(unitPrice * quantity * 100) / 100;

    const db = getDb();
    await initSchema();

    const sessionResult = await db.execute({
      sql: 'SELECT * FROM sessions WHERE id = ?',
      args: [params.id],
    });
    if (sessionResult.rows.length === 0) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    if (sessionResult.rows[0].is_closed) {
      return NextResponse.json({ error: 'This session has been closed by the host. No more orders can be added.' }, { status: 403 });
    }

    const participantResult = await db.execute({
      sql: 'SELECT id FROM participants WHERE id = ? AND session_id = ?',
      args: [participantId, params.id],
    });
    if (participantResult.rows.length === 0) {
      return NextResponse.json({ error: 'Participant not found in this session' }, { status: 404 });
    }

    const id = uuidv4();
    await db.execute({
      sql: 'INSERT INTO orders (id, session_id, participant_id, item_name, price, quantity, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [id, params.id, participantId, itemName.trim(), lineTotal, quantity, unitPrice],
    });

    return NextResponse.json({
      id,
      sessionId: params.id,
      participantId,
      itemName: itemName.trim(),
      price: lineTotal,
      quantity,
      unitPrice,
    }, { status: 201 });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

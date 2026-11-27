import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';

interface Params {
  params: { id: string; orderId: string };
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  try {
    const db = getDb();
    await initSchema();

    const orderResult = await db.execute({
      sql: 'SELECT id FROM orders WHERE id = ? AND session_id = ?',
      args: [params.orderId, params.id],
    });

    if (orderResult.rows.length === 0) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    await db.execute({
      sql: 'DELETE FROM orders WHERE id = ?',
      args: [params.orderId],
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json();
    const { itemName, price, requesterId } = body;
    let quantity = Number(body.quantity ?? 1);

    if (!itemName || typeof itemName !== 'string' || itemName.trim() === '') {
      return NextResponse.json({ error: 'itemName is required' }, { status: 400 });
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
      return NextResponse.json({ error: 'This session has been closed by the host.' }, { status: 403 });
    }

    const orderResult = await db.execute({
      sql: 'SELECT * FROM orders WHERE id = ? AND session_id = ?',
      args: [params.orderId, params.id],
    });
    if (orderResult.rows.length === 0) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    const order = orderResult.rows[0];
    if (requesterId && order.participant_id !== requesterId) {
      return NextResponse.json({ error: 'You can only edit your own orders.' }, { status: 403 });
    }

    await db.execute({
      sql: 'UPDATE orders SET item_name = ?, price = ?, quantity = ?, unit_price = ? WHERE id = ?',
      args: [itemName.trim(), lineTotal, quantity, unitPrice, params.orderId],
    });

    return NextResponse.json({
      id: params.orderId,
      sessionId: params.id,
      participantId: order.participant_id,
      itemName: itemName.trim(),
      price: lineTotal,
      quantity,
      unitPrice,
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

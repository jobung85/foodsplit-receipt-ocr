import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { v4 as uuidv4 } from 'uuid';

interface Params {
  params: { id: string };
}

interface BulkItem {
  participantId: string;
  itemName: string;
  price: number;
  quantity?: number;
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json();
    const items: BulkItem[] = Array.isArray(body?.items) ? body.items : [];
    const requesterId = body?.requesterId as string | undefined;
    // Optional: record this as a pick from a scanned receipt (only picked lines show in Receipt check).
    const receiptId = typeof body?.receiptId === 'string' ? body.receiptId : null;
    const receiptLine = Number(body?.receiptLine);

    if (!items.length) {
      return NextResponse.json({ error: 'items array is required' }, { status: 400 });
    }
    if (items.length > 100) {
      return NextResponse.json({ error: 'Too many items (max 100).' }, { status: 400 });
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
    if (sessionResult.rows[0].is_closed) {
      return NextResponse.json(
        { error: 'This session has been closed by the host. No more orders can be added.' },
        { status: 403 }
      );
    }

    const participantsResult = await db.execute({
      sql: 'SELECT id FROM participants WHERE session_id = ?',
      args: [params.id],
    });
    const allowed = new Set(participantsResult.rows.map((r) => String(r.id)));

    if (requesterId && !allowed.has(requesterId)) {
      return NextResponse.json({ error: 'Requester is not in this session' }, { status: 403 });
    }

    if (receiptId) {
      if (!requesterId) {
        return NextResponse.json({ error: 'requesterId is required' }, { status: 400 });
      }
      if (!Number.isInteger(receiptLine) || receiptLine < 0 || receiptLine > 999) {
        return NextResponse.json({ error: 'receiptLine must be a line index' }, { status: 400 });
      }
      const receiptResult = await db.execute({
        sql: 'SELECT id FROM session_receipts WHERE id = ? AND session_id = ?',
        args: [receiptId, params.id],
      });
      if (receiptResult.rows.length === 0) {
        return NextResponse.json({ error: 'Scanned receipt not found' }, { status: 404 });
      }
    }

    const created: any[] = [];

    for (const item of items) {
      const participantId = String(item.participantId || '');
      const itemName = String(item.itemName || '').trim();
      const unitPrice = Number(item.price);
      let quantity = Number(item.quantity ?? 1);

      if (!participantId || !allowed.has(participantId)) {
        return NextResponse.json(
          { error: `Participant not found: ${participantId || '(missing)'}` },
          { status: 400 }
        );
      }
      if (!itemName) {
        return NextResponse.json({ error: 'Each item needs a name' }, { status: 400 });
      }
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        return NextResponse.json({ error: 'Price must be a non-negative number' }, { status: 400 });
      }
      if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
        return NextResponse.json({ error: 'Quantity must be between 1 and 999' }, { status: 400 });
      }
      quantity = Math.floor(quantity);
      const lineTotal = Math.round(unitPrice * quantity * 100) / 100;
      const id = uuidv4();

      await db.execute({
        sql: 'INSERT INTO orders (id, session_id, participant_id, item_name, price, quantity, unit_price) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [id, params.id, participantId, itemName, lineTotal, quantity, unitPrice],
      });

      created.push({
        id,
        sessionId: params.id,
        participantId,
        itemName,
        price: lineTotal,
        quantity,
        unitPrice,
      });
    }

    if (receiptId && created.length) {
      const pick = {
        line: receiptLine,
        name: created[0].itemName,
        quantity: created.reduce((n, o) => n + o.quantity, 0),
        unitPrice: created[0].unitPrice,
        // Receipt check follows these orders when they're edited or deleted (lib/scanPick resolvePicks).
        orderIds: created.map((o) => o.id),
      };
      // Atomic append (SQLite json1) so concurrent picks don't overwrite each other.
      await db.execute({
        sql: "UPDATE session_receipts SET picked = json_insert(COALESCE(picked, '[]'), '$[#]', json(?)) WHERE id = ? AND session_id = ?",
        args: [JSON.stringify(pick), receiptId, params.id],
      });
    }

    return NextResponse.json({ orders: created }, { status: 201 });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

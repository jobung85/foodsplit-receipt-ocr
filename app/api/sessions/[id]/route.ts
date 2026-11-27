import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { deleteImage } from '@/lib/storage';
import { toClientAttachment } from '@/lib/attachments';

interface Params {
  params: { id: string };
}

export async function GET(_req: NextRequest, { params }: Params) {
  try {
    const db = getDb();
    await initSchema();

    const sessionResult = await db.execute({
      sql: 'SELECT * FROM sessions WHERE id = ?',
      args: [params.id],
    });

    if (sessionResult.rows.length === 0) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const participantsResult = await db.execute({
      sql: 'SELECT * FROM participants WHERE session_id = ? ORDER BY joined_at ASC',
      args: [params.id],
    });

    const ordersResult = await db.execute({
      sql: 'SELECT * FROM orders WHERE session_id = ? ORDER BY created_at ASC',
      args: [params.id],
    });

    const attachmentsResult = await db.execute({
      sql: 'SELECT * FROM session_attachments WHERE session_id = ? ORDER BY created_at DESC',
      args: [params.id],
    });

    const receiptsResult = await db.execute({
      sql: 'SELECT * FROM session_receipts WHERE session_id = ? ORDER BY created_at ASC',
      args: [params.id],
    });

    return NextResponse.json({
      session: sessionResult.rows[0],
      participants: participantsResult.rows,
      orders: ordersResult.rows,
      attachments: attachmentsResult.rows.map((r) => toClientAttachment(r as unknown as Record<string, unknown>)),
      receipts: receiptsResult.rows,
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json().catch(() => ({}));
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
    if (requesterId && session.host_id && session.host_id !== requesterId) {
      return NextResponse.json({ error: 'Only the host can delete this session.' }, { status: 403 });
    }

    const attachmentsResult = await db.execute({
      sql: 'SELECT url, pathname FROM session_attachments WHERE session_id = ?',
      args: [params.id],
    });
    for (const row of attachmentsResult.rows) {
      await deleteImage(String(row.url || row.pathname || ''));
    }

    await db.execute({ sql: 'DELETE FROM session_attachments WHERE session_id = ?', args: [params.id] });
    await db.execute({ sql: 'DELETE FROM session_receipts WHERE session_id = ?', args: [params.id] });
    await db.execute({ sql: 'DELETE FROM orders WHERE session_id = ?', args: [params.id] });
    await db.execute({ sql: 'DELETE FROM participants WHERE session_id = ?', args: [params.id] });
    await db.execute({ sql: 'DELETE FROM sessions WHERE id = ?', args: [params.id] });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json();
    const { taxRate, serviceRate, budget, eventTime, requesterId } = body;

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

    if (requesterId && session.host_id && session.host_id !== requesterId) {
      return NextResponse.json({ error: 'Only the host can update session settings.' }, { status: 403 });
    }

    const newTaxRate = taxRate !== undefined ? Number(taxRate) : Number(session.tax_rate);
    const newServiceRate = serviceRate !== undefined ? Number(serviceRate) : Number(session.service_rate);
    const newBudget = budget !== undefined ? (budget === null ? null : Number(budget)) : session.budget;
    const newEventTime = eventTime !== undefined ? (eventTime || null) : session.event_time;

    await db.execute({
      sql: 'UPDATE sessions SET tax_rate = ?, service_rate = ?, budget = ?, event_time = ? WHERE id = ?',
      args: [newTaxRate, newServiceRate, newBudget, newEventTime, params.id],
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

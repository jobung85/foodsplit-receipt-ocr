import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';

interface Params {
  params: { id: string; receiptId: string };
}

async function loadAndAuthorize(params: Params['params'], requesterId: string | undefined) {
  const db = getDb();
  await initSchema();
  const sessionResult = await db.execute({ sql: 'SELECT * FROM sessions WHERE id = ?', args: [params.id] });
  if (sessionResult.rows.length === 0) return { error: 'Session not found', status: 404 } as const;
  const receiptResult = await db.execute({
    sql: 'SELECT * FROM session_receipts WHERE id = ? AND session_id = ?',
    args: [params.receiptId, params.id],
  });
  if (receiptResult.rows.length === 0) return { error: 'Receipt not found', status: 404 } as const;
  const session = sessionResult.rows[0];
  const receipt = receiptResult.rows[0];
  const isHost = !!(requesterId && session.host_id && session.host_id === requesterId);
  const isUploader = !!(requesterId && receipt.uploaded_by && receipt.uploaded_by === requesterId);
  if (!isHost && !isUploader) {
    return { error: 'Only the host or the person who scanned it can change this receipt.', status: 403 } as const;
  }
  return { db } as const;
}

// Dismiss / restore reconcile warnings for one scanned receipt.
export async function PATCH(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json().catch(() => ({}));
    const r = await loadAndAuthorize(params, body?.requesterId);
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status });
    await r.db.execute({
      sql: 'UPDATE session_receipts SET dismissed = ? WHERE id = ?',
      args: [body?.dismissed ? 1 : 0, params.receiptId],
    });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json().catch(() => ({}));
    const r = await loadAndAuthorize(params, body?.requesterId);
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: r.status });
    await r.db.execute({ sql: 'DELETE FROM session_receipts WHERE id = ?', args: [params.receiptId] });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

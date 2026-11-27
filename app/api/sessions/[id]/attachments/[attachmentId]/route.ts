import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { deleteImage } from '@/lib/storage';

interface Params {
  params: { id: string; attachmentId: string };
}

export async function DELETE(req: NextRequest, { params }: Params) {
  try {
    const body = await req.json().catch(() => ({}));
    const requesterId = body?.requesterId as string | undefined;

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

    const attResult = await db.execute({
      sql: 'SELECT * FROM session_attachments WHERE id = ? AND session_id = ?',
      args: [params.attachmentId, params.id],
    });
    if (attResult.rows.length === 0) {
      return NextResponse.json({ error: 'Attachment not found' }, { status: 404 });
    }
    const att = attResult.rows[0];

    const isHost = !!(requesterId && session.host_id && session.host_id === requesterId);
    const isUploader = !!(requesterId && att.uploaded_by && att.uploaded_by === requesterId);
    if (!isHost && !isUploader) {
      return NextResponse.json(
        { error: 'Only the host or the uploader can delete this photo.' },
        { status: 403 }
      );
    }

    await deleteImage(String(att.url || att.pathname || ''));
    await db.execute({
      sql: 'DELETE FROM session_attachments WHERE id = ?',
      args: [params.attachmentId],
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { readImage } from '@/lib/storage';

interface Params {
  params: { id: string; attachmentId: string };
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// GET /api/sessions/:id/attachments/:attachmentId/file?requesterId=<participant id>
// Streams a stored photo (private Vercel Blob or S3) to a participant of that session.
// The requester is identified the same way as the other attachment routes: by requesterId,
// which must be a participant (or the host) of this session.
export async function GET(req: NextRequest, { params }: Params) {
  try {
    const requesterId = req.nextUrl.searchParams.get('requesterId') || '';
    if (!requesterId) {
      return NextResponse.json({ error: 'requesterId is required' }, { status: 401 });
    }

    const db = getDb();
    await initSchema();

    const sessionResult = await db.execute({
      sql: 'SELECT id, host_id FROM sessions WHERE id = ?',
      args: [params.id],
    });
    if (sessionResult.rows.length === 0) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const session = sessionResult.rows[0];

    const isHost = !!session.host_id && session.host_id === requesterId;
    if (!isHost) {
      const participant = await db.execute({
        sql: 'SELECT id FROM participants WHERE id = ? AND session_id = ?',
        args: [requesterId, params.id],
      });
      if (participant.rows.length === 0) {
        return NextResponse.json({ error: 'Only participants of this session can view its photos.' }, { status: 403 });
      }
    }

    const attResult = await db.execute({
      sql: 'SELECT url, pathname, content_type FROM session_attachments WHERE id = ? AND session_id = ?',
      args: [params.attachmentId, params.id],
    });
    if (attResult.rows.length === 0) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const att = attResult.rows[0];

    const image = await readImage(String(att.url || att.pathname || ''), {
      pathname: att.pathname ? String(att.pathname) : undefined,
      ifNoneMatch: req.headers.get('if-none-match') || undefined,
    });
    if (!image) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const headers = new Headers({
      // Per-user URL (requesterId in the query): browser may cache, shared caches must not.
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
    });
    if (image.etag) headers.set('ETag', image.etag);
    if (image.status === 304) {
      return new NextResponse(null, { status: 304, headers });
    }
    headers.set('Content-Type', image.contentType || String(att.content_type || 'application/octet-stream'));
    if (image.size !== null) headers.set('Content-Length', String(image.size));
    return new NextResponse(image.body, { status: 200, headers });
  } catch (err) {
    console.error('[attachment-file] read failed', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

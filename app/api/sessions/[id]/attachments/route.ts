import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { v4 as uuidv4 } from 'uuid';
import {
  MAX_BYTES,
  storageConfigured,
  uploadImage,
  validateImageFile,
} from '@/lib/storage';
import { HARD_LIMIT, runAttachmentCleanup } from '@/lib/attachmentCleanup';
import { attachmentFileUrl, toClientAttachment } from '@/lib/attachments';

interface Params {
  params: { id: string };
}

export const runtime = 'nodejs';

export async function GET(_req: NextRequest, { params }: Params) {
  try {
    const db = getDb();
    await initSchema();

    const sessionResult = await db.execute({
      sql: 'SELECT id FROM sessions WHERE id = ?',
      args: [params.id],
    });
    if (sessionResult.rows.length === 0) {
      return NextResponse.json({ error: 'Session not found' }, { status: 404 });
    }

    const result = await db.execute({
      sql: 'SELECT * FROM session_attachments WHERE session_id = ? ORDER BY created_at DESC',
      args: [params.id],
    });

    return NextResponse.json({
      attachments: result.rows.map((r) => toClientAttachment(r as unknown as Record<string, unknown>)),
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: Params) {
  try {
    if (!storageConfigured()) {
      return NextResponse.json(
        {
          error:
            'Image storage is not configured. Set BLOB_READ_WRITE_TOKEN (Vercel Blob) or S3_* env vars.',
        },
        { status: 503 }
      );
    }

    const form = await req.formData();
    const file = form.get('image');
    const requesterId = String(form.get('requesterId') || '');
    const label = String(form.get('label') || '').trim().slice(0, 80) || null;

    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'image file is required' }, { status: 400 });
    }
    if (!requesterId) {
      return NextResponse.json({ error: 'requesterId is required' }, { status: 400 });
    }

    const validationError = validateImageFile(file, file.type, file.size);
    if (validationError) {
      return NextResponse.json({ error: validationError }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'Image must be 10 MB or smaller.' }, { status: 400 });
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
      return NextResponse.json(
        { error: 'This session is closed. Photos cannot be added.' },
        { status: 403 }
      );
    }

    const participantResult = await db.execute({
      sql: 'SELECT id FROM participants WHERE id = ? AND session_id = ?',
      args: [requesterId, params.id],
    });
    if (participantResult.rows.length === 0) {
      return NextResponse.json({ error: 'Participant not found in this session' }, { status: 404 });
    }

    const countResult = await db.execute({
      sql: 'SELECT COUNT(*) as c FROM session_attachments WHERE session_id = ?',
      args: [params.id],
    });
    const count = Number(countResult.rows[0]?.c ?? 0);
    if (count >= 20) {
      return NextResponse.json({ error: 'Maximum of 20 photos per session.' }, { status: 400 });
    }

    // App-wide clean-up before storing a new photo: removes photos of sessions older than
    // 2 months and, when 190+ photos are stored, the oldest ones until 180 remain.
    try {
      await runAttachmentCleanup('upload');
    } catch (err) {
      console.error('[attachment-cleanup] upload-time clean-up failed', err);
    }
    const totalResult = await db.execute('SELECT COUNT(*) as c FROM session_attachments');
    const total = Number(totalResult.rows[0]?.c ?? 0);
    if (total >= HARD_LIMIT - 1) {
      return NextResponse.json(
        { error: 'Photo storage is full right now. Please try again later.' },
        { status: 503 }
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const contentType = (file.type || 'image/jpeg').toLowerCase();
    const uploaded = await uploadImage({
      sessionId: params.id,
      filename: file.name || 'photo.jpg',
      body: buffer,
      contentType,
    });

    const id = uuidv4();
    await db.execute({
      sql: `INSERT INTO session_attachments
        (id, session_id, uploaded_by, url, pathname, filename, content_type, size_bytes, label)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id,
        params.id,
        requesterId,
        uploaded.url,
        uploaded.pathname,
        (file.name || 'photo.jpg').slice(0, 200),
        contentType,
        buffer.length,
        label,
      ],
    });

    return NextResponse.json(
      {
        id,
        session_id: params.id,
        uploaded_by: requesterId,
        url: attachmentFileUrl(params.id, id),
        filename: (file.name || 'photo.jpg').slice(0, 200),
        content_type: contentType,
        size_bytes: buffer.length,
        label,
      },
      { status: 201 }
    );
  } catch (err: any) {
    console.error(err);
    return NextResponse.json(
      { error: err?.message || 'Internal server error' },
      { status: 500 }
    );
  }
}

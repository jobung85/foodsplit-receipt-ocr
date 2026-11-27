import { NextRequest, NextResponse } from 'next/server';
import { getDb, initSchema } from '@/lib/db';
import { MAX_BYTES, validateImageFile } from '@/lib/storage';
import { OCR_TYPES, ocrConfigured, scanReceipt } from '@/lib/ocr';
import { v4 as uuidv4 } from 'uuid';

interface Params {
  params: { id: string };
}

export const runtime = 'nodejs';
// OCR on the 0.5 vCPU host takes up to ~20s per photo (plus one retry); allow the 60s client timeout.
export const maxDuration = 60;

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const cfg = ocrConfigured();
    if (!cfg.ok) {
      return NextResponse.json({ error: cfg.error }, { status: 503 });
    }

    const form = await req.formData();
    const file = form.get('image');
    const requesterId = String(form.get('requesterId') || '');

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
        { error: 'This session has been closed. No more orders can be added.' },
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

    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.length > MAX_BYTES) {
      return NextResponse.json({ error: 'Image must be 10 MB or smaller.' }, { status: 400 });
    }

    const mimeType = (file.type || 'image/jpeg').toLowerCase();
    if (!OCR_TYPES.has(mimeType)) {
      return NextResponse.json(
        { error: 'Receipt scan supports JPEG, PNG or WebP photos (not HEIC/GIF). Convert the photo and try again.' },
        { status: 415 }
      );
    }

    let result;
    try {
      result = await scanReceipt(buffer, mimeType);
    } catch (err: any) {
      console.error(err);
      return NextResponse.json({ error: err?.message || 'OCR failed' }, { status: 502 });
    }

    if (!result.items.length) {
      return NextResponse.json(
        {
          error:
            'Could not read any line items from this image. Try a sharper, well-lit photo of the whole receipt, or add the items manually.',
          ...result,
        },
        { status: 422 }
      );
    }

    // Orders are never saved here — the client must review and confirm.
    // The extracted receipt figures ARE kept so reconcile warnings survive reloads/edits.
    const receiptId = uuidv4();
    await db.execute({
      sql: "INSERT INTO session_receipts (id, session_id, uploaded_by, data, picked) VALUES (?, ?, ?, ?, '[]')",
      args: [receiptId, params.id, requesterId, JSON.stringify(result)],
    });

    return NextResponse.json({ ...result, receiptId });
  } catch (err: any) {
    console.error(err);
    return NextResponse.json(
      { error: err?.message || 'Internal server error' },
      { status: 500 }
    );
  }
}

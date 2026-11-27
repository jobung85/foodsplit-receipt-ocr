import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { runAttachmentCleanup } from '@/lib/attachmentCleanup';

// Called once a day by Vercel Cron (see vercel.json). Vercel sends
// `Authorization: Bearer ${CRON_SECRET}`; every other request is rejected.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get('authorization') || '';
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const result = await runAttachmentCleanup('cron');
    return NextResponse.json({ ok: result.failed === 0, ...result });
  } catch (err) {
    console.error('[attachment-cleanup] cron run failed', err);
    return NextResponse.json({ error: 'Clean-up failed' }, { status: 500 });
  }
}

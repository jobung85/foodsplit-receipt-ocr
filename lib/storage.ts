import { put, del, get } from '@vercel/blob';

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif']);

export { MAX_BYTES, ALLOWED_TYPES };

export function validateImageFile(file: File | Blob, contentType?: string, size?: number): string | null {
  const type = (contentType || (file as File).type || '').toLowerCase();
  const bytes = size ?? file.size;
  if (!ALLOWED_TYPES.has(type)) {
    return 'Only JPEG, PNG, WebP, GIF, or HEIC images are allowed.';
  }
  if (bytes <= 0 || bytes > MAX_BYTES) {
    return 'Image must be between 1 byte and 10 MB.';
  }
  return null;
}

// Vercel Blob store is PRIVATE: objects are uploaded with access 'private' and are only
// readable through the app route /api/sessions/[id]/attachments/[attachmentId]/file.
// Credentials: BLOB_READ_WRITE_TOKEN, or OIDC on Vercel (VERCEL_OIDC_TOKEN + BLOB_STORE_ID);
// the SDK picks them up from the environment itself.
// The Vercel "Connect to Project" dialog can add a custom prefix (e.g. BLOBFSPLIT_STORE_ID).
// Map any *_STORE_ID / *_READ_WRITE_TOKEN variant onto the names the SDK reads.
(function aliasPrefixedBlobEnv() {
  for (const suffix of ['STORE_ID', 'READ_WRITE_TOKEN'] as const) {
    const canonical = `BLOB_${suffix}`;
    if (process.env[canonical]) continue;
    const key = Object.keys(process.env).find(
      (k) => k !== canonical && k.startsWith('BLOB') && k.endsWith(`_${suffix}`) && process.env[k]
    );
    if (key) process.env[canonical] = process.env[key];
  }
})();

function hasVercelBlob() {
  return !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
}

function hasS3() {
  return !!(
    process.env.S3_BUCKET &&
    process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY &&
    (process.env.S3_ENDPOINT || process.env.AWS_REGION || process.env.S3_REGION)
  );
}

export function storageConfigured(): boolean {
  return hasVercelBlob() || hasS3();
}

export async function uploadImage(opts: {
  sessionId: string;
  filename: string;
  body: Buffer | Blob | ArrayBuffer;
  contentType: string;
}): Promise<{ url: string; pathname: string }> {
  if (!storageConfigured()) {
    throw new Error(
      'Image storage is not configured. Set BLOB_READ_WRITE_TOKEN (Vercel Blob) or S3_* env vars.'
    );
  }

  const safeName = opts.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'image.jpg';
  const pathname = `sessions/${opts.sessionId}/${Date.now()}-${safeName}`;

  if (hasVercelBlob()) {
    const blob = await put(pathname, opts.body, {
      access: 'private',
      contentType: opts.contentType,
    });
    return { url: blob.url, pathname: blob.pathname };
  }

  return uploadToS3({
    key: pathname,
    body: opts.body,
    contentType: opts.contentType,
  });
}

function isVercelBlobUrl(value: string): boolean {
  try {
    return new URL(value).hostname.endsWith('.blob.vercel-storage.com');
  } catch {
    return false;
  }
}

/**
 * Delete a stored image and THROW if it could not be deleted (used by the clean-up job,
 * which keeps the DB row on failure so the delete is retried). Deleting an object that is
 * already gone succeeds on both backends.
 */
export async function deleteImageStrict(urlOrPathname: string): Promise<void> {
  if (!urlOrPathname) return; // nothing stored
  const looksLikeBlob =
    isVercelBlobUrl(urlOrPathname) || (!urlOrPathname.startsWith('http') && hasVercelBlob() && !hasS3());
  if (looksLikeBlob) {
    if (!hasVercelBlob()) throw new Error('Vercel Blob is not configured (BLOB_READ_WRITE_TOKEN / BLOB_STORE_ID); cannot delete blob');
    await del(urlOrPathname);
    return;
  }
  if (hasS3()) {
    await deleteFromS3Strict(urlOrPathname);
    return;
  }
  if (hasVercelBlob() && urlOrPathname.startsWith('http')) {
    // Custom domain or older URL form: let Vercel Blob decide.
    await del(urlOrPathname);
    return;
  }
  throw new Error('No storage backend configured that can delete this image');
}

/** Best-effort delete (logs instead of throwing). */
export async function deleteImage(urlOrPathname: string): Promise<void> {
  try {
    await deleteImageStrict(urlOrPathname);
  } catch (err) {
    console.error('Failed to delete image', err);
  }
}

export interface StoredImage {
  status: 200 | 304;
  body: ReadableStream<Uint8Array> | null;
  contentType: string | null;
  size: number | null;
  etag: string | null;
}

/**
 * Read a stored image server-side (private Vercel Blob via get(), or S3 GetObject).
 * Returns null when the object does not exist.
 */
export async function readImage(
  urlOrPathname: string,
  opts: { pathname?: string; ifNoneMatch?: string } = {}
): Promise<StoredImage | null> {
  if (!urlOrPathname) return null;
  if (isVercelBlobUrl(urlOrPathname) || (!hasS3() && hasVercelBlob())) {
    const result = await get(opts.pathname || urlOrPathname, {
      access: 'private',
      ifNoneMatch: opts.ifNoneMatch,
    });
    if (!result) return null;
    if (result.statusCode === 304) {
      return { status: 304, body: null, contentType: null, size: null, etag: result.blob.etag };
    }
    return {
      status: 200,
      body: result.stream,
      contentType: result.blob.contentType,
      size: result.blob.size,
      etag: result.blob.etag,
    };
  }
  if (hasS3()) return readFromS3(opts.pathname || urlOrPathname);
  throw new Error('No storage backend configured that can read this image');
}

function s3Client(S3Client: typeof import('@aws-sdk/client-s3').S3Client) {
  const endpoint = process.env.S3_ENDPOINT;
  return new S3Client({
    region: process.env.S3_REGION || process.env.AWS_REGION || 'auto',
    endpoint: endpoint || undefined,
    forcePathStyle: !!endpoint,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
  });
}

function s3KeyFrom(urlOrKey: string): string {
  const bucket = process.env.S3_BUCKET!;
  const publicBase = (process.env.S3_PUBLIC_URL_BASE || '').replace(/\/$/, '');
  if (!urlOrKey.startsWith('http')) return urlOrKey;
  if (publicBase && urlOrKey.startsWith(publicBase + '/')) return urlOrKey.slice(publicBase.length + 1);
  try {
    let key = new URL(urlOrKey).pathname.replace(/^\//, '');
    if (key.startsWith(bucket + '/')) key = key.slice(bucket.length + 1);
    return key;
  } catch {
    return urlOrKey;
  }
}

async function readFromS3(urlOrKey: string): Promise<StoredImage | null> {
  const { S3Client, GetObjectCommand } = await import('@aws-sdk/client-s3');
  try {
    const out = await s3Client(S3Client).send(
      new GetObjectCommand({ Bucket: process.env.S3_BUCKET!, Key: s3KeyFrom(urlOrKey) })
    );
    if (!out.Body) return null;
    return {
      status: 200,
      body: out.Body.transformToWebStream() as ReadableStream<Uint8Array>,
      contentType: out.ContentType || null,
      size: typeof out.ContentLength === 'number' ? out.ContentLength : null,
      etag: out.ETag || null,
    };
  } catch (err: any) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

async function uploadToS3(opts: {
  key: string;
  body: Buffer | Blob | ArrayBuffer;
  contentType: string;
}): Promise<{ url: string; pathname: string }> {
  // Dynamic import so builds without S3 still work when only Vercel Blob is used.
  const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
  const bucket = process.env.S3_BUCKET!;
  const region = process.env.S3_REGION || process.env.AWS_REGION || 'auto';
  const endpoint = process.env.S3_ENDPOINT;
  const client = new S3Client({
    region,
    endpoint: endpoint || undefined,
    forcePathStyle: !!endpoint,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
  });

  let body: Buffer | Uint8Array | Blob = opts.body as Buffer;
  if (opts.body instanceof ArrayBuffer) body = Buffer.from(opts.body);
  else if (typeof Blob !== 'undefined' && opts.body instanceof Blob) {
    body = Buffer.from(await opts.body.arrayBuffer());
  }

  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: opts.key,
      Body: body,
      ContentType: opts.contentType,
      ACL: 'public-read',
    })
  );

  const publicBase = (process.env.S3_PUBLIC_URL_BASE || '').replace(/\/$/, '');
  const url = publicBase
    ? `${publicBase}/${opts.key}`
    : endpoint
      ? `${endpoint.replace(/\/$/, '')}/${bucket}/${opts.key}`
      : `https://${bucket}.s3.${region}.amazonaws.com/${opts.key}`;

  return { url, pathname: opts.key };
}

async function deleteFromS3Strict(urlOrKey: string): Promise<void> {
  const { S3Client, DeleteObjectCommand } = await import('@aws-sdk/client-s3');
  await s3Client(S3Client).send(
    new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET!, Key: s3KeyFrom(urlOrKey) })
  );
}

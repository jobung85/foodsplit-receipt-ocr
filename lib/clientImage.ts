'use client';

// Browser-side image preparation before upload.
//
// Vercel functions reject request bodies over 4.5 MB (HTTP 413), and phone photos are often
// bigger. Every photo is therefore decoded (respecting EXIF orientation), downscaled so its long
// edge is at most MAX_EDGE px, and re-encoded as JPEG until it is under MAX_UPLOAD_BYTES.
// Files that are already small JPEG/PNG/WebP images within MAX_EDGE are sent unchanged.

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // stays below Vercel's 4.5 MB body limit (form overhead included)
export const MAX_EDGE = 3000; // long edge in px; OCR results were unchanged at this size
const QUALITY_STEPS = [0.88, 0.8, 0.72, 0.64, 0.56];
const PASSTHROUGH_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export class ImagePrepError extends Error {}

const EXT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
};

/** MIME type of a picked file; some Android pickers leave File.type empty. */
export function fileImageType(file: File): string {
  const t = (file.type || '').toLowerCase();
  if (t) return t === 'image/jpg' ? 'image/jpeg' : t;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return EXT_TYPES[ext] || '';
}

function isHeic(type: string, name: string): boolean {
  return /image\/hei[cf]/.test(type) || /\.hei[cf]$/i.test(name);
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
}

async function decode(file: Blob): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      /* fall back to <img> (older Safari, or options not supported) */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    // Modern browsers apply EXIF orientation to <img> by default (CSS image-orientation: from-image).
    img.style.imageOrientation = 'from-image';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode failed'));
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('decode failed');
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', quality));
}

function jpegName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'photo';
  return `${base}.jpg`;
}

/**
 * Make a picked photo safe to upload: right orientation, long edge ≤ MAX_EDGE, JPEG < 4 MB.
 * Throws ImagePrepError with a user-facing message when the image cannot be used.
 */
export async function prepareImageForUpload(
  file: File,
  opts: { maxEdge?: number; maxBytes?: number; passthroughTypes?: string[] } = {}
): Promise<File> {
  const passthrough = opts.passthroughTypes ?? PASSTHROUGH_TYPES;
  const maxEdge = opts.maxEdge ?? MAX_EDGE;
  const maxBytes = opts.maxBytes ?? MAX_UPLOAD_BYTES;
  const type = fileImageType(file);
  const heic = isHeic(type, file.name);

  let decoded: Decoded;
  try {
    decoded = await decode(file);
  } catch {
    if (heic) {
      throw new ImagePrepError(
        'This browser cannot open HEIC photos. Please choose a JPEG/PNG photo, or set the camera to save as JPEG ("Most compatible") and try again.'
      );
    }
    throw new ImagePrepError('Could not read this image. Please choose a JPEG, PNG or WebP photo.');
  }

  try {
    const { width, height } = decoded;
    const longEdge = Math.max(width, height);
    if (!heic && passthrough.includes(type) && file.size <= maxBytes && longEdge <= maxEdge) {
      // Already fine: send the original bytes (with a MIME type if the picker left it empty).
      return file.type ? file : new File([file], file.name, { type, lastModified: file.lastModified });
    }

    let scale = Math.min(1, maxEdge / longEdge);
    for (let attempt = 0; attempt < 4; attempt++) {
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new ImagePrepError('Could not process this image on this device.');
      ctx.fillStyle = '#ffffff'; // flatten PNG/WebP transparency for JPEG
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, w, h);

      for (const q of QUALITY_STEPS) {
        const blob = await toJpeg(canvas, q);
        if (blob && blob.size <= maxBytes) {
          canvas.width = canvas.height = 0; // free canvas memory early (iOS)
          return new File([blob], jpegName(file.name), { type: 'image/jpeg', lastModified: Date.now() });
        }
      }
      canvas.width = canvas.height = 0;
      scale *= 0.8; // still too big at the lowest quality: shrink further
    }
    throw new ImagePrepError('Photo too large even after compression. Please choose a smaller photo.');
  } finally {
    decoded.close();
  }
}

/** Parse a JSON body if there is one (Vercel's 413 page, for example, is not JSON). */
export async function readJsonSafe(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/** User-facing message for a non-OK HTTP response. */
export function httpErrorMessage(status: number, serverError: unknown, action: string): string {
  if (status === 413) return 'Photo too large to upload. Please try a smaller photo.';
  const msg = typeof serverError === 'string' && serverError.trim() ? serverError.trim() : '';
  if (msg) return msg;
  if (status === 429) return 'Too many requests — please wait a minute and try again.';
  if (status === 502 || status === 503 || status === 504) {
    return `${action} service is unavailable or took too long. Please try again.`;
  }
  return `${action} failed (HTTP ${status}). Please try again.`;
}

/** User-facing message when fetch() itself threw (no HTTP response). */
export function networkErrorMessage(action: string): string {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return `${action} failed: you appear to be offline. Check your connection and try again.`;
  }
  return `${action} failed — check your connection and try again.`;
}

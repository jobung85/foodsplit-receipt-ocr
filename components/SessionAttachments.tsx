'use client';

import { useRef, useState } from 'react';
import {
  ImagePrepError,
  httpErrorMessage,
  networkErrorMessage,
  prepareImageForUpload,
  readJsonSafe,
} from '@/lib/clientImage';

export interface Attachment {
  id: string;
  session_id: string;
  uploaded_by?: string | null;
  url: string;
  filename: string;
  content_type?: string;
  size_bytes?: number;
  label?: string | null;
  created_at?: string;
}

interface Props {
  sessionId: string;
  requesterId: string | null;
  isHost: boolean;
  isClosed: boolean;
  attachments: Attachment[];
  onChanged: () => Promise<void> | void;
}

export default function SessionAttachments({
  sessionId,
  requesterId,
  isHost,
  isClosed,
  attachments,
  onChanged,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  // Photos live in a private store: always load them through the app route, which checks
  // that the requester is a participant. Never use a raw storage URL here.
  const photoSrc = (att: Attachment) =>
    `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(att.id)}/file?requesterId=${encodeURIComponent(requesterId || '')}`;
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [label, setLabel] = useState('');
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setError('');
    if (!file || !requesterId) return;
    setUploading(true);
    try {
      let upload: File;
      try {
        // GIFs under the limit are kept as-is (animation); everything else is shrunk to JPEG.
        upload = await prepareImageForUpload(file, {
          passthroughTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
        });
      } catch (err) {
        setError(err instanceof ImagePrepError ? err.message : 'Could not read this image.');
        return;
      }

      const form = new FormData();
      form.append('image', upload);
      form.append('requesterId', requesterId);
      if (label.trim()) form.append('label', label.trim());

      let res: Response;
      try {
        res = await fetch(`/api/sessions/${sessionId}/attachments`, {
          method: 'POST',
          body: form,
        });
      } catch {
        setError(networkErrorMessage('Upload'));
        return;
      }
      const data = await readJsonSafe(res);
      if (!res.ok) {
        setError(httpErrorMessage(res.status, data.error, 'Upload'));
        return;
      }
      setLabel('');
      await onChanged();
    } catch {
      setError('Upload failed. Please try again.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function removeAttachment(att: Attachment) {
    if (!requesterId) return;
    setDeletingId(att.id);
    setError('');
    try {
      const res = await fetch(`/api/sessions/${sessionId}/attachments/${att.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requesterId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Delete failed');
        return;
      }
      if (lightbox?.id === att.id) setLightbox(null);
      await onChanged();
    } catch {
      setError('Network error while deleting.');
    } finally {
      setDeletingId(null);
    }
  }

  const canUpload = !!requesterId && !isClosed;

  return (
    <div className="bg-white rounded-3xl shadow-lg p-6 border border-orange-100">
      <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
        <h2 className="text-lg font-semibold text-gray-800">🖼️ Session photos</h2>
        {canUpload && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
              capture="environment"
              className="hidden"
              onChange={onFileChange}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className="bg-orange-50 hover:bg-orange-100 text-orange-700 font-semibold px-4 py-2 rounded-xl text-sm border border-orange-200 transition disabled:opacity-50"
            >
              {uploading ? 'Uploading…' : 'Attach photo'}
            </button>
          </>
        )}
      </div>
      <p className="text-xs text-gray-500 mb-3">
        Store receipt proof or a menu photo with the session. Images are kept in file storage, not the database.
      </p>
      <p className="text-xs text-gray-400 mb-3">
        Photos are deleted automatically 2 months after the session, or when storage is full (oldest first).
      </p>

      {canUpload && (
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="Optional label (e.g. Receipt, Menu)"
          className="w-full mb-4 px-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
        />
      )}

      {attachments.length === 0 ? (
        <p className="text-sm text-gray-400 italic">No photos attached yet.</p>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {attachments.map((att) => {
            const canDelete =
              !!requesterId && (isHost || att.uploaded_by === requesterId);
            return (
              <div key={att.id} className="relative group rounded-2xl overflow-hidden border border-gray-100 bg-gray-50">
                {requesterId ? (
                  <button type="button" className="block w-full" onClick={() => setLightbox(att)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={photoSrc(att)} alt={att.label || att.filename} className="w-full h-28 object-cover" />
                  </button>
                ) : (
                  <div className="w-full h-28 flex items-center justify-center text-xs text-gray-400 px-2 text-center">
                    Join the session to view photos
                  </div>
                )}
                <div className="px-2 py-1.5 flex items-center justify-between gap-1">
                  <span className="text-xs text-gray-600 truncate">{att.label || att.filename}</span>
                  {canDelete && (
                    <button
                      type="button"
                      disabled={deletingId === att.id}
                      onClick={() => removeAttachment(att)}
                      className="text-xs text-red-500 hover:text-red-700 font-semibold shrink-0"
                    >
                      {deletingId === att.id ? '…' : 'Delete'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {error && <p className="text-red-500 text-sm mt-3">{error}</p>}

      {lightbox && (
        <div
          className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 px-4"
          onClick={() => setLightbox(null)}
        >
          <div className="bg-white rounded-3xl shadow-2xl p-4 max-w-lg w-full" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photoSrc(lightbox)} alt={lightbox.label || lightbox.filename} className="w-full max-h-[70vh] object-contain rounded-2xl" />
            <div className="mt-3 flex items-center justify-between gap-2">
              <p className="text-sm text-gray-700 font-medium truncate">{lightbox.label || lightbox.filename}</p>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="bg-orange-500 hover:bg-orange-600 text-white font-semibold px-4 py-2 rounded-xl text-sm"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

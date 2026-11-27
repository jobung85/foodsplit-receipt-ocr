// Photos are never exposed to the browser by their storage URL (the Vercel Blob store is
// private). Clients get an app-route URL instead and must add ?requesterId=<participant id>.
export function attachmentFileUrl(sessionId: string, attachmentId: string): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}/file`;
}

/** Strip storage URL/pathname from an attachment row before sending it to a client. */
export function toClientAttachment(row: Record<string, unknown>): Record<string, unknown> {
  const { url: _url, pathname: _pathname, ...rest } = row;
  return { ...rest, url: attachmentFileUrl(String(row.session_id), String(row.id)) };
}

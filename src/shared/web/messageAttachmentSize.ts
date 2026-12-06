export const MESSAGE_ATTACHMENT_AUTO_LIMIT = 25_000_000;

export function autoDownloadMessageAttachment(size: number | null | undefined): boolean {
  return typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 && size < MESSAGE_ATTACHMENT_AUTO_LIMIT;
}

export function isMailBodyOrInlineImage(part: {
  body_format: string | null;
  content_id: string | null;
  mime_type: string | null;
}): boolean {
  return part.body_format !== null || (!!part.content_id && !!part.mime_type?.toLowerCase().startsWith('image/'));
}

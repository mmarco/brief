import type { ContentBodyStatus } from '../../../../shared/web/types.js';

/** Attachment evidence makes an empty WhatsApp body expected, even when its preview is unavailable. */
export function omitWhatsappEmptyBody(
  bodyMd: string | null,
  status: ContentBodyStatus,
  attachments: readonly unknown[],
): boolean {
  return attachments.length > 0 && !bodyMd?.trim() && (status === 'source-empty' || status === 'ok');
}

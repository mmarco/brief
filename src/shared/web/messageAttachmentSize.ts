export const MESSAGE_ATTACHMENT_AUTO_LIMIT = 25_000_000;
export const AUTOMATIC_DOWNLOAD_SOURCES = [
  'gmail',
  'outlook-mail',
  'apple-mail',
  'slack',
  'whatsapp',
  'imessage',
  'teams',
] as const;
export type AutomaticDownloadSource = (typeof AUTOMATIC_DOWNLOAD_SOURCES)[number];
export type AutomaticDownloadLimit = 5 | 10 | 25 | 50 | 100 | 'manual';
export type AutomaticDownloadOverrides = Partial<Record<AutomaticDownloadSource, AutomaticDownloadLimit>>;
export const AUTOMATIC_DOWNLOAD_LIMITS = [5, 10, 25, 50, 100, 'manual'] as const;
let committedAutomaticDownloads: AutomaticDownloadOverrides = {};

/** Main and the backfill worker install the last committed settings snapshot before acquisition. */
export function setAutomaticDownloadPolicy(overrides: AutomaticDownloadOverrides): void {
  committedAutomaticDownloads = { ...overrides };
}

export function automaticDownloadLimitFor(source: AutomaticDownloadSource): AutomaticDownloadLimit {
  return committedAutomaticDownloads[source] ?? 25;
}

export function automaticDownloadLimitBytesFor(source: AutomaticDownloadSource): number {
  return automaticDownloadLimitBytes(automaticDownloadLimitFor(source));
}

export function automaticDownloadLimitBytes(limit: AutomaticDownloadLimit = 25): number {
  return limit === 'manual' ? 0 : limit * 1_000_000;
}

export function autoDownloadMessageAttachment(
  size: number | null | undefined,
  limit: AutomaticDownloadLimit = 25,
): boolean {
  return (
    typeof size === 'number' && Number.isSafeInteger(size) && size >= 0 && size < automaticDownloadLimitBytes(limit)
  );
}

export function isMailBodyOrInlineImage(part: {
  body_format: string | null;
  content_id: string | null;
  mime_type: string | null;
}): boolean {
  return part.body_format !== null || (!!part.content_id && !!part.mime_type?.toLowerCase().startsWith('image/'));
}

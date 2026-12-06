/** google-drive source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import { requireSource, text, key, optionalDate, nullableText, list, type PayloadFields } from '../checks';
import type { BasePayload } from './base';
export type GoogleDrivePayload = BasePayload & {
  source: 'google-drive';
  fileId: string;
  mimeType: string;
  description: string | null;
  ownerNames: string[];
  ownerEmails: string[];
  /** Whether the account owns the file, when Google reported it (complete-uat-ws05-search-drive D4). */
  ownedByMe?: boolean;
  parentIds: string[];
  parentNames: string[];
  createdAt: number | null;
  modifiedAt: number | null;
  size: number | null;
  webViewLink: string | null;
  /**
   * The provider version (`providerRevision`) an explicit read of the file's text was taken from, and when
   * (complete-uat-ws05-search-drive D6). Present only with read text in `body`; a newer version drops both.
   */
  readProviderRevision?: string;
  readAt?: number;
};
/** The `google-drive` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateGoogleDrivePayload(value: PayloadFields): asserts value is PayloadFields & GoogleDrivePayload {
  key(value.fileId);
  requireSource(value.fileId === value.nativeKey, 'google-drive-native-key-mismatch');
  key(value.mimeType);
  nullableText(value.description);
  for (const field of ['ownerNames', 'ownerEmails', 'parentIds', 'parentNames']) {
    list(value[field]);
    value[field].forEach(text);
  }
  requireSource(value.ownedByMe === undefined || typeof value.ownedByMe === 'boolean', 'invalid-google-drive-owned');
  optionalDate(value.createdAt);
  optionalDate(value.modifiedAt);
  requireSource(
    value.size === null || (typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size >= 0),
    'invalid-google-drive-size',
  );
  nullableText(value.webViewLink);
  // Only an explicit read stores text, bound to the file version it was read from (complete-uat-ws05-search-drive D6).
  if (value.readProviderRevision !== undefined) {
    text(value.readProviderRevision);
    requireSource(value.readProviderRevision === value.providerRevision, 'google-drive-read-revision-mismatch');
    requireSource(
      value.bodyFormat === 'text' &&
        (value.bodyStatus === 'ok' || value.bodyStatus === 'partial' || value.bodyStatus === 'source-empty'),
      'google-drive-read-status',
    );
    requireSource(typeof value.readAt === 'number' && Number.isSafeInteger(value.readAt), 'invalid-date');
    return;
  }
  requireSource(
    value.body === '' &&
      value.bodyStatus === 'not-downloaded' &&
      value.bodyFormat === 'text' &&
      value.readAt === undefined,
    'google-drive-body-forbidden',
  );
}

/** apple-mail source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import { requireSource, object, text, key, nullableText, list, type PayloadFields } from '../checks';
import type { BasePayload } from './base';
import { validateMailFields, validateMailParticipants, type MailFields } from './mailFields';
export interface AppleMailAttachment {
  partKey: string;
  filename: string;
  mimeType: string;
  disposition: string | null;
  contentId: string | null;
  size: number | null;
  bodyFormat: 'text' | 'html' | null;
  charset: string | null;
  /** Validated store-relative locator, never exposed through renderer IPC. */
  locator: { path: string; start: number; end: number; encoding: string; fingerprint: string } | null;
}
export type AppleMailPayload = BasePayload &
  MailFields & {
    source: 'apple-mail';
    mailboxKey: string;
    storeKey: string;
    rfcMessageId: string | null;
    sourceMessageId: string | null;
    flags: number;
    read: boolean;
    flagged: boolean;
    headers: Array<{ name: string; value: string }>;
    attachments: AppleMailAttachment[];
    attachmentCoverage: 'complete' | 'unknown';
  };
/** The `apple-mail` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateAppleMailPayload(value: PayloadFields): asserts value is PayloadFields & AppleMailPayload {
  validateMailParticipants(value);
  validateMailFields(value);
  key(value.mailboxKey);
  key(value.storeKey);
  nullableText(value.rfcMessageId);
  requireSource(
    value.sourceMessageId === null ||
      (typeof value.sourceMessageId === 'string' && /^-?\d+$/.test(value.sourceMessageId)),
    'invalid-mail-message-id',
  );
  requireSource(
    Number.isSafeInteger(value.flags) && typeof value.read === 'boolean' && typeof value.flagged === 'boolean',
    'invalid-mail-flags',
  );
  list(value.headers);
  for (const h of value.headers) {
    object(h);
    key(h.name);
    text(h.value);
  }
  requireSource(
    value.attachmentCoverage === 'complete' || value.attachmentCoverage === 'unknown',
    'invalid-attachment-coverage',
  );
  list(value.attachments);
  const parts = new Set<string>();
  for (const a of value.attachments) {
    object(a);
    text(a.partKey);
    requireSource(a.partKey.length > 0 && !parts.has(a.partKey), 'invalid-attachment-part');
    parts.add(a.partKey);
    text(a.filename);
    key(a.mimeType);
    nullableText(a.disposition);
    nullableText(a.contentId);
    nullableText(a.charset);
    requireSource(a.size === null || (Number.isSafeInteger(a.size) && Number(a.size) >= 0), 'invalid-attachment-size');
    requireSource(a.bodyFormat === null || a.bodyFormat === 'html' || a.bodyFormat === 'text', 'invalid-format');
    if (a.locator !== null) {
      object(a.locator);
      key(a.locator.path);
      key(a.locator.fingerprint);
      text(a.locator.encoding);
      requireSource(
        Number.isSafeInteger(a.locator.start) &&
          Number(a.locator.start) >= 0 &&
          Number.isSafeInteger(a.locator.end) &&
          Number(a.locator.end) >= Number(a.locator.start),
        'invalid-attachment-range',
      );
    }
  }
}

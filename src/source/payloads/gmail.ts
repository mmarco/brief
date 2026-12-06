/** gmail source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import { requireSource, object, text, key, nullableText, list, type PayloadFields } from '../checks';
import type { BasePayload } from './base';
import { validateMailFields, validateMailParticipants, type MailFields } from './mailFields';
export interface GmailAttachment {
  partKey: string;
  attachmentId: string | null;
  filename: string;
  mimeType: string;
  disposition: string | null;
  contentId: string | null;
  size: number | null;
  /** Selected message body only; never document extraction. */
  bodyFormat: 'text' | 'html' | null;
  charset: string | null;
  inlineData: string | null;
}
export type GmailPayload = BasePayload &
  MailFields & {
    source: 'gmail';
    labels: string[];
    headers: Array<{ name: string; value: string }>;
    attachments: GmailAttachment[];
  };
/** The `gmail` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateGmailPayload(value: PayloadFields): asserts value is PayloadFields & GmailPayload {
  validateMailParticipants(value);
  validateMailFields(value);
  list(value.labels);
  value.labels.forEach(text);
  list(value.headers);
  for (const header of value.headers) {
    object(header);
    text(header.name);
    text(header.value);
  }
  list(value.attachments);
  const partKeys = new Set<string>();
  for (const attachment of value.attachments) {
    object(attachment);
    key(attachment.partKey);
    text(attachment.partKey);
    requireSource(!partKeys.has(attachment.partKey), 'duplicate-part-key');
    partKeys.add(attachment.partKey);
    for (const field of ['filename', 'mimeType']) text(attachment[field]);
    for (const field of ['attachmentId', 'disposition', 'contentId', 'charset', 'inlineData'])
      nullableText(attachment[field]);
    requireSource(
      attachment.size === null ||
        (typeof attachment.size === 'number' && Number.isSafeInteger(attachment.size) && attachment.size >= 0),
      'invalid-attachment-size',
    );
    requireSource(
      attachment.bodyFormat === null || attachment.bodyFormat === 'text' || attachment.bodyFormat === 'html',
      'invalid-format',
    );
  }
}

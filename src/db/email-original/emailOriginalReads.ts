/**
 * The stored email HTML a full reader shows in its original view (native-email-rendering D2), read on the reader's
 * read-only connection. Only main prepares it for display; the raw body never crosses to the renderer as is.
 *
 * Gmail, Apple Mail and Outlook Mail store the selected body part as written (`body`, `body_format`), with the parts
 * the HTML embeds by content ID among their attachments. An inline part is shown only from bytes Brief already holds:
 * opening an email never starts an attachment download.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { isRecordPurged } from '../source/sourceLifecycle';
import type { ContentBodyStatus as BodyStatus } from '../../shared/web/types/content';

export type EmailOriginalSourceKind = 'gmail' | 'apple-mail' | 'outlook-mail';

export interface EmailInlinePart {
  /** The content ID without angle brackets, as the HTML's `cid:` URL names it. */
  contentId: string;
  attachmentId: string;
  mimeType: string;
  /** The held copy, relative to `<userData>/source-files/<source>/`; null when the bytes are not held. */
  relativePath: string | null;
}

export interface EmailOriginalSource {
  source: EmailOriginalSourceKind;
  body: string;
  bodyFormat: 'html' | 'text';
  bodyStatus: BodyStatus;
  inline: EmailInlinePart[];
}

const TABLES: Record<
  EmailOriginalSourceKind,
  { messages: string; attachments: string; downloads: string; inline: string }
> = {
  gmail: {
    messages: 'gmail_messages',
    attachments: 'gmail_attachments',
    downloads: 'gmail_attachment_downloads',
    inline: 'a.content_id IS NOT NULL',
  },
  'apple-mail': {
    messages: 'apple_mail_messages',
    attachments: 'apple_mail_attachments',
    downloads: 'apple_mail_attachment_downloads',
    inline: 'a.content_id IS NOT NULL',
  },
  'outlook-mail': {
    messages: 'outlook_mail_messages',
    attachments: 'outlook_mail_attachments',
    downloads: 'outlook_mail_attachment_downloads',
    inline: "a.content_id IS NOT NULL AND a.kind='file'",
  },
};

const bareContentId = (id: string): string => id.trim().replace(/^<|>$/g, '');

/** The record's stored body and inline parts; null for a record that is not a live, viewable email. */
export function emailOriginalSource(db: Db, recordId: string): EmailOriginalSource | null {
  const record = stmt(db, "SELECT kind FROM source_records WHERE id=? AND state='live'").get(recordId) as
    { kind: string } | undefined;
  if (!record || !(record.kind in TABLES) || isRecordPurged(db, recordId)) return null;
  const source = record.kind as EmailOriginalSourceKind;
  const t = TABLES[source];
  const row = stmt(db, `SELECT body,body_format,body_status FROM ${t.messages} WHERE record_id=?`).get(recordId) as
    { body: string; body_format: 'html' | 'text'; body_status: BodyStatus } | undefined;
  if (!row) return null;
  const parts = stmt(
    db,
    `SELECT a.id,a.content_id,a.mime_type,d.state,d.relative_path FROM ${t.attachments} a
     LEFT JOIN ${t.downloads} d ON d.attachment_id=a.id
     WHERE a.record_id=? AND ${t.inline} ORDER BY a.id`,
  ).all(recordId) as Array<{
    id: string;
    content_id: string;
    mime_type: string;
    state: string | null;
    relative_path: string | null;
  }>;
  return {
    source,
    body: row.body,
    bodyFormat: row.body_format,
    bodyStatus: row.body_status,
    inline: parts.map((p) => ({
      contentId: bareContentId(p.content_id),
      attachmentId: p.id,
      mimeType: p.mime_type,
      relativePath: p.state === 'downloaded' && p.relative_path ? p.relative_path : null,
    })),
  };
}

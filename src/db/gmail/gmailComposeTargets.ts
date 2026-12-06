/**
 * The point reads Gmail compose needs (add-gmail-compose): the held message a
 * Reply, Reply all, Forward or Edit draft starts from, the files a Forward
 * carries, and the stored attachment a forwarded draft part came from. Each
 * reads by primary key or record id.
 */
import type { Db } from '../index';

export interface GmailComposeTarget {
  recordId: string;
  accountId: string;
  messageId: string;
  threadId: string | null;
  /** The message carries Gmail's `DRAFT` label. */
  isDraft: boolean;
  body: string;
  bodyFormat: 'text' | 'html';
  /** The stored `Subject` header; '' when it has none. */
  subject: string;
  /** The stored `Reply-To` header as written (R75: Reply answers it in place of From); '' when it has none. */
  replyTo: string;
  /** The message's email parties in stored order: who sent it and whom it went to. */
  participants: Array<{ role: 'sender' | 'to' | 'cc' | 'bcc'; address: string }>;
}

/** The held Gmail message `recordId`, or undefined when it is not a Gmail record Brief holds. */
export function gmailComposeTarget(db: Db, recordId: string): GmailComposeTarget | undefined {
  const row = db
    .prepare(
      `SELECT m.record_id recordId, m.account_id accountId, m.message_id messageId, m.thread_id threadId,
        EXISTS(SELECT 1 FROM gmail_message_labels l WHERE l.record_id=m.record_id AND l.label='DRAFT') isDraft,
        m.body body, m.body_format bodyFormat,
        (SELECT h.value FROM gmail_message_headers h WHERE h.record_id=m.record_id AND lower(h.name)='subject'
          ORDER BY h.ordinal LIMIT 1) subject,
        (SELECT h.value FROM gmail_message_headers h WHERE h.record_id=m.record_id AND lower(h.name)='reply-to'
          ORDER BY h.ordinal LIMIT 1) replyTo
       FROM gmail_messages m WHERE m.record_id=?`,
    )
    .get(recordId) as
    | (Omit<GmailComposeTarget, 'isDraft' | 'subject' | 'replyTo' | 'participants'> & {
        isDraft: number;
        subject: string | null;
        replyTo: string | null;
      })
    | undefined;
  if (!row) return undefined;
  const participants = db
    .prepare(
      `SELECT role, value address FROM gmail_message_participants
       WHERE record_id=? AND kind='email' AND role IN ('sender','to','cc','bcc') ORDER BY ordinal`,
    )
    .all(recordId) as GmailComposeTarget['participants'];
  return { ...row, isDraft: row.isDraft === 1, subject: row.subject ?? '', replyTo: row.replyTo ?? '', participants };
}

/**
 * The original message's stored attachment a forwarded draft part came from (D7), matched by filename and
 * declared size; a forward draft's parts carry new Gmail ids, so ids cannot match.
 */
export function gmailForwardedAttachment(
  db: Db,
  originalRecordId: string,
  filename: string,
  size: number,
): { attachmentId: string } | undefined {
  const id = db
    .prepare(
      'SELECT id FROM gmail_attachments WHERE record_id=? AND filename=? AND declared_size=? ORDER BY part_key LIMIT 1',
    )
    .pluck()
    .get(originalRecordId, filename, size) as string | undefined;
  return id === undefined ? undefined : { attachmentId: id };
}

/**
 * The files a Forward of `recordId` carries (R29): its stored attachments in part order, without body parts
 * and inline parts (a stored Content-Disposition header starting `inline`, or a Content-ID without one starting
 * `attachment`). An unknown size is 0.
 */
export function gmailForwardableAttachments(
  db: Db,
  recordId: string,
): Array<{ attachmentId: string; filename: string; size: number }> {
  return db
    .prepare(
      `SELECT id attachmentId, filename, coalesce(declared_size, 0) size FROM gmail_attachments
       WHERE record_id=? AND body_format IS NULL AND filename<>''
         AND lower(ltrim(coalesce(disposition, ''))) NOT LIKE 'inline%'
         AND (coalesce(content_id, '') = '' OR lower(ltrim(coalesce(disposition, ''))) LIKE 'attachment%')
       ORDER BY part_key`,
    )
    .all(recordId) as Array<{ attachmentId: string; filename: string; size: number }>;
}

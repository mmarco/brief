/** WhatsApp media downloads: static SQL over whatsapp_attachment_downloads and whatsapp_file_cleanup. */
import { hasRetainedVersionStore } from '../source/sourceLifecycle';
import { acquisitionRetiredSql } from '../source/sourceRecordFiles';
import { stmt } from '../statements';
import type { Db } from '../index';
import {
  queueWhatsappFileRemoval,
  WHATSAPP_MEDIA_EXPIRED,
  WHATSAPP_MEDIA_NOT_ON_PHONE,
  WHATSAPP_MEDIA_OVER_LIMIT,
  type WhatsappAttachmentRow,
} from './whatsapp';
import { createFileJobs, fileRetrySql } from '../source/sourceFileJobs';
import { getSourceConnection } from '../source/sourceAccounts';
import { requireSource } from '../../source/contract';
import { MESSAGE_ATTACHMENT_AUTO_LIMIT } from '../../shared/web/messageAttachmentSize';

export interface WhatsappFileJob extends WhatsappAttachmentRow {
  account_id: string;
  generation: number;
  state: string;
  relative_path: string | null;
  temp_path: string | null;
  digest: string | null;
  byte_count: number | null;
  error_code: string | null;
  chat_jid: string;
  message_id: string;
  deleted_at: number | null;
  /** When the user last asked for this file (opened its message, or Retry); null when nobody has. */
  requested_at: number | null;
}

/** WhatsApp downloads on the shared file-job engine (src/db/source/sourceFileJobs.ts). */
export const whatsappFileEngine = createFileJobs<WhatsappFileJob>({
  table: 'whatsapp_attachment_downloads',
  attachmentsTable: 'whatsapp_attachments',
  cleanupTable: 'whatsapp_file_cleanup',
  filenameSql: `SELECT a.filename,a.mime_type mime,a.media_type media,m.timestamp,a.fingerprint,d.generation,r.revision FROM whatsapp_attachments a JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id JOIN whatsapp_messages m ON m.record_id=a.record_id JOIN source_records r ON r.id=m.record_id WHERE a.id=?`,
  jobSql: `SELECT a.*,d.account_id,d.generation,d.state,d.relative_path,d.temp_path,d.digest,d.byte_count,d.error_code,d.requested_at,m.chat_jid,m.message_id,m.deleted_at
    FROM whatsapp_attachments a JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id JOIN whatsapp_messages m ON m.record_id=a.record_id WHERE a.id=?`,
  active: 'downloading',
  done: 'downloaded',
  code: 'whatsapp',
  retryableExtra: ['unavailable'],
  // WhatsApp no longer serving the media, the phone no longer holding it, or its size, is a property of the media: unavailable.
  failState: (code) =>
    code === 'attachment-auto-size-limit'
      ? 'on-demand'
      : [WHATSAPP_MEDIA_EXPIRED, WHATSAPP_MEDIA_OVER_LIMIT, WHATSAPP_MEDIA_NOT_ON_PHONE].includes(code)
        ? 'unavailable'
        : 'failed',
  queueRemoval: queueWhatsappFileRemoval,
});
export const {
  job: whatsappFileJob,
  local: whatsappLocalFile,
  current: currentWhatsappFile,
  change: changeWhatsappFile,
  cleanupPage: whatsappCleanupPage,
} = whatsappFileEngine;

/**
 * The next download: explicit requests first, then eligible small files by
 * newest message. Message age does not change automatic eligibility. A file that failed for a reason of its own goes
 * behind them, and comes again after the wait of D6 (make-source-imports-resilient D9).
 */
export function pendingWhatsappFile(db: Db, account: string, now: number = Date.now()): WhatsappFileJob | undefined {
  const retry = fileRetrySql('d');
  const row = stmt(
    db,
    `SELECT d.attachment_id id FROM whatsapp_attachment_downloads d
    JOIN whatsapp_attachments a ON a.id=d.attachment_id JOIN whatsapp_messages m ON m.record_id=a.record_id
    WHERE d.account_id=? AND (d.state='pending' OR ${retry.due}) AND m.deleted_at IS NULL
      AND (d.requested_at IS NOT NULL OR (a.declared_size>=0 AND a.declared_size<?))
    ${hasRetainedVersionStore(db) ? `AND NOT ${acquisitionRetiredSql('whatsapp_attachments', 'd.attachment_id')}` : ''}
    ORDER BY ${retry.nextTry}, d.requested_at IS NULL, d.requested_at DESC, m.timestamp DESC, d.attachment_id LIMIT 1`,
  ).get(account, now, MESSAGE_ATTACHMENT_AUTO_LIMIT) as { id: string } | undefined;
  return row ? whatsappFileJob(db, row.id) : undefined;
}

/** The single attachment created by a verified outbound native message. */
export function sentWhatsappAttachmentJob(
  db: Db,
  account: string,
  chatJid: string,
  messageId: string,
): WhatsappFileJob | undefined {
  const rows = db
    .prepare(
      `SELECT a.id FROM whatsapp_attachments a
    JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id
    JOIN whatsapp_messages m ON m.record_id=a.record_id
    WHERE d.account_id=? AND m.account_id=? AND m.chat_jid=? AND m.message_id=?
    ORDER BY a.ordinal LIMIT 2`,
    )
    .all(account, account, chatJid, messageId) as { id: string }[];
  if (rows.length !== 1) return undefined;
  return whatsappFileJob(db, rows[0]!.id);
}

/** Retry only the exact acknowledged outbound copy; provider downloads keep their own retry policy. */
export function requeueSentWhatsappAttachment(
  db: Db,
  account: string,
  generation: number,
  chatJid: string,
  messageId: string,
  attachmentId: string,
): boolean {
  const source = sentWhatsappAttachmentJob(db, account, chatJid, messageId);
  if (
    !source ||
    source.id !== attachmentId ||
    source.generation !== generation ||
    !['failed', 'unavailable'].includes(source.state) ||
    source.relative_path !== null ||
    source.temp_path !== null
  )
    return false;
  return (
    stmt(
      db,
      `UPDATE whatsapp_attachment_downloads
       SET state='pending',phase='queued',error_code=NULL,updated_at=?
       WHERE attachment_id=? AND account_id=? AND generation=?
         AND state IN ('failed','unavailable')
         AND relative_path IS NULL AND temp_path IS NULL
         AND EXISTS (
           SELECT 1 FROM whatsapp_attachments a
           JOIN whatsapp_messages m ON m.record_id=a.record_id
           WHERE a.id=whatsapp_attachment_downloads.attachment_id
             AND m.account_id=? AND m.chat_jid=? AND m.message_id=?
         )`,
    ).run(Date.now(), attachmentId, account, generation, account, chatJid, messageId).changes === 1
  );
}

/** Reconcile old queue states in bounded batches under the size rule. */
export function deferOlderWhatsappFiles(db: Db, account: string, now: number): number {
  const deferred = stmt(
    db,
    `UPDATE whatsapp_attachment_downloads SET state='on-demand',updated_at=?
    WHERE attachment_id IN (SELECT d.attachment_id FROM whatsapp_attachment_downloads d
      JOIN whatsapp_attachments a ON a.id=d.attachment_id
      WHERE d.account_id=? AND d.state='pending' AND d.requested_at IS NULL
        AND (a.declared_size IS NULL OR a.declared_size<0 OR a.declared_size>=?) LIMIT 100)`,
  ).run(now, account, MESSAGE_ATTACHMENT_AUTO_LIMIT).changes;
  const queued = stmt(
    db,
    `UPDATE whatsapp_attachment_downloads SET state='pending',updated_at=?
    WHERE attachment_id IN (SELECT d.attachment_id FROM whatsapp_attachment_downloads d
      JOIN whatsapp_attachments a ON a.id=d.attachment_id JOIN whatsapp_messages m ON m.record_id=a.record_id
      WHERE d.account_id=? AND d.state='on-demand' AND d.requested_at IS NULL AND d.error_code IS NULL
        AND m.deleted_at IS NULL AND a.downloadable=1 AND a.declared_size>=0 AND a.declared_size<? LIMIT 100)`,
  ).run(now, account, MESSAGE_ATTACHMENT_AUTO_LIMIT).changes;
  return deferred + queued;
}
/**
 * An explicit Download queues on-demand media and expired media, which can
 * ask the phone to re-upload. Refused while the account
 * is disconnected; false when there was nothing to queue (downloading, stored,
 * over the limit or gone from the phone).
 */
export function requestWhatsappFile(db: Db, id: string, now: number = Date.now()): boolean {
  return db
    .transaction(() => {
      const row = whatsappLocalFile(db, id);
      requireSource(row, 'missing-whatsapp-file');
      requireSource(getSourceConnection(db, row.account_id).enabled, 'reconnect-required');
      requireSource(whatsappFileJob(db, id)?.deleted_at === null, 'whatsapp-message-deleted');
      return (
        stmt(
          db,
          `UPDATE whatsapp_attachment_downloads SET state='pending',phase='queued',error_code=NULL,requested_at=?,updated_at=?
      WHERE attachment_id=? AND (state IN ('on-demand','pending') OR (state='unavailable' AND error_code=?))`,
        ).run(now, now, id, WHATSAPP_MEDIA_EXPIRED).changes > 0
      );
    })
    .immediate();
}

/** Over the helper's limit, or gone from the phone too: no download can succeed, so Retry is refused. */
export function whatsappRetryRefused(db: Db, id: string): boolean {
  const row = stmt(db, 'SELECT state,error_code FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(id) as
    { state: string; error_code: string | null } | undefined;
  return (
    row?.state === 'unavailable' &&
    (row.error_code === WHATSAPP_MEDIA_OVER_LIMIT || row.error_code === WHATSAPP_MEDIA_NOT_ON_PHONE)
  );
}

/** Failures that say nothing about the file (offline, not linked): queued again on the next pass. */
export const WHATSAPP_TRANSIENT_DOWNLOAD_CODES = [
  'whatsapp-unreachable',
  'whatsapp-not-linked',
  'whatsapp-helper-missing',
  'whatsapp-store-locked',
] as const;
/**
 * Failures that say nothing about the file and do not stop the other downloads: the chat shows an unread count, so
 * the browser path does not open it now (add-browser-session-sources D5a). Queued again on the next pass.
 */
export const WHATSAPP_DEFERRED_DOWNLOAD_CODES = ['whatsapp-chat-unread'] as const;
export function requeueTransientWhatsappFiles(db: Db, account: string): void {
  const codes = [...WHATSAPP_TRANSIENT_DOWNLOAD_CODES, ...WHATSAPP_DEFERRED_DOWNLOAD_CODES];
  stmt(
    db,
    `UPDATE whatsapp_attachment_downloads SET state='pending',phase='queued',error_code=NULL,updated_at=?
    WHERE account_id=? AND state='failed' AND error_code IN (${codes.map(() => '?').join(',')})`,
  ).run(Date.now(), account, ...codes);
}

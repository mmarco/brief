/** AppleMail's authoritative storage. Every mutation participates in the caller's transaction. */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
export interface RetainedAppleMailMessage {
  id: string;
  nativeKey: string;
  sourceMessageId: string | null;
  mailboxKey: string;
  hasUncopiedPart: number;
}
export function retainedAppleMailMessages(db: Db, accountId: string, after: string): RetainedAppleMailMessage[] {
  return db
    .prepare(
      `SELECT r.id,r.native_key nativeKey,m.source_message_id sourceMessageId,m.mailbox_key mailboxKey,
                        EXISTS(SELECT 1 FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
                            WHERE a.record_id=r.id AND d.state!='downloaded') hasUncopiedPart
                        FROM source_records r JOIN apple_mail_messages m ON m.record_id=r.id WHERE r.account_id=? AND r.state='live' AND r.id>? ORDER BY r.id LIMIT 100`,
    )
    .all(accountId, after) as RetainedAppleMailMessage[];
}
export interface CurrentAppleMailMessage {
  id: string;
  sourceMessageId: string | null;
  storeKey: string;
  mailboxKey: string;
  hasUncopiedPart: number;
}
export function currentAppleMailMessage(db: Db, accountId: string, nativeKey: string): CurrentAppleMailMessage | null {
  return (
    (stmt(
      db,
      `SELECT r.id,m.source_message_id sourceMessageId,m.store_key storeKey,m.mailbox_key mailboxKey,
                        EXISTS(SELECT 1 FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
                            WHERE a.record_id=r.id AND d.state!='downloaded') hasUncopiedPart
                        FROM source_records r JOIN apple_mail_messages m ON m.record_id=r.id
                        WHERE r.account_id=? AND r.native_key=? AND r.state='live'`,
    ).get(accountId, nativeKey) as CurrentAppleMailMessage | undefined) ?? null
  );
}
export function uncopiedAppleMailParts(db: Db, recordId: string): Set<string> {
  return new Set(
    (
      stmt(
        db,
        `SELECT a.part_key partKey FROM apple_mail_attachments a
                        JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
                        WHERE a.record_id=? AND d.state!='downloaded'`,
      ).all(recordId) as Array<{ partKey: string }>
    ).map((row) => row.partKey),
  );
}
import { stmt } from '../statements';
import {
  enumerateScopeByTable,
  normalizedColumns,
  readNormalized,
  upsertColumns,
  writeAttachments,
  type AttachmentTables,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';
import { fingerprint } from '../../source/fingerprint';
import {
  requireSource,
  validateScope,
  type SourcePayloads,
  type AppleMailAttachment,
  type SourceParticipant,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';
type Payload = SourcePayloads['apple-mail'];
interface MessageRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  message_id: string;
  thread_id: string | null;
  sent_at: number | null;
  received_at: number | null;
  timestamp: number | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
  deep_link: string | null;
  provider_revision: string | null;
  mailbox_key: string;
  store_key: string;
  rfc_message_id: string | null;
  source_message_id: string | null;
  flags: number;
  read: number;
  flagged: number;
  attachment_coverage: Payload['attachmentCoverage'];
}
export interface AttachmentRow {
  id: string;
  record_id: string;
  part_key: string;
  locator_json: string | null;
  filename: string;
  mime_type: string;
  disposition: string | null;
  content_id: string | null;
  declared_size: number | null;
  body_format: 'text' | 'html' | null;
  charset: string | null;
  fingerprint: string;
}
export function appleMailAttachments(db: Db, recordId: string): AttachmentRow[] {
  return stmt(db, 'SELECT * FROM apple_mail_attachments WHERE record_id=? ORDER BY part_key').all(
    recordId,
  ) as AttachmentRow[];
}
function attachmentPayload(a: AttachmentRow): AppleMailAttachment {
  return {
    partKey: a.part_key,
    locator: a.locator_json === null ? null : (JSON.parse(a.locator_json) as AppleMailAttachment['locator']),
    filename: a.filename,
    mimeType: a.mime_type,
    disposition: a.disposition,
    contentId: a.content_id,
    size: a.declared_size,
    bodyFormat: a.body_format,
    charset: a.charset,
  };
}
/** Called before cascades; the cleanup table deliberately has no parent FK. */
export function queueAppleMailFileRemoval(db: Db, attachmentId: string): void {
  const row = stmt(
    db,
    'SELECT account_id,relative_path,temp_path FROM apple_mail_attachment_downloads WHERE attachment_id=?',
  ).get(attachmentId) as
    | {
        account_id: string;
        relative_path: string | null;
        temp_path: string | null;
      }
    | undefined;
  if (!row) return;
  for (const path of [row.relative_path, row.temp_path])
    if (path)
      stmt(db, 'INSERT OR IGNORE INTO apple_mail_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)').run(
        randomUUID(),
        row.account_id,
        path,
      );
}
const ATTACHMENTS: AttachmentTables<AppleMailAttachment, AttachmentRow> = {
  table: 'apple_mail_attachments',
  jobTable: 'apple_mail_attachment_downloads',
  rows: appleMailAttachments,
  rowKey: (row) => row.part_key,
  key: (a) => a.partKey,
  fingerprint: (a) => fingerprint(a),
  columns: (a) => ({
    part_key: a.partKey,
    locator_json: a.locator === null ? null : JSON.stringify(a.locator),
    filename: a.filename,
    mime_type: a.mimeType,
    disposition: a.disposition,
    content_id: a.contentId,
    declared_size: a.size,
    body_format: a.bodyFormat,
    charset: a.charset,
  }),
  queueRemoval: queueAppleMailFileRemoval,
};
export const appleMailRepository: SourceRepository = {
  source: 'apple-mail',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'appleMail-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'apple-mail', 'source-mismatch');
    const old = stmt(db, 'SELECT source_message_id,store_key FROM apple_mail_messages WHERE record_id=?').get(
      record.id,
    ) as
      | {
          source_message_id: string | null;
          store_key: string;
        }
      | undefined;
    requireSource(
      !old || (old.source_message_id === p.sourceMessageId && old.store_key === p.storeKey),
      'mail-native-identity-conflict',
    );
    const row: MessageRow = {
      record_id: record.id,
      account_id: record.account_id,
      message_id: p.messageId,
      thread_id: p.threadId,
      sent_at: p.sentAt,
      received_at: p.receivedAt,
      timestamp: p.timestamp,
      context: p.context,
      title: p.title,
      body: p.body,
      body_format: p.bodyFormat,
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      deep_link: p.deepLink ?? null,
      provider_revision: p.providerRevision ?? null,
      mailbox_key: p.mailboxKey,
      store_key: p.storeKey,
      rfc_message_id: p.rfcMessageId,
      source_message_id: p.sourceMessageId,
      flags: p.flags,
      read: Number(p.read),
      flagged: Number(p.flagged),
      attachment_coverage: p.attachmentCoverage,
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'apple_mail_messages', row);
    for (const table of ['apple_mail_message_headers', 'apple_mail_message_participants'])
      stmt(db, `DELETE FROM ${table} WHERE record_id=?`).run(record.id);
    p.headers.forEach((h, i) =>
      stmt(db, 'INSERT INTO apple_mail_message_headers VALUES(?,?,?,?)').run(record.id, i, h.name, h.value),
    );
    p.participants.forEach((a, i) =>
      stmt(db, 'INSERT INTO apple_mail_message_participants VALUES(?,?,?,?,?,?)').run(
        record.id,
        i,
        a.role,
        a.kind,
        a.value,
        a.name ?? null,
      ),
    );
    writeAttachments(db, ATTACHMENTS, record, p.attachments);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM apple_mail_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as MessageRow | undefined;
    if (!r) return;
    const participants = (
      stmt(
        db,
        'SELECT role,kind,value,name FROM apple_mail_message_participants WHERE record_id=? ORDER BY ordinal',
      ).all(record.id) as Array<
        Omit<SourceParticipant, 'name'> & {
          name: string | null;
        }
      >
    ).map((a) => ({ role: a.role, kind: a.kind, value: a.value, ...(a.name === null ? {} : { name: a.name }) }));
    const payload: Payload = {
      source: 'apple-mail',
      nativeKey: record.native_key,
      messageId: r.message_id,
      threadId: r.thread_id,
      sentAt: r.sent_at,
      receivedAt: r.received_at,
      timestamp: r.timestamp,
      context: r.context,
      title: r.title,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      participants,
      headers: stmt(db, 'SELECT name,value FROM apple_mail_message_headers WHERE record_id=? ORDER BY ordinal').all(
        record.id,
      ) as Payload['headers'],
      attachments: appleMailAttachments(db, record.id).map(attachmentPayload),
      mailboxKey: r.mailbox_key,
      storeKey: r.store_key,
      rfcMessageId: r.rfc_message_id,
      sourceMessageId: r.source_message_id,
      flags: r.flags,
      read: !!r.read,
      flagged: !!r.flagged,
      attachmentCoverage: r.attachment_coverage,
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.deep_link === null ? {} : { deepLink: r.deep_link }),
      ...(r.provider_revision === null ? {} : { providerRevision: r.provider_revision }),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'appleMail-transaction-required');
    for (const a of appleMailAttachments(db, record.id)) queueAppleMailFileRemoval(db, a.id);
    stmt(db, 'DELETE FROM apple_mail_messages WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope: (db, account, scope, after, limit) =>
    enumerateScopeByTable(db, 'apple_mail_messages', account, scope, after, limit),
};

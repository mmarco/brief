/** Gmail's authoritative storage. Every mutation participates in the caller's transaction. */
import { mailReadPage } from '../inbox/mailReadPage';
import { stmt } from '../statements';
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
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
  type GmailAttachment,
  type SourceParticipant,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';
import { observeProviderStar } from '../stars/messageStarLifecycle';

type Payload = SourcePayloads['gmail'];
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
}
export interface AttachmentRow {
  id: string;
  record_id: string;
  part_key: string;
  provider_id: string | null;
  filename: string;
  mime_type: string;
  disposition: string | null;
  content_id: string | null;
  declared_size: number | null;
  body_format: 'text' | 'html' | null;
  charset: string | null;
  inline_data: string | null;
  fingerprint: string;
}
export function gmailInboxReadPage(db: Db, account: string, after: string, limit: number, now = Date.now(), lower = 0) {
  return mailReadPage('gmail', db, account, after, limit, now, lower).map(({ id, nativeKey, cursor }) => ({
    id,
    nativeKey,
    cursor,
  }));
}

export function gmailAttachments(db: Db, recordId: string): AttachmentRow[] {
  return stmt(db, 'SELECT * FROM gmail_attachments WHERE record_id=? ORDER BY part_key').all(
    recordId,
  ) as AttachmentRow[];
}
function attachmentPayload(a: AttachmentRow): GmailAttachment {
  return {
    partKey: a.part_key,
    attachmentId: a.provider_id,
    filename: a.filename,
    mimeType: a.mime_type,
    disposition: a.disposition,
    contentId: a.content_id,
    size: a.declared_size,
    bodyFormat: a.body_format,
    charset: a.charset,
    inlineData: a.inline_data,
  };
}
/** Called before cascades; the cleanup table deliberately has no parent FK. */
export function queueGmailFileRemoval(db: Db, attachmentId: string): void {
  const row = stmt(
    db,
    'SELECT account_id,relative_path,temp_path FROM gmail_attachment_downloads WHERE attachment_id=?',
  ).get(attachmentId) as { account_id: string; relative_path: string | null; temp_path: string | null } | undefined;
  if (!row) return;
  for (const path of [row.relative_path, row.temp_path])
    if (path)
      stmt(db, 'INSERT OR IGNORE INTO gmail_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)').run(
        randomUUID(),
        row.account_id,
        path,
      );
}
const ATTACHMENTS: AttachmentTables<GmailAttachment, AttachmentRow> = {
  table: 'gmail_attachments',
  jobTable: 'gmail_attachment_downloads',
  rows: gmailAttachments,
  rowKey: (row) => row.part_key,
  key: (a) => a.partKey,
  fingerprint: (a) => fingerprint(a),
  columns: (a) => ({
    part_key: a.partKey,
    provider_id: a.attachmentId,
    filename: a.filename,
    mime_type: a.mimeType,
    disposition: a.disposition,
    content_id: a.contentId,
    declared_size: a.size,
    body_format: a.bodyFormat,
    charset: a.charset,
    inline_data: a.inlineData,
  }),
  queueRemoval: queueGmailFileRemoval,
};
export const gmailRepository: SourceRepository = {
  source: 'gmail',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored, check) {
    requireSource(db.inTransaction, 'gmail-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'gmail', 'source-mismatch');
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
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'gmail_messages', row);
    for (const table of ['gmail_message_headers', 'gmail_message_participants', 'gmail_message_labels'])
      stmt(db, `DELETE FROM ${table} WHERE record_id=?`).run(record.id);
    p.headers.forEach((h, i) =>
      stmt(db, 'INSERT INTO gmail_message_headers VALUES(?,?,?,?)').run(record.id, i, h.name, h.value),
    );
    p.participants.forEach((a, i) =>
      stmt(db, 'INSERT INTO gmail_message_participants VALUES(?,?,?,?,?,?)').run(
        record.id,
        i,
        a.role,
        a.kind,
        a.value,
        a.name ?? null,
      ),
    );
    for (const label of new Set(p.labels))
      stmt(db, 'INSERT INTO gmail_message_labels VALUES(?,?)').run(record.id, label);
    writeAttachments(db, ATTACHMENTS, record, p.attachments);
    // The STARRED label as this check saw it (D6): a confirmed Brief star stays until a check that started after it.
    if (check) observeProviderStar(db, record.id, p.labels.includes('STARRED'), check.startedAt);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM gmail_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as MessageRow | undefined;
    if (!r) return;
    const participants = (
      stmt(db, 'SELECT role,kind,value,name FROM gmail_message_participants WHERE record_id=? ORDER BY ordinal').all(
        record.id,
      ) as Array<Omit<SourceParticipant, 'name'> & { name: string | null }>
    ).map((a) => ({ role: a.role, kind: a.kind, value: a.value, ...(a.name === null ? {} : { name: a.name }) }));
    const payload: Payload = {
      source: 'gmail',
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
      headers: stmt(db, 'SELECT name,value FROM gmail_message_headers WHERE record_id=? ORDER BY ordinal').all(
        record.id,
      ) as Payload['headers'],
      labels: (
        stmt(db, 'SELECT label FROM gmail_message_labels WHERE record_id=? ORDER BY label').all(record.id) as {
          label: string;
        }[]
      ).map((x) => x.label),
      attachments: gmailAttachments(db, record.id).map(attachmentPayload),
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.deep_link === null ? {} : { deepLink: r.deep_link }),
      ...(r.provider_revision === null ? {} : { providerRevision: r.provider_revision }),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'gmail-transaction-required');
    for (const a of gmailAttachments(db, record.id)) queueGmailFileRemoval(db, a.id);
    stmt(db, 'DELETE FROM gmail_messages WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope: (db, account, scope, after, limit) =>
    enumerateScopeByTable(db, 'gmail_messages', account, scope, after, limit),
};

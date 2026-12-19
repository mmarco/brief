/** Outlook Mail source repository (add-microsoft-outlook-mail): one row per immutable message id, children per write. */
import { mailReadPage } from '../inbox/mailReadPage';
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource, validateScope, type SourcePayloads } from '../../source/contract';
import type { OutlookMailAttachment } from '../../source/payloads/outlook-mail';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';
import { observeProviderStar } from '../stars/messageStarLifecycle';
import {
  enumerateScopeByTable,
  normalizedColumns,
  readNormalized,
  upsertColumns,
  writeAttachments,
  type AttachmentTables,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';

type Payload = SourcePayloads['outlook-mail'];
/** Every Outlook read that shows or counts a message adds this (D142). */
export const OUTLOOK_HELD_SQL = 'm.held=1';
interface MessageRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  message_id: string;
  thread_id: string | null;
  internet_message_id: string | null;
  folder_id: string;
  folder_role: string | null;
  folder_name: string;
  held: 0 | 1;
  sent_at: number | null;
  received_at: number | null;
  timestamp: number | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: 'html' | 'text';
  body_status: Payload['bodyStatus'];
  preview: string | null;
  deep_link: string | null;
  provider_revision: string | null;
  categories_json: string;
  on_behalf_json: string | null;
  reply_to_json: string;
  provider_unread: 0 | 1;
  provider_inbox: 0 | 1;
  provider_starred: 0 | 1;
  provider_sent: 0 | 1;
  provider_draft: 0 | 1;
}
export interface OutlookAttachmentRow {
  id: string;
  record_id: string;
  attachment_key: string;
  kind: OutlookMailAttachment['kind'];
  filename: string;
  mime_type: string;
  declared_size: number | null;
  is_inline: 0 | 1;
  content_id: string | null;
  link: string | null;
  fingerprint: string;
}
const bit = (b: boolean): 0 | 1 => (b ? 1 : 0);
export function outlookMailAttachments(db: Db, recordId: string): OutlookAttachmentRow[] {
  return stmt(db, 'SELECT * FROM outlook_mail_attachments WHERE record_id=? ORDER BY rowid').all(
    recordId,
  ) as OutlookAttachmentRow[];
}
export function queueOutlookMailFileRemoval(db: Db, attachmentId: string): void {
  const row = stmt(
    db,
    'SELECT account_id,relative_path,temp_path FROM outlook_mail_attachment_downloads WHERE attachment_id=?',
  ).get(attachmentId) as { account_id: string; relative_path: string | null; temp_path: string | null } | undefined;
  if (!row) return;
  for (const path of [row.relative_path, row.temp_path])
    if (path)
      stmt(db, 'INSERT OR IGNORE INTO outlook_mail_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)').run(
        randomUUID(),
        row.account_id,
        path,
      );
}
const fingerprint = (a: OutlookMailAttachment): string =>
  createHash('sha256')
    .update(JSON.stringify([a.kind, a.filename, a.mimeType, a.size, a.isInline, a.contentId, a.link]))
    .digest('hex');
const ATTACHMENTS: AttachmentTables<OutlookMailAttachment, OutlookAttachmentRow> = {
  table: 'outlook_mail_attachments',
  jobTable: 'outlook_mail_attachment_downloads',
  rows: outlookMailAttachments,
  rowKey: (row) => row.attachment_key,
  key: (a) => a.attachmentId,
  fingerprint,
  columns: (a) => ({
    attachment_key: a.attachmentId,
    kind: a.kind,
    filename: a.filename,
    mime_type: a.mimeType,
    declared_size: a.size,
    is_inline: bit(a.isInline),
    content_id: a.contentId,
    link: a.link,
  }),
  // A cloud link is never downloaded (spec): its job starts settled as unavailable, so no drain ever claims it.
  job: (a) => (a.kind === 'reference' ? { state: 'missing', error_code: 'outlook-cloud-link' } : {}),
  queueRemoval: queueOutlookMailFileRemoval,
};
function attachmentPayload(row: OutlookAttachmentRow): OutlookMailAttachment {
  return {
    attachmentId: row.attachment_key,
    kind: row.kind,
    filename: row.filename,
    mimeType: row.mime_type,
    size: row.declared_size,
    isInline: row.is_inline === 1,
    contentId: row.content_id,
    link: row.link,
  };
}
export const outlookMailRepository: SourceRepository = {
  source: 'outlook-mail',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored, check) {
    requireSource(db.inTransaction, 'outlook-mail-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'outlook-mail', 'source-mismatch');
    const row: MessageRow = {
      record_id: record.id,
      account_id: record.account_id,
      message_id: p.messageId,
      thread_id: p.threadId,
      internet_message_id: p.internetMessageId,
      folder_id: p.folder.id,
      folder_role: p.folder.role,
      folder_name: p.folder.name,
      held: bit(p.folder.held),
      sent_at: p.sentAt,
      received_at: p.receivedAt,
      timestamp: p.timestamp,
      context: p.context,
      title: p.title,
      body: p.body,
      body_format: p.bodyFormat === 'html' ? 'html' : 'text',
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      deep_link: p.deepLink ?? null,
      provider_revision: p.providerRevision ?? null,
      categories_json: JSON.stringify(p.categories),
      on_behalf_json: p.onBehalfOf === null ? null : JSON.stringify(p.onBehalfOf),
      reply_to_json: JSON.stringify(p.replyTo),
      provider_unread: bit(!p.isRead),
      provider_inbox: bit(p.folder.role === 'inbox' && !p.isDraft),
      provider_starred: bit(p.flagged),
      provider_sent: bit(p.folder.role === 'sentitems'),
      provider_draft: bit(p.isDraft),
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'outlook_mail_messages', row);
    for (const table of ['outlook_mail_message_headers', 'outlook_mail_message_participants'])
      stmt(db, `DELETE FROM ${table} WHERE record_id=?`).run(record.id);
    p.headers.forEach((h, i) =>
      stmt(db, 'INSERT INTO outlook_mail_message_headers VALUES(?,?,?,?)').run(record.id, i, h.name, h.value),
    );
    p.participants.forEach((a, i) =>
      stmt(db, 'INSERT INTO outlook_mail_message_participants VALUES(?,?,?,?,?,?)').run(
        record.id,
        i,
        a.role,
        a.kind,
        a.value,
        a.name ?? null,
      ),
    );
    writeAttachments(db, ATTACHMENTS, record, p.attachments);
    // Outlook's flag as this check saw it (D6): a confirmed Brief star stays until a check that started after it.
    if (check) observeProviderStar(db, record.id, p.flagged, check.startedAt);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM outlook_mail_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as MessageRow | undefined;
    if (!r) return undefined;
    const participants = (
      stmt(
        db,
        'SELECT role,kind,value,name FROM outlook_mail_message_participants WHERE record_id=? ORDER BY ordinal',
      ).all(record.id) as Array<{
        role: 'sender' | 'to' | 'cc' | 'bcc';
        kind: 'email' | 'phone' | 'handle';
        value: string;
        name: string | null;
      }>
    ).map(({ name, ...rest }) => ({ ...rest, ...(name === null ? {} : { name }) }));
    const headers = stmt(
      db,
      'SELECT name,value FROM outlook_mail_message_headers WHERE record_id=? ORDER BY ordinal',
    ).all(record.id) as Array<{ name: string; value: string }>;
    const payload: Payload = {
      source: 'outlook-mail',
      nativeKey: record.native_key,
      messageId: r.message_id,
      threadId: r.thread_id,
      internetMessageId: r.internet_message_id,
      context: r.context,
      title: r.title,
      timestamp: r.timestamp,
      sentAt: r.sent_at,
      receivedAt: r.received_at,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      participants,
      folder: {
        id: r.folder_id,
        role: r.folder_role as Payload['folder']['role'],
        name: r.folder_name,
        held: r.held === 1,
      },
      isRead: r.provider_unread === 0,
      flagged: r.provider_starred === 1,
      isDraft: r.provider_draft === 1,
      categories: JSON.parse(r.categories_json) as string[],
      headers,
      onBehalfOf: r.on_behalf_json === null ? null : (JSON.parse(r.on_behalf_json) as Payload['onBehalfOf']),
      replyTo: JSON.parse(r.reply_to_json) as Payload['replyTo'],
      attachments: outlookMailAttachments(db, record.id).map(attachmentPayload),
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.deep_link === null ? {} : { deepLink: r.deep_link }),
      ...(r.provider_revision === null ? {} : { providerRevision: r.provider_revision }),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'outlook-mail-transaction-required');
    for (const a of outlookMailAttachments(db, record.id)) queueOutlookMailFileRemoval(db, a.id);
    stmt(db, 'DELETE FROM outlook_mail_messages WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope: (db, account, scope, after, limit) =>
    enumerateScopeByTable(db, 'outlook_mail_messages', account, scope, after, limit),
};

export function outlookBodyState(db: Db, account: string, key: string) {
  return stmt(
    db,
    `SELECT m.body,m.provider_revision,m.normalized_status,m.message_id,r.revision
 FROM source_records r JOIN outlook_mail_messages m ON r.id=m.record_id
 WHERE r.account_id=? AND r.native_key=? AND r.state='live'`,
  ).get(account, key) as
    | {
        body: string;
        provider_revision: string | null;
        normalized_status: string;
        message_id: string;
        revision: number;
      }
    | undefined;
}

export function recentOutlookInbox(db: Db, account: string, now: number, after: string, lower: number) {
  return mailReadPage('outlook-mail', db, account, after, 25, now, lower).map(
    ({ nativeKey: key, messageId: id, cursor }) => ({ key, id, cursor }),
  );
}
export function outlookRepairItems(db: Db, account: string, lower: number, after: string) {
  return stmt(
    db,
    `SELECT r.native_key AS key,m.message_id AS id,r.revision
 FROM source_records r JOIN outlook_mail_messages m ON r.id=m.record_id
 WHERE r.account_id=? AND r.native_key>? AND m.timestamp>=? AND m.held=1 AND r.state='live'
 AND m.normalized_status!='ok' AND NOT EXISTS(SELECT 1 FROM source_set_aside_items i
 WHERE i.account_id=r.account_id AND i.kind='message' AND i.item_key=m.message_id)
 ORDER BY r.native_key LIMIT 5`,
  ).all(account, after, lower) as Array<{ key: string; id: string; revision: number }>;
}

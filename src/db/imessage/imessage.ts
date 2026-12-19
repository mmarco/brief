/**
 * iMessage's authoritative storage. Every mutation participates in the caller's
 * transaction. Chats and their members are shared by many messages, so they are
 * upserted from each message's chat snapshot and removed with the chat's last
 * live message. Nothing here reads or writes canonical Contacts.
 */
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
  type ImessageAttachment,
  type ImessageHandle,
  type ImessageParticipant,
  type ImessageReaction,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';

type Payload = SourcePayloads['imessage'];
interface MessageRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  guid: string;
  row_id: number;
  chat_guid: string;
  timestamp: number;
  direction: Payload['direction'];
  service: string;
  receiving_handle: string | null;
  reply_to_guid: string | null;
  thread_originator_guid: string | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
}
export interface ImessageAttachmentRow {
  id: string;
  record_id: string;
  attachment_key: string;
  ordinal: number;
  filename: string;
  transfer_name: string;
  uti: string | null;
  mime_type: string | null;
  declared_size: number | null;
  is_sticker: number;
  original_path: string | null;
  original_missing: number;
  fingerprint: string;
}
interface HandleRow {
  handle: string | null;
  kind: ImessageHandle['kind'] | null;
  value: string | null;
}

function handleOf(row: HandleRow): ImessageHandle | null {
  return row.handle === null || row.kind === null || row.value === null
    ? null
    : { handle: row.handle, kind: row.kind, value: row.value };
}
/** What decides whether a copy is still the same file. Availability is not part of it:
 *  Messages deleting or offloading an original must never discard Brief's copy. */
function copyFingerprint(a: ImessageAttachment): string {
  return fingerprint({
    key: a.key,
    filename: a.filename,
    transferName: a.transferName,
    uti: a.uti,
    mimeType: a.mimeType,
    size: a.size,
    sticker: a.sticker,
  });
}
export function imessageAttachments(db: Db, recordId: string): ImessageAttachmentRow[] {
  return stmt(db, 'SELECT * FROM imessage_attachments WHERE record_id=? ORDER BY ordinal').all(
    recordId,
  ) as ImessageAttachmentRow[];
}
/** Called before cascades; the cleanup table deliberately has no parent FK. */
export function queueImessageFileRemoval(db: Db, attachmentId: string): void {
  const row = stmt(
    db,
    'SELECT account_id,relative_path,temp_path FROM imessage_attachment_copies WHERE attachment_id=?',
  ).get(attachmentId) as { account_id: string; relative_path: string | null; temp_path: string | null } | undefined;
  if (!row) return;
  for (const path of [row.relative_path, row.temp_path])
    if (path)
      stmt(db, 'INSERT OR IGNORE INTO imessage_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)').run(
        randomUUID(),
        row.account_id,
        path,
      );
}
function writeChat(db: Db, accountId: string, p: Payload): void {
  stmt(
    db,
    `INSERT INTO imessage_chats(account_id,chat_guid,row_id,identifier,display_name,is_group,service) VALUES(?,?,?,?,?,?,?)
  ON CONFLICT(account_id,chat_guid) DO UPDATE SET row_id=excluded.row_id,identifier=excluded.identifier,display_name=excluded.display_name,is_group=excluded.is_group,service=excluded.service`,
  ).run(accountId, p.chatKey, p.chat.rowId, p.chat.identifier, p.chat.name, Number(p.chat.isGroup), p.chat.service);
  stmt(db, 'DELETE FROM imessage_chat_members WHERE account_id=? AND chat_guid=?').run(accountId, p.chatKey);
  const insert = stmt(
    db,
    'INSERT INTO imessage_chat_members(account_id,chat_guid,ordinal,handle,kind,value) VALUES(?,?,?,?,?,?)',
  );
  p.chat.members.forEach((m, i) => insert.run(accountId, p.chatKey, i, m.handle, m.kind, m.value));
}
/** Remove a chat once no live message of its account references it. */
function collectChat(db: Db, accountId: string, chatGuid: string): void {
  stmt(
    db,
    `DELETE FROM imessage_chats WHERE account_id=? AND chat_guid=?
  AND NOT EXISTS (SELECT 1 FROM imessage_messages WHERE account_id=? AND chat_guid=?)`,
  ).run(accountId, chatGuid, accountId, chatGuid);
}
const ATTACHMENTS: AttachmentTables<ImessageAttachment, ImessageAttachmentRow> = {
  table: 'imessage_attachments',
  jobTable: 'imessage_attachment_copies',
  rows: imessageAttachments,
  rowKey: (row) => row.attachment_key,
  key: (a) => a.key,
  fingerprint: copyFingerprint,
  columns: (a, ordinal) => ({
    attachment_key: a.key,
    ordinal,
    filename: a.filename,
    transfer_name: a.transferName,
    uti: a.uti,
    mime_type: a.mimeType,
    declared_size: a.size,
    is_sticker: Number(a.sticker),
    original_path: a.originalPath,
    original_missing: Number(a.missing),
  }),
  job: (a) => ({
    state: a.missing ? 'unavailable' : 'pending',
    error_code: a.missing ? 'source-file-unavailable' : null,
  }),
  unchanged(db, old, a, ordinal) {
    // Same file: refresh availability and position only; the copy and its job stay.
    stmt(db, 'UPDATE imessage_attachments SET ordinal=?,original_path=?,original_missing=? WHERE id=?').run(
      ordinal,
      a.originalPath,
      Number(a.missing),
      old.id,
    );
    if (!a.missing)
      stmt(
        db,
        "UPDATE imessage_attachment_copies SET state='pending',phase='queued',error_code=NULL,updated_at=? WHERE attachment_id=? AND state='unavailable'",
      ).run(Date.now(), old.id);
  },
  queueRemoval: queueImessageFileRemoval,
};
export const imessageRepository: SourceRepository = {
  source: 'imessage',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'imessage-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'imessage', 'source-mismatch');
    const previous = stmt(db, 'SELECT chat_guid FROM imessage_messages WHERE record_id=?').get(record.id) as
      { chat_guid: string } | undefined;
    writeChat(db, record.account_id, p);
    const row: MessageRow = {
      record_id: record.id,
      account_id: record.account_id,
      guid: p.nativeKey,
      row_id: p.rowId,
      chat_guid: p.chatKey,
      timestamp: requireTimestamp(p.timestamp),
      direction: p.direction,
      service: p.service,
      receiving_handle: p.receivingHandle,
      reply_to_guid: p.replyToGuid,
      thread_originator_guid: p.threadOriginatorGuid,
      context: p.context,
      title: p.title,
      body: p.body,
      body_format: p.bodyFormat,
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'imessage_messages', row);
    if (previous && previous.chat_guid !== p.chatKey) collectChat(db, record.account_id, previous.chat_guid);
    stmt(db, 'DELETE FROM imessage_message_participants WHERE record_id=?').run(record.id);
    const party = stmt(
      db,
      'INSERT INTO imessage_message_participants(record_id,ordinal,role,is_self,handle,kind,value) VALUES(?,?,?,?,?,?,?)',
    );
    p.participants.forEach((x, i) =>
      party.run(
        record.id,
        i,
        x.role,
        Number(x.self),
        x.handle?.handle ?? null,
        x.handle?.kind ?? null,
        x.handle?.value ?? null,
      ),
    );
    stmt(db, 'DELETE FROM imessage_reactions WHERE record_id=?').run(record.id);
    const reaction = stmt(db, 'INSERT INTO imessage_reactions VALUES(?,?,?,?,?,?,?,?,?,?)');
    p.reactions.forEach((r, i) =>
      reaction.run(
        record.id,
        i,
        r.rowId,
        r.type,
        r.emoji,
        r.sender?.handle ?? null,
        r.sender?.kind ?? null,
        r.sender?.value ?? null,
        r.direction,
        r.createdAt,
      ),
    );
    writeAttachments(db, ATTACHMENTS, record, p.attachments);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM imessage_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as MessageRow | undefined;
    if (!r) return;
    const chat = stmt(
      db,
      'SELECT row_id,identifier,display_name,is_group,service FROM imessage_chats WHERE account_id=? AND chat_guid=?',
    ).get(r.account_id, r.chat_guid) as
      { row_id: number; identifier: string; display_name: string; is_group: number; service: string } | undefined;
    requireSource(chat, 'source-registry-inconsistent');
    const members = stmt(
      db,
      'SELECT handle,kind,value FROM imessage_chat_members WHERE account_id=? AND chat_guid=? ORDER BY ordinal',
    ).all(r.account_id, r.chat_guid) as ImessageHandle[];
    const reactions = (
      stmt(db, 'SELECT * FROM imessage_reactions WHERE record_id=? ORDER BY ordinal').all(record.id) as Array<{
        row_id: number;
        type: string;
        emoji: string;
        sender_handle: string | null;
        sender_kind: ImessageHandle['kind'] | null;
        sender_value: string | null;
        direction: ImessageReaction['direction'];
        created_at: number;
      }>
    ).map((x): ImessageReaction => ({
      rowId: x.row_id,
      type: x.type,
      emoji: x.emoji,
      sender: handleOf({ handle: x.sender_handle, kind: x.sender_kind, value: x.sender_value }),
      direction: x.direction,
      createdAt: x.created_at,
    }));
    const participants = (
      stmt(
        db,
        'SELECT role,is_self,handle,kind,value FROM imessage_message_participants WHERE record_id=? ORDER BY ordinal',
      ).all(record.id) as Array<HandleRow & { role: ImessageParticipant['role']; is_self: number }>
    ).map((x): ImessageParticipant => ({ role: x.role, self: x.is_self === 1, handle: handleOf(x) }));
    const attachments = imessageAttachments(db, record.id).map((a): ImessageAttachment => ({
      key: a.attachment_key,
      filename: a.filename,
      transferName: a.transfer_name,
      uti: a.uti,
      mimeType: a.mime_type,
      size: a.declared_size,
      sticker: a.is_sticker === 1,
      originalPath: a.original_path,
      missing: a.original_missing === 1,
    }));
    const payload: Payload = {
      source: 'imessage',
      nativeKey: record.native_key,
      rowId: r.row_id,
      chatKey: r.chat_guid,
      chat: {
        rowId: chat.row_id,
        identifier: chat.identifier,
        name: chat.display_name,
        isGroup: chat.is_group === 1,
        service: chat.service,
        members,
      },
      participants,
      direction: r.direction,
      service: r.service,
      receivingHandle: r.receiving_handle,
      replyToGuid: r.reply_to_guid,
      threadOriginatorGuid: r.thread_originator_guid,
      context: r.context,
      title: r.title,
      timestamp: r.timestamp,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      attachments,
      reactions,
      ...(r.preview === null ? {} : { preview: r.preview }),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'imessage-transaction-required');
    for (const a of imessageAttachments(db, record.id)) queueImessageFileRemoval(db, a.id);
    const row = stmt(db, 'SELECT chat_guid FROM imessage_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as { chat_guid: string } | undefined;
    stmt(db, 'DELETE FROM imessage_messages WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
    if (row) collectChat(db, record.account_id, row.chat_guid);
  },
  enumerateScope: (db, account, scope, after, limit) =>
    enumerateScopeByTable(db, 'imessage_messages', account, scope, after, limit),
};
/** Every iMessage has a creation time; the mapper refuses rows without one. */
function requireTimestamp(value: number | null): number {
  requireSource(value !== null, 'imessage-missing-timestamp');
  return value;
}
import { inboxReadBounds } from '../../shared/web/inboxDateRange';
export function imessageReadTop(db: Db, accountId: string, before: number, now = Date.now()): number | null {
  const bounds = inboxReadBounds(now);
  return stmt(
    db,
    "SELECT max(row_id) FROM imessage_messages WHERE account_id=? AND direction='incoming' AND row_id < ? AND timestamp>=? AND timestamp<?",
  )
    .pluck()
    .get(accountId, before, bounds.from, bounds.before) as number | null;
}

/** Newest stored message time per chat, for catch-up. Read from committed rows. */
export function imessageChatTips(db: Db, accountId: string, chatGuids: readonly string[]): Map<string, number> {
  const tips = new Map<string, number>();
  const query = stmt(db, 'SELECT max(timestamp) tip FROM imessage_messages WHERE account_id=? AND chat_guid=?');
  for (const guid of chatGuids) {
    const row = query.get(accountId, guid) as { tip: number | null };
    if (row.tip !== null) tips.set(guid, row.tip);
  }
  return tips;
}
/**
 * Newest stored reaction time per chat GUID, for catch-up's activity test: a tapback adds a chat.db row that moves
 * the chat's last message time but is stored inside its target message, never as a message of its own. One grouped
 * read per pass, driven from the reactions (CROSS JOIN keeps them outer), so its cost follows the reactions held,
 * not the messages.
 */
export function imessageChatReactionTips(db: Db, accountId: string): Map<string, number> {
  const rows = stmt(
    db,
    `SELECT m.chat_guid guid, max(r.created_at) at FROM imessage_reactions r
     CROSS JOIN imessage_messages m ON m.record_id=r.record_id
     WHERE m.account_id=? GROUP BY m.chat_guid`,
  ).all(accountId) as { guid: string; at: number }[];
  return new Map(rows.map((r) => [r.guid, r.at]));
}

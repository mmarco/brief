/**
 * WhatsApp's authoritative storage (add-whatsapp-source). Every mutation
 * participates in the caller's transaction. Chats and their members are
 * shared by many messages, so they are upserted from each message's chat
 * snapshot and removed with the chat's last live message. Nothing here reads
 * or writes canonical Contacts or cards.
 *
 * A message marked deleted (D89) keeps its row, parties and times; its
 * payload arrives with no text, quote or reactions, so writing it removes those
 * rows. Its acquired content is retained as a source version, and a copy Brief
 * already downloaded stays owned until local purge (keepDownloadedCopies,
 * retain-deleted-source-records). The mark is
 * sticky: the connector never re-emits text for a deleted message
 * (`whatsappDeletedKeys`), and `write` refuses to clear it.
 */
import { randomUUID } from 'node:crypto';
import { stmt } from '../statements';
import { getSourceRecord, putSourceRecord } from '../source/sourceRecords';
import { enqueueProjection } from '../source/sourceProjection';
import { getSourceConnection } from '../source/sourceAccounts';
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
  type WhatsappAttachment,
  type WhatsappDeletionReason,
  type WhatsappParticipant,
  type WhatsappParty,
  type WhatsappReaction,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';
import { autoDownloadMessageAttachment, automaticDownloadLimitFor } from '../../shared/web/messageAttachmentSize';

type Payload = SourcePayloads['whatsapp'];
interface MessageRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  chat_jid: string;
  message_id: string;
  timestamp: number;
  direction: Payload['direction'];
  quoted_message_id: string | null;
  forwarded: number;
  edited_at: number | null;
  deleted_at: number | null;
  deletion_reason: WhatsappDeletionReason | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
  /** WhatsApp's album and HD links (migration 132, messaging-polish D2). `write` sets them apart from the row. */
  album_key?: string | null;
  hd_of_key?: string | null;
}
export interface WhatsappAttachmentRow {
  id: string;
  record_id: string;
  attachment_key: string;
  ordinal: number;
  media_type: string;
  mime_type: string | null;
  filename: string | null;
  declared_size: number | null;
  caption: string | null;
  downloadable: number;
  unavailable_at: number | null;
  fingerprint: string;
}
interface PartyRow {
  jid: string;
  kind: WhatsappParty['kind'];
  value: string;
  name: string | null;
}
const party = (r: PartyRow): WhatsappParty => ({ jid: r.jid, kind: r.kind, value: r.value, name: r.name });

/** WhatsApp stops serving old media; that is an unavailable download, not a failure. */
export const WHATSAPP_MEDIA_EXPIRED = 'whatsapp-media-expired';
/** Larger than WhatsApp lets a linked device download (100 MiB). */
export const WHATSAPP_MEDIA_OVER_LIMIT = 'whatsapp-media-over-limit';
/** WhatsApp gave no download reference for this media. */
export const WHATSAPP_MEDIA_NOT_DOWNLOADABLE = 'whatsapp-media-not-downloadable';
export const WHATSAPP_MEDIA_LIMIT_BYTES = 100 * 1024 * 1024;
/** Asked to re-upload expired media, the user's phone no longer had it. */
export const WHATSAPP_MEDIA_NOT_ON_PHONE = 'whatsapp-media-not-on-phone';
/** Asked to re-upload expired media, the user's phone did not answer (offline, WhatsApp closed). */
export const WHATSAPP_PHONE_NO_RESPONSE = 'whatsapp-phone-no-response';

/** What decides whether a download is still the same file. Availability is not part of it. */
function downloadFingerprint(a: WhatsappAttachment): string {
  return fingerprint({ key: a.key, mediaType: a.mediaType, mimeType: a.mimeType, filename: a.filename, size: a.size });
}
/** The state a new download job starts in: unavailable media is reported, never attempted. */
export function initialDownload(a: Pick<WhatsappAttachment, 'size' | 'downloadable' | 'unavailableAt'>): {
  state: 'pending' | 'on-demand' | 'unavailable';
  error_code: string | null;
} {
  if (a.size !== null && a.size > WHATSAPP_MEDIA_LIMIT_BYTES)
    return { state: 'unavailable', error_code: WHATSAPP_MEDIA_OVER_LIMIT };
  if (a.unavailableAt !== null) return { state: 'unavailable', error_code: WHATSAPP_MEDIA_EXPIRED };
  if (!a.downloadable) return { state: 'unavailable', error_code: WHATSAPP_MEDIA_NOT_DOWNLOADABLE };
  return {
    state: autoDownloadMessageAttachment(a.size, automaticDownloadLimitFor('whatsapp')) ? 'pending' : 'on-demand',
    error_code: null,
  };
}

export function whatsappAttachments(db: Db, recordId: string): WhatsappAttachmentRow[] {
  return stmt(db, 'SELECT * FROM whatsapp_attachments WHERE record_id=? ORDER BY ordinal').all(
    recordId,
  ) as WhatsappAttachmentRow[];
}
/** Called before cascades; the cleanup table deliberately has no parent FK. */
export function queueWhatsappFileRemoval(db: Db, attachmentId: string): void {
  const row = stmt(
    db,
    'SELECT account_id,relative_path,temp_path FROM whatsapp_attachment_downloads WHERE attachment_id=?',
  ).get(attachmentId) as { account_id: string; relative_path: string | null; temp_path: string | null } | undefined;
  if (!row) return;
  for (const path of [row.relative_path, row.temp_path])
    if (path)
      stmt(db, 'INSERT OR IGNORE INTO whatsapp_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)').run(
        randomUUID(),
        row.account_id,
        path,
      );
}
function writeChat(db: Db, accountId: string, p: Payload): void {
  stmt(
    db,
    `INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,?,?,?)
   ON CONFLICT(account_id,chat_jid) DO UPDATE SET kind=excluded.kind,
     name=CASE WHEN trim(excluded.name)<>'' THEN excluded.name ELSE whatsapp_chats.name END`,
  ).run(accountId, p.chatKey, p.chat.kind, p.chat.name);
  if (
    p.chat.members.length === 0 &&
    db
      .prepare(
        `SELECT 1 FROM whatsapp_created_group_catalog
      WHERE account_id=? AND group_jid=?`,
      )
      .get(accountId, p.chatKey)
  )
    return;
  stmt(db, 'DELETE FROM whatsapp_chat_members WHERE account_id=? AND chat_jid=?').run(accountId, p.chatKey);
  const insert = stmt(
    db,
    'INSERT INTO whatsapp_chat_members(account_id,chat_jid,ordinal,jid,kind,value,name) VALUES(?,?,?,?,?,?,?)',
  );
  p.chat.members.forEach((m, i) => insert.run(accountId, p.chatKey, i, m.jid, m.kind, m.value, m.name));
}
/** Remove a chat once no live message of its account references it. */
function collectChat(db: Db, accountId: string, chatJid: string): void {
  stmt(
    db,
    `DELETE FROM whatsapp_chats WHERE account_id=? AND chat_jid=?
   AND NOT EXISTS (SELECT 1 FROM whatsapp_messages WHERE account_id=? AND chat_jid=?)
   AND NOT EXISTS (SELECT 1 FROM whatsapp_created_group_catalog WHERE account_id=? AND group_jid=?)`,
  ).run(accountId, chatJid, accountId, chatJid, accountId, chatJid);
}
/**
 * The tombstone transition (retain-deleted-source-records): a copy Brief already downloaded stays owned, with its row,
 * download and file, so the retained record keeps its media; anything not yet downloaded is dropped (a pending job is
 * cancelled, a partial transfer's temp file is journaled), so nothing is acquired after the deletion. Only local purge
 * (`remove`) queues the kept copies for cleanup.
 */
function keepDownloadedCopies(db: Db, recordId: string): void {
  for (const a of whatsappAttachments(db, recordId)) {
    const download = stmt(db, 'SELECT state FROM whatsapp_attachment_downloads WHERE attachment_id=?').get(a.id) as
      { state: string } | undefined;
    if (download?.state === 'downloaded') continue;
    queueWhatsappFileRemoval(db, a.id);
    stmt(db, 'DELETE FROM whatsapp_attachments WHERE id=?').run(a.id);
  }
}
const ATTACHMENTS: AttachmentTables<WhatsappAttachment, WhatsappAttachmentRow> = {
  table: 'whatsapp_attachments',
  jobTable: 'whatsapp_attachment_downloads',
  rows: whatsappAttachments,
  rowKey: (row) => row.attachment_key,
  key: (a) => a.key,
  fingerprint: downloadFingerprint,
  columns: (a, ordinal) => ({
    attachment_key: a.key,
    ordinal,
    media_type: a.mediaType,
    mime_type: a.mimeType,
    filename: a.filename,
    declared_size: a.size,
    caption: a.caption,
    downloadable: Number(a.downloadable),
    unavailable_at: a.unavailableAt,
  }),
  job: initialDownload,
  unchanged(db, old, a, ordinal) {
    // Same file: refresh availability and position only; the download and its job stay.
    stmt(db, 'UPDATE whatsapp_attachments SET ordinal=?,caption=?,downloadable=?,unavailable_at=? WHERE id=?').run(
      ordinal,
      a.caption,
      Number(a.downloadable),
      a.unavailableAt,
      old.id,
    );
    // Only a read that reports new availability queues an unavailable download again. A revision that changes
    // something else (an album link, an edit) keeps the media state: expired media comes back only when the user opens
    // the message (messaging-polish final review, Minor 4).
    const availabilityChanged = old.downloadable !== Number(a.downloadable) || old.unavailable_at !== a.unavailableAt;
    const next = initialDownload(a);
    if (availabilityChanged && next.state === 'pending')
      stmt(
        db,
        "UPDATE whatsapp_attachment_downloads SET state='pending',phase='queued',error_code=NULL,updated_at=? WHERE attachment_id=? AND state='unavailable' AND error_code<>?",
      ).run(Date.now(), old.id, WHATSAPP_MEDIA_OVER_LIMIT);
  },
  queueRemoval: queueWhatsappFileRemoval,
};

const linkColumns = new WeakSet<Db>();
/**
 * Whether this connection's profile has the link columns (migration 132). Every profile `open()` returns does: it
 * migrates to the latest schema before anything writes. Only historical migration tests seed a profile held below 132
 * (`openAt`) through current ingestion: `sourceVersionBackfill.test.ts` at 078 and `chatUnreadStartsMigration.test.ts`
 * at 080. There, `write` stores no link and reports nothing; such a profile has no column to hold one. A found column
 * is remembered per connection. Remove this check when no test seeds WhatsApp below 132.
 */
function hasWhatsappLinkColumns(db: Db): boolean {
  if (linkColumns.has(db)) return true;
  const found =
    stmt(db, "SELECT 1 FROM pragma_table_info('whatsapp_messages') WHERE name='album_key'").get() !== undefined;
  if (found) linkColumns.add(db);
  return found;
}
export const whatsappRepository: SourceRepository = {
  source: 'whatsapp',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'whatsapp-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'whatsapp', 'source-mismatch');
    const previous = stmt(db, 'SELECT chat_jid,deleted_at FROM whatsapp_messages WHERE record_id=?').get(record.id) as
      { chat_jid: string; deleted_at: number | null } | undefined;
    // D89: once deleted, a message never gets its text back.
    requireSource(!(previous && previous.deleted_at !== null && p.deleted === null), 'whatsapp-undelete-refused');
    requireSource(p.timestamp !== null, 'whatsapp-missing-timestamp');
    writeChat(db, record.account_id, p);
    const row: MessageRow = {
      record_id: record.id,
      account_id: record.account_id,
      chat_jid: p.chatKey,
      message_id: p.messageId,
      timestamp: p.timestamp,
      direction: p.direction,
      quoted_message_id: p.quotedMessageId,
      forwarded: Number(p.forwarded),
      edited_at: p.editedAt,
      deleted_at: p.deleted?.at ?? null,
      deletion_reason: p.deleted?.reason ?? null,
      context: p.context,
      title: p.title,
      body: p.body,
      body_format: p.bodyFormat,
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      ...normalizedColumns(stored.normalized),
    };
    // Each write sets both links, so a link that WhatsApp no longer gives is cleared.
    const links = { album_key: p.album?.key ?? null, hd_of_key: p.hdOf?.key ?? null };
    upsertColumns(db, 'whatsapp_messages', hasWhatsappLinkColumns(db) ? { ...row, ...links } : row);
    if (previous && previous.chat_jid !== p.chatKey) collectChat(db, record.account_id, previous.chat_jid);
    stmt(db, 'DELETE FROM whatsapp_message_participants WHERE record_id=?').run(record.id);
    const insertParty = stmt(
      db,
      'INSERT INTO whatsapp_message_participants(record_id,ordinal,role,is_self,jid,kind,value,name) VALUES(?,?,?,?,?,?,?,?)',
    );
    p.participants.forEach((x, i) =>
      insertParty.run(record.id, i, x.role, Number(x.self), x.party.jid, x.party.kind, x.party.value, x.party.name),
    );
    stmt(db, 'DELETE FROM whatsapp_reactions WHERE record_id=?').run(record.id);
    const insertReaction = stmt(
      db,
      'INSERT INTO whatsapp_reactions(record_id,ordinal,emoji,is_self,jid,kind,value,name,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    );
    p.reactions.forEach((r, i) =>
      insertReaction.run(
        record.id,
        i,
        r.emoji,
        Number(r.self),
        r.sender.jid,
        r.sender.kind,
        r.sender.value,
        r.sender.name,
        r.createdAt,
      ),
    );
    if (p.deleted === null || !previous) writeAttachments(db, ATTACHMENTS, record, p.attachments);
    else if (previous.deleted_at === null) keepDownloadedCopies(db, record.id);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM whatsapp_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as MessageRow | undefined;
    if (!r) return;
    const chat = stmt(db, 'SELECT kind,name FROM whatsapp_chats WHERE account_id=? AND chat_jid=?').get(
      r.account_id,
      r.chat_jid,
    ) as { kind: 'direct' | 'group'; name: string } | undefined;
    requireSource(chat, 'source-registry-inconsistent');
    const members = (
      stmt(
        db,
        'SELECT jid,kind,value,name FROM whatsapp_chat_members WHERE account_id=? AND chat_jid=? ORDER BY ordinal',
      ).all(r.account_id, r.chat_jid) as PartyRow[]
    ).map(party);
    const participants = (
      stmt(
        db,
        'SELECT role,is_self,jid,kind,value,name FROM whatsapp_message_participants WHERE record_id=? ORDER BY ordinal',
      ).all(record.id) as Array<PartyRow & { role: WhatsappParticipant['role']; is_self: number }>
    ).map((x): WhatsappParticipant => ({ role: x.role, self: x.is_self === 1, party: party(x) }));
    const reactions = (
      stmt(
        db,
        'SELECT emoji,is_self,jid,kind,value,name,created_at FROM whatsapp_reactions WHERE record_id=? ORDER BY ordinal',
      ).all(record.id) as Array<PartyRow & { emoji: string; is_self: number; created_at: number }>
    ).map((x): WhatsappReaction => ({
      emoji: x.emoji,
      self: x.is_self === 1,
      sender: party(x),
      createdAt: x.created_at,
    }));
    // A deleted message's payload has no attachments; any copy it kept is a held fact, not payload (keepDownloadedCopies).
    const attachments = (r.deleted_at === null ? whatsappAttachments(db, record.id) : []).map(
      (a): WhatsappAttachment => ({
        key: a.attachment_key,
        mediaType: a.media_type,
        mimeType: a.mime_type,
        filename: a.filename,
        size: a.declared_size,
        caption: a.caption,
        downloadable: a.downloadable === 1,
        unavailableAt: a.unavailable_at,
      }),
    );
    const payload: Payload = {
      source: 'whatsapp',
      nativeKey: record.native_key,
      chatKey: r.chat_jid,
      messageId: r.message_id,
      chat: { kind: chat.kind, name: chat.name, members },
      participants,
      direction: r.direction,
      quotedMessageId: r.quoted_message_id,
      forwarded: r.forwarded === 1,
      editedAt: r.edited_at,
      deleted:
        r.deleted_at === null || r.deletion_reason === null ? null : { at: r.deleted_at, reason: r.deletion_reason },
      context: r.context,
      title: r.title,
      timestamp: r.timestamp,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      attachments,
      reactions,
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.album_key ? { album: { key: r.album_key } } : {}),
      ...(r.hd_of_key ? { hdOf: { key: r.hd_of_key } } : {}),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'whatsapp-transaction-required');
    for (const a of whatsappAttachments(db, record.id)) queueWhatsappFileRemoval(db, a.id);
    const row = stmt(db, 'SELECT chat_jid FROM whatsapp_messages WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as { chat_jid: string } | undefined;
    stmt(db, 'DELETE FROM whatsapp_messages WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
    if (row) collectChat(db, record.account_id, row.chat_jid);
  },
  enumerateScope: (db, account, scope, after, limit) =>
    enumerateScopeByTable(db, 'whatsapp_messages', account, scope, after, limit),
};

/** Local, explicitly requested repair. Keep both payloads, versions and file owners.
 * Only the redundant registry entry leaves active reads. Never claim a provider deletion. */
export function archiveWhatsappReplays(db: Db, accountId: string, expected: number, restore = false): number {
  return db
    .transaction(() => {
      const connection = getSourceConnection(db, accountId);
      requireSource(connection.enabled && connection.phase !== 'deleting', 'whatsapp-account-unavailable');
      const ids: string[] = [];
      if (restore) {
        ids.push(
          ...(stmt(
            db,
            "SELECT id FROM source_records WHERE account_id=? AND kind='whatsapp' AND state='deleted' AND input_hash GLOB 'wa-replay:*'",
          )
            .pluck()
            .all(accountId) as string[]),
        );
      } else {
        const pairs = stmt(
          db,
          `
        WITH direct AS (
          SELECT m.record_id id,m.message_id mid,m.chat_jid jid,m.timestamp ts,m.direction,m.body,m.edited_at edited,
            EXISTS (SELECT 1 FROM record_read_state s WHERE s.record_id=m.record_id) AS choice,
            EXISTS (SELECT 1 FROM whatsapp_attachments a JOIN whatsapp_attachment_downloads d ON d.attachment_id=a.id
              WHERE a.record_id=m.record_id AND d.state='downloaded') AS downloaded
          FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id AND r.account_id=m.account_id
          JOIN source_record_lifecycle l ON l.record_id=r.id AND l.state='current' AND l.current_version_id IS NOT NULL
          WHERE m.account_id=? AND r.kind='whatsapp' AND r.state='live' AND m.deleted_at IS NULL
            AND length(m.message_id)>=16 AND (m.chat_jid LIKE '%@lid' OR m.chat_jid LIKE '%@s.whatsapp.net')
        ), matches AS (
          SELECT a.jid lid,b.jid phone,a.id newer,b.id older,a.ts=b.ts exact,
            a.choice OR length(a.body)>length(b.body) newChoice,
            b.choice OR length(b.body)>length(a.body) oldChoice,a.downloaded newFile,b.downloaded oldFile,
            coalesce(b.edited,0)>coalesce(a.edited,0) phoneEditedLater
          FROM direct a JOIN direct b ON a.mid=b.mid AND a.direction=b.direction
          WHERE a.jid LIKE '%@lid' AND b.jid LIKE '%@s.whatsapp.net'
            AND (a.body=b.body OR (a.edited IS NULL AND b.edited IS NULL AND
              (instr(a.body,b.body)>0 OR instr(b.body,a.body)>0)))
            AND (a.ts=b.ts OR (abs(a.ts-b.ts)=1000 AND a.body=b.body AND length(a.body)>0))
        )
        SELECT * FROM matches WHERE lid IN (SELECT lid FROM matches GROUP BY lid HAVING count(DISTINCT phone)=1 AND max(exact)=1)
          AND phone IN (SELECT phone FROM matches GROUP BY phone HAVING count(DISTINCT lid)=1 AND max(exact)=1)
      `,
        ).all(accountId) as Array<{
          newer: string;
          older: string;
          oldChoice: number;
          newChoice: number;
          oldFile: number;
          newFile: number;
          phoneEditedLater: number;
        }>;
        for (const p of pairs) {
          const keepOld = p.oldChoice || (p.oldFile && !p.newFile);
          const keepNew = p.newChoice || (p.newFile && !p.oldFile);
          if (keepOld && keepNew) continue;
          ids.push(keepOld || (!keepNew && p.phoneEditedLater) ? p.newer : p.older);
        }
      }
      requireSource(ids.length === expected && new Set(ids).size === expected, 'whatsapp-replay-count-changed');
      for (const id of ids) {
        const record = getSourceRecord(db, id)!;
        const next = {
          ...record,
          revision: record.revision + 1,
          state: restore ? ('live' as const) : ('deleted' as const),
          input_hash: restore ? record.input_hash.slice('wa-replay:'.length) : 'wa-replay:' + record.input_hash,
        };
        putSourceRecord(db, next);
        enqueueProjection(db, next, connection.generation);
      }
      return ids.length;
    })
    .immediate();
}

/** Include locally archived aliases so an older page cannot reinsert them. */
export function whatsappRecordStates(
  db: Db,
  accountId: string,
  nativeKeys: readonly string[],
): Map<string, { deleted: boolean; editedAt: number | null }> {
  const out = new Map<string, { deleted: boolean; editedAt: number | null }>();
  const q = stmt(
    db,
    `SELECT CASE WHEN r.state='deleted' THEN 0 ELSE m.deleted_at END deleted_at, m.edited_at FROM source_records r JOIN whatsapp_messages m ON m.record_id=r.id
   WHERE r.account_id=? AND r.native_key=? AND (r.state='live' OR r.input_hash GLOB 'wa-replay:*')`,
  );
  for (const key of new Set(nativeKeys)) {
    const row = q.get(accountId, key) as { deleted_at: number | null; edited_at: number | null } | undefined;
    if (row) out.set(key, { deleted: row.deleted_at !== null, editedAt: row.edited_at });
  }
  return out;
}

/** The stored payload of a live record, for a deletion whose row the helper no longer has (the purge ledger). */
export function whatsappStoredPayload(db: Db, accountId: string, nativeKey: string): Payload | undefined {
  const record = stmt(db, "SELECT * FROM source_records WHERE account_id=? AND native_key=? AND state='live'").get(
    accountId,
    nativeKey,
  ) as import('../source/sourceRecords').SourceRecord | undefined;
  if (!record) return;
  const stored = whatsappRepository.readStored(db, record);
  return stored?.payload.source === 'whatsapp' ? stored.payload : undefined;
}

/** Suppress an exact direct replay across phone and LID keys without linking contacts or changing existing rows. */
export function whatsappDirectReplays(db: Db, accountId: string, chat: string, fresh: readonly Payload[]) {
  const other = chat.endsWith('@lid') ? '%@s.whatsapp.net' : chat.endsWith('@s.whatsapp.net') ? '%@lid' : null;
  const keys = new Set<string>();
  if (!other || !fresh.length) return keys;
  const byId = new Map(fresh.map((p) => [p.messageId, p]));
  const matches = stmt(
    db,
    `
    SELECT m.message_id, m.timestamp, m.direction FROM whatsapp_messages m
    JOIN source_records r ON r.id=m.record_id
    WHERE m.account_id=? AND m.chat_jid LIKE ? AND r.state='live'
      AND m.message_id IN (SELECT value FROM json_each(?))
  `,
  ).all(accountId, other, JSON.stringify([...byId.keys()])) as Array<{
    message_id: string;
    timestamp: number;
    direction: string;
  }>;
  for (const match of matches) {
    const p = byId.get(match.message_id);
    if (p && p.timestamp === match.timestamp && p.direction === match.direction) keys.add(p.nativeKey);
  }
  return keys;
}

/** Resume coverage after a restart without reading message bodies or reviving withdrawn records. */
export function whatsappStoredSpans(db: Db, accountId: string) {
  return stmt(
    db,
    `SELECT m.chat_jid, min(m.timestamp)/1000 AS oldest, max(m.timestamp)/1000 AS newest
     FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id
     WHERE m.account_id=? AND m.deleted_at IS NULL AND r.state='live'
     GROUP BY m.chat_jid`,
  ).all(accountId) as Array<{ chat_jid: string; oldest: number; newest: number }>;
}

// Select chat keys only. An earlier version can contain withdrawn content.
export function whatsappRepairChats(db: Db, accountId: string, lower: number) {
  return stmt(
    db,
    `SELECT m.chat_jid, max(CASE m.body_status WHEN 'failed' THEN 2 WHEN 'source-empty' THEN 1 ELSE 0 END) priority
 FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id
 WHERE m.account_id=? AND m.timestamp>=? AND m.deleted_at IS NULL AND r.state='live'
 GROUP BY m.chat_jid ORDER BY priority DESC, sum(m.body_status='failed') DESC, m.chat_jid`,
  ).all(accountId, lower) as { chat_jid: string; priority: number }[];
}

/**
 * The chats whose live messages in the window include a photo or video without an album link (messaging-polish D2
 * backfill), each with its count of live messages in the window. Chat keys and counts only.
 */
export function whatsappAlbumRepairChats(db: Db, accountId: string, lower: number): Map<string, number> {
  const rows = stmt(
    db,
    `SELECT m.chat_jid, count(*) held,
       sum(m.album_key IS NULL AND EXISTS (SELECT 1 FROM whatsapp_attachments a
         WHERE a.record_id=m.record_id AND a.media_type IN ('image','video'))) unlinked
     FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id
     WHERE m.account_id=? AND m.timestamp>=? AND m.deleted_at IS NULL AND r.state='live'
     GROUP BY m.chat_jid HAVING unlinked>0 ORDER BY m.chat_jid`,
  ).all(accountId, lower) as Array<{ chat_jid: string; held: number }>;
  return new Map(rows.map((r) => [r.chat_jid, r.held]));
}

/** A gap anywhere in a chat matters, even if both endpoints were read. */
export function whatsappRepairGap(
  db: Db,
  accountId: string,
  chat: string,
  lower: number,
  keys: readonly string[],
): { missing: number; recovered: number } {
  return stmt(
    db,
    `WITH observed AS (SELECT value FROM json_each(?))
     SELECT count(*) FILTER (WHERE r.native_key NOT IN observed) missing,
            count(*) FILTER (WHERE m.body_status='failed' AND r.native_key IN observed) recovered
     FROM whatsapp_messages m JOIN source_records r ON r.id=m.record_id
     WHERE m.account_id=? AND m.chat_jid=? AND m.timestamp>=? AND m.deleted_at IS NULL AND r.state='live'`,
  ).get(JSON.stringify(keys), accountId, chat, lower) as { missing: number; recovered: number };
}

/** Oldest stored message time per chat, for older-history planning. */
export function whatsappChatOldest(db: Db, accountId: string): Map<string, number> {
  const rows = stmt(
    db,
    'SELECT chat_jid, min(timestamp) oldest FROM whatsapp_messages WHERE account_id=? GROUP BY chat_jid',
  ).all(accountId) as Array<{ chat_jid: string; oldest: number }>;
  return new Map(rows.map((r) => [r.chat_jid, r.oldest]));
}

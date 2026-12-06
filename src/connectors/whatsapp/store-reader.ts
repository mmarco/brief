/**
 * Read-only access to one Brief-owned wacli store's message mirror
 * (<store>/wacli.db). The ONLY code that opens that file.
 *
 *   wacli sync --once ──writes──▶ wacli.db (WAL) ◀──readonly──  WacliStoreReader
 *
 * IRON RULE: opened with `readonly: true, fileMustExist: true`, never
 * `immutable` (a helper may be writing through WAL). Brief never writes the
 * mirror and never opens session.db, the linked-device keys next to it.
 * SQLite may create the -shm/-wal sidecars to read a WAL database; the
 * database content is never changed.
 *
 * Every query is keyset-paged or keyed and prepared once per connection.
 * Timestamps in the mirror are unix SECONDS; this module returns them as-is
 * and the mapper converts.
 */
import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  BRIEF_REQUIRED_COLUMNS,
  BRIEF_SCHEMA_VERSION,
  WACLI_REQUIRED_COLUMNS,
  WACLI_SCHEMA_VERSION,
} from './schema.js';
import { whatsappMutePreference, type WhatsappChatPreference } from '../../shared/node/whatsappChatPreferences';

export class WhatsappStoreError extends Error {
  constructor(readonly code: 'whatsapp-schema-drift' | 'whatsapp-store-missing' | 'whatsapp-store-unreadable') {
    super(code);
    this.name = 'WhatsappStoreError';
  }
}

/** Chat kinds Brief imports; wacli also stores broadcast, newsletter and unknown. */
export const IMPORTED_CHAT_KINDS = ['dm', 'group'] as const;
export type WacliChatKind = (typeof IMPORTED_CHAT_KINDS)[number];

export interface WacliMessageRow {
  rowid: number;
  chat_jid: string;
  chat_kind: string | null;
  chat_name: string | null;
  msg_id: string;
  sender_jid: string | null;
  sender_name: string | null;
  ts: number;
  from_me: number;
  text: string | null;
  quoted_msg_id: string | null;
  is_forwarded: number;
  reaction_to_id: string | null;
  reaction_emoji: string | null;
  media_type: string | null;
  media_caption: string | null;
  filename: string | null;
  mime_type: string | null;
  /** 1 when WhatsApp gave the helper what it needs to download the media. */
  downloadable: number;
  file_length: number | null;
  media_unavailable_at: number | null;
  revoked: number;
  deleted_for_me: number;
  deleted_at: number | null;
  deletion_reason: string | null;
  payload_purged_at: number | null;
  edited: number;
  edited_ts: number;
  /** 1 when the row is a poll or a poll vote (not imported). */
  is_poll: number;
}

export interface WacliTombstone {
  chat_jid: string;
  msg_id: string;
  deleted_at: number;
  deletion_reason: string | null;
}
export interface WacliReaction {
  msg_id: string;
  reaction_to_id: string;
  sender_jid: string | null;
  from_me: number;
  emoji: string;
  ts: number;
  rowid: number;
}
export interface WacliContactName {
  jid: string;
  full_name: string | null;
  first_name: string | null;
  business_name: string | null;
  push_name: string | null;
}
export interface WacliChat {
  jid: string;
  kind: string;
  name: string | null;
}
/** A group chat's subject as wacli's groups row holds it; null when blank or missing. */
export interface WacliGroupName {
  jid: string;
  name: string | null;
}
/** One message the user starred in WhatsApp, as wacli's starred table holds it. */
export interface WacliStarredRow {
  chat_jid: string;
  msg_id: string;
  /** Unix SECONDS, as stored. */
  starred_at: number;
}

// A group chat's name is its subject (groups.name): wacli's chats.name and messages.chat_name drift to a member's name or the JID.
const MESSAGE_COLUMNS = `m.rowid, m.chat_jid, c.kind AS chat_kind,
  CASE WHEN c.kind='group' THEN nullif(trim(g.name),'') ELSE COALESCE(c.name, m.chat_name) END AS chat_name,
  m.msg_id, m.sender_jid, m.sender_name, m.ts, m.from_me, m.text, m.quoted_msg_id, m.is_forwarded, m.reaction_to_id, m.reaction_emoji, m.media_type, m.media_caption,
  m.filename, m.mime_type, (m.direct_path IS NOT NULL AND m.direct_path<>'' AND m.media_key IS NOT NULL) AS downloadable,
  m.file_length, m.media_unavailable_at, m.revoked, m.deleted_for_me, m.deleted_at, m.deletion_reason, m.payload_purged_at,
  m.edited, m.edited_ts,
  (EXISTS(SELECT 1 FROM polls p WHERE p.chat_jid=m.chat_jid AND p.msg_id=m.msg_id)
   OR EXISTS(SELECT 1 FROM poll_votes v WHERE v.chat_jid=m.chat_jid AND v.vote_msg_id=m.msg_id)) AS is_poll`;
const FROM = 'FROM messages m LEFT JOIN chats c ON c.jid=m.chat_jid LEFT JOIN groups g ON g.jid=m.chat_jid';
/**
 * The deletion reason wacli's `brief erase-message` records (erase-helper-cached-records): Brief's own local erase of a
 * message it already deleted from Brief. It is not deletion evidence and the row is never read back.
 */
export const BRIEF_LOCAL_ERASE = 'brief-local-erase';
const NOT_ERASED = `COALESCE(m.deletion_reason,'')<>'${BRIEF_LOCAL_ERASE}'`;

type Stmt = Database.Statement;

export class WacliStoreReader {
  private readonly db: Database.Database;
  private readonly cache = new Map<string, Stmt>();
  private stars = false;

  private constructor(db: Database.Database) {
    this.db = db;
  }

  /** Open `<storeDir>/wacli.db` read-only and verify the pinned schema before any row is read. */
  static open(storeDir: string): WacliStoreReader {
    const path = join(storeDir, 'wacli.db');
    if (!existsSync(path)) throw new WhatsappStoreError('whatsapp-store-missing');
    let db: Database.Database;
    try {
      db = new Database(path, { readonly: true, fileMustExist: true });
    } catch {
      throw new WhatsappStoreError('whatsapp-store-unreadable');
    }
    const reader = new WacliStoreReader(db);
    try {
      reader.probe();
    } catch (e) {
      db.close();
      throw e;
    }
    return reader;
  }

  close(): void {
    this.db.close();
  }

  /** Whether the store has wacli's starred table (set by probe); false means stars are unknown, never none. */
  get starsAvailable(): boolean {
    return this.stars;
  }

  private stmt(sql: string): Stmt {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  /** The recorded schema version equals the pinned one and every column the reader names exists. */
  probe(): void {
    try {
      const row = this.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as
        { v: number | null } | undefined;
      if (row?.v !== WACLI_SCHEMA_VERSION) throw new WhatsappStoreError('whatsapp-schema-drift');
      for (const [table, columns] of Object.entries(WACLI_REQUIRED_COLUMNS)) {
        const present = new Set(
          (this.db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>).map(
            (c) => c.name,
          ),
        );
        if (!columns.every((c) => present.has(c))) throw new WhatsappStoreError('whatsapp-schema-drift');
      }
      const starred = new Set(
        (this.db.prepare("PRAGMA table_info('starred')").all() as Array<{ name: string }>).map((c) => c.name),
      );
      // An older or newer store without wacli's starred table still imports; its stars are unknown, never none.
      this.stars = ['chat_jid', 'msg_id', 'starred_at'].every((c) => starred.has(c));
    } catch (e) {
      if (e instanceof WhatsappStoreError) throw e;
      throw new WhatsappStoreError('whatsapp-schema-drift');
    }
  }

  /** Sending readiness is independent of the upstream acquisition schema. */
  probeBriefOperations(): void {
    try {
      const row = this.db
        .prepare('SELECT COUNT(*) AS count, MAX(version) AS version FROM brief_schema_migrations')
        .get() as { count: number; version: number | null } | undefined;
      if (row?.count !== 1 || row.version !== BRIEF_SCHEMA_VERSION)
        throw new WhatsappStoreError('whatsapp-schema-drift');
      for (const [table, columns] of Object.entries(BRIEF_REQUIRED_COLUMNS)) {
        const present = new Set(
          (this.db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>).map(
            (c) => c.name,
          ),
        );
        if (!columns.every((column) => present.has(column))) throw new WhatsappStoreError('whatsapp-schema-drift');
      }
    } catch (error) {
      if (error instanceof WhatsappStoreError) throw error;
      throw new WhatsappStoreError('whatsapp-schema-drift');
    }
  }

  /** Exact read-only helper-ledger evidence for recovery and Keep mirroring. */
  briefOperation(operationId: string): {
    operationId: string;
    authorizationId: string;
    accountJid: string;
    storeBinding: string;
    requestDigest: string;
    kind: string;
    state: string;
    nativeId: string | null;
    uploadFact: unknown;
    envelope: unknown;
    reason: string | null;
  } | null {
    this.probeBriefOperations();
    const row = this.stmt(
      `SELECT operation_id,authorization_id,account_jid,store_binding,request_digest,
      kind,state,native_id,upload_fact,envelope,reason FROM brief_operations WHERE operation_id=?`,
    ).get(operationId) as
      | {
          operation_id: string;
          authorization_id: string;
          account_jid: string;
          store_binding: string;
          request_digest: string;
          kind: string;
          state: string;
          native_id: string | null;
          upload_fact: Buffer | null;
          envelope: Buffer | null;
          reason: string | null;
        }
      | undefined;
    if (!row) return null;
    const decode = (value: Buffer | null): unknown => (value ? (JSON.parse(value.toString('utf8')) as unknown) : null);
    return {
      operationId: row.operation_id,
      authorizationId: row.authorization_id,
      accountJid: row.account_jid,
      storeBinding: row.store_binding,
      requestDigest: row.request_digest,
      kind: row.kind,
      state: row.state,
      nativeId: row.native_id,
      uploadFact: decode(row.upload_fact),
      envelope: decode(row.envelope),
      reason: row.reason,
    };
  }

  /** Every row after `afterRowid` in row order, whatever its chat or kind: the caller filters. */
  rowsAfter(afterRowid: number, limit: number): WacliMessageRow[] {
    return this.stmt(
      `SELECT ${MESSAGE_COLUMNS} ${FROM} WHERE m.rowid>? AND ${NOT_ERASED} ORDER BY m.rowid LIMIT ?`,
    ).all(afterRowid, limit) as WacliMessageRow[];
  }

  /** Rows at or after `lowerTs` in (ts, rowid) order after the given position (the window reconciliation). */
  windowAfter(lowerTs: number, after: { ts: number; rowid: number } | null, limit: number): WacliMessageRow[] {
    if (!after)
      return this.stmt(
        `SELECT ${MESSAGE_COLUMNS} ${FROM} WHERE m.ts>=? AND ${NOT_ERASED} ORDER BY m.ts, m.rowid LIMIT ?`,
      ).all(lowerTs, limit) as WacliMessageRow[];
    return this.stmt(
      `SELECT ${MESSAGE_COLUMNS} ${FROM} WHERE m.ts>=? AND (m.ts>? OR (m.ts=? AND m.rowid>?)) AND ${NOT_ERASED} ORDER BY m.ts, m.rowid LIMIT ?`,
    ).all(lowerTs, after.ts, after.ts, after.rowid, limit) as WacliMessageRow[];
  }

  /** One message by identity, or undefined. */
  message(chatJid: string, msgId: string): WacliMessageRow | undefined {
    return this.stmt(`SELECT ${MESSAGE_COLUMNS} ${FROM} WHERE m.chat_jid=? AND m.msg_id=? AND ${NOT_ERASED}`).get(
      chatJid,
      msgId,
    ) as WacliMessageRow | undefined;
  }

  /** Every explicit deletion: tombstoned rows plus the payload-purge ledger (never Brief's own local erase). */
  tombstones(): WacliTombstone[] {
    return this.stmt(
      `SELECT chat_jid, msg_id, deleted_at, deletion_reason FROM messages
         WHERE deleted_at IS NOT NULL AND COALESCE(deletion_reason,'')<>'${BRIEF_LOCAL_ERASE}'
      UNION SELECT chat_jid, msg_id, deleted_at, deletion_reason FROM message_payload_purges
         WHERE COALESCE(deletion_reason,'')<>'${BRIEF_LOCAL_ERASE}'
      ORDER BY chat_jid, msg_id`,
    ).all() as WacliTombstone[];
  }

  /** Every live edited message with its edit time. */
  edited(): Array<{ chat_jid: string; msg_id: string; edited_ts: number }> {
    return this.stmt(
      'SELECT chat_jid, msg_id, edited_ts FROM messages WHERE edited=1 AND deleted_at IS NULL ORDER BY chat_jid, msg_id',
    ).all() as Array<{ chat_jid: string; msg_id: string; edited_ts: number }>;
  }

  /** Every reaction row of one chat (removals are rows with an empty emoji). */
  reactions(chatJid: string): WacliReaction[] {
    return this.stmt(
      `SELECT msg_id, reaction_to_id, sender_jid, from_me, COALESCE(reaction_emoji,'') AS emoji, ts, rowid FROM messages
      WHERE chat_jid=? AND reaction_to_id IS NOT NULL AND reaction_to_id<>'' AND deleted_at IS NULL ORDER BY ts, rowid`,
    ).all(chatJid) as WacliReaction[];
  }

  chat(jid: string): WacliChat | undefined {
    return this.stmt('SELECT jid, kind, name FROM chats WHERE jid=?').get(jid) as WacliChat | undefined;
  }

  /** Native preferences, independently of message revisions. Omitted chats are never unmute evidence. */
  chatPreferences(afterJid: string, limit: number): WhatsappChatPreference[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid-whatsapp-preferences-limit');
    const rows = this.stmt(
      "SELECT jid,muted_until FROM chats WHERE jid>? AND kind IN ('dm','group') ORDER BY jid LIMIT ?",
    ).all(afterJid, limit) as Array<{ jid: string; muted_until: unknown }>;
    return rows.map((row) => whatsappMutePreference(row.jid, row.muted_until));
  }

  /** Group chat subjects, independently of message revisions (fix-whatsapp-group-names). */
  groupNames(afterJid: string, limit: number): WacliGroupName[] {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid-whatsapp-group-names-limit');
    return this.stmt(
      "SELECT c.jid, nullif(trim(g.name),'') AS name FROM chats c LEFT JOIN groups g ON g.jid=c.jid WHERE c.kind='group' AND c.jid>? ORDER BY c.jid LIMIT ?",
    ).all(afterJid, limit) as WacliGroupName[];
  }

  /** wacli's starred messages in (chat, message) order, independently of message revisions; null when the store has no such table. */
  starredMessages(after: { chatJid: string; msgId: string } | null, limit: number): WacliStarredRow[] | null {
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('invalid-whatsapp-starred-limit');
    if (!this.stars) return null;
    return this.stmt(
      'SELECT chat_jid, msg_id, starred_at FROM starred WHERE (chat_jid, msg_id) > (?, ?) ORDER BY chat_jid, msg_id LIMIT ?',
    ).all(after?.chatJid ?? '', after?.msgId ?? '', limit) as WacliStarredRow[];
  }

  groupMembers(groupJid: string): string[] {
    return (
      this.stmt('SELECT user_jid FROM group_participants WHERE group_jid=? ORDER BY user_jid').all(groupJid) as Array<{
        user_jid: string;
      }>
    ).map((r) => r.user_jid);
  }

  contactName(jid: string): WacliContactName | undefined {
    return this.stmt('SELECT jid, full_name, first_name, business_name, push_name FROM contacts WHERE jid=?').get(
      jid,
    ) as WacliContactName | undefined;
  }

  /** Oldest and newest stored message per imported chat (older-history planning). */
  chatSpans(): Array<{ chat_jid: string; oldest: number; newest: number }> {
    return this.stmt(
      `SELECT m.chat_jid, MIN(m.ts) AS oldest, MAX(m.ts) AS newest FROM messages m JOIN chats c ON c.jid=m.chat_jid
      WHERE c.kind IN ('dm','group') GROUP BY m.chat_jid`,
    ).all() as Array<{ chat_jid: string; oldest: number; newest: number }>;
  }

  /**
   * The linked user's own LID, when the store shows it: the one `@lid` sender
   * of the user's own messages (LID-addressed groups). wacli's LID map lives in
   * `session.db`, which Brief never opens (D88); null when absent or ambiguous.
   */
  ownLid(): string | null {
    const rows = this.stmt(
      `SELECT DISTINCT sender_jid FROM messages WHERE from_me=1 AND sender_jid LIKE '%@lid' LIMIT 2`,
    ).all() as Array<{ sender_jid: string }>;
    return rows.length === 1 ? rows[0]!.sender_jid : null;
  }

  maxRowid(): number {
    return (this.stmt('SELECT COALESCE(MAX(rowid),0) AS r FROM messages').get() as { r: number }).r;
  }

  /**
   * How to ask the phone to re-upload ONE message's media. `wacli media retry`
   * has no message flag: it retries a chat's media without a local copy, older
   * than a UTC date, newest first (ts DESC, rowid DESC), up to a limit. The
   * plan names the day after the message and the limit that reaches it, using
   * wacli v0.19.0's own predicate (queries.sql, ListPendingMediaBefore).
   * `localPath` is set when wacli already holds a copy (an earlier retry).
   */
  mediaRetryPlan(chatJid: string, msgId: string): WacliMediaRetryPlan | null {
    const row = this.stmt(
      `SELECT rowid, ts, local_path, media_unavailable_at FROM messages WHERE chat_jid=? AND msg_id=?`,
    ).get(chatJid, msgId) as
      { rowid: number; ts: number; local_path: string | null; media_unavailable_at: number | null } | undefined;
    if (!row) return null;
    const beforeTs = (Math.floor(row.ts / 86_400) + 1) * 86_400;
    const { n } = this.stmt(
      `SELECT count(*) AS n FROM messages m
      WHERE COALESCE(m.media_type,'') != '' AND COALESCE(m.direct_path,'') != '' AND m.media_key IS NOT NULL AND length(m.media_key) > 0
        AND COALESCE(m.local_path,'') = '' AND m.deleted_at IS NULL AND m.media_unavailable_at IS NULL
        AND m.ts < ? AND m.chat_jid = ? AND (m.ts > ? OR (m.ts = ? AND m.rowid >= ?))`,
    ).get(beforeTs, chatJid, row.ts, row.ts, row.rowid) as { n: number };
    return {
      before: new Date(beforeTs * 1000).toISOString().slice(0, 10),
      limit: n,
      localPath: row.local_path || null,
      gone: row.media_unavailable_at !== null,
    };
  }
}

export interface WacliMediaRetryPlan {
  /** `--before`: the UTC day after the message (YYYY-MM-DD). */
  before: string;
  /** `--limit`: the rows wacli retries first, the message last; 0 when it is not retryable. */
  limit: number;
  /** wacli's own copy, from an earlier retry; still to be verified by the caller. */
  localPath: string | null;
  /** wacli recorded that the phone no longer holds it. */
  gone: boolean;
}

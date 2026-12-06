/**
 * Read-only access to one Brief-owned slacrawl store (<store>/slacrawl.db),
 * the ONLY code that opens that file (add-slack-source, D115). With
 * source-mapper.ts and schema.ts it holds all knowledge of slacrawl's tables,
 * so the helper can be updated or replaced by changing these three files.
 *
 *   slacrawl brief sync ──writes──▶ slacrawl.db (WAL) ◀──readonly── SlackStoreReader
 *
 * IRON RULE: opened with `readonly: true, fileMustExist: true`, never
 * `immutable` (the helper may be writing through WAL). Brief never writes it.
 * Both pinned versions (upstream user_version and the fork's brief_ext) and
 * every required column are checked before a row is read.
 *
 * Every list is keyset-paged by Slack timestamp over the messages primary key
 * (channel_id, ts). Timestamps stay Slack's "seconds.micros" strings here; the
 * mapper converts.
 */
import Database from 'better-sqlite3';
import { slackCatalogMembers } from '../../shared/node/slackCatalogMembers';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  SLACK_EXT_MIN_VERSION,
  SLACK_EXT_VERSION,
  SLACRAWL_REQUIRED_COLUMNS,
  SLACRAWL_SCHEMA_VERSION,
  SLACRAWL_TABLE_SINCE_EXT,
} from './schema.js';
import type { SlackSendReceipt } from '../../shared/web/slackSend.js';

export class SlackStoreError extends Error {
  constructor(readonly code: 'slack-schema-drift' | 'slack-store-missing' | 'slack-store-unreadable') {
    super(code);
    this.name = 'SlackStoreError';
  }
}

export interface SlackSelfRow {
  team_id: string;
  team_name: string;
  team_domain: string;
  team_url: string;
  enterprise_id: string;
  user_id: string;
  user_name: string;
}

export interface SlackCatalogRow {
  conversation_id: string;
  kind: 'channel' | 'private' | 'im' | 'mpim';
  name: string;
  /** The other person of a DM. */
  user_id: string;
  member_ids: string[] | null;
  is_member: number;
  is_archived: number;
  starred: number;
  muted: number;
  priority: number | null;
  member_count: number | null;
  section_id: string | null;
  section_name: string | null;
  /** From client.counts; null when the conversation was not in the last read. */
  last_read: string | null;
  latest: string | null;
  mention_count: number | null;
  has_unreads: number | null;
  /** From the suggestion search; null when the search never saw it. */
  from_me: number | null;
  mentions: number | null;
  last_ts: string | null;
}

export interface SlackMessageRow {
  channel_id: string;
  ts: string;
  workspace_id: string;
  user_id: string | null;
  bot_id: string | null;
  subtype: string | null;
  thread_ts: string | null;
  text: string;
  reply_count: number;
  latest_reply: string | null;
  edited_ts: string | null;
  /** JSON array of Slack reactions ([{name, users, count}]), or null. */
  reactions: string | null;
  /** A thread parent's read point and whether the user follows it (user-token reads only). */
  thread_last_read: string | null;
  thread_subscribed: number | null;
  mentions_self: number;
}

export interface SlackFileRow {
  channel_id: string;
  ts: string;
  file_id: string;
  name: string;
  title: string;
  mimetype: string | null;
  mode: string | null;
  size: number;
  downloadable: number;
  /**
   * An external file's own address: Slack's `external_url`, else the address
   * an `external` file points at. A candidate only: the mapper keeps it only
   * through slackExternalLink (https, never a Slack host or token).
   */
  external_url: string | null;
}

export interface SlackUserRow {
  id: string;
  name: string;
  real_name: string | null;
  display_name: string | null;
  title: string | null;
  is_bot: number;
  is_deleted: number;
  is_app: number;
  email: string | null;
  phone: string | null;
  team_id: string | null;
}

/** One thread of the followed-threads view (brief_threads), as the helper last read it. */
export interface SlackFollowedThreadRow {
  conversation_id: string;
  thread_ts: string;
  latest_reply: string;
  last_read: string;
  reply_count: number;
  subscribed: number;
}

/** One conversation's last thread-reply sweep (brief_sweep_state). */
export interface SlackSweepStateRow {
  conversation_id: string;
  status: 'ok' | 'unsupported' | 'error';
  error_code: string;
  newest_hit_ts: string;
  pages: number;
}

/** client.counts' threads section (brief_thread_counts, ext 3): followed threads have unread replies, and in which conversations. */
export interface SlackThreadCountsRow {
  has_unreads: number;
  mention_count: number;
  channels: Array<{ conversation_id: string; unread_count: number; mention_count: number }>;
}

/** A thread reply the sweep found (brief_sweep_hits): no text, only where it is. */
export interface SlackSweepHitRow {
  conversation_id: string;
  reply_ts: string;
  thread_ts: string;
}

export interface SlackConversationRow {
  id: string;
  name: string;
  kind: string;
  is_private: number;
  is_archived: number;
  /** JSON array of member user ids (group DMs). */
  members: string | null;
  /** The other person of a DM. */
  dm_user: string | null;
}

type Stmt = Database.Statement;

/** One listed custom emoji: its image address, or the name it is an alias of. Exactly one of the two is set. */
export interface SlackEmojiRow {
  name: string;
  url: string | null;
  alias_for: string | null;
}

export class SlackStoreReader {
  private readonly cache = new Map<string, Stmt>();

  private constructor(private readonly db: Database.Database) {}

  /** Open `<storeDir>/slacrawl.db` read-only and verify both pinned versions before any row is read. */
  static open(storeDir: string): SlackStoreReader {
    const path = join(storeDir, 'slacrawl.db');
    if (!existsSync(path)) throw new SlackStoreError('slack-store-missing');
    let db: Database.Database;
    try {
      db = new Database(path, { readonly: true, fileMustExist: true });
    } catch {
      throw new SlackStoreError('slack-store-unreadable');
    }
    const reader = new SlackStoreReader(db);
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

  private ext = SLACK_EXT_VERSION;

  /** The store's Brief extension version, as the open checked it (SLACK_EXT_MIN_VERSION to SLACK_EXT_VERSION). */
  get extVersion(): number {
    return this.ext;
  }

  private probe(): void {
    const version = this.db.pragma('user_version', { simple: true }) as number;
    if (version !== SLACRAWL_SCHEMA_VERSION) throw new SlackStoreError('slack-schema-drift');
    let ext: unknown;
    try {
      ext = this.db.prepare('SELECT version FROM brief_ext WHERE id=1').pluck().get();
    } catch {
      throw new SlackStoreError('slack-schema-drift');
    }
    if (typeof ext !== 'number' || ext < SLACK_EXT_MIN_VERSION || ext > SLACK_EXT_VERSION)
      throw new SlackStoreError('slack-schema-drift');
    this.ext = ext;
    for (const [table, columns] of Object.entries(SLACRAWL_REQUIRED_COLUMNS)) {
      if ((SLACRAWL_TABLE_SINCE_EXT[table] ?? 0) > ext) continue;
      const present = new Set(
        (this.db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as Array<{ name: string }>).map(
          (c) => c.name,
        ),
      );
      if (!columns.every((c) => present.has(c))) throw new SlackStoreError('slack-schema-drift');
    }
  }

  private stmt(sql: string): Stmt {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  /**
   * The workspace's custom emoji list as the last `emoji` run stored it, by name. A store that an older helper wrote
   * (extension 5) has no list: this throws `slack-schema-drift` and reads no row.
   */
  emoji(): SlackEmojiRow[] {
    if (this.ext < (SLACRAWL_TABLE_SINCE_EXT.brief_emoji ?? 0)) throw new SlackStoreError('slack-schema-drift');
    return this.stmt('SELECT name,url,alias_for FROM brief_emoji ORDER BY name').all() as SlackEmojiRow[];
  }

  /** The signed-in workspace and user, once boot has run. */
  self(): SlackSelfRow | null {
    return (
      (this.stmt(
        'SELECT team_id,team_name,team_domain,team_url,enterprise_id,user_id,user_name FROM brief_self WHERE id=1',
      ).get() as SlackSelfRow | undefined) ?? null
    );
  }

  /** Durable helper receipts are read only after helper exit or for Keep mirroring. */
  sendReceipt(clientMessageId: string): { receipt: SlackSendReceipt; rawMessage: unknown | null } | null {
    const row = this.stmt(
      `SELECT team_id,self_id,conversation_id,thread_ts,ts,client_message_id,raw_message
      FROM brief_send_ledger WHERE client_message_id=? AND state='acknowledged'`,
    ).get(clientMessageId) as
      | {
          team_id: string;
          self_id: string;
          conversation_id: string;
          thread_ts: string | null;
          ts: string;
          client_message_id: string;
          raw_message: string | null;
        }
      | undefined;
    if (!row) return null;
    let rawMessage: unknown = null;
    if (row.raw_message) {
      try {
        rawMessage = JSON.parse(row.raw_message);
      } catch {
        throw new SlackStoreError('slack-store-unreadable');
      }
    }
    return {
      receipt: {
        teamId: row.team_id,
        selfId: row.self_id,
        conversationId: row.conversation_id,
        threadTs: row.thread_ts,
        ts: row.ts,
        clientMessageId: row.client_message_id,
      },
      rawMessage,
    };
  }

  /** Bounded receipt enumeration for account Keep and restart recovery. */
  sendReceipts(
    afterClientMessageId: string | null,
    limit: number,
  ): Array<{ receipt: SlackSendReceipt; rawMessage: unknown | null }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new SlackStoreError('slack-store-unreadable');
    const ids = this.stmt(
      `SELECT client_message_id FROM brief_send_ledger
      WHERE state='acknowledged' AND client_message_id>? ORDER BY client_message_id LIMIT ?`,
    ).all(afterClientMessageId ?? '', limit) as Array<{ client_message_id: string }>;
    return ids.map(({ client_message_id }) => this.sendReceipt(client_message_id)!).filter(Boolean);
  }

  /** Every conversation the catalog knows, with counts, section and suggestion signals. */
  catalog(): SlackCatalogRow[] {
    return this.stmt(
      `SELECT c.conversation_id, c.kind, c.name, c.user_id, h.raw_json AS members_raw, c.is_member, c.is_archived, c.starred, c.muted, c.priority, c.member_count,
      (SELECT m.section_id FROM brief_section_members m JOIN brief_sections s ON s.section_id=m.section_id WHERE m.conversation_id=c.conversation_id ORDER BY s.position LIMIT 1) AS section_id,
      (SELECT s.name FROM brief_section_members m JOIN brief_sections s ON s.section_id=m.section_id WHERE m.conversation_id=c.conversation_id ORDER BY s.position LIMIT 1) AS section_name,
      n.last_read, n.latest, n.mention_count, n.has_unreads, g.from_me, g.mentions, g.last_ts
      FROM brief_catalog c LEFT JOIN channels h ON h.id=c.conversation_id LEFT JOIN brief_counts n ON n.conversation_id=c.conversation_id LEFT JOIN brief_suggestions g ON g.conversation_id=c.conversation_id
      ORDER BY c.conversation_id`,
    )
      .all()
      .map((value) => {
        const { members_raw, ...row } = value as Omit<SlackCatalogRow, 'member_ids'> & { members_raw: string | null };
        let native: { members?: unknown; user?: unknown } = {};
        try {
          native = JSON.parse(members_raw ?? '{}') ?? {};
        } catch {
          /* unknown: preserve previous facts */
        }
        const user = slackCatalogMembers([row.user_id || native.user])?.[0] ?? '';
        const members = slackCatalogMembers(native.members);
        return {
          ...row,
          user_id: user,
          member_ids:
            row.kind === 'im'
              ? user
                ? [user]
                : null
              : row.kind === 'mpim' && (row.member_count === null || !members || row.member_count <= members.length)
                ? members
                : null,
        };
      });
  }

  /** Conversations client.counts reported that the catalog does not know (new DMs since the last boot). */
  countsOnly(): Array<{ conversation_id: string; kind: 'channel' | 'im' | 'mpim'; last_read: string; latest: string }> {
    return this.stmt(
      `SELECT n.conversation_id, n.kind, n.last_read, n.latest FROM brief_counts n
      WHERE NOT EXISTS (SELECT 1 FROM brief_catalog c WHERE c.conversation_id=n.conversation_id) ORDER BY n.conversation_id`,
    ).all() as Array<{ conversation_id: string; kind: 'channel' | 'im' | 'mpim'; last_read: string; latest: string }>;
  }

  /** The user's VIPs (Slack's `vip_users` pref). */
  vipUsers(): string[] {
    const raw = this.stmt("SELECT value FROM brief_prefs WHERE key='vip_users'").pluck().get() as string | undefined;
    try {
      const list: unknown = JSON.parse(raw ?? '[]');
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  /** What the helper stored about one conversation (name, kind, members). */
  conversation(id: string): SlackConversationRow | null {
    return (
      (this.stmt(
        `SELECT id, name, kind, is_private, is_archived,
      CASE WHEN json_valid(raw_json) THEN json_extract(raw_json,'$.members') END AS members,
      CASE WHEN json_valid(raw_json) THEN json_extract(raw_json,'$.user') END AS dm_user
      FROM channels WHERE id=?`,
      ).get(id) as SlackConversationRow | undefined) ?? null
    );
  }

  /**
   * One page of a conversation's messages with `ts >= since` and `ts > after`,
   * oldest first, over the (channel_id, ts) primary key. Deleted rows (which
   * only a live event source records) are left out.
   */
  messagesAfter(
    conversationId: string,
    since: string,
    after: string | null,
    selfId: string,
    limit: number,
  ): SlackMessageRow[] {
    return this.stmt(
      `SELECT m.channel_id, m.ts, m.workspace_id, NULLIF(m.user_id,'') AS user_id,
      CASE WHEN json_valid(m.raw_json) THEN json_extract(m.raw_json,'$.bot_id') END AS bot_id,
      NULLIF(m.subtype,'') AS subtype, NULLIF(m.thread_ts,'') AS thread_ts, m.text, m.reply_count, NULLIF(m.latest_reply,'') AS latest_reply,
      NULLIF(m.edited_ts,'') AS edited_ts,
      CASE WHEN json_valid(m.raw_json) THEN json_extract(m.raw_json,'$.reactions') END AS reactions,
      CASE WHEN json_valid(m.raw_json) THEN json_extract(m.raw_json,'$.last_read') END AS thread_last_read,
      CASE WHEN json_valid(m.raw_json) THEN json_extract(m.raw_json,'$.subscribed') END AS thread_subscribed,
      EXISTS (SELECT 1 FROM message_mentions x WHERE x.channel_id=m.channel_id AND x.ts=m.ts AND x.mention_type='user' AND x.target_id=? AND x.deleted_at IS NULL) AS mentions_self
      FROM messages m
      WHERE m.channel_id=? AND m.ts>=? AND m.ts>? AND COALESCE(m.deleted_ts,'')=''
      ORDER BY m.ts LIMIT ?`,
    ).all(selfId, conversationId, since, after ?? '', limit) as SlackMessageRow[];
  }

  /** Indexed exact native lookup, excluding unavailable/deleted evidence. */
  chatMentionMessage(conversationId: string, ts: string, selfId: string): SlackMessageRow | null {
    const row = this.messagesAfter(conversationId, ts, null, selfId, 1)[0];
    return row?.ts === ts ? row : null;
  }

  /**
   * The messages table's newest rowid, read just before a walk: a row the
   * helper inserts afterwards gets a higher one, while a row it rewrites keeps
   * its rowid and one it finds unchanged is not written at all (Brief never
   * runs the helper's `purge --vacuum`, the only thing that renumbers rows).
   */
  messagesRowid(): number {
    return this.stmt('SELECT coalesce(max(rowid),0) FROM messages').pluck().get() as number;
  }

  /**
   * The oldest top-level message (thread replies left out) of a conversation
   * at or after `since` and below `until` (null: no upper bound) that was
   * inserted after `afterRowid` (`messagesRowid`): what a walk wrote that the
   * store did not hold. Reads only the rows inserted since.
   */
  oldestInsertedTopLevel(
    conversationId: string,
    since: string,
    until: string | null,
    afterRowid: number,
  ): string | null {
    return (
      (this.stmt(
        `SELECT min(ts) FROM messages WHERE rowid>? AND channel_id=? AND ts>=? AND (?='' OR ts<?) AND COALESCE(thread_ts,'') IN ('',ts)`,
      )
        .pluck()
        .get(afterRowid, conversationId, since, until ?? '', until ?? '') as string | null) ?? null
    );
  }

  /**
   * The `n`th newest message of a conversation (thread replies and deleted
   * messages included) at or after `since` and below `until`, or null when
   * there are fewer: every message Slack's history returns is one of them, so
   * a history page of `n` messages read from `until` down reached at least
   * this far.
   */
  nthNewestTs(conversationId: string, since: string, until: string | null, n: number): string | null {
    if (!Number.isSafeInteger(n) || n < 1) return null;
    return (
      (this.stmt(
        `SELECT ts FROM messages WHERE channel_id=? AND ts>=? AND (?='' OR ts<?) ORDER BY ts DESC LIMIT 1 OFFSET ?`,
      )
        .pluck()
        .get(conversationId, since, until ?? '', until ?? '', n - 1) as string | undefined) ?? null
    );
  }

  /** The newest top-level message (thread replies left out) of a conversation at or after `since`, or null. */
  newestTopLevelTs(conversationId: string, since: string): string | null {
    return (
      (this.stmt(
        `SELECT ts FROM messages WHERE channel_id=? AND ts>=? AND COALESCE(thread_ts,'') IN ('',ts) ORDER BY ts DESC LIMIT 1`,
      )
        .pluck()
        .get(conversationId, since) as string | undefined) ?? null
    );
  }

  /** The newest stored timestamp of a conversation, or null. */
  newestTs(conversationId: string): string | null {
    return (
      (this.stmt('SELECT max(ts) FROM messages WHERE channel_id=?').pluck().get(conversationId) as string | null) ??
      null
    );
  }

  /** The files of one message, in a stable order. */
  files(conversationId: string, ts: string): SlackFileRow[] {
    return this.stmt(
      `SELECT channel_id, ts, file_id, name, title, mimetype, mode, size,
      (COALESCE(url_private_download, url_private, '')<>'' AND COALESCE(mode,'') NOT IN ('external','tombstone','hidden_by_limit')) AS downloadable,
      COALESCE(CASE WHEN json_valid(raw_json) THEN NULLIF(json_extract(raw_json,'$.external_url'),'') END,
        CASE WHEN mode='external' THEN NULLIF(url_private,'') END) AS external_url
      FROM message_files WHERE channel_id=? AND ts=? AND deleted_at IS NULL ORDER BY file_id`,
    ).all(conversationId, ts) as SlackFileRow[];
  }

  /** Every thread the followed-threads view has listed, newest reply first. */
  followedThreads(): SlackFollowedThreadRow[] {
    return this.stmt(
      `SELECT conversation_id, thread_ts, latest_reply, last_read, reply_count, subscribed FROM brief_threads
      WHERE latest_reply<>'' ORDER BY latest_reply DESC, conversation_id, thread_ts`,
    ).all() as SlackFollowedThreadRow[];
  }

  /** The threads section of the last client.counts read; null before any. */
  threadCounts(): SlackThreadCountsRow | null {
    const row = this.stmt('SELECT has_unreads, mention_count FROM brief_thread_counts WHERE id=1').get() as
      { has_unreads: number; mention_count: number } | undefined;
    if (!row) return null;
    const channels = this.stmt(
      `SELECT conversation_id, unread_count, mention_count FROM brief_thread_counts_by_channel
      ORDER BY conversation_id`,
    ).all() as SlackThreadCountsRow['channels'];
    return { has_unreads: row.has_unreads, mention_count: row.mention_count, channels };
  }

  /** The last sweep of each of these conversations; a conversation never swept has no row. */
  sweepStates(conversationIds: readonly string[]): SlackSweepStateRow[] {
    if (!conversationIds.length) return [];
    return this.stmt(
      `SELECT conversation_id, status, error_code, newest_hit_ts, pages FROM brief_sweep_state
      WHERE conversation_id IN (SELECT value FROM json_each(?)) ORDER BY conversation_id`,
    ).all(JSON.stringify(conversationIds)) as SlackSweepStateRow[];
  }

  /** The replies the sweep found in a conversation newer than `after` ('' = all), oldest first. */
  sweepHits(conversationId: string, after: string): SlackSweepHitRow[] {
    return this.stmt(
      `SELECT conversation_id, reply_ts, thread_ts FROM brief_sweep_hits WHERE conversation_id=? AND reply_ts>?
      ORDER BY reply_ts, thread_ts`,
    ).all(conversationId, after) as SlackSweepHitRow[];
  }

  /**
   * The helper's newest profile update (`max(users.updated_at)`), or null with no profile: it moves whenever the
   * helper rewrites a profile row, so an unchanged value means no local profile changed.
   */
  profilesUpdatedAt(): string | null {
    return (this.stmt('SELECT max(updated_at) FROM users').pluck().get() as string | null | undefined) ?? null;
  }

  /**
   * The ids of profiles the helper updated after `stamp` (a `profilesUpdatedAt` value; null means every profile), in
   * id order, at most `limit` of them.
   */
  profilesUpdatedAfter(stamp: string | null, limit: number): string[] {
    return this.stmt('SELECT id FROM users WHERE ? IS NULL OR updated_at>? ORDER BY id LIMIT ?')
      .pluck()
      .all(stamp, stamp, Math.max(0, Math.floor(limit))) as string[];
  }

  /** One user's profile, or null when the helper has not fetched it. */
  user(id: string): SlackUserRow | null {
    return (
      (this.stmt(
        `SELECT id, name, NULLIF(real_name,'') AS real_name, NULLIF(display_name,'') AS display_name, NULLIF(title,'') AS title,
      is_bot, is_deleted,
      CASE WHEN json_valid(raw_json) THEN COALESCE(json_extract(raw_json,'$.is_app_user'),0) ELSE 0 END AS is_app,
      CASE WHEN json_valid(raw_json) THEN NULLIF(json_extract(raw_json,'$.profile.email'),'') END AS email,
      CASE WHEN json_valid(raw_json) THEN NULLIF(json_extract(raw_json,'$.profile.phone'),'') END AS phone,
      CASE WHEN json_valid(raw_json) THEN NULLIF(json_extract(raw_json,'$.team_id'),'') END AS team_id
      FROM users WHERE id=?`,
      ).get(id) as SlackUserRow | undefined) ?? null
    );
  }

  /**
   * The ids of users who posted in, replied in or are DM partners of these
   * conversations, plus the signed-in user (`selfId`), whose profile the
   * helper has fetched, in id order. Read once per import (the caller pages
   * the list), never once per page. The user themself counts as seen even
   * when every imported message is incoming or nothing was imported: the
   * helper fetches their profile on every sync, and their profile is what
   * makes their handle and email the user's own.
   */
  seenUserIds(conversationIds: readonly string[], selfId: string, catalogUserIds: readonly string[] = []): string[] {
    return this.stmt(
      `WITH conv(id) AS (SELECT value FROM json_each(?)),
      seen(id) AS (
        SELECT user_id FROM messages WHERE channel_id IN (SELECT id FROM conv) AND COALESCE(user_id,'')<>''
        UNION SELECT json_extract(raw_json,'$.user') FROM channels WHERE id IN (SELECT id FROM conv) AND kind='im' AND json_valid(raw_json)
        UNION SELECT value FROM json_each(?)
        UNION SELECT ? WHERE ?<>''
      )
      SELECT s.id FROM seen s JOIN users u ON u.id=s.id ORDER BY s.id`,
    )
      .pluck()
      .all(JSON.stringify(conversationIds), JSON.stringify(catalogUserIds), selfId, selfId) as string[];
  }
}

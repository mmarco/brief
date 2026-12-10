/**
 * What a Slack workspace source holds from its reads (add-browser-session-sources D14): the catalog, unread counts,
 * suggestions, users, custom emoji, messages, files and thread views, in memory. It answers the view of the seam
 * (`SlackWorkspaceView`) with the row types of rows.ts. It writes no SQLite store and no file.
 *
 * A walk records, for each conversation, the oldest top-level message it read: that is the walk's own mark in
 * timestamp terms (`walkedOldest`).
 */
import type {
  SlackCatalogRow,
  SlackConversationRow,
  SlackEmojiRow,
  SlackFileRow,
  SlackFollowedThreadRow,
  SlackMessageRow,
  SlackSelfRow,
  SlackSweepHitRow,
  SlackSweepStateRow,
  SlackThreadCountsRow,
  SlackUserRow,
} from './rows';
import type { SlackCountsOnlyRow, SlackWorkspaceView } from './workspace-source';
import type { SetAsideItem } from '../../source/itemErrors';
import { slackMessageKey } from '../../source/payloads/slack';

/** The catalog part of a conversation: everything but the counts and the suggestion signals. */
export type SlackHeldCatalogEntry = Omit<
  SlackCatalogRow,
  'last_read' | 'latest' | 'mention_count' | 'has_unreads' | 'from_me' | 'mentions' | 'last_ts'
>;
/** One conversation of the unread counts. */
export interface SlackHeldCounts {
  kind: 'channel' | 'im' | 'mpim';
  last_read: string;
  latest: string;
  mention_count: number;
  has_unreads: number;
}
/** One conversation of the picker's suggestion search. */
export interface SlackHeldSuggestion {
  from_me: number;
  mentions: number;
  last_ts: string;
}

const isTopLevel = (m: SlackMessageRow): boolean => m.thread_ts === null || m.thread_ts === m.ts;
const fileKey = (conversationId: string, ts: string): string => `${conversationId}\u0000${ts}`;

export class SlackHeldWorkspace {
  self: SlackSelfRow | null = null;
  vips: string[] = [];
  emojiList: SlackEmojiRow[] = [];
  /** Set by a catalog read: the whole catalog of that read. */
  readonly catalogEntries = new Map<string, SlackHeldCatalogEntry>();
  readonly counts = new Map<string, SlackHeldCounts>();
  readonly suggestions = new Map<string, SlackHeldSuggestion>();
  readonly conversations = new Map<string, SlackConversationRow>();
  readonly followed = new Map<string, SlackFollowedThreadRow>();
  threadCountsRow: SlackThreadCountsRow | null = null;
  readonly sweepStateRows = new Map<string, SlackSweepStateRow>();
  readonly sweepHitRows = new Map<string, SlackSweepHitRow[]>();
  /** The download address of each held file, by file id. It never leaves this worker. */
  readonly fileUrls = new Map<string, string>();
  private readonly users = new Map<string, { row: SlackUserRow; version: number }>();
  private readonly messages = new Map<string, Map<string, SlackMessageRow>>();
  private readonly fileRows = new Map<string, SlackFileRow[]>();
  /** The oldest top-level message of each conversation that the last walk of it read. */
  private readonly walkOldest = new Map<string, string>();
  /**
   * The messages of each conversation that a read could not use (make-source-imports-resilient 9.2), by key, and the
   * set-aside messages that a read again did not find. The import sets the first aside and restores the second.
   */
  private readonly badMessages = new Map<string, Map<string, SetAsideItem>>();
  private readonly goneMessages = new Map<string, Set<string>>();
  private profileVersion = 0;

  /** Keeps a user's profile. A profile that did not change keeps its stamp. */
  putUser(row: SlackUserRow): void {
    const held = this.users.get(row.id);
    if (held && JSON.stringify(held.row) === JSON.stringify(row)) return;
    this.users.set(row.id, { row, version: ++this.profileVersion });
  }

  hasUser(id: string): boolean {
    return this.users.has(id);
  }

  /** Keeps one message and its files. A thread reply never changes its parent. */
  putMessage(row: SlackMessageRow, files: readonly SlackFileRow[] = []): void {
    let conversation = this.messages.get(row.channel_id);
    if (!conversation) this.messages.set(row.channel_id, (conversation = new Map()));
    this.badMessages.get(row.channel_id)?.delete(slackMessageKey(row.channel_id, row.ts));
    this.goneMessages.get(row.channel_id)?.delete(slackMessageKey(row.channel_id, row.ts));
    const held = conversation.get(row.ts);
    // A reply list repeats its parent without the parent's thread fields: keep the ones a history read gave.
    conversation.set(
      row.ts,
      held && held.reply_count > row.reply_count
        ? { ...row, reply_count: held.reply_count, latest_reply: held.latest_reply }
        : row,
    );
    if (files.length || this.fileRows.has(fileKey(row.channel_id, row.ts)))
      this.fileRows.set(
        fileKey(row.channel_id, row.ts),
        [...files].sort((a, b) => (a.file_id < b.file_id ? -1 : a.file_id > b.file_id ? 1 : 0)),
      );
  }

  /**
   * Starts a walk of a conversation: its walk mark starts again, and so do the messages that it could not use. An
   * earlier import set those aside already, and their own wait brings them back.
   */
  beginWalk(conversationId: string): void {
    this.walkOldest.delete(conversationId);
    this.badMessages.delete(conversationId);
  }

  /** A read of the conversation could not use this message: the import sets it aside. */
  noteBadMessage(conversationId: string, item: SetAsideItem): void {
    let bad = this.badMessages.get(conversationId);
    if (!bad) this.badMessages.set(conversationId, (bad = new Map()));
    bad.set(item.key, item);
    this.goneMessages.get(conversationId)?.delete(item.key);
  }

  /** A read again of this set-aside message did not find it: the import restores it, and deletes nothing. */
  noteGoneMessage(conversationId: string, key: string): void {
    let gone = this.goneMessages.get(conversationId);
    if (!gone) this.goneMessages.set(conversationId, (gone = new Set()));
    gone.add(key);
    this.badMessages.get(conversationId)?.delete(key);
  }

  /** A walk read this top-level message. */
  noteWalked(conversationId: string, ts: string): void {
    const held = this.walkOldest.get(conversationId);
    if (held === undefined || ts < held) this.walkOldest.set(conversationId, ts);
  }

  /** Whether a walk of this conversation read down to `since` or below. */
  walkedDownTo(conversationId: string, since: string): boolean {
    const oldest = this.walkOldest.get(conversationId);
    return oldest !== undefined && oldest <= since;
  }

  /** The held messages of a conversation, oldest first. */
  heldMessages(conversationId: string): SlackMessageRow[] {
    return [...(this.messages.get(conversationId)?.values() ?? [])].sort((a, b) =>
      a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0,
    );
  }

  /** Every held file, for a download by its id. */
  file(fileId: string): SlackFileRow | null {
    for (const rows of this.fileRows.values()) for (const row of rows) if (row.file_id === fileId) return row;
    return null;
  }

  /** The view of the seam. Closing it changes nothing. */
  view(): SlackWorkspaceView {
    const messagesAfter = (conversationId: string, since: string, after: string | null, limit: number) =>
      this.heldMessages(conversationId)
        .filter((m) => m.ts >= since && m.ts > (after ?? ''))
        .slice(0, Math.max(0, limit));
    return {
      close: () => undefined,
      self: () => this.self,
      catalog: () =>
        [...this.catalogEntries.values()]
          .sort((a, b) => (a.conversation_id < b.conversation_id ? -1 : 1))
          .map((entry) => {
            const counts = this.counts.get(entry.conversation_id);
            const suggestion = this.suggestions.get(entry.conversation_id);
            return {
              ...entry,
              last_read: counts?.last_read ?? null,
              latest: counts?.latest ?? null,
              mention_count: counts?.mention_count ?? null,
              has_unreads: counts?.has_unreads ?? null,
              from_me: suggestion?.from_me ?? null,
              mentions: suggestion?.mentions ?? null,
              last_ts: suggestion?.last_ts ?? null,
            };
          }),
      countsOnly: () =>
        [...this.counts]
          .filter(([id]) => !this.catalogEntries.has(id))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([id, c]): SlackCountsOnlyRow => ({
            conversation_id: id,
            kind: c.kind,
            last_read: c.last_read,
            latest: c.latest,
          })),
      vipUsers: () => [...this.vips],
      emoji: () => [...this.emojiList].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      user: (id) => this.users.get(id)?.row ?? null,
      conversation: (id) => this.conversations.get(id) ?? null,
      files: (conversationId, ts) => [...(this.fileRows.get(fileKey(conversationId, ts)) ?? [])],
      profilesUpdatedAt: () => (this.users.size ? String(this.profileVersion).padStart(12, '0') : null),
      profilesUpdatedAfter: (stamp, limit) =>
        [...this.users]
          .filter(([, held]) => stamp === null || String(held.version).padStart(12, '0') > stamp)
          .map(([id]) => id)
          .sort()
          .slice(0, Math.max(0, Math.floor(limit))),
      seenUserIds: (conversationIds, selfId, catalogUserIds = []) => {
        const seen = new Set<string>(catalogUserIds);
        if (selfId) seen.add(selfId);
        for (const id of conversationIds) {
          for (const m of this.messages.get(id)?.values() ?? []) if (m.user_id) seen.add(m.user_id);
          const dm = this.conversations.get(id);
          if (dm?.kind === 'im' && dm.dm_user) seen.add(dm.dm_user);
        }
        return [...seen].filter((id) => this.users.has(id)).sort();
      },
      messagesAfter: (conversationId, since, after, _selfId, limit) =>
        messagesAfter(conversationId, since, after, limit),
      chatMentionMessage: (conversationId, ts) => this.messages.get(conversationId)?.get(ts) ?? null,
      setAsideMessages: (conversationId) => ({
        setAside: [...(this.badMessages.get(conversationId)?.values() ?? [])].sort((a, b) =>
          a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
        ),
        gone: [...(this.goneMessages.get(conversationId) ?? [])].sort(),
      }),
      setAsideRecorded: (conversationId, keys) => {
        for (const key of keys) {
          this.badMessages.get(conversationId)?.delete(key);
          this.goneMessages.get(conversationId)?.delete(key);
        }
      },
      newestTopLevelTs: (conversationId, since) =>
        this.heldMessages(conversationId)
          .filter((m) => m.ts >= since && isTopLevel(m))
          .at(-1)?.ts ?? null,
      walkedOldest: (conversationId, since, until) => {
        const oldest = this.walkOldest.get(conversationId);
        return oldest !== undefined && oldest >= since && (until === null || oldest < until) ? oldest : null;
      },
      followedThreads: () =>
        [...this.followed.values()]
          .filter((t) => t.latest_reply !== '')
          .sort((a, b) =>
            a.latest_reply !== b.latest_reply
              ? a.latest_reply < b.latest_reply
                ? 1
                : -1
              : `${a.conversation_id}\u0000${a.thread_ts}` < `${b.conversation_id}\u0000${b.thread_ts}`
                ? -1
                : 1,
          ),
      threadCounts: () => this.threadCountsRow,
      sweepStates: (conversationIds) =>
        conversationIds
          .flatMap((id) => {
            const row = this.sweepStateRows.get(id);
            return row ? [row] : [];
          })
          .sort((a, b) => (a.conversation_id < b.conversation_id ? -1 : 1)),
      sweepHits: (conversationId, after) =>
        (this.sweepHitRows.get(conversationId) ?? [])
          .filter((h) => h.reply_ts > after)
          .sort((a, b) =>
            a.reply_ts < b.reply_ts ? -1 : a.reply_ts > b.reply_ts ? 1 : a.thread_ts < b.thread_ts ? -1 : 1,
          ),
    };
  }
}

/**
 * A fake Slack workspace behind the acquisition seam (add-browser-session-sources D14, task 8.2), for driver tests.
 * The "remote" workspace is plain data; each read copies its part into a held workspace, as a source without a store
 * does, and records the read. Nothing here starts a process or opens a page.
 */
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { SlackHeldWorkspace, type SlackHeldCatalogEntry } from '../held-workspace';
import { SlackError } from '../errors';
import type { SlackFileRow, SlackMessageRow, SlackSelfRow, SlackUserRow } from '../rows';
import type { SlackWorkspaceSource } from '../workspace-source';

export interface FakeSlackMessage {
  ts: string;
  user: string;
  text: string;
  /** A reply's thread parent. */
  threadTs?: string;
}

export interface FakeSlackWorkspace {
  self: SlackSelfRow;
  conversations: Array<{ id: string; kind: 'channel' | 'im'; name: string; dmUser?: string }>;
  messages: Record<string, FakeSlackMessage[]>;
  users: SlackUserRow[];
  /** Followed threads, as `<conversation>:<thread ts>`. */
  followed?: string[];
  readPoints?: Record<string, string>;
  /** Conversations Slack refuses, with Slack's code: a walk reports each and goes on, an import read refuses it. */
  refused?: Record<string, string>;
  /** Threads Slack refuses (`<conversation>:<thread ts>`), with Slack's code: their replies are not read. */
  refusedThreads?: Record<string, string>;
  /** A walk of `conversation` fails with `error` after `messages` top-level messages: a walk cut short. */
  cut?: { conversation: string; messages: number; error: Error };
  /** A walk yields after this many conversations, as at a page boundary after the run's yield signal. */
  yieldAfter?: number;
  /** Called at each counts read of a check: a test asks for the run's yield here, as a waiting send does. */
  onCounts?: () => void;
  /** A search of these conversations fails with this error. */
  sweepFails?: Record<string, Error>;
  /** The files of a message (`<conversation>:<ts>`); `bytes` is what a download writes, none: Slack serves none. */
  files?: Record<string, Array<{ id: string; name: string; size: number; bytes?: string }>>;
}

export function fakeSlackUser(id: string, name: string, teamId: string): SlackUserRow {
  return {
    id,
    name: name.toLowerCase(),
    real_name: name,
    display_name: name,
    title: null,
    is_bot: 0,
    is_deleted: 0,
    is_app: 0,
    email: null,
    phone: null,
    team_id: teamId,
  };
}

export function createFakeWorkspaceSource(remote: FakeSlackWorkspace): {
  source: SlackWorkspaceSource;
  held: SlackHeldWorkspace;
  calls: string[];
} {
  const held = new SlackHeldWorkspace();
  const calls: string[] = [];
  const row = (conversationId: string, m: FakeSlackMessage): SlackMessageRow => {
    const replies = (remote.messages[conversationId] ?? []).filter((r) => r.threadTs === m.ts && r.ts !== m.ts);
    return {
      channel_id: conversationId,
      ts: m.ts,
      workspace_id: remote.self.team_id,
      user_id: m.user,
      bot_id: null,
      subtype: null,
      thread_ts: m.threadTs ?? (replies.length ? m.ts : null),
      text: m.text,
      reply_count: m.threadTs ? 0 : replies.length,
      latest_reply: replies.at(-1)?.ts ?? null,
      edited_ts: null,
      reactions: null,
      thread_last_read: null,
      thread_subscribed: null,
      mentions_self: 0,
    };
  };
  const filesOf = (conversationId: string, m: FakeSlackMessage): SlackFileRow[] =>
    (remote.files?.[`${conversationId}:${m.ts}`] ?? []).map((f) => ({
      channel_id: conversationId,
      ts: m.ts,
      file_id: f.id,
      name: f.name,
      title: f.name,
      mimetype: 'text/plain',
      mode: 'hosted',
      size: f.size,
      downloadable: 1,
      external_url: null,
    }));
  const keep = (conversationId: string, m: FakeSlackMessage): void => {
    held.putMessage(row(conversationId, m), filesOf(conversationId, m));
    const user = remote.users.find((u) => u.id === m.user);
    if (user) held.putUser(user);
  };
  const latestOf = (id: string): string =>
    (remote.messages[id] ?? [])
      .map((m) => m.ts)
      .sort()
      .at(-1) ?? '';

  const source: SlackWorkspaceSource = {
    view: () => held.view(),
    async readCatalog() {
      calls.push('catalog');
      held.self = remote.self;
      held.catalogEntries.clear();
      for (const c of remote.conversations) {
        const entry: SlackHeldCatalogEntry = {
          conversation_id: c.id,
          kind: c.kind,
          name: c.name,
          user_id: c.dmUser ?? '',
          member_ids: c.dmUser ? [c.dmUser] : null,
          is_member: 1,
          is_archived: 0,
          starred: 0,
          muted: 0,
          priority: null,
          member_count: null,
          section_id: null,
          section_name: null,
        };
        held.catalogEntries.set(c.id, entry);
        held.conversations.set(c.id, {
          id: c.id,
          name: c.name,
          kind: c.kind,
          is_private: c.kind === 'im' ? 1 : 0,
          is_archived: 0,
          members: null,
          dm_user: c.dmUser ?? null,
        });
      }
      const me = remote.users.find((u) => u.id === remote.self.user_id);
      if (me) held.putUser(me);
    },
    async readCounts() {
      remote.onCounts?.();
      calls.push('counts');
      for (const c of remote.conversations)
        held.counts.set(c.id, {
          kind: c.kind,
          last_read: remote.readPoints?.[c.id] ?? '',
          latest: latestOf(c.id),
          mention_count: 0,
          has_unreads: 1,
        });
      held.threadCountsRow = { has_unreads: 0, mention_count: 0, channels: [] };
    },
    async readSuggestions() {
      calls.push('suggest');
    },
    async readEmojiList() {
      calls.push('emoji');
    },
    fetchEmojiImages: async () => ({ yielded: false }),
    async downloadFile(fileId, outputPath) {
      calls.push(`download ${fileId}`);
      const file = Object.values(remote.files ?? {})
        .flat()
        .find((f) => f.id === fileId);
      if (!file) throw new Error('the fake workspace holds no file');
      if (file.bytes === undefined) throw new SlackError('slack-file-gone');
      await writeFile(outputPath, file.bytes);
      return { size: Buffer.byteLength(file.bytes), sha256: createHash('sha256').update(file.bytes).digest('hex') };
    },
    async walk(targets, _pace, o = {}) {
      calls.push(`walk ${targets.map((t) => t.id).join(',')}`);
      for (const [index, t] of targets.entries()) {
        if (remote.yieldAfter !== undefined && index >= remote.yieldAfter) return { yielded: true };
        const refusal = remote.refused?.[t.id];
        if (refusal) {
          o.onConversationError?.({ conversationId: t.id, code: refusal });
          continue;
        }
        held.beginWalk(t.id);
        const all = remote.messages[t.id] ?? [];
        const top = all
          .filter((m) => !m.threadTs && m.ts >= t.since && (!t.until || m.ts < t.until))
          .sort((a, b) => (a.ts < b.ts ? 1 : -1));
        o.onProgress?.({ phase: 'page', done: 0, total: targets.length, conversationId: t.id, messages: top.length });
        let walked = 0;
        for (const m of top) {
          if (remote.cut?.conversation === t.id && walked++ >= remote.cut.messages) throw remote.cut.error;
          keep(t.id, m);
          held.noteWalked(t.id, m.ts);
          const threadRefusal = remote.refusedThreads?.[`${t.id}:${m.ts}`];
          if (threadRefusal) o.onThreadError?.({ conversationId: t.id, threadTs: m.ts, code: threadRefusal });
          else for (const r of all.filter((x) => x.threadTs === m.ts)) keep(t.id, r);
        }
        o.onProgress?.({ phase: 'conversation', done: 1, total: targets.length, conversationId: t.id });
      }
      return {};
    },
    async readFollowedThreads() {
      calls.push('followed');
      for (const key of remote.followed ?? []) {
        const [conversationId = '', threadTs = ''] = key.split(':');
        const replies = (remote.messages[conversationId] ?? []).filter((m) => m.threadTs === threadTs);
        held.followed.set(key, {
          conversation_id: conversationId,
          thread_ts: threadTs,
          latest_reply:
            replies
              .map((m) => m.ts)
              .sort()
              .at(-1) ?? '',
          last_read: remote.readPoints?.[key] ?? '',
          reply_count: replies.length,
          subscribed: 1,
        });
      }
      const newest =
        [...held.followed.values()]
          .map((t) => t.latest_reply)
          .sort()
          .at(-1) ?? '';
      return { pages: 1, threads: held.followed.size, newestLatestReply: newest, reached: true };
    },
    async readThreadReplies(targets, _pace, o = {}) {
      calls.push(`replies ${targets.map((t) => `${t.conversation}:${t.thread_ts}`).join(',')}`);
      for (const t of targets) {
        const refusal = remote.refusedThreads?.[`${t.conversation}:${t.thread_ts}`];
        if (refusal) {
          o.onThreadError?.({ conversationId: t.conversation, threadTs: t.thread_ts, code: refusal });
          continue;
        }
        for (const m of (remote.messages[t.conversation] ?? []).filter(
          (x) => x.ts === t.thread_ts || (x.threadTs === t.thread_ts && x.ts >= t.since),
        ))
          keep(t.conversation, m);
      }
    },
    async prepareImport(targets) {
      calls.push(`prepare ${targets.map((t) => t.conversationId).join(',')}`);
      // The fake reads every planned conversation it does not hold, down to `since`, but one Slack refuses.
      const result = {
        refused: [] as Array<{ conversationId: string; code: string }>,
        unavailable: [] as string[],
        waiting: [] as string[],
        read: [] as string[],
      };
      for (const t of targets) {
        const refusal = remote.refused?.[t.conversationId];
        if (t.waiting) result.waiting.push(t.conversationId);
        else if (refusal) result.refused.push({ conversationId: t.conversationId, code: refusal });
        else {
          for (const m of (remote.messages[t.conversationId] ?? []).filter((x) => x.ts >= t.since))
            keep(t.conversationId, m);
          result.read.push(t.conversationId);
        }
      }
      return result;
    },
    async searchThreadReplies(targets) {
      calls.push(`search ${targets.map((t) => t.conversation).join(',')}`);
      for (const t of targets) {
        const failure = remote.sweepFails?.[t.conversation];
        if (failure) throw failure;
        // Slack's search finds the thread replies after the conversation's point.
        const hits = (remote.messages[t.conversation] ?? [])
          .filter((m) => m.threadTs && m.threadTs !== m.ts && m.ts > t.after_ts)
          .sort((a, b) => (a.ts < b.ts ? -1 : 1))
          .map((m) => ({ conversation_id: t.conversation, reply_ts: m.ts, thread_ts: m.threadTs! }));
        held.sweepHitRows.set(t.conversation, hits);
        held.sweepStateRows.set(t.conversation, {
          conversation_id: t.conversation,
          status: 'ok',
          error_code: '',
          newest_hit_ts: hits.at(-1)?.reply_ts ?? '',
          pages: 1,
        });
      }
    },
  };
  return { source, held, calls };
}

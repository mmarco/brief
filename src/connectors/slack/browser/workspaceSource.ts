/**
 * The Slack browser workspace source (add-browser-session-sources D5, D14): the acquisition seam
 * (`SlackWorkspaceSource`) with Slack's web API methods in the workspace's signed-in page. Each read puts its answer
 * into a held workspace (`SlackHeldWorkspace`, in this worker's memory), and the driver's view reads it there. No
 * SQLite store and no helper exist on this path.
 *
 * Only the methods of `SLACK_WEB_METHODS` can be called: every other method is refused before a request starts
 * (spec slack-workspace "Brief uses only reviewed Slack operations in the workspace's session"). Acquisition names
 * only selected conversations and the users who posted in them; the custom emoji list is the one workspace-wide list.
 * The token and the cookies stay in the page (`app.ts`). Custom emoji images go from Node to the emoji host only,
 * over the host's own origin, with no token, no cookie and no redirect.
 *
 * Reads keep the provider's read state as untouched as Brief can: no mark-read method is on the list.
 */
import { messageText } from './messageText';
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseShape } from '../../../shared/node/browser-session/shape';
import { slackConversationLabel } from '../../../shared/web/slack';
import type { JsonValue } from '../../../source/contract';
import { canonical } from '../../../source/fingerprint';
import { SourceItemError } from '../../../source/itemErrors';
import { slackMessageKey } from '../../../source/payloads/slack';
import { ItemFaultTally } from '../../shared/itemGuard';
import { SlackHeldWorkspace, type SlackHeldCatalogEntry } from '../held-workspace';
import { SlackError } from '../errors';
import type { SlackEmojiRow, SlackFileRow, SlackMessageRow, SlackUserRow } from '../rows';
import type {
  SlackConversationError,
  SlackEmojiOutcome,
  SlackPace,
  SlackPrepareResult,
  SlackWalkOptions,
  SlackWalkTarget,
  SlackWorkspaceSource,
} from '../workspace-source';
import {
  createSlackAppSession,
  SLACK_API_PATH,
  SLACK_CLIENT_PAGE,
  SLACK_FILE_DOWNLOAD,
  SlackApiRefusedError,
  SlackServerError,
} from './app';
import {
  slackCountsShape,
  slackEmojiListShape,
  parseSlackMessages,
  slackFileInfoShape,
  slackSearchShape,
  slackThreadViewShape,
  slackSectionsShape,
  slackUserBootShape,
  slackUserInfoShape,
  type SlackConversationJson,
  type SlackFileJson,
  type SlackMessageJson,
} from './shapes';

/**
 * The reviewed read methods (spec slack-workspace): verify the session; the catalog, preferences and sections; the
 * unread counts; the suggestion and thread-reply searches; history and replies of named conversations and threads;
 * the followed-threads view; profiles of named users; the custom emoji list; one named file.
 */
export const SLACK_WEB_METHODS = Object.freeze([
  'auth.test',
  'client.userBoot',
  'users.channelSections.list',
  'client.counts',
  'search.messages',
  'conversations.history',
  'conversations.replies',
  'subscriptions.thread.getView',
  'users.info',
  'emoji.list',
  'files.info',
] as const);
export type SlackWebMethod = (typeof SLACK_WEB_METHODS)[number];

const READ_METHODS: ReadonlySet<string> = new Set(SLACK_WEB_METHODS);

/** Whether a request is a reviewed read: the client page, a reviewed method, or a file download. */
export function isSlackReadCall(method: string, pathWithQuery: string): boolean {
  const path = pathWithQuery.split('?')[0] ?? '';
  if (method === 'GET') return SLACK_CLIENT_PAGE.test(path) || SLACK_FILE_DOWNLOAD.test(path);
  const api = SLACK_API_PATH.exec(path);
  return method === 'POST' && !!api && READ_METHODS.has(api[1]!) && path === pathWithQuery;
}

/** Throws before the request for anything that is not a reviewed read. */
export function assertSlackReadCall(method: string, pathWithQuery: string): void {
  if (!isSlackReadCall(method, pathWithQuery)) throw new SlackError('slack-command-refused');
}

/** The largest custom emoji image Brief keeps. */
export const SLACK_EMOJI_MAX_BYTES = 256 * 1024;
/** One custom emoji image request at a time, at most 120 a minute. */
export const SLACK_EMOJI_INTERVAL_MS = 500;
/** A first suggestion search reaches back this far. */
const SUGGEST_SPAN_MS = 365 * 86_400_000;
/** A thread-reply search with no point of its own reaches back this far. */
const SWEEP_SPAN_MS = 30 * 86_400_000;
/** Pages of one conversation's thread-reply search in one sweep (100 hits a page). */
const SWEEP_PAGES = 10;
/** Messages in one history or replies page. */
const PAGE_LIMIT = 200;
/** Pages of the followed-threads view in one read. */
const THREAD_VIEW_PAGES = 5;
/** Slack's codes for a conversation that no longer exists for the user: the conversation is unavailable. */
const UNAVAILABLE = new Set(['channel_not_found', 'is_archived']);

/** The pace class of each reviewed method (D119). */
const METHOD_CLASS: Readonly<Record<SlackWebMethod, keyof SlackPace>> = {
  'auth.test': 'meta',
  'client.userBoot': 'meta',
  'users.channelSections.list': 'meta',
  'client.counts': 'meta',
  'search.messages': 'search',
  'conversations.history': 'history',
  'conversations.replies': 'history',
  'subscriptions.thread.getView': 'meta',
  'users.info': 'meta',
  'emoji.list': 'meta',
  'files.info': 'meta',
};

/**
 * What this worker holds of each workspace, by account: the reads of one run are there for the next run of the same
 * worker. A new generation (Reimport, Disconnect and connect again) starts empty.
 */
const heldWorkspaces = new Map<string, { generation: number; held: SlackHeldWorkspace }>();
export function heldSlackWorkspace(accountId: string, generation: number): SlackHeldWorkspace {
  const known = heldWorkspaces.get(accountId);
  if (known?.generation === generation) return known.held;
  const held = new SlackHeldWorkspace();
  heldWorkspaces.set(accountId, { generation, held });
  return held;
}

export interface SlackBrowserSourceOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's workspace (team) and signed-in user. */
  team: string;
  user: string;
  /** What this worker holds of the workspace from earlier runs; a new one by default. */
  held?: SlackHeldWorkspace;
  observeTimeoutMs?: number;
  /** The time limit of 1 call or file read in the page. Default `IN_PAGE_CALL_TIMEOUT_MS` (60 s). */
  callTimeoutMs?: number;
  /** Node's fetch for custom emoji images, which carry no session. Tests inject one. */
  fetchImpl?: typeof fetch;
  /** The wait between 2 custom emoji images. Default `SLACK_EMOJI_INTERVAL_MS`. */
  emojiIntervalMs?: number;
  now?: () => number;
  /** The pace's waits (abortable); tests pass a fast pace instead. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Messages in one history or replies page. Default 200. The real-account check uses small pages. */
  pageLimit?: number;
  /**
   * The most history pages that one walk of a conversation reads. Default: no limit. A walk that stops at this limit
   * reads the threads and senders of what it read, and its mark covers only what it read. Only the real-account check
   * sets it.
   */
  maxHistoryPages?: number;
}

const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  ms <= 0
    ? Promise.resolve()
    : new Promise((resolve, reject) => {
        const timer = setTimeout(done, ms);
        function done(): void {
          signal?.removeEventListener('abort', abort);
          resolve();
        }
        function abort(): void {
          clearTimeout(timer);
          reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
        }
        signal?.addEventListener('abort', abort, { once: true });
      });

/** A user's profile in the store reader's form. */
export function slackUserRow(u: {
  id: string;
  name: string;
  real_name?: string | undefined;
  deleted?: boolean | undefined;
  is_bot?: boolean | undefined;
  is_app_user?: boolean | undefined;
  team_id?: string | undefined;
  profile: {
    display_name?: string | undefined;
    real_name?: string | undefined;
    title?: string | undefined;
    email?: string | undefined;
    phone?: string | undefined;
  };
}): SlackUserRow {
  const text = (value: string | undefined): string | null => (value && value.trim() ? value : null);
  return {
    id: u.id,
    name: u.name,
    real_name: text(u.profile.real_name) ?? text(u.real_name),
    display_name: text(u.profile.display_name),
    title: text(u.profile.title),
    is_bot: u.is_bot ? 1 : 0,
    is_deleted: u.deleted ? 1 : 0,
    is_app: u.is_app_user ? 1 : 0,
    email: text(u.profile.email),
    phone: text(u.profile.phone),
    team_id: text(u.team_id),
  };
}

/** A file of a message in the store reader's form. */
export function slackFileRow(conversationId: string, ts: string, f: SlackFileJson): SlackFileRow {
  const mode = f.mode ?? null;
  return {
    channel_id: conversationId,
    ts,
    file_id: f.id,
    name: f.name,
    title: f.title,
    mimetype: f.mimetype ?? null,
    mode,
    size: f.size,
    downloadable:
      (f.url_private_download || f.url_private) && !['external', 'tombstone', 'hidden_by_limit'].includes(mode ?? '')
        ? 1
        : 0,
    external_url: f.external_url || (mode === 'external' ? (f.url_private ?? null) : null) || null,
  };
}

/** A message in the store reader's form. */
export function slackMessageRow(
  team: string,
  conversationId: string,
  m: SlackMessageJson,
  selfId: string,
): SlackMessageRow {
  const content = messageText(m);
  const parent = m.thread_ts !== undefined && m.thread_ts === m.ts;
  return {
    channel_id: conversationId,
    ts: m.ts,
    workspace_id: team,
    user_id: m.user || null,
    bot_id: m.bot_id || null,
    subtype: m.subtype || null,
    thread_ts: m.thread_ts ?? null,
    ...content,
    reply_count: m.reply_count ?? 0,
    latest_reply: m.latest_reply ?? null,
    edited_ts: m.edited?.ts ?? null,
    reactions: m.reactions?.length
      ? JSON.stringify(m.reactions.map((r) => ({ name: r.name, users: r.users, count: r.count })))
      : null,
    thread_last_read: parent ? (m.last_read ?? null) : null,
    thread_subscribed: parent && m.subscribed !== undefined ? (m.subscribed ? 1 : 0) : null,
    mentions_self: content.text.includes(`<@${selfId}>`) ? 1 : 0,
  };
}

function catalogKind(c: SlackConversationJson): SlackHeldCatalogEntry['kind'] {
  if (c.is_im) return 'im';
  if (c.is_mpim) return 'mpim';
  return c.is_private || c.is_group ? 'private' : 'channel';
}

const commaList = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => /^[A-Z0-9]{2,40}$/.test(x));

/**
 * The next cursor of a listing. A cursor that the same listing gave before would read the same pages again without
 * end. By default the answer's form changed, so the read needs an update. In the walk of 1 conversation, `repeated`
 * makes it a failure of that conversation (make-source-imports-resilient 9.2).
 */
function unseenCursor(seen: Set<string>, next: string, where: string, repeated?: () => Error): string {
  if (seen.has(next)) throw repeated ? repeated() : new BrowserNeedsUpdateError(where);
  seen.add(next);
  return next;
}

/**
 * The item code of a failure of 1 conversation's walk (make-source-imports-resilient 9.2), or null: a repeated cursor
 * (`slack-conversation-unreadable`), or a server failure after the session's retries (`slack-conversation-unavailable`).
 */
function conversationFailure(error: unknown): string | null {
  if (error instanceof SourceItemError && error.itemKind === 'conversation') return error.code;
  if (error instanceof SlackServerError) return 'slack-conversation-unavailable';
  return null;
}

/**
 * Whether a history or replies answer has a next page: a `next_cursor` that is not empty, unless the answer says
 * `has_more: false`. An answer without `has_more` follows its cursor, so a walk never ends above unread pages.
 */
function hasNextPage(page: { has_more?: boolean | undefined }, next: string): boolean {
  return next !== '' && page.has_more !== false;
}

/** A Slack date for a search modifier (`after:`), from epoch ms. */
const searchDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function createSlackBrowserWorkspaceSource(
  page: Page,
  o: SlackBrowserSourceOptions,
): SlackWorkspaceSource & { held: SlackHeldWorkspace } {
  const held = o.held ?? new SlackHeldWorkspace();
  const now = o.now ?? Date.now;
  const pageLimit = String(o.pageLimit ?? PAGE_LIMIT);
  const app = createSlackAppSession(page, {
    origins: o.origins,
    pacer: o.pacer,
    signal: o.signal,
    team: o.team,
    user: o.user,
    assertCall: assertSlackReadCall,
    // Two rate-limited answers in a row pause the workspace (D119).
    maxAttempts: 2,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    ...(o.callTimeoutMs ? { callTimeoutMs: o.callTimeoutMs } : {}),
  });
  /** The pace of the run that calls, by class: each request of a class waits its interval after the last one. */
  let pace: SlackPace | null = null;
  const starts = new Map<keyof SlackPace, number>();
  async function paced(cls: keyof SlackPace): Promise<void> {
    if (!pace) return;
    const last = starts.get(cls);
    const wait = last === undefined ? 0 : last + Math.ceil(60_000 / pace[cls]) - now();
    if (wait > 0) await (o.sleep ?? sleep)(wait, o.signal);
    starts.set(cls, now());
  }
  const read = async <T>(
    method: SlackWebMethod,
    form: Record<string, string>,
    parse: (v: unknown) => T,
  ): Promise<T> => {
    await paced(METHOD_CLASS[method]);
    return parse(await app.api(method, form));
  };

  /** Reads the profiles of these named users that the workspace does not hold yet. */
  async function readUsers(ids: Iterable<string>): Promise<void> {
    for (const id of new Set(ids)) {
      if (held.hasUser(id) || !/^[UW][A-Z0-9]{1,39}$/.test(id)) continue;
      o.signal.throwIfAborted();
      try {
        const answer = await read('users.info', { user: id }, (v) => parseShape(slackUserInfoShape, v, 'slack.user'));
        held.putUser(slackUserRow(answer.user));
      } catch (error) {
        // A user Slack does not show (removed, or of another organization) has no profile: the import goes on.
        if (!(error instanceof SlackError && error.code === 'slack-forbidden')) throw error;
      }
    }
  }

  /** Keeps a message, its files and the download addresses of its files. */
  function keepMessage(conversationId: string, m: SlackMessageJson): SlackMessageRow {
    const row = slackMessageRow(o.team, conversationId, m, o.user);
    const files = (m.files ?? []).map((f) => {
      const url = f.url_private_download ?? f.url_private;
      if (url) held.fileUrls.set(f.id, url);
      return slackFileRow(conversationId, m.ts, f);
    });
    held.putMessage(row, files);
    return row;
  }

  /** The tally of a read without the run's own (make-source-imports-resilient D2). */
  const ownTally = new ItemFaultTally();

  /**
   * Counts the messages of 1 history or replies page in the run's tally and keeps the ones that have their form
   * (make-source-imports-resilient 9.2). Each message of another form is set aside as 1 `message`: a reply in its
   * thread, a top-level message in its conversation. Many of them in a run stop the account as a changed page, before
   * anything of this page is kept. `until` leaves out the messages at or above an exclusive upper bound.
   */
  function keepPage(
    conversationId: string,
    page: ReturnType<typeof parseSlackMessages>,
    at: { cursor: string; tally: ItemFaultTally; threadTs?: string; until?: string },
  ): SlackMessageJson[] {
    const inRange = (ts: string | null): boolean => !at.until || ts === null || ts < at.until;
    const kept = page.items.filter((m) => inRange(m.ts));
    const bad = page.bad.filter((b) => inRange(b.key));
    at.tally.read('message', kept.length + bad.length);
    // A message with no timestamp: its conversation and a digest of its raw form, the same at each read of it (a key
    // from the page's cursor and the message's place changes as new messages arrive; review S5).
    const noId = (index: number): string =>
      `page:slack:${conversationId}:${createHash('sha256')
        .update(canonical((page.frame.messages[index] ?? null) as JsonValue))
        .digest('hex')
        .slice(0, 16)}`;
    for (const b of bad)
      at.tally.failed(
        'message',
        'slack-message-unreadable',
        b.key === null ? noId(b.index) : slackMessageKey(conversationId, b.key),
      );
    at.tally.check();
    for (const b of bad) {
      const reply = at.threadTs !== undefined && b.key !== at.threadTs;
      held.noteBadMessage(conversationId, {
        kind: 'message',
        key: b.key === null ? noId(b.index) : slackMessageKey(conversationId, b.key),
        containerKey: reply ? `${conversationId}/${at.threadTs}` : conversationId,
        code: 'slack-message-unreadable',
      });
    }
    for (const m of kept) keepMessage(conversationId, m);
    return kept;
  }

  const source: SlackWorkspaceSource & { held: SlackHeldWorkspace } = {
    held,
    view: () => held.view(),

    async readCatalog(runPace, ro = {}) {
      pace = runPace;
      const boot = await read('client.userBoot', {}, (v) => parseShape(slackUserBootShape, v, 'slack.boot'));
      const sections = await read('users.channelSections.list', {}, (v) =>
        parseShape(slackSectionsShape, v, 'slack.sections'),
      );
      const sectionOf = new Map<string, { id: string; name: string }>();
      for (const s of sections.channel_sections)
        for (const id of s.channel_ids_page?.channel_ids ?? [])
          if (!sectionOf.has(id)) sectionOf.set(id, { id: s.channel_section_id, name: s.name ?? '' });
      const starred = new Set(boot.starred);
      const muted = new Set(commaList(boot.prefs.muted_channels));
      held.self = {
        team_id: boot.team.id,
        team_name: boot.team.name,
        team_domain: boot.team.domain ?? '',
        team_url: boot.team.url ?? '',
        enterprise_id: boot.team.enterprise_id ?? '',
        user_id: boot.self.id,
        user_name: boot.self.name,
      };
      held.vips = commaList(boot.prefs.vip_users);
      held.catalogEntries.clear();
      let channels = 0,
        directMessages = 0;
      for (const c of [...boot.channels, ...boot.ims]) {
        const kind = catalogKind(c);
        if (kind === 'im' || kind === 'mpim') directMessages++;
        else channels++;
        const section = sectionOf.get(c.id);
        const user = kind === 'im' ? (c.user ?? '') : '';
        held.catalogEntries.set(c.id, {
          conversation_id: c.id,
          kind,
          name: kind === 'im' ? slackConversationLabel({ kind, name: '', dmUserId: user || null }) : (c.name ?? ''),
          user_id: user,
          member_ids: kind === 'im' ? (user ? [user] : null) : kind === 'mpim' ? (c.members ?? null) : null,
          is_member: kind === 'channel' ? (c.is_member ? 1 : 0) : 1,
          is_archived: c.is_archived ? 1 : 0,
          starred: starred.has(c.id) ? 1 : 0,
          muted: muted.has(c.id) ? 1 : 0,
          priority: null,
          member_count: c.num_members ?? null,
          section_id: section?.id ?? null,
          section_name: section?.name ?? null,
        });
        held.conversations.set(c.id, {
          id: c.id,
          name: c.name ?? '',
          kind,
          is_private: kind === 'channel' ? 0 : 1,
          is_archived: c.is_archived ? 1 : 0,
          members: c.members ? JSON.stringify(c.members) : null,
          dm_user: kind === 'im' ? (c.user ?? null) : null,
        });
      }
      ro.onCatalogProgress?.({ phase: 'catalog', channels, directMessages });
      // The user's own profile makes their handle and address their own.
      await readUsers([boot.self.id]);
    },

    async readCounts(runPace, ro = {}) {
      pace = runPace;
      const counts = await read('client.counts', {}, (v) => parseShape(slackCountsShape, v, 'slack.counts'));
      held.counts.clear();
      let unread = 0;
      const put = (kind: 'channel' | 'im' | 'mpim', list: typeof counts.channels): void => {
        for (const c of list) {
          if (c.has_unreads) unread++;
          held.counts.set(c.id, {
            kind,
            last_read: c.last_read,
            latest: c.latest ?? '',
            mention_count: c.mention_count,
            has_unreads: c.has_unreads ? 1 : 0,
          });
        }
      };
      put('channel', counts.channels);
      put('mpim', counts.mpims);
      put('im', counts.ims);
      const threads = counts.threads;
      held.threadCountsRow = threads
        ? {
            has_unreads: threads.has_unreads ? 1 : 0,
            mention_count: threads.mention_count,
            channels: Object.entries(threads.unread_count_by_channel ?? {})
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([id, n]) => ({ conversation_id: id, unread_count: n, mention_count: 0 })),
          }
        : null;
      ro.onCatalogProgress?.({ phase: 'counts', unread });
    },

    async readSuggestions(runPace, ro = {}) {
      pace = runPace;
      const after = searchDate(now() - SUGGEST_SPAN_MS);
      const suggestions = new Map<string, { from_me: number; mentions: number; last_ts: string }>();
      for (const [query, field] of [
        [`from:me after:${after}`, 'from_me'],
        [`<@${o.user}> after:${after}`, 'mentions'],
      ] as const) {
        const found = await read('search.messages', { query, count: '100', sort: 'timestamp' }, (v) =>
          parseShape(slackSearchShape, v, 'slack.search'),
        );
        for (const m of found.messages.matches) {
          const s = suggestions.get(m.channel.id) ?? { from_me: 0, mentions: 0, last_ts: '' };
          s[field]++;
          if (m.ts > s.last_ts) s.last_ts = m.ts;
          suggestions.set(m.channel.id, s);
        }
      }
      held.suggestions.clear();
      for (const [id, s] of suggestions) held.suggestions.set(id, s);
      ro.onCatalogProgress?.({ phase: 'suggest', suggested: suggestions.size });
    },

    async readEmojiList(runPace) {
      pace = runPace;
      const listed = await read('emoji.list', {}, (v) => parseShape(slackEmojiListShape, v, 'slack.emoji'));
      const host = o.origins.app.emoji;
      held.emojiList = Object.entries(listed.emoji).flatMap(([name, value]): SlackEmojiRow[] => {
        if (!/^[\p{L}\p{M}\p{N}_+\-'.]{1,100}$/u.test(name)) return [];
        if (value.startsWith('alias:')) return [{ name, url: null, alias_for: value.slice(6) }];
        // Only the emoji host's own addresses are kept: an image never goes anywhere else.
        try {
          return host && new URL(value).origin === host ? [{ name, url: value, alias_for: null }] : [];
        } catch {
          return [];
        }
      });
    },

    async fetchEmojiImages(names, outDir, yieldFile, ro = {}) {
      const fetchImpl = o.fetchImpl ?? fetch;
      const host = o.origins.app.emoji;
      const byName = new Map(held.emojiList.map((e) => [e.name, e]));
      let first = true;
      for (const name of names) {
        if (existsSync(yieldFile)) return { yielded: true };
        ro.signal?.throwIfAborted();
        let entry = byName.get(name);
        for (let hops = 0; entry?.alias_for && hops < 4; hops++) entry = byName.get(entry.alias_for);
        const url = entry?.url ?? null;
        if (!url || !host || new URL(url).origin !== host) {
          ro.onImage?.({ name, outcome: 'not-listed' });
          continue;
        }
        if (!first) await sleep(o.emojiIntervalMs ?? SLACK_EMOJI_INTERVAL_MS, ro.signal);
        first = false;
        let outcome: SlackEmojiOutcome;
        let file: string | undefined;
        try {
          // No session: no cookie, no token, no Brief identifier, and no redirect to another host.
          const response = await fetchImpl(url, {
            redirect: 'manual',
            credentials: 'omit',
            ...(ro.signal ? { signal: ro.signal } : {}),
          });
          if (response.status >= 300 && response.status < 400) outcome = 'redirect-refused';
          else if (!response.ok) outcome = 'http-error';
          else {
            const bytes = Buffer.from(await response.arrayBuffer());
            if (bytes.length > SLACK_EMOJI_MAX_BYTES) outcome = 'too-large';
            else {
              file = createHash('sha256').update(url).digest('hex');
              writeFileSync(join(outDir, file), bytes, { mode: 0o600 });
              outcome = 'ok';
            }
          }
        } catch (error) {
          if (ro.signal?.aborted) throw error;
          outcome = 'unreachable';
        }
        ro.onImage?.({ name, outcome, ...(file ? { file } : {}) });
      }
      return { yielded: false };
    },

    async downloadFile(fileId, outputPath, runPace) {
      pace = runPace;
      let url = held.fileUrls.get(fileId);
      if (!url) {
        const info = await read('files.info', { file: fileId }, (v) => parseShape(slackFileInfoShape, v, 'slack.file'));
        url = info.file.url_private_download ?? info.file.url_private;
        if (!url) throw new SlackError('slack-file-gone');
        held.fileUrls.set(fileId, url);
      }
      await paced('files');
      const bytes = await app.fetchFile(url);
      writeFileSync(outputPath, bytes, { mode: 0o600 });
      return { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    },

    async walk(targets, runPace, wo = {}) {
      pace = runPace;
      // Every conversation of the walk counts as 1 read before any of them fails (review M1).
      (wo.tally ?? ownTally).read('conversation', targets.length);
      for (const [index, t] of targets.entries()) {
        if (wo.yieldFile && existsSync(wo.yieldFile)) return { yielded: true };
        const outcome = await walkConversation(t, wo, { mark: true, index, total: targets.length });
        if (outcome === 'yielded') return { yielded: true };
      }
      return {};
    },

    async readFollowedThreads(untilTs, runPace) {
      pace = runPace;
      let pages = 0,
        threads = 0,
        newest = '',
        reached = true;
      let cursor = '';
      for (;;) {
        const view = await read('subscriptions.thread.getView', { limit: '50', ...(cursor ? { cursor } : {}) }, (v) =>
          parseShape(slackThreadViewShape, v, 'slack.threads'),
        );
        pages++;
        let below = false;
        for (const { root_msg: root } of view.threads) {
          const latest = root.latest_reply ?? '';
          if (untilTs && latest && latest < untilTs) below = true;
          threads++;
          if (latest > newest) newest = latest;
          held.followed.set(`${root.channel}\u0000${root.ts}`, {
            conversation_id: root.channel,
            thread_ts: root.ts,
            latest_reply: latest,
            last_read: root.last_read ?? '',
            reply_count: root.reply_count ?? 0,
            subscribed: root.subscribed === false ? 0 : 1,
          });
        }
        const next = typeof view.next_cursor === 'string' ? view.next_cursor : '';
        if (!view.has_more || !next || below) break;
        if (pages >= THREAD_VIEW_PAGES) {
          reached = false;
          break;
        }
        cursor = next;
      }
      return { pages, threads, newestLatestReply: newest, reached };
    },

    async readThreadReplies(targets, runPace, ro = {}) {
      pace = runPace;
      for (const t of targets) {
        try {
          await readReplies(t.conversation, t.thread_ts, t.since, ro.tally ?? ownTally);
        } catch (error) {
          if (!(error instanceof SlackApiRefusedError)) throw error;
          ro.onThreadError?.({ conversationId: t.conversation, threadTs: t.thread_ts, code: error.slackCode });
        }
      }
      await readUsers(sendersOf(targets.map((t) => t.conversation)));
    },

    async searchThreadReplies(targets, runPace) {
      pace = runPace;
      for (const t of targets) {
        const afterMs = t.after_ts ? Number(t.after_ts.split('.')[0]) * 1000 : now() - SWEEP_SPAN_MS;
        // A day before the point: Slack's `after:` takes a date, and the hits are filtered by timestamp below.
        const query = `in:<#${t.conversation}> is:thread after:${searchDate(afterMs - 86_400_000)}`;
        try {
          const hits: Array<{ conversation_id: string; reply_ts: string; thread_ts: string }> = [];
          // Every page of the search: an `ok` sweep moves its point past every hit, so a hit it did not read is lost.
          let page = 1,
            pages = 1;
          for (; ; page++) {
            const found = await read(
              'search.messages',
              { query, count: '100', sort: 'timestamp', ...(page > 1 ? { page: String(page) } : {}) },
              (v) => parseShape(slackSearchShape, v, 'slack.search'),
            );
            for (const m of found.messages.matches) {
              const permalink = typeof m.permalink === 'string' ? m.permalink : '';
              const thread = m.thread_ts ?? /[?&]thread_ts=(\d{1,12}\.\d{1,6})/.exec(permalink)?.[1];
              if (thread && thread !== m.ts && m.ts > t.after_ts)
                hits.push({ conversation_id: t.conversation, reply_ts: m.ts, thread_ts: thread });
            }
            pages = found.messages.paging?.pages ?? 1;
            if (page >= pages || page >= SWEEP_PAGES) break;
          }
          held.sweepHitRows.set(t.conversation, hits);
          // More pages than one sweep reads: the hits it read are fetched, and its point stays for the next sweep.
          const complete = page >= pages;
          held.sweepStateRows.set(t.conversation, {
            conversation_id: t.conversation,
            status: complete ? 'ok' : 'error',
            error_code: complete ? '' : 'too_many_hits',
            newest_hit_ts:
              hits
                .map((h) => h.reply_ts)
                .sort()
                .at(-1) ?? '',
            pages: page,
          });
        } catch (error) {
          if (!(error instanceof SlackApiRefusedError)) throw error;
          held.sweepHitRows.set(t.conversation, []);
          held.sweepStateRows.set(t.conversation, {
            conversation_id: t.conversation,
            status: 'error',
            error_code: error.slackCode,
            newest_hit_ts: '',
            pages: 0,
          });
        }
      }
    },

    async prepareImport(targets, runPace, po = {}) {
      pace = runPace;
      const result: SlackPrepareResult = { refused: [], unavailable: [], waiting: [], read: [] };
      // Only what this worker does not hold yet: after a worker restart, an import-only conversation is read again.
      const reads = targets.filter((t) => !held.walkedDownTo(t.conversationId, t.since) && !t.waiting);
      // Every conversation that this read reads counts as 1 read before any of them fails (review M1).
      (po.tally ?? ownTally).read('conversation', reads.length);
      for (const t of targets) {
        if (held.walkedDownTo(t.conversationId, t.since)) continue;
        // A refused conversation is read again only after its backoff (owner decision 2026-12-07).
        if (t.waiting) {
          result.waiting.push(t.conversationId);
          continue;
        }
        const seen: { refused: SlackConversationError | null; gone: boolean } = { refused: null, gone: false };
        await walkConversation(
          { id: t.conversationId, since: t.since, ...(t.until ? { until: t.until } : {}) },
          {
            ...(po.tally ? { tally: po.tally } : {}),
            onConversationError: (e) => void (seen.refused = e),
            onProgress: (p) => void (seen.gone ||= p.unavailable === true),
          },
          { mark: false, index: 0, total: 1 },
        );
        // A refusal is never a finished read: the driver keeps the owed range and imports nothing of it.
        if (seen.gone) result.unavailable.push(t.conversationId);
        else if (seen.refused) result.refused.push(seen.refused);
        else result.read.push(t.conversationId);
      }
      return result;
    },

    async readMessages(targets, runPace, ro = {}) {
      pace = runPace;
      const tally = ro.tally ?? ownTally;
      // Every message of the read counts as 1 read before any of them fails (review M1).
      tally.read('message', targets.length);
      for (const t of targets) {
        o.signal.throwIfAborted();
        const again = (code: string): void =>
          held.noteBadMessage(t.conversationId, {
            kind: 'message',
            key: t.key,
            containerKey: t.threadTs ? `${t.conversationId}/${t.threadTs}` : t.conversationId,
            code,
          });
        let page: ReturnType<typeof parseSlackMessages>;
        try {
          // The message at its own timestamp: in its thread's replies, or in its conversation's history.
          page = t.threadTs
            ? await read(
                'conversations.replies',
                {
                  channel: t.conversationId,
                  ts: t.threadTs,
                  oldest: t.ts,
                  latest: t.ts,
                  inclusive: 'true',
                  limit: pageLimit,
                },
                (v) => parseSlackMessages(v, 'slack.replies'),
              )
            : await read(
                'conversations.history',
                { channel: t.conversationId, oldest: t.ts, latest: t.ts, inclusive: 'true', limit: '1' },
                (v) => parseSlackMessages(v, 'slack.history'),
              );
        } catch (error) {
          // Slack still refuses the conversation, or gives no answer: the message waits longer, with its own reason.
          if (error instanceof SlackServerError) {
            tally.failed('message', 'slack-conversation-unavailable', t.key);
            tally.check();
          } else if (!(error instanceof SlackApiRefusedError)) throw error;
          again(t.code);
          continue;
        }
        tally.passed();
        const message = page.items.find((m) => m.ts === t.ts);
        if (message) keepMessage(t.conversationId, message);
        else if (page.bad.some((b) => b.key === t.ts)) {
          tally.failed('message', 'slack-message-unreadable', t.key);
          tally.check();
          again('slack-message-unreadable');
        } else if (t.repair) again('slack-message-unreadable');
        else held.noteGoneMessage(t.conversationId, t.key);
      }
    },
  };

  /** The senders of the held messages of these conversations, and the other person of each DM. */
  function sendersOf(conversationIds: readonly string[]): string[] {
    const view = held.view();
    const ids = new Set<string>();
    for (const id of conversationIds) {
      for (const m of view.messagesAfter(id, '', null, o.user, Number.MAX_SAFE_INTEGER))
        if (m.user_id) ids.add(m.user_id);
      const dm = view.conversation(id)?.dm_user;
      if (dm) ids.add(dm);
    }
    return [...ids];
  }

  /**
   * Reads a thread's replies from `since` ('' = the whole thread), page by page. A reply of another form is set aside.
   * `repeated` makes a repeated cursor a failure of the conversation, in a walk.
   */
  async function readReplies(
    conversationId: string,
    threadTs: string,
    since: string,
    tally: ItemFaultTally,
    repeated?: () => Error,
  ): Promise<void> {
    let cursor = '';
    const seen = new Set<string>();
    for (;;) {
      const page = await read(
        'conversations.replies',
        {
          channel: conversationId,
          ts: threadTs,
          limit: pageLimit,
          ...(since ? { oldest: since, inclusive: 'true' } : {}),
          ...(cursor ? { cursor } : {}),
        },
        (v) => parseSlackMessages(v, 'slack.replies'),
      );
      tally.passed();
      keepPage(conversationId, page, { cursor, tally, threadTs });
      const next = page.frame.response_metadata?.next_cursor ?? '';
      if (!hasNextPage(page.frame, next)) return;
      cursor = unseenCursor(seen, next, 'slack.replies', repeated);
    }
  }

  /**
   * Walks one conversation from `until` (or Slack's newest message) down to `since`, newest first, with the replies of
   * the threads it meets, then the profiles of its senders. `mark`: the walk's own mark moves with what it reads.
   *
   * A message of another form is set aside and the walk goes on (make-source-imports-resilient 9.2). A repeated cursor
   * or a server failure after the session's retries is a failure of this conversation: it goes to
   * `onConversationError` with its item code, is counted in the run's tally, and the walk goes on with the next one.
   * The caller counts the conversation as a read before the walk.
   */
  async function walkConversation(
    t: SlackWalkTarget,
    wo: SlackWalkOptions,
    at: { mark: boolean; index: number; total: number },
  ): Promise<'done' | 'yielded'> {
    const tally = wo.tally ?? ownTally;
    if (at.mark) held.beginWalk(t.id);
    const repeated = (): Error => new SourceItemError('slack-conversation-unreadable', 'conversation', t.id);
    let cursor = '';
    const seen = new Set<string>();
    let pages = 0;
    try {
      for (;;) {
        if (wo.yieldFile && existsSync(wo.yieldFile)) return 'yielded';
        const page = await read(
          'conversations.history',
          {
            channel: t.id,
            oldest: t.since,
            ...(t.until ? { latest: t.until } : {}),
            inclusive: 'true',
            limit: pageLimit,
            ...(cursor ? { cursor } : {}),
          },
          (v) => parseSlackMessages(v, 'slack.history'),
        );
        tally.passed();
        // `until` is exclusive: the message at it belongs to the walk that read it.
        const messages = keepPage(t.id, page, { cursor, tally, ...(t.until ? { until: t.until } : {}) });
        const threads: string[] = [];
        const topLevel: string[] = [];
        for (const m of messages) {
          if (m.thread_ts !== undefined && m.thread_ts !== m.ts) continue;
          topLevel.push(m.ts);
          if ((m.reply_count ?? 0) > 0) threads.push(m.ts);
        }
        wo.onProgress?.({
          phase: 'page',
          done: at.index,
          total: at.total,
          conversationId: t.id,
          messages: page.frame.messages.length,
        });
        for (const threadTs of threads) {
          try {
            await readReplies(t.id, threadTs, '', tally, repeated);
          } catch (error) {
            if (!(error instanceof SlackApiRefusedError)) throw error;
            wo.onThreadError?.({ conversationId: t.id, threadTs, code: error.slackCode });
          }
        }
        // The mark passes a page only once its threads are read: a walk cut short in them reads the page again.
        if (at.mark) for (const ts of topLevel) held.noteWalked(t.id, ts);
        pages += 1;
        const next = page.frame.response_metadata?.next_cursor ?? '';
        if (!hasNextPage(page.frame, next)) break;
        if (o.maxHistoryPages !== undefined && pages >= o.maxHistoryPages) break;
        cursor = unseenCursor(seen, next, 'slack.history', repeated);
      }
      await readUsers(sendersOf([t.id]));
    } catch (error) {
      const failure = conversationFailure(error);
      if (failure !== null) {
        tally.failed('conversation', failure, t.id);
        wo.onConversationError?.({ conversationId: t.id, code: failure });
        // An outage or a changed page ends the walk here.
        tally.check();
        return 'done';
      }
      if (!(error instanceof SlackApiRefusedError)) throw error;
      if (UNAVAILABLE.has(error.slackCode))
        wo.onProgress?.({
          phase: 'conversation',
          done: at.index + 1,
          total: at.total,
          conversationId: t.id,
          unavailable: true,
        });
      else wo.onConversationError?.({ conversationId: t.id, code: error.slackCode });
      return 'done';
    }
    wo.onProgress?.({ phase: 'conversation', done: at.index + 1, total: at.total, conversationId: t.id });
    return 'done';
  }
  return source;
}

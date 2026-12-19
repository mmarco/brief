/**
 * Shared worker/in-process Slack source driver (add-slack-source). The
 * backfill worker runs it for every step; main's in-process arm
 * (BRIEF_BACKFILL_IN_PROCESS=1) runs the same code.
 *
 *   catalog:  boot + counts + suggest ─▶ catalog, VIPs, picker signals (sign-in, the picker's retry)
 *   suggest:  suggest ─▶ picker signals (only while the picker is open, D119)
 *   check:    counts (+ boot when 6 h old) ─▶ catalog ─▶ plan the changed selected
 *             conversations (unread first, bounded; one Slack refused waits out its backoff)
 *             ─▶ the walk (a conversation Slack refuses is reported and passed, never
 *             a failed check: it is set aside, 1 h doubling to 24 h) ─▶ the walk's
 *             own marks, read from the source (saved before the import) ─▶ import page by
 *             page (committed; a conversation whose walk is done but whose import a yield
 *             cut short is imported again, not walked) ─▶ files of old messages on demand
 *             ─▶ late replies in old threads (D122, src/db/slack/slackThreads.ts): the
 *             followed-threads view on thread unreads, else every 5 min (a failed view is logged, the check
 *             goes on, and unreads wait 5 min) + a thread-reply sweep of a few conversations ─▶ unread
 *             followed threads, then swept ones by whole conversation (planSlackThreadReads) ─▶ thread
 *             replies (a refused thread is set aside the same way, and read again from its own row
 *             after its backoff) ─▶ import (walk marks untouched)
 *   files:    download pending files one at a time into source-files/slack
 *   free-files: the user's Free up space (D120)
 *
 * The pace is Brief's, passed on every run (D119): faster during a
 * workspace's first import, slower after. Slack rate-limiting two requests in a
 * row pauses the workspace for 15 minutes, checks and downloads alike; a
 * refused session marks it lost. Checks and downloads run in separate slots,
 * but one run at a time talks to Slack for a workspace
 * (`withSlackHelperTurn`): the other waits its turn. Every read goes through
 * the workspace source (add-browser-session-sources D14): the workspace's
 * page in the Brief-owned browser.
 */
import { inboxReadBounds } from '../shared/web/inboxDateRange';
import { publishSlackChatMentions, reconcileSlackChatMentions } from '../db/slack/slackChatMentions';
import { getSourceRecord, sourceRecordSignatures } from '../db/source/sourceRecords';
import { fingerprint } from '../source/fingerprint';
import { slackBroadcastMask } from '../connectors/slack/chat-mentions';
import { mapSlackMessage } from '../connectors/slack/source-mapper';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import {
  runSlackHelperTurn,
  registerSlackBackgroundYield,
  registerSlackReadYield,
  slackWorkWaitingKind,
} from './slackWorkQueue';
import {
  markSlackEmojiFailed,
  markSlackEmojiHeld,
  pendingSlackEmoji,
  reconcileSlackEmoji,
  slackEmojiOutstanding,
  usedSlackEmojiNames,
  SLACK_EMOJI_MAX_ATTEMPTS,
  SLACK_EMOJI_RETRY_MS,
} from '../db/slack/slackEmoji';
import { publishSlackEmoji } from './storage/slackEmojiStore';
import { join } from 'node:path';
import { bodyRevisionFence } from '../db/source/bodyRevisionFence';
import type { Db } from '../db';
import { noteRunActivity } from '../shared/node/runActivity';
import type { CatalogProgress } from '../shared/web/importProgress';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { slackRepository, slackBodyState, slackBodyCandidates, slackRepairBase } from '../db/slack/slack';
import {
  finishSlackCheck,
  markSlackRead,
  markSlackReadFailed,
  markSlackSessionLost,
  pauseSlack,
  slackAccount,
  slackLowerBound,
  type SlackSourceAccount,
} from '../db/slack/slackAccounts';
import {
  clearSlackConversationRefusal,
  clearSlackProfilesDue,
  markSlackConversationRefused,
  markSlackImported,
  markSlackProfilesDue,
  markSlackUnavailable,
  markSlackWalkProgress,
  setSlackThreadState,
  setSlackVips,
  slackConversation,
  slackChosenConversations,
  slackConversationsImporting,
  slackConversationsToWalk,
  slackFirstImportDone,
  slackImportedConversationIds,
  slackProfilesDueConversationIds,
  slackCatalogProfileUserIds,
  slackDmNamingEvidence,
  slackRefusalWaiting,
  upsertSlackCatalog,
  SLACK_REFUSED_SET_ASIDE,
  type SlackCatalogInput,
  type SlackWalkProgress,
} from '../db/slack/slackConversations';
import { deferOlderSlackFiles, requeueTransientSlackFiles } from '../db/slack/slackFiles';
import {
  SlackSourceConnector,
  SLACK_SOURCE_STREAM,
  type SlackImportTarget,
} from '../connectors/slack/source-connector';
import type { SlackFollowedThreadRow } from '../connectors/slack/rows';
import type {
  SlackEmojiFetchLine,
  SlackMessageTarget,
  SlackPace,
  SlackSweepTarget,
  SlackSyncProgress,
  SlackThreadError,
  SlackThreadsResult,
  SlackThreadTarget,
  SlackWalkTarget,
  SlackWorkspaceSource,
  SlackWorkspaceView,
} from '../connectors/slack/workspace-source';
import { SlackError, SlackReadYieldedError, type SlackErrorCode } from '../connectors/slack/errors';
import {
  applyFollowedThreads,
  applySlackSweep,
  followedThreadsToFetch,
  holdSlackSweep,
  markSlackThreadCheck,
  markSlackThreadsFetched,
  markSlackThreadsRefused,
  planSlackThreadReads,
  slackConversationsToSweep,
  slackFollowedThreadsUnread,
  slackRefusedThreadsToRetry,
  slackThreadCheckDue,
  slackThreadRefusals,
  hasRecentFollowedThreads,
  slackThreadsUntil,
  slackThreadViewFailedRecently,
  sweptThreadsToFetch,
  unreadFollowedThreads,
  SLACK_SWEEPS_PER_CHECK,
  SLACK_THREADS_PER_CHECK,
  type SlackSweepOutcome,
  type SlackThreadFetch,
} from '../db/slack/slackThreads';
import { requireSource, type SourceEnvelope } from '../source/contract';
import { SourceOutageError } from '../source/itemErrors';
import { isFailureCode } from '../shared/web/sourceFailureCodes';
import { ItemFaultTally } from '../connectors/shared/itemGuard';
import { dueSetAside, SET_ASIDE_RETRY_LIMIT, setAsideKeys } from '../db/source/sourceSetAside';
import { slackMessageKey } from '../source/payloads/slack';
import { describeSyncError, safeSyncError } from './sourceSyncErrors';
import { BrowserSignInNeededError } from '../shared/node/browser-session/errors';
import type { RunBackfillResult, SlackSourceSpec } from './workers/backfill-protocol.js';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import { downloadSlackFiles, freeSlackSpace, type SlackFileClient } from './storage/slackFileStore';
import type { SourceFileHooks } from './storage/sourceFileStore';
import type { SlackFileJob } from '../db/slack/slackFiles';

/** D119: one request at a time, per minute per class. */
export const SLACK_PACE = {
  firstImport: { history: 40, files: 20, search: 10, meta: 30 },
  steady: { history: 20, files: 10, search: 10, meta: 30 },
} as const satisfies Record<string, SlackPace>;
/** The catalog (client.userBoot) is read at sign-in and at most this often (D119). */
export const SLACK_CATALOG_MAX_AGE_MS = 6 * 60 * 60_000;
/**
 * The helper store's newest profile update (`profilesUpdatedAt`) the last catalog import of a check or the last
 * finished profiles pass covered, per account and store, in this worker's memory (stop-unchanged-source-rewrites D5).
 * It starts empty, so the first check after the worker starts repairs every DM and group DM's profiles.
 */
const lastProfileStamp = new Map<string, { epoch: string; stamp: string | null }>();
/** Two rate-limited answers in a row pause the workspace this long (D119). */
export const SLACK_PAUSE_MS = 15 * 60_000;
/** Each catch-up re-reads this much of a changed conversation (D122). */
export const SLACK_CATCHUP_OVERLAP_MS = 48 * 60 * 60_000;
/**
 * Changed conversations walked per check, in the first import and after it,
 * and per Connect or picker save. A check every 30 s (`sourceSyncCadence.ts`)
 * absorbs a busy minute in one or two checks; the phase's per-minute history
 * pace (SLACK_PACE), not this number, bounds the load on Slack, so a check
 * with many changed conversations simply takes longer.
 */
export const SLACK_CONVERSATIONS_PER_CHECK = 20;

export type { SlackSourceSpec } from './workers/backfill-protocol.js';

export interface SlackRunResult extends RunBackfillResult {
  /** The first import has reached the window in every selected conversation. */
  firstImportDone: boolean;
  /** Slack paused the workspace until this time. */
  pausedUntil?: number;
  /** Free up space: what was freed. */
  freed?: { files: number; bytes: number };
  /** Custom emoji runs: an image is ready to download now. */
  emojiPending?: boolean;
  /** An `emoji-files` run: at least one image was saved or refused (false when no try reached the host). */
  emojiMoved?: boolean;
}

export interface SlackDriverOptions {
  signal: AbortSignal;
  region: string;
  filesRoot: string;
  /** `<userData>/slack-emoji`, for the custom emoji runs; absent in a run that never saves emoji. */
  emojiRoot?: string;
  now?: () => number;
  maxCommittedPages?: number;
  pageSize?: number;
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  /** Crash-test seams around a download's write and publication; never set by main. */
  fileHooks?: SourceFileHooks<SlackFileJob>;
  /** The pace's waits (abortable); tests pair it with `now`. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The workspace's reads (add-browser-session-sources D14): the workspace's page source, or a test's fake. */
  workspaceSource: SlackWorkspaceSource;
}

/** An abortable timer: rejects with the abort's reason. */
function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const done = (): void => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The request classes each helper command spends (D119), the same ones its
 * `--rpm-*` flags name. A helper paces its requests only within its own
 * process, and its first request goes out at once, so Brief spaces the STARTS
 * of a workspace's helper processes by the class's interval too: without it,
 * one download per process went out at about 84 a minute.
 */
const COMMAND_CLASSES = {
  boot: ['meta'],
  counts: ['meta'],
  suggest: ['search', 'meta'],
  sync: ['history', 'meta'],
  filesFetch: ['files'],
  threads: ['meta'],
  replies: ['history', 'meta'],
  sweep: ['search'],
  emoji: ['meta'],
} as const satisfies Record<string, ReadonlyArray<keyof SlackPace>>;
type PacedCommand = keyof typeof COMMAND_CLASSES;
/** When each workspace's last helper of each class started, per database (one per worker; one per test). */
const classStarts = new WeakMap<Db, Map<string, number>>();
const startsOf = (db: Db): Map<string, number> => {
  let starts = classStarts.get(db);
  if (!starts) classStarts.set(db, (starts = new Map()));
  return starts;
};
/** How long a helper of `command` must still wait before it may start, at this pace. */
export function slackPaceWait(db: Db, accountId: string, command: PacedCommand, pace: SlackPace, at: number): number {
  const starts = startsOf(db);
  let wait = 0;
  for (const c of COMMAND_CLASSES[command]) {
    const last = starts.get(`${accountId}:${c}`);
    if (last !== undefined) wait = Math.max(wait, last + Math.ceil(60_000 / pace[c]) - at);
  }
  return wait;
}
function markSlackStart(db: Db, accountId: string, command: PacedCommand, at: number): void {
  const starts = startsOf(db);
  for (const c of COMMAND_CLASSES[command]) starts.set(`${accountId}:${c}`, at);
}

/** The workspace whose helper is talking to Slack in this process, and the turns waiting behind it. */

/** While a run waits for its workspace's turn, it counts as moving this often (D9). */

/**
 * Resolves when `turn` ends; rejects with the abort's reason if `signal` aborts
 * first. Waiting is not stalling: the run behind a long `sync` or download keeps
 * reporting as moving (src/shared/node/runActivity.ts), so the backfill progress
 * deadline never ends it and retires the worker that holds this workspace's
 * turn and pacing state (refactoring-roadmap-2026-10 D9). The holder is watched
 * by the same deadline: a stalled holder is ended, which ends this wait's turn.
 */

/**
 * One request in flight per workspace (D119): every helper run of a workspace
 * (a check's boot, counts and sync, the picker's reads, a download pass) waits
 * here, in order, for the one before it. Waiting is aborted with its run; a
 * turn given up while waiting still lets no later turn start before the
 * current one ends.
 */
export async function withSlackHelperTurn<T>(
  accountId: string,
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  return runSlackHelperTurn(accountId, signal, work);
}

function fence(db: Db, account: SlackSourceAccount): void {
  requireSource(stillCurrent(db, account), 'stale-slack-request');
}
/** The account is still enabled at the generation this run began with (no Disconnect or Reimport since). */
function stillCurrent(db: Db, account: SlackSourceAccount): boolean {
  const c = getSourceConnection(db, account.id);
  return !!c.enabled && c.generation === account.generation;
}

/** One thread's key in a check's reads. */
const threadKey = (t: { conversationId: string; threadTs: string }): string => `${t.conversationId}\u0000${t.threadTs}`;
/** Failures of the followed-threads read that are not the view's: they keep their own handling and leave its cadence alone. */
const SLACK_NOT_THE_VIEW: ReadonlySet<SlackErrorCode> = new Set(['slack-rate-paused', 'slack-offline']);
/**
 * A failure of the followed-threads view's helper run itself (it failed or its
 * answer was malformed): the check goes on without it. Anything else keeps
 * its own handling. A store Brief cannot read afterwards is no helper failure:
 * it fails the check as every other store read does (see the read below).
 */
const isThreadViewFailure = (e: unknown): boolean => e instanceof SlackError && !SLACK_NOT_THE_VIEW.has(e.code);

/** Slack seconds.micros from epoch ms, for a walk's lower bound. */
export function slackTsFromMs(ms: number): string {
  return `${Math.floor(Math.max(0, ms) / 1000)}.000000`;
}

/**
 * The helper's store read into Brief's catalog (names, kinds, stars, mutes, sections, counts, suggestions, VIPs).
 * `markProfiles`: `'all'` makes every held DM and group DM's people's profiles due (a catalog read again, or local
 * profiles that changed); `'new'` only those of a conversation new to the catalog or whose counterpart or members changed.
 * `from` is the helper's store directory or the run's workspace source.
 */
export function importSlackCatalog(
  db: Db,
  account: SlackSourceAccount,
  epoch: string,
  source: SlackWorkspaceSource,
  now: number,
  signal: AbortSignal,
  opts: { markProfiles: 'all' | 'new' },
): void {
  const accountId = account.id;
  const reader = source.view();
  try {
    const rows: SlackCatalogInput[] = reader.catalog().map((c) => ({
      conversationId: c.conversation_id,
      kind: c.kind,
      name: c.name,
      memberIds: c.member_ids,
      dmUserId: c.user_id || null,
      member: c.is_member === 1,
      archived: c.is_archived === 1,
      starred: c.starred === 1,
      muted: c.muted === 1,
      priority: c.priority,
      memberCount: c.member_count,
      sectionId: c.section_id,
      sectionName: c.section_name,
      lastRead: c.last_read,
      latest: c.latest,
      mentionCount: c.mention_count,
      fromMe: c.from_me,
      mentions: c.mentions,
      suggestionTs: c.last_ts,
    }));
    // client.counts can report a conversation the catalog does not know yet (a new DM).
    for (const c of reader.countsOnly())
      rows.push({
        preferencesKnown: false,
        conversationId: c.conversation_id,
        kind: c.kind,
        name: '',
        dmUserId: null,
        member: true,
        archived: false,
        starred: false,
        muted: false,
        priority: null,
        memberCount: null,
        sectionId: null,
        sectionName: null,
        lastRead: c.last_read || null,
        latest: c.latest || null,
        mentionCount: null,
        fromMe: null,
        mentions: null,
        suggestionTs: null,
      });
    db.transaction(() => {
      signal.throwIfAborted();
      fence(db, account);
      requireSource(slackAccount(db, accountId)?.epoch === epoch, 'stale-slack-request');
      const before = opts.markProfiles === 'new' ? slackDmNamingEvidence(db, accountId) : null;
      upsertSlackCatalog(db, accountId, rows, now);
      // Recheck already-local profiles even with no new messages, when their naming evidence can have changed. Due
      // state survives a budget yield; idempotent source ingestion reports only changed profiles, never a provider
      // directory request.
      for (const [id, evidence] of slackDmNamingEvidence(db, accountId))
        if (before === null || before.get(id) !== evidence) markSlackProfilesDue(db, accountId, id, now);
      if (reader.self()) setSlackVips(db, accountId, reader.vipUsers());
    }).immediate();
  } finally {
    reader.close();
  }
}

/**
 * The selected conversations this run walks or imports (`slackConversationsToWalk`: unread first), each from its
 * window start or from the walk's own newest point less the overlap. Every mark it reads is the walk's own
 * (`markSlackWalkProgress`), never what Brief holds or imported: a late-reply read brings thread parents, older or
 * newer than anything the walk read.
 *
 *   still reading down to the window start (reached_window=0):
 *     walked down to it already (walked_oldest <= the start)  ─▶ import only, no walk (a yield cut the import short)
 *     else ─▶ walk from the window start, below `until` = walked_oldest when an earlier walk was cut short
 *   reached:
 *     Slack's latest passed walked_latest ─▶ walk from walked_newest less 48 h (or from what is still owed)
 *     else, import still owed (import_since) ─▶ import only, from import_since
 *   waiting out a refusal (slackConversationsToWalk lists it only when an import is still owed) ─▶ import only, from
 *     import_since: the pages an earlier walk committed are imported, and no Slack request is made
 */
export function planSlackWalk(
  db: Db,
  accountId: string,
  now: number,
  max: number,
  only?: readonly string[],
): SlackWalkPlan[] {
  const lower = slackLowerBound(db, accountId, now);
  const lowerTs = slackTsFromMs(lower);
  const asked = only?.length ? new Set(only) : null;
  const plans = slackConversationsToWalk(db, accountId, now)
    .filter((c) => !asked || asked.has(c.conversation_id))
    .slice(0, max)
    .map((c): SlackWalkPlan => {
      const base = { conversationId: c.conversation_id, kind: c.kind, name: c.name, latest: c.latest };
      if (slackRefusalWaiting(c, now) && c.import_since !== null)
        return { ...base, toWindow: c.reached_window === 0, walk: false, since: c.import_since, waiting: true };
      if (c.reached_window === 0) {
        const toWindow = { ...base, toWindow: true, since: lowerTs };
        if (c.walked_oldest !== null && c.walked_oldest <= lowerTs) return { ...toWindow, walk: false };
        // A walk cut short continues below what it read itself: the helper walks newest first, so everything from its
        // own oldest point up is in the store already.
        return { ...toWindow, walk: true, ...(c.walked_oldest !== null ? { until: c.walked_oldest } : {}) };
      }
      const changed = c.latest !== null && (c.walked_latest === null || c.latest > c.walked_latest);
      if (!changed && c.import_since !== null) return { ...base, toWindow: false, walk: false, since: c.import_since };
      const topMs = c.walked_newest ? Number(c.walked_newest.split('.')[0]) * 1000 : null;
      const from = slackTsFromMs(topMs !== null ? Math.max(lower, topMs - SLACK_CATCHUP_OVERLAP_MS) : lower);
      // What an earlier walk wrote and Brief has not imported yet is imported with it: the walk starts there too.
      return {
        ...base,
        toWindow: false,
        walk: true,
        since: c.import_since !== null && c.import_since < from ? c.import_since : from,
      };
    });
  // A walk of asked conversations (messaging-polish D6) reads recent history only: a conversation still walking down
  // to its window start is left to the ordinary check.
  return asked ? plans.filter((plan) => !(plan.walk && plan.toWindow)) : plans;
}

/**
 * One conversation a check plans: the import target; `toWindow` while it has not reached the window start yet; `walk`
 * false when its walk is done and only Brief's import is owed; `until` when the walk continues below what an earlier
 * walk read; `latest`, Slack's newest message the walk runs against (client.counts, read before it); `waiting` while
 * it waits out a refusal: no Slack request is made for it.
 */
export type SlackWalkPlan = SlackImportTarget & {
  toWindow: boolean;
  walk: boolean;
  latest: string | null;
  until?: string;
  waiting?: boolean;
};

/** What the helper reported of one walk run: the conversations it finished, and the first history page each one wrote. */
interface WalkReport {
  completed: ReadonlySet<string>;
  /** The first `page` heartbeat of each conversation: its first history page, written before any of its threads. */
  firstPage: ReadonlyMap<string, number>;
}

/**
 * What each walk did, read from the workspace source right after it, so it can be saved before Brief's import:
 *
 *   oldest (a walk still reading down to the window start): its `since` once it finished; when it was cut short, the
 *     oldest point the walk reached (`SlackWorkspaceView.walkedOldest`: for the helper, the lower of the oldest
 *     top-level message it inserted and the oldest message its first history page must have reached). A walk that
 *     only re-read what the store already held still moves on by its first page.
 *   newest and latest (a walk that read Slack's newest messages: no `until`, and it finished, or it is a first walk
 *     that wrote its first page): the store's newest top-level message, which that walk read through, and the
 *     `latest` it ran against. A catch-up cut short records neither: below what it read lies a gap it never walked.
 */
function walkProgress(
  source: SlackWorkspaceSource,
  walked: readonly SlackWalkPlan[],
  report: WalkReport,
): Map<string, SlackWalkProgress> {
  const progress = new Map<string, SlackWalkProgress>();
  if (!walked.length) return progress;
  const reader = source.view();
  try {
    for (const t of walked) {
      const id = t.conversationId,
        done = report.completed.has(id),
        firstPage = report.firstPage.get(id);
      let oldest: string | null = null;
      if (t.toWindow && done) oldest = t.since;
      else if (t.toWindow) oldest = reader.walkedOldest(id, t.since, t.until ?? null, firstPage);
      const readTop = !t.until && (done || (t.toWindow && firstPage !== undefined));
      progress.set(id, {
        oldest,
        newest: readTop ? reader.newestTopLevelTs(id, t.since) : null,
        latest: readTop ? t.latest : null,
        importSince: t.since,
      });
    }
  } finally {
    reader.close();
  }
  return progress;
}

/** What an import of walked conversations does to their walk marks. */
interface ImportMarks {
  retryKeys?: ReadonlySet<string>;
  repairAfter?: string;
  /** False for a late-reply import: it reads only threads, so it leaves the marks as they are. */
  walk?: boolean;
}

/**
 * Import what the helper wrote for these targets. A walked conversation's
 * import end records that Brief imported it (and, once its walk reached the
 * window, that its first import is over); a late-reply import reads only
 * threads, so it records nothing (a newer top-level message it did not fetch
 * must still be walked).
 */
export async function importSlackStore(
  db: Db,
  spec: SlackSourceSpec,
  targets: SlackImportTarget[],
  o: SlackDriverOptions,
  marks: ImportMarks = {},
  source: SlackWorkspaceSource = o.workspaceSource,
): Promise<{ batches: number; seen: number; yielded: boolean }> {
  const { walk = true } = marks;
  const account = spec.sourceAccount;
  const now = o.now ?? Date.now;
  o.signal.throwIfAborted();
  fence(db, account);
  const row = slackAccount(db, account.id);
  requireSource(row, 'unknown-slack-account');
  requireSource(row.epoch === spec.storeEpoch, 'stale-slack-request');
  const reader = source.view();
  /** The conversations this run's profiles pass covered, once it has read them. */
  let profiled: string[] | null = null;
  /** The catalog counterparts this run's profiles pass covered, once it has read them. */
  let profiledCatalog: string[] = [];
  const profileConversationIds = (): string[] =>
    [
      ...new Set([
        ...(row.first_import_done_at === null
          ? slackImportedConversationIds(db, account.id)
          : targets.map((t) => t.conversationId)),
        ...slackProfilesDueConversationIds(db, account.id),
      ]),
    ].sort();
  let connector: SlackSourceConnector | null = null;
  try {
    const stream = await runSourceStream({
      db,
      account,
      stream: SLACK_SOURCE_STREAM,
      repositories: { slack: slackRepository },
      limits: { records: 2000, bytes: 32 * 1024 * 1024 },
      staleCode: 'stale-slack-request',
      ...(o.now ? { now: o.now } : {}),
      connector: (operationId) =>
        (connector = new SlackSourceConnector({
          reader,
          accountId: account.id,
          generation: account.generation,
          operationId,
          region: o.region,
          teamId: row.team_id,
          selfId: row.user_id,
          epoch: spec.storeEpoch,
          targets,
          signal: o.signal,
          ...(o.pageSize ? { pageSize: o.pageSize } : {}),
          ports: {
            ...(marks.retryKeys ? { retryKeys: marks.retryKeys } : {}),
            repairBase: (key) => slackRepairBase(db, account.id, key),
            bodyState: (conversation, ts) => slackBodyState(db, account.id, conversation, ts),
            ...(marks.repairAfter ? { repairAfter: marks.repairAfter } : {}),
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, SLACK_SOURCE_STREAM),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
            conversationDone: (id, newest) => {
              // New messages may bring new people: their profiles are due until a profiles pass covers them, even if this run yields first.
              if (newest !== null) markSlackProfilesDue(db, account.id, id, now());
              if (!walk) return;
              const since = targets.find((t) => t.conversationId === id)?.since;
              if (since !== undefined) markSlackImported(db, account.id, id, newest, since, now());
            },
            threadState: (id, ts, subscribed, lastRead) =>
              setSlackThreadState(db, account.id, id, ts, subscribed, lastRead),
            // A first import or Reimport (a new store, a wider window) delivers every imported conversation's people once;
            // after it, message senders come from this run and those an earlier run imported but yielded before its profiles
            // pass (profiles_due_at, migration 060). Due ones count in a first import too: a late-reply read can import a
            // conversation before its walk commits a mark. Catalog counterparts come only with their conversations: a DM or
            // group DM whose naming evidence can have changed is due (stop-unchanged-source-rewrites D5), so a walk never
            // re-delivers every catalog DM's people.
            profileUserIds: () =>
              (profiledCatalog = slackCatalogProfileUserIds(db, account.id, profiled ?? profileConversationIds())),
            profileConversations: () => (profiled = profileConversationIds()),
            setAsideMessageKeys: () => setAsideKeys(db, account.id, 'message'),
          },
        })),
      consumesBudget: (_envelope, index) => index > 1,
      signal: o.signal,
      ...budgetAndBarriers(o),
      onAccepted: (envelope, committed) => {
        const facts = connector?.takeAcceptedChatMentions(envelope) ?? [];
        if (committed && facts.length) {
          o.signal.throwIfAborted();
          publishSlackChatMentions(db, account, spec.storeEpoch, facts, now());
        }
      },
      beforeAccept: async (envelope) => {
        const keys =
          envelope.type === 'batch'
            ? envelope.mutations.flatMap((m) => (m.type === 'upsert' ? [m.payload.nativeKey] : []))
            : [];
        const current = o.beforeAccept ? bodyRevisionFence(db, account.id, keys) : undefined;
        await o.beforeAccept?.(envelope);
        if (current) requireSource(current(), 'stale-slack-request');
        if (marks.retryKeys)
          for (const target of targets) {
            const selected = slackConversation(db, account.id, target.conversationId);
            requireSource(selected?.selected === 1 && selected.unavailable_at === null, 'stale-slack-request');
          }
        o.signal.throwIfAborted();
        fence(db, account);
        requireSource(slackAccount(db, account.id)?.epoch === spec.storeEpoch, 'stale-slack-request');
      },
    });
    // The terminal batch committed after the profiles pass: the people of what it covered are delivered.
    if (!stream.yielded && profiled) {
      clearSlackProfilesDue(db, account.id, profiled);
      noteDeliveredProfileStamp(reader, account.id, spec.storeEpoch, profiled, row.user_id, profiledCatalog);
    }
    deferOlderSlackFiles(db, account.id, now());
    return { batches: stream.batchesProcessed, seen: stream.seen, yielded: stream.yielded };
  } finally {
    reader.close();
  }
}

/**
 * After a profiles pass that finished: the profile stamp moves to the store's current one only when every profile the
 * helper updated since the held stamp (the check's catalog import read it before the walk) is one this pass delivered.
 * A profile the check's own sync rewrote for someone the pass did not cover (the counterpart of a DM not walked) keeps
 * the held stamp, so the next check sees the move and repairs every DM and group DM (stop-unchanged-source-rewrites D5).
 * With no stamp held for this store, every profile counts as updated.
 */
function noteDeliveredProfileStamp(
  reader: SlackWorkspaceView,
  accountId: string,
  epoch: string,
  conversationIds: readonly string[],
  selfId: string,
  catalogUserIds: readonly string[],
): void {
  const held = lastProfileStamp.get(accountId);
  // Read before the changed ids: a write after it shows in them, and only keeps the held stamp.
  const stamp = reader.profilesUpdatedAt();
  const delivered = new Set(reader.seenUserIds(conversationIds, selfId, catalogUserIds));
  // One more than the pass delivered: past that, at least one changed profile was not delivered.
  const changed = reader.profilesUpdatedAfter(held?.epoch === epoch ? held.stamp : null, delivered.size + 1);
  if (changed.every((id) => delivered.has(id))) lastProfileStamp.set(accountId, { epoch, stamp });
}

export function runSlackSpec(db: Db, spec: SlackSourceSpec, o: SlackDriverOptions): Promise<SlackRunResult> {
  // Downloads never touch records and run beside a check.
  const slot =
    spec.step === 'files' || spec.step === 'free-files'
      ? `${spec.sourceAccount.id}:files`
      : isEmojiStep(spec.step)
        ? `${spec.sourceAccount.id}:emoji`
        : spec.sourceAccount.id;
  return runExclusive(db, slot, 'slack-import-already-running', () => runStep(db, spec, o));
}

async function runStep(db: Db, spec: SlackSourceSpec, o: SlackDriverOptions): Promise<SlackRunResult> {
  const c = createSlackStepContext(db, spec, o);
  const isFiles = spec.step === 'files' || spec.step === 'free-files';
  const isEmoji = isEmojiStep(spec.step);
  const paused = isFiles || isEmoji ? null : pausedSlackRead(c);
  if (paused) return paused;
  mkdirSync(spec.storeDir, { recursive: true, mode: 0o700 });
  const yieldFile = join(spec.storeDir, 'read-yield');
  rmSync(yieldFile, { force: true });
  const stopYield = registerSlackReadYield(spec.sourceAccount.id, () => writeFileSync(yieldFile, '', { mode: 0o600 }));
  try {
    if (spec.step === 'free-files' || spec.step === 'files') return await runSlackFilesStep(c);
    if (spec.step === 'emoji') return await runSlackEmojiStep(c);
    if (spec.step === 'emoji-files') return await runSlackEmojiFilesStep(c);
    if (spec.step === 'catalog' || spec.step === 'suggest') return await readSlackPickerStep(c);
    // A send that starts to wait asks this run to give way (the yield file). The walk sees it between conversations
    // and pages; the other steps of a check did not, so a send waited for the whole check. Each step ends at a saved
    // point, so the run gives way between steps too, and the next check goes on from there.
    const giveWay = (): SlackRunResult | null => (existsSync(yieldFile) ? c.result({ yielded: true }) : null);
    reconcileSlackMentionsStep(c);
    await readSlackCheckCatalogStep(c);
    const afterCatalog = giveWay();
    if (afterCatalog) return afterCatalog;
    // A check of asked conversations after a send (messaging-polish D6) walks only their recent history: no set-aside
    // retry and no thread read.
    const scoped = !!spec.conversations?.length;
    const retried = scoped ? null : await retrySlackSetAside(c);
    if (retried) return retried;
    const afterRetry = giveWay();
    if (afterRetry) return afterRetry;
    const walked = await importWalk(c);
    if (walked) return walked;
    // No profiles pass and no check mark: the ordinary check delivers the due profiles and finishes the check.
    if (scoped) return c.result(c.totals);
    const afterWalk = giveWay();
    if (afterWalk) return afterWalk;
    return await threadReads(c);
  } catch (e) {
    if (e instanceof SlackReadYieldedError) return c.result({ yielded: true });
    if (isFiles) throw e;
    return handleSlackStepError(c, e);
  } finally {
    stopYield();
    rmSync(yieldFile, { force: true });
  }
}

type SlackStepResult = {
  emojiPending?: boolean;
  emojiMoved?: boolean;
  batches?: number;
  seen?: number;
  yielded?: boolean;
  errorCode?: string;
  pausedUntil?: number;
  freed?: { files: number; bytes: number };
};

/** All mutable run inputs are explicit at the walk, reply and sweep boundaries. */
export interface SlackStepContext {
  db: Db;
  spec: SlackSourceSpec;
  o: SlackDriverOptions;
  now: () => number;
  started: number;
  account: SlackSourceAccount;
  row: NonNullable<ReturnType<typeof slackAccount>>;
  pace: SlackPace;
  /** The workspace's reads (D14). */
  source: SlackWorkspaceSource;
  turn: <T>(command: PacedCommand, work: () => Promise<T>) => Promise<T>;
  fileClient: SlackFileClient;
  pausedUntil: () => number | null;
  pause: () => number;
  result: (value: SlackStepResult) => SlackRunResult;
  totals: { batches: number; seen: number };
  /** The run's fault tally (make-source-imports-resilient D2): an outage or a changed page ends the run. */
  tally: ItemFaultTally;
}

/** Assemble the one result shape for every step, including deferred and failed outcomes. */
export function assembleSlackRunResult(c: SlackStepContext, r: SlackStepResult): SlackRunResult {
  const { db, account, started } = c;
  return {
    batchesProcessed: r.batches ?? 0,
    contentSeen: r.seen ?? 0,
    contactsSeen: 0,
    durationMs: Date.now() - started,
    firstImportDone: slackFirstImportDone(db, account.id),
    ...(r.yielded ? { yielded: true } : {}),
    ...(r.pausedUntil ? { pausedUntil: r.pausedUntil } : {}),
    ...(r.freed ? { freed: r.freed } : {}),
    ...(r.emojiPending === undefined ? {} : { emojiPending: r.emojiPending }),
    ...(r.emojiMoved === undefined ? {} : { emojiMoved: r.emojiMoved }),
    // A failed helper read did not complete the scheduled check.
    ...(r.errorCode
      ? {
          accountOutcomes: [
            { accountId: account.id, generation: account.generation, state: 'failed' as const, errorCode: r.errorCode },
          ],
        }
      : {}),
  };
}

/** Open the account and bind its credential, pacing, pause fence and result to this run. */
export function createSlackStepContext(db: Db, spec: SlackSourceSpec, o: SlackDriverOptions): SlackStepContext {
  const started = Date.now();
  const now = o.now ?? Date.now;
  const account = spec.sourceAccount;
  fence(db, account);
  const row = slackAccount(db, account.id);
  requireSource(row, 'unknown-slack-account');
  const pace = row.first_import_done_at ? SLACK_PACE.steady : SLACK_PACE.firstImport;
  const source = o.workspaceSource;
  const pausedUntil = (): number | null => {
    const until = slackAccount(db, account.id)?.paused_until ?? null;
    return until && until > now() ? until : null;
  };
  const pause = (): number => {
    const current = pausedUntil();
    if (current) return current;
    const until = now() + SLACK_PAUSE_MS;
    pauseSlack(db, account.id, until);
    return until;
  };
  const sleep = o.sleep ?? sleepFor;
  const paced = async (command: PacedCommand): Promise<void> => {
    const wait = slackPaceWait(db, account.id, command, pace, now());
    if (wait > 0) await sleep(wait, o.signal);
  };
  // A helper may make several requests, so the next process waits from its exit as well as its start.
  const start = async <T>(command: PacedCommand, work: () => Promise<T>): Promise<T> => {
    markSlackStart(db, account.id, command, now());
    try {
      return await work();
    } finally {
      markSlackStart(db, account.id, command, now());
    }
  };
  // Wait before taking the workspace turn, so a different lane can use it during the class interval.
  const turn = async <T>(command: PacedCommand, work: () => Promise<T>): Promise<T> => {
    await paced(command);
    return withSlackHelperTurn(account.id, o.signal, () => {
      if (pausedUntil()) throw new SlackError('slack-rate-paused');
      return command === 'filesFetch' ? work() : start(command, work);
    });
  };
  // Each download in one pass spends its own files interval.
  const fileClient: SlackFileClient = {
    filesFetch: async (...args) => {
      await paced('filesFetch');
      return start('filesFetch', () => source.downloadFile(...args));
    },
  };
  const c: SlackStepContext = {
    db,
    spec,
    o,
    now,
    started,
    account,
    row,
    pace,
    source,
    turn,
    fileClient,
    pausedUntil,
    pause,
    result: (r) => assembleSlackRunResult(c, r),
    totals: { batches: 0, seen: 0 },
    tally: new ItemFaultTally(),
  };
  return c;
}

/** Files use their own slot; a pause leaves pending downloads ready for the next check. */
export async function runSlackFilesStep(c: SlackStepContext): Promise<SlackRunResult> {
  const { db, spec, o, now, account, pace, turn, fileClient, pausedUntil, pause, result } = c;
  if (spec.step === 'free-files') return result({ freed: await freeSlackSpace(db, o.filesRoot, account.id, now()) });
  const paused = pausedUntil();
  if (paused) return result({ pausedUntil: paused });
  try {
    await turn('filesFetch', () =>
      downloadSlackFiles(db, o.filesRoot, fileClient, account.id, account.generation, o.signal, pace, {
        hooks: {
          ...o.fileHooks,
          onPublished: async (job, path) => {
            await o.fileHooks?.onPublished?.(job, path);
            if (existsSync(join(spec.storeDir, 'read-yield'))) throw new SlackReadYieldedError();
          },
        },
        maxJobs: spec.maxFileJobs,
        now,
      }),
    );
  } catch (e) {
    if (o.signal.aborted || !(e instanceof SlackError && e.code === 'slack-rate-paused')) throw e;
    requeueTransientSlackFiles(db, account.id, now());
    return result({ pausedUntil: pause() });
  }
  return result({});
}

// ─── custom emoji (add-slack-custom-emoji-images, D5) ───────────────────────

/** The workspace's emoji list is read again at the earliest this long after the last read Slack answered. */
export const SLACK_EMOJI_MAX_AGE_MS = 24 * 60 * 60_000;
/** Names in one `emoji-fetch` run. */
export const SLACK_EMOJI_BATCH = 50;
/**
 * Images a run still downloads while a sync or a file download of the workspace waits (about 5 seconds), so that
 * emoji download between the checks of a long import (interleave-slack-emoji-downloads D1).
 */
export const SLACK_EMOJI_SLICE = 10;
export { SLACK_EMOJI_MAX_ATTEMPTS, SLACK_EMOJI_RETRY_MS };
const isEmojiStep = (step: SlackSourceSpec['step']): boolean => step === 'emoji' || step === 'emoji-files';
/** When a workspace's list read last failed in this process: it is not asked again for SLACK_EMOJI_RETRY_MS. */
const emojiListFailedAt = new WeakMap<Db, Map<string, number>>();
const listFailures = (db: Db): Map<string, number> => {
  let failures = emojiListFailedAt.get(db);
  if (!failures) emojiListFailedAt.set(db, (failures = new Map()));
  return failures;
};
/** How long the names that an account's messages use are kept between batches, before its messages are read again. */
const SLACK_EMOJI_USED_MAX_AGE_MS = 10 * 60_000;
/**
 * In-process state of the download runs, per database (one per worker; one per test): the names that messages use
 * (one scan of the account's messages serves a run of batches, since it only orders the queue), and the names the
 * image host could not serve in the last run.
 */
interface EmojiRunState {
  used: Map<string, { at: number; names: Set<string> }>;
  deferred: Map<string, Set<string>>;
}
const emojiRunStates = new WeakMap<Db, EmojiRunState>();
function emojiState(db: Db): EmojiRunState {
  let state = emojiRunStates.get(db);
  if (!state) emojiRunStates.set(db, (state = { used: new Map(), deferred: new Map() }));
  return state;
}
function usedEmojiNames(db: Db, accountId: string, at: number): Set<string> {
  const { used } = emojiState(db);
  const known = used.get(accountId);
  if (known && at - known.at < SLACK_EMOJI_USED_MAX_AGE_MS) return known.names;
  const names = usedSlackEmojiNames(db, accountId);
  used.set(accountId, { at, names });
  return names;
}
/**
 * An emoji gap is cosmetic: a failure of either command is one log line with a fixed code and no name or address. It
 * is never a failure of the workspace's import and changes no account state that Settings shows.
 */
function logEmojiFailure(e: unknown): void {
  const code = e instanceof SlackError ? e.code : ((e as { code?: unknown } | null)?.code ?? safeSyncError(e).code);
  console.warn(`[slack-emoji] ${typeof code === 'string' && /^[a-z0-9-]{1,64}$/.test(code) ? code : 'failed'}`);
}
/** Neither emoji command runs for a workspace with no session, no catalog yet, or in a rate pause. */
function emojiHeld(c: SlackStepContext): SlackRunResult | null {
  const row = slackAccount(c.db, c.account.id);
  if (!row || row.session_lost_at || row.catalog_read_at === null) return c.result({ emojiPending: false });
  const paused = c.pausedUntil();
  return paused ? c.result({ pausedUntil: paused, emojiPending: false }) : null;
}

/**
 * Read the workspace's custom emoji list when it is due (never read, or 24 hours since the last read that Slack
 * answered), reconcile it into `slack_emoji` and set the stamp. One Web API request, on the `meta` class.
 */
export async function runSlackEmojiStep(c: SlackStepContext): Promise<SlackRunResult> {
  const { db, o, now, account, pace, source, turn, pause, result } = c;
  const held = emojiHeld(c);
  if (held) return held;
  const checkedAt = slackAccount(db, account.id)?.emoji_checked_at ?? null;
  const failedAt = listFailures(db).get(account.id);
  const due =
    (checkedAt === null || now() - checkedAt >= SLACK_EMOJI_MAX_AGE_MS) &&
    (failedAt === undefined || now() - failedAt >= SLACK_EMOJI_RETRY_MS);
  if (due) {
    try {
      await turn('emoji', () => source.readEmojiList(pace, { signal: o.signal }));
      fence(db, account);
      const reader = source.view();
      let listed;
      try {
        listed = reader.emoji();
      } finally {
        reader.close();
      }
      reconcileSlackEmoji(db, account.id, listed, now());
      markSlackRead(db, account.id, 'emoji', now());
      listFailures(db).delete(account.id);
    } catch (e) {
      if (o.signal.aborted) throw e;
      if (e instanceof SlackError && e.code === 'slack-rate-paused')
        return result({ pausedUntil: pause(), emojiPending: false });
      listFailures(db).set(account.id, now());
      logEmojiFailure(e);
    }
  }
  return result({ emojiPending: stillCurrent(db, account) && slackEmojiOutstanding(db, account.id) });
}

/**
 * Download one batch of custom emoji images: the names imported messages use first, then the rest by name. The helper
 * takes names and reads each address from its own store. Each staged file is verified before it is kept. The run
 * starts only when no other run of the workspace waits, and stops after the image in flight when one starts to wait.
 */
export async function runSlackEmojiFilesStep(c: SlackStepContext): Promise<SlackRunResult> {
  const { db, spec, o, now, account, source, result } = c;
  const held = emojiHeld(c);
  if (held) return held;
  requireSource(o.emojiRoot, 'slack-emoji-root-missing');
  const emojiRoot = o.emojiRoot;
  // A send goes first. A waiting sync or file download waits for one slice.
  const waitingAtStart = slackWorkWaitingKind(account.id);
  if (waitingAtStart === 'urgent') return result({ yielded: true, emojiPending: true, emojiMoved: false });
  const batch = waitingAtStart === 'acquire' ? SLACK_EMOJI_SLICE : SLACK_EMOJI_BATCH;
  // Names the host could not serve in the last run go to the back, so they never hold up every other image.
  const deferred = emojiState(db).deferred.get(account.id) ?? new Set<string>();
  const candidates = pendingSlackEmoji(
    db,
    account.id,
    usedEmojiNames(db, account.id, now()),
    now(),
    batch + deferred.size,
  );
  const names = [
    ...candidates.filter((name) => !deferred.has(name)),
    ...candidates.filter((name) => deferred.has(name)),
  ].slice(0, batch);
  if (names.length === 0) return result({ emojiPending: false, emojiMoved: false });
  const staging = join(spec.storeDir, 'emoji-staging'),
    yieldFile = join(spec.storeDir, 'read-yield');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const asked = new Set(names);
  const lines: SlackEmojiFetchLine[] = [];
  let yielded = false;
  const giveTurn = (): void => writeFileSync(yieldFile, '', { mode: 0o600 });
  // Images the helper reported, and the count at which the run gives the turn to waiting acquisition.
  let reported = 0;
  let stopAt: number | null = null;
  const stopYield = registerSlackBackgroundYield(account.id, (kind) => {
    if (kind !== 'acquire') giveTurn();
    else stopAt ??= reported + SLACK_EMOJI_SLICE;
  });
  try {
    try {
      ({ yielded } = await withSlackHelperTurn(account.id, o.signal, () => {
        if (c.pausedUntil()) throw new SlackError('slack-rate-paused');
        return source.fetchEmojiImages(names, staging, yieldFile, {
          signal: o.signal,
          onImage: (line) => {
            if (asked.delete(line.name)) lines.push(line);
            if (stopAt !== null && ++reported >= stopAt) giveTurn();
            else if (stopAt === null) reported++;
          },
        });
      }));
    } catch (e) {
      if (o.signal.aborted) throw e;
      if (!(e instanceof SlackError && e.code === 'slack-rate-paused')) logEmojiFailure(e);
    } finally {
      stopYield();
    }
    emojiState(db).deferred.set(
      account.id,
      new Set(lines.filter((line) => line.outcome === 'unreachable').map((line) => line.name)),
    );
    // What the helper reported before it ended is kept, whatever ended it.
    let moved = false;
    for (const line of lines) {
      if (!stillCurrent(db, account)) break;
      // A try that could not reach the host is not a failure of the image: the row stays pending, uncounted.
      if (line.outcome === 'unreachable') continue;
      moved = true;
      if (line.outcome !== 'ok' || line.file === undefined) {
        markSlackEmojiFailed(db, account.id, line.name, line.outcome === 'ok' ? 'http-error' : line.outcome, now());
        continue;
      }
      const saved = await publishSlackEmoji(emojiRoot, account.id, join(staging, line.file));
      if ('failure' in saved) markSlackEmojiFailed(db, account.id, line.name, saved.failure, now());
      else markSlackEmojiHeld(db, account.id, line.name, saved, now());
    }
    const pending = stillCurrent(db, account) && pendingSlackEmoji(db, account.id, new Set(), now(), 1).length > 0;
    return result({ ...(yielded ? { yielded: true } : {}), emojiPending: pending, emojiMoved: moved });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

/** A paused picker read records its failure; a scheduled check reports the existing pause. */
export function pausedSlackRead(c: SlackStepContext): SlackRunResult | null {
  const { db, spec, o, now, account, row, result } = c;
  if (!row.paused_until || row.paused_until <= now()) return null;
  if ((spec.step === 'catalog' || spec.step === 'suggest') && !o.signal.aborted)
    markSlackReadFailed(db, account.id, spec.step, now());
  return result({ errorCode: 'slack-rate-paused', pausedUntil: row.paused_until });
}

/** The picker's catalog and suggestion reads preserve their distinct failure marks. */
export async function readSlackPickerStep(c: SlackStepContext): Promise<SlackRunResult> {
  const { db, spec, o, now, account, row, pace, source, turn, result } = c;
  const picker = spec.step === 'catalog' ? 'catalog' : 'suggest';
  const failed = (): void => {
    if (!o.signal.aborted && !existsSync(join(spec.storeDir, 'read-yield')))
      markSlackReadFailed(db, account.id, picker, now());
  };
  if (spec.step === 'catalog') {
    // The sign-in dialog shows the catalog read as it happens (show-import-progress D7): the helper's counts ride
    // the run's progress to main, which forwards them on its sign-in events. The read imports no history.
    const catalogNote = (catalog: Partial<CatalogProgress>): void =>
      noteRunActivity({ accountId: account.id, step: 'reading', read: { noun: 'messages', count: 0 }, catalog });
    const progress = { signal: o.signal, onCatalogProgress: catalogNote };
    // Each read that ends moves the dialog's steps on, with counts only when the helper reported them (an older
    // helper reports none); a read that fails is marked failed with its reason.
    let reading: 'catalog' | 'counts' = 'catalog';
    try {
      await turn('boot', () => source.readCatalog(pace, progress));
      catalogNote({ phase: 'catalog' });
      reading = 'counts';
      await turn('counts', () => source.readCounts(pace, progress));
      catalogNote({ phase: 'counts' });
    } catch (e) {
      failed();
      if (!o.signal.aborted && !(e instanceof SlackReadYieldedError))
        catalogNote({
          phase: reading,
          readFailed: {
            phase: reading,
            reason:
              e instanceof SlackError && e.code === 'slack-offline'
                ? 'offline'
                : e instanceof SlackError && e.code === 'slack-rate-paused'
                  ? 'paused'
                  : 'failed',
          },
        });
      throw e;
    }
    let suggested = true;
    try {
      await turn('suggest', () => source.readSuggestions(pace, progress));
    } catch (e) {
      // A failed optional suggestion still leaves the catalog readable; auth loss and pause end the run.
      if (
        o.signal.aborted ||
        e instanceof SlackReadYieldedError ||
        e instanceof BrowserSignInNeededError ||
        (e instanceof SlackError && e.code === 'slack-rate-paused')
      ) {
        failed();
        throw e;
      }
      suggested = false;
      catalogNote({
        phase: 'suggest',
        suggestFailed: e instanceof SlackError && e.code === 'slack-offline' ? 'offline' : 'failed',
      });
    }
    fence(db, account);
    try {
      // The catalog was read again: every DM and group DM's naming evidence can have changed.
      importSlackCatalog(db, account, spec.storeEpoch, c.source, now(), o.signal, { markProfiles: 'all' });
    } catch (e) {
      failed();
      throw e;
    }
    markSlackRead(db, account.id, 'catalog', now());
    markSlackRead(db, account.id, 'counts', now());
    if (suggested) markSlackRead(db, account.id, 'suggest', now());
    else markSlackReadFailed(db, account.id, 'suggest', now());
    catalogNote({ phase: 'done' });
    return result({});
  }
  requireSource(row.catalog_read_at !== null, 'slack-catalog-unavailable');
  try {
    await turn('suggest', () => source.readSuggestions(pace, { signal: o.signal }));
  } catch (e) {
    failed();
    throw e;
  }
  fence(db, account);
  try {
    // Suggestions read no catalog: only a conversation new to it, or whose members changed, has profiles due.
    importSlackCatalog(db, account, spec.storeEpoch, c.source, now(), o.signal, { markProfiles: 'new' });
  } catch (e) {
    failed();
    throw e;
  }
  markSlackRead(db, account.id, 'suggest', now());
  return result({});
}

/** Reconcile local native mention facts before any remote catalog request. */
export function reconcileSlackMentionsStep(c: SlackStepContext): number {
  return reconcileSlackChatMentionStore(c.db, c.spec, c.o, c.source);
}

/**
 * Refresh a stale catalog and current counts before planning selected conversations. Profile repair is due for every
 * DM and group DM when the catalog was read again or the store's local profiles changed since the last pass; otherwise
 * only for a conversation new to the catalog or whose members changed (stop-unchanged-source-rewrites D5).
 */
export async function readSlackCheckCatalogStep(c: SlackStepContext): Promise<void> {
  const { db, spec, o, now, account, row, pace, source, turn } = c;
  const catalogRead = !row.catalog_read_at || now() - row.catalog_read_at > SLACK_CATALOG_MAX_AGE_MS;
  if (catalogRead) {
    await turn('boot', () => source.readCatalog(pace, { signal: o.signal }));
    markSlackRead(db, account.id, 'catalog', now());
  }
  await turn('counts', () => source.readCounts(pace, { signal: o.signal }));
  fence(db, account);
  const stamp = slackProfilesUpdatedAt(source);
  const seen = lastProfileStamp.get(account.id);
  const profilesMoved = !seen || seen.epoch !== spec.storeEpoch || seen.stamp !== stamp;
  importSlackCatalog(db, account, spec.storeEpoch, c.source, now(), o.signal, {
    markProfiles: catalogRead || profilesMoved ? 'all' : 'new',
  });
  lastProfileStamp.set(account.id, { epoch: spec.storeEpoch, stamp });
  markSlackRead(db, account.id, 'counts', now());
}

/** The workspace source's newest profile update (`SlackWorkspaceView.profilesUpdatedAt`). */
function slackProfilesUpdatedAt(source: SlackWorkspaceSource): string | null {
  const reader = source.view();
  try {
    return reader.profilesUpdatedAt();
  } finally {
    reader.close();
  }
}

/**
 * A lost session is durable; a pause or offline run returns the standard failed outcome. The browser path's lost
 * session (`BrowserSignInNeededError`) is a lost session too: no further check runs until the user signs in again,
 * and main moves the account to "Sign-in needed". Nothing is deleted.
 */
export function handleSlackStepError(c: SlackStepContext, e: unknown): SlackRunResult {
  const { db, spec, o, now, account, pause, result } = c;
  if (o.signal.aborted) throw e;
  if (e instanceof BrowserSignInNeededError) {
    markSlackSessionLost(db, account.id, spec.storeEpoch, now());
    throw e;
  }
  if (e instanceof SlackError && e.code === 'slack-rate-paused') {
    // Settings says why the import is quiet until Slack lets Brief go on (show-import-progress D5).
    noteRunActivity({ accountId: account.id, slowReason: 'provider-paused' });
    return result({ errorCode: 'slack-rate-paused', pausedUntil: pause() });
  }
  if (e instanceof SlackError && e.code === 'slack-offline') return result({ errorCode: 'slack-offline' });
  // 5 conversations or messages in a row with no answer: Slack itself does not answer (make-source-imports-resilient D2).
  if (e instanceof SourceOutageError) return result({ errorCode: e.code });
  throw e;
}

/** The most due messages that a retry looks at to find the ones that it can read in this check. */
const SET_ASIDE_LOOK_LIMIT = 500;

/**
 * Reads again the set-aside messages whose own wait ended, before new work (make-source-imports-resilient D6, 9.2): at
 * most SET_ASIDE_RETRY_LIMIT, each at its own timestamp, in chosen conversations that are not waiting out a refusal.
 * Then it imports their conversations from the oldest of those messages, with the walk marks as they are. A message
 * that now has its form is stored and leaves the list. One that fails again waits longer. One that Slack no longer
 * gives leaves the list, and no record is deleted or marked. Returns the result when the import yielded.
 */
export async function retrySlackSetAside(c: SlackStepContext): Promise<SlackRunResult | null> {
  const { db, spec, o, now, account, pace, source, turn, result, totals } = c;
  const readMessages = source.readMessages?.bind(source);
  if (!readMessages) return null;
  const targets: SlackMessageTarget[] = [];
  // The due messages are looked at, not taken: a message that this check cannot read (its conversation is not chosen,
  // or waits out a refusal) keeps its next try. Each message that the check reads writes its own entry (review S6).
  for (const item of dueSetAside(db, account.id, now(), SET_ASIDE_LOOK_LIMIT, ['message'])) {
    if (targets.length >= SET_ASIDE_RETRY_LIMIT) break;
    if (item.containerKey === undefined) continue;
    const [conversationId = '', threadTs] = item.containerKey.split('/');
    const prefix = slackMessageKey(conversationId, '');
    if (!item.key.startsWith(prefix)) continue;
    const row = slackConversation(db, account.id, conversationId);
    if (!row || row.selected !== 1 || row.unavailable_at !== null || slackRefusalWaiting(row, now())) continue;
    targets.push({
      conversationId,
      ts: item.key.slice(prefix.length),
      repair: slackBodyState(db, account.id, conversationId, item.key.slice(prefix.length))?.body === '',
      ...(threadTs ? { threadTs } : {}),
      key: item.key,
      code: item.code,
    });
  }
  const checkpoint = sourceCheckpoint(db, account.id, SLACK_SOURCE_STREAM) as {
    epoch?: string;
    bodyAfter?: string;
  } | null;
  const after =
    checkpoint?.epoch === spec.storeEpoch && typeof checkpoint.bodyAfter === 'string' ? checkpoint.bodyAfter : '';
  // The ordinary walk handles current messages. Read quiet, textless messages at their exact timestamp.
  let repairAfter: string | undefined;
  if (!targets.length && c.row.first_import_done_at !== null) {
    for (const candidate of slackBodyCandidates(db, account.id, slackLowerBound(db, account.id, now()), after)) {
      const row = slackConversation(db, account.id, candidate.conversationId);
      if (!row || slackRefusalWaiting(row, now())) break;
      const { thread, resume_key, restore_parties, ...target } = candidate;
      targets.push({
        ...target,
        repair: true,
        ...(thread && thread !== target.ts ? { threadTs: thread } : {}),
        code: 'slack-message-unreadable',
      });
      repairAfter = restore_parties ? after : resume_key;
    }
  }
  if (!targets.length) return null;
  const keys = targets.map((t) => t.key);
  const current = bodyRevisionFence(db, account.id, keys);
  await turn('sync', () => readMessages(targets, pace, { signal: o.signal, tally: c.tally }));
  fence(db, account);
  requireSource(current(), 'stale-slack-request');
  const since = new Map<string, string>();
  for (const t of targets) {
    const oldest = since.get(t.conversationId);
    if (oldest === undefined || t.ts < oldest) since.set(t.conversationId, t.ts);
  }
  const imports: SlackImportTarget[] = [...since].map(([conversationId, ts]) => {
    const row = slackConversation(db, account.id, conversationId)!;
    return { conversationId, kind: row.kind, name: row.name, since: ts };
  });
  if (targets.some((t) => slackConversation(db, account.id, t.conversationId)?.selected !== 1)) return null;
  const imported = await importSlackStore(
    db,
    spec,
    imports,
    o,
    {
      walk: false,
      retryKeys: new Set(keys),
      ...(repairAfter !== undefined ? { repairAfter } : {}),
    },
    source,
  );
  if (imported.yielded) return result({ ...imported, yielded: true });
  totals.batches += imported.batches;
  totals.seen += imported.seen;
  return null;
}

/** Import the planned conversation walk and preserve partial committed pages on a helper failure. */
export async function importWalk(c: SlackStepContext): Promise<SlackRunResult | null> {
  const { db, spec, o, now, account, pace, source, turn, result, totals } = c;
  const targets = planSlackWalk(
    db,
    account.id,
    now(),
    spec.maxConversations ?? SLACK_CONVERSATIONS_PER_CHECK,
    spec.conversations,
  );
  if (targets.length) {
    const toWalk = targets.filter((t) => t.walk);
    const unavailable = new Set<string>(),
      completed = new Set<string>(),
      started = new Set<string>();
    /** Conversations Slack refused in this walk (`conversation_error`), with Slack's code: the helper went on past them. */
    const refused = new Map<string, string>();
    /** Threads Slack refused inside this walk (`thread_error`, fork brief-v0.2.4): the walk of their conversation went on. */
    const walkThreadErrors: SlackThreadError[] = [];
    const firstPage = new Map<string, number>();
    let failure: SlackError | null = null;
    /**
     * Any other error of the walk (a changed page, an outage of the run's tally, a lost session): the walk's marks and
     * the conversations it finished are saved and imported first, then it ends the run (make-source-imports-resilient
     * 9.2).
     */
    let stop: { error: unknown } | null = null;
    let yielded = false;
    // The chosen conversations are a real total: Settings shows done of it while the first import walks (D5).
    const chosen = slackChosenConversations(db, account.id);
    const doneBefore = chosen - slackConversationsImporting(db, account.id);
    const noteDone = (): void => {
      if (chosen > 0)
        noteRunActivity({
          accountId: account.id,
          of: { done: Math.min(chosen, doneBefore + completed.size), total: chosen },
        });
    };
    if (chosen > 0) noteRunActivity({ accountId: account.id, listed: { noun: 'conversations', total: chosen } });
    noteDone();
    if (toWalk.length) {
      const walkTargets = toWalk.map((t): SlackWalkTarget => ({
        id: t.conversationId,
        since: t.since,
        ...(t.until ? { until: t.until } : {}),
      }));
      try {
        const yieldFile = join(spec.storeDir, 'read-yield');
        const run = await turn('sync', () =>
          source.walk(walkTargets, pace, {
            yieldFile,
            signal: o.signal,
            tally: c.tally,
            onProgress: (p: SlackSyncProgress) => {
              if (!p.conversationId) return;
              if (p.unavailable) unavailable.add(p.conversationId);
              else if (p.phase === 'conversation') {
                completed.add(p.conversationId);
                noteDone();
              } else if (p.phase === 'page') {
                started.add(p.conversationId);
                if (!firstPage.has(p.conversationId)) firstPage.set(p.conversationId, p.messages ?? 0);
              }
            },
            onConversationError: (e) => {
              refused.set(e.conversationId, e.code);
            },
            onThreadError: (e) => {
              walkThreadErrors.push(e);
            },
          }),
        );
        yielded = run.yielded === true;
      } catch (e) {
        // A walk that failed partway keeps what it read: the conversations it finished, and the pages of the one it
        // was walking (not marked reached). An abort keeps nothing here.
        if (o.signal.aborted) throw e;
        if (e instanceof SlackError) failure = e;
        else stop = { error: e };
      }
      fence(db, account);
      for (const id of unavailable) markSlackUnavailable(db, account.id, id, now());
      // The helper walks in file order: the first conversation it did not finish (and did not report refused) was the one it was walking.
      const cut =
        failure || stop || yielded
          ? toWalk.find(
              (t) =>
                !completed.has(t.conversationId) &&
                !unavailable.has(t.conversationId) &&
                !refused.has(t.conversationId),
            )?.conversationId
          : undefined;
      if (cut) started.add(cut);
      // The walk's own marks, from the store, saved now: an import cut short at the page budget loses none of them. A
      // conversation Slack refused partway is a walk cut short: the pages it committed count, it never reads as reached.
      const walkedNow = toWalk.filter(
        (t) => !unavailable.has(t.conversationId) && (completed.has(t.conversationId) || started.has(t.conversationId)),
      );
      const progress = walkProgress(source, walkedNow, { completed, firstPage });
      // A walk that a changed page or an outage ended sets none of its failed conversations aside (D2): only Slack's
      // own refusals are kept.
      if (stop) for (const [id, code] of refused) if (isFailureCode(code)) refused.delete(id);
      db.transaction(() => {
        for (const [id, p] of progress) markSlackWalkProgress(db, account.id, id, p, now());
        // A refusal or a failure of the conversation sets it aside for its backoff, in its own columns (D8); a
        // finished walk ends an earlier one.
        for (const [id, code] of refused) markSlackConversationRefused(db, account.id, id, code, now());
        for (const id of completed) clearSlackConversationRefusal(db, account.id, id);
        // A thread refused inside the walk is set aside like one refused in a replies read; its own row retries it
        // after its backoff (slackRefusedThreadsToRetry), since the walk's marks move on past it.
        if (walkThreadErrors.length) markSlackThreadsRefused(db, account.id, walkThreadErrors, now());
      }).immediate();
      // Slack's codes and a count only: no conversation id or name reaches the log.
      if (refused.size)
        console.warn(
          `[slack] Slack refused ${refused.size} conversation(s) (${[...new Set(refused.values())].sort().join(', ')}); set aside for a backoff`,
        );
      if (walkThreadErrors.length)
        console.warn(
          `[slack] Slack refused ${walkThreadErrors.length} thread(s) in a walk (${[...new Set(walkThreadErrors.map((e) => e.code))].sort().join(', ')}); set aside for a backoff`,
        );
    }
    // Imported: what this walk wrote, and the conversations whose walk is done but whose import is still owed. A
    // conversation Slack refused is imported only for the pages it committed first.
    const walked = (id: string): boolean =>
      completed.has(id) || started.has(id) || (!failure && !stop && !yielded && !refused.has(id));
    // After a stop, only what this walk read is imported: no more Slack request is made.
    let imports = targets.filter(
      (t) => (!t.walk && !stop) || (t.walk && !unavailable.has(t.conversationId) && walked(t.conversationId)),
    );
    // The source reads what an import-only conversation needs first.
    const importOnly = imports.filter((t) => !t.walk);
    if (importOnly.length) {
      const prepared = await turn('sync', () =>
        source.prepareImport(importOnly, pace, { signal: o.signal, tally: c.tally }),
      );
      fence(db, account);
      // A conversation the read did not bring is not imported: its owed range (import_since) stays. A refusal waits
      // out its backoff like a walk's refusal, and the unavailable codes end it like a walk's (no retry at each check).
      db.transaction(() => {
        for (const id of prepared.unavailable) markSlackUnavailable(db, account.id, id, now());
        for (const e of prepared.refused) markSlackConversationRefused(db, account.id, e.conversationId, e.code, now());
        for (const id of prepared.read) clearSlackConversationRefusal(db, account.id, id);
      }).immediate();
      const notHeld = new Set([
        ...prepared.unavailable,
        ...prepared.waiting,
        ...prepared.refused.map((e) => e.conversationId),
      ]);
      if (prepared.refused.length)
        console.warn(
          `[slack] Slack refused ${prepared.refused.length} conversation(s) before an import (${[...new Set(prepared.refused.map((e) => e.code))].sort().join(', ')}); set aside for a backoff`,
        );
      imports = imports.filter((t) => !notHeld.has(t.conversationId));
    }
    let imported = { batches: 0, seen: 0, yielded: false };
    try {
      // The messages that the walk could not use are set aside also after a stop: they are of the pages that the walk
      // read whole before it, whose marks are saved past them (review M4). The page that stopped the walk noted none.
      if (imports.length) imported = await importSlackStore(db, spec, imports, o, {}, source);
    } catch (e) {
      if (stop && !o.signal.aborted) throw stop.error;
      throw e;
    }
    // The check still reports its failure.
    if (stop) throw stop.error;
    if (failure) throw failure;
    if (imported.yielded || yielded) return result({ ...imported, yielded: true });
    totals.batches += imported.batches;
    totals.seen += imported.seen;
  }

  return null;
}

/** Search selected conversations for late replies without advancing their marks yet. */
export async function sweep(c: SlackStepContext, lowerTs: string) {
  const { db, o, now, account, pace, source, turn } = c;
  const sweeps = slackConversationsToSweep(db, account.id, now(), SLACK_SWEEPS_PER_CHECK);
  let sweptFetch: SlackThreadFetch[] = [];
  let sweepOutcomes: SlackSweepOutcome[] = [];
  let sweptAt = now();
  if (sweeps.length) {
    const sweepTargets = sweeps.map((p): SlackSweepTarget => ({ conversation: p.conversationId, after_ts: p.afterTs }));
    await turn('sweep', () => source.searchThreadReplies(sweepTargets, pace, { signal: o.signal }));
    fence(db, account);
    sweptAt = now();
    const reader = source.view();
    try {
      sweepOutcomes = reader
        .sweepStates(sweeps.map((p) => p.conversationId))
        .map((x) => ({ conversationId: x.conversation_id, status: x.status, newestHit: x.newest_hit_ts || null }));
      const hits = sweeps.flatMap((p) => reader.sweepHits(p.conversationId, p.afterTs));
      // Every thread the sweep found, uncapped: which of them fit this check's reads decides whose mark may move.
      sweptFetch = sweptThreadsToFetch(
        db,
        account.id,
        hits.map((h) => ({ conversationId: h.conversation_id, replyTs: h.reply_ts, threadTs: h.thread_ts })),
        lowerTs,
        Infinity,
      );
    } finally {
      reader.close();
    }
  }
  return { sweeps, sweptFetch, sweepOutcomes, sweptAt };
}

/** Read followed and swept threads, then move marks only after their imports commit. */
export async function threadReads(c: SlackStepContext): Promise<SlackRunResult> {
  const { db, spec, o, now, account, pace, source, turn, result, totals } = c;
  /** A failed view waits for its next cadence while the rest of the check proceeds. */
  const threadViewFailed = (e: unknown): void => {
    markSlackThreadCheck(db, account.id, now());
    console.warn('[slack] followed-threads view failed:', describeSyncError(e));
  };
  // Late replies in threads older than the walk's overlap (D122): the followed-threads view and the sweep.
  const lowerTs = slackTsFromMs(slackLowerBound(db, account.id, now()));
  // Slack's own thread unreads read the view at once; the cadence brings replies the user already read in Slack.
  const threadCounts = (() => {
    const reader = source.view();
    try {
      return reader.threadCounts();
    } finally {
      reader.close();
    }
  })();
  const threadChannels =
    threadCounts?.channels.map((c) => ({
      conversationId: c.conversation_id,
      unread: c.unread_count,
      mentions: c.mention_count,
    })) ?? [];
  const threadsUnread = slackFollowedThreadsUnread(
    db,
    account.id,
    threadCounts && { hasUnreads: threadCounts.has_unreads === 1, channels: threadChannels },
  );
  // After a failure the unreads wait out the cadence too: a view that keeps failing is not re-read at every 30-second check.
  const readSince = slackTsFromMs(Math.max(slackLowerBound(db, account.id, now()), inboxReadBounds(now()).from));
  const refreshPoints = hasRecentFollowedThreads(db, account.id, readSince);
  if (
    ((threadsUnread || refreshPoints) && !slackThreadViewFailedRecently(db, account.id, now())) ||
    slackThreadCheckDue(db, account.id, now())
  ) {
    let read: SlackThreadsResult | null = null;
    try {
      // Keep incomplete content walks intact. The existing page cap also limits marker refreshes.
      const until = slackThreadsUntil(db, account.id);
      read = await turn('threads', () =>
        source.readFollowedThreads(refreshPoints && until && until > readSince ? readSince : until, pace, {
          signal: o.signal,
        }),
      );
    } catch (e) {
      // An abort, a lost session, a pause or the network being down says nothing about the view: those keep their own handling.
      if (o.signal.aborted || !isThreadViewFailure(e)) throw e;
      threadViewFailed(e);
    }
    if (read) {
      fence(db, account);
      let followed: SlackFollowedThreadRow[];
      try {
        const reader = source.view();
        try {
          followed = reader.followedThreads();
        } finally {
          reader.close();
        }
      } catch (e) {
        // The store the view wrote cannot be read (a drifted schema, a store gone): the check fails like every other
        // store read, but the view is not asked again before its cadence, so a store that stays unreadable does not
        // spawn the helper at every 30-second check.
        if (!o.signal.aborted) markSlackThreadCheck(db, account.id, now());
        throw e;
      }
      applyFollowedThreads(
        db,
        account.id,
        followed.map((t) => ({
          conversationId: t.conversation_id,
          threadTs: t.thread_ts,
          latestReply: t.latest_reply,
          lastRead: t.last_read || null,
          subscribed: t.subscribed === 1,
        })),
        { newest: read.newestLatestReply, reached: read.reached },
        now(),
      );
    }
  }
  // Threads Slack refused wait out their backoff; then their own row brings them back (slackRefusedThreadsToRetry),
  // whatever the view or the sweep says. One refused SLACK_REFUSED_SET_ASIDE times in a row no longer holds its
  // conversation's sweep mark: the row carries its retry instead.
  const threadRefusals = slackThreadRefusals(db, account.id, now());
  const waiting = (t: { conversationId: string; threadTs: string }): boolean =>
    threadRefusals.get(threadKey(t))?.waiting ?? false;
  const letGo = (t: { conversationId: string; threadTs: string }): boolean =>
    (threadRefusals.get(threadKey(t))?.count ?? 0) >= SLACK_REFUSED_SET_ASIDE;
  // Every check, not only when the view was read: a thread a check could not finish is read at the next one.
  const followedFetch = followedThreadsToFetch(db, account.id, lowerTs, Infinity).filter((t) => !waiting(t));
  const flagged = new Set(threadChannels.filter((c) => c.unread > 0 || c.mentions > 0).map((c) => c.conversationId));
  const unreadFetch = unreadFollowedThreads(db, account.id, followedFetch, flagged);
  const { sweeps, sweptFetch, sweepOutcomes, sweptAt } = await sweep(c, lowerTs);
  // Unread followed threads first, swept ones by whole conversation (a sweep's mark moves past a reply only once that
  // reply's thread is imported), then the rest; a thread left for the next check is found again (its stored
  // latest_reply, or the next sweep from the unmoved mark).
  const unreadKeys = new Set(unreadFetch.map(threadKey));
  const refusedFetch = slackRefusedThreadsToRetry(db, account.id, lowerTs, now(), Infinity);
  const fetch = planSlackThreadReads({
    unread: unreadFetch,
    swept: sweptFetch.filter((t) => !waiting(t)),
    followed: followedFetch.filter((t) => !unreadKeys.has(threadKey(t))),
    refused: refusedFetch,
    limit: SLACK_THREADS_PER_CHECK,
  });
  const fetched = new Set(fetch.map(threadKey));
  const ofSweep = (p: { conversationId: string }, ok: (t: SlackThreadFetch) => boolean): boolean =>
    sweptFetch.every((t) => t.conversationId !== p.conversationId || ok(t));
  // A conversation whose swept threads were all cut from this check keeps its mark and is swept again; one with
  // nothing to read (no new reply, unsupported, failed) is recorded now, one with replies once they are imported.
  // A thread waiting out a refusal holds the mark too, unless Slack refused it SLACK_REFUSED_SET_ASIDE times in a row.
  const whole = sweeps.filter((p) => ofSweep(p, (t) => fetched.has(threadKey(t)) || letGo(t)));
  // Held only by threads waiting out a refusal: recorded as swept with its point kept (holdSlackSweep), so it is not
  // searched again at every check while they wait, taking the sweep's slots from the other conversations.
  const held = sweeps.filter(
    (p) => !whole.includes(p) && ofSweep(p, (t) => fetched.has(threadKey(t)) || letGo(t) || waiting(t)),
  );
  // A mark moves (or is held) only after the swept threads this check reads are imported, a let-go one included.
  const sweptIn = new Set(sweptFetch.filter((t) => fetched.has(threadKey(t))).map((t) => t.conversationId));
  const markNow = whole.filter((p) => !sweptIn.has(p.conversationId));
  const markAfterImport = whole.filter((p) => sweptIn.has(p.conversationId));
  if (markNow.length) applySlackSweep(db, account.id, markNow, sweepOutcomes, sweptAt);
  const holdNow = held.filter((p) => !sweptIn.has(p.conversationId));
  if (holdNow.length) holdSlackSweep(db, account.id, holdNow, sweepOutcomes, sweptAt);
  /** Threads Slack refused in this check's replies read, and their refusals in a row after it. */
  let refusedThreads = new Map<string, number>();
  if (fetch.length) {
    const replyTargets = fetch.map((t): SlackThreadTarget => ({
      conversation: t.conversationId,
      thread_ts: t.threadTs,
      since: t.since,
    }));
    // A thread Slack refuses is reported and the read goes on (fork brief-v0.2.3): it fails nothing, and waits out its backoff.
    const threadErrors: SlackThreadError[] = [];
    const keepRefusals = (): void => {
      if (!threadErrors.length) return;
      refusedThreads = markSlackThreadsRefused(db, account.id, threadErrors, now());
      console.warn(
        `[slack] Slack refused ${threadErrors.length} thread(s) (${[...new Set(threadErrors.map((e) => e.code))].sort().join(', ')}); set aside for a backoff`,
      );
    };
    try {
      await turn('replies', () =>
        source.readThreadReplies(replyTargets, pace, {
          signal: o.signal,
          onThreadError: (e) => {
            threadErrors.push(e);
          },
        }),
      );
    } catch (e) {
      // The refusals the helper reported before the run failed (a rate pause, the network, a lost session) are kept:
      // otherwise those threads would be asked again at once, never counted, never set aside. Not after an abort or
      // a Disconnect (the account's generation moved).
      if (!o.signal.aborted && stillCurrent(db, account)) keepRefusals();
      throw e;
    }
    fence(db, account);
    keepRefusals();
    // One import target per conversation, from its earliest thread point: messages it already holds come back unchanged.
    const since = new Map<string, string>();
    for (const t of fetch) {
      const had = since.get(t.conversationId);
      if (!had || t.since < had) since.set(t.conversationId, t.since);
    }
    const threadImports = [...since].flatMap(([id, from]): SlackImportTarget[] => {
      const c = slackConversation(db, account.id, id);
      return c ? [{ conversationId: id, kind: c.kind, name: c.name, since: from }] : [];
    });
    const imported = await importSlackStore(db, spec, threadImports, o, { walk: false }, source);
    totals.batches += imported.batches;
    totals.seen += imported.seen;
    if (imported.yielded) return result({ ...totals, yielded: true });
    markSlackThreadsFetched(
      db,
      account.id,
      fetch.filter((t) => !refusedThreads.has(threadKey(t))),
    );
  }
  // A sweep's mark moves past a refused thread's reply only once Slack has refused it SLACK_REFUSED_SET_ASIDE times in a row;
  // until then the conversation is held (swept now, its point kept), like one held by threads waiting out a refusal.
  const holdsSweep = (p: { conversationId: string }): boolean =>
    sweptFetch.some(
      (t) =>
        t.conversationId === p.conversationId &&
        (refusedThreads.get(threadKey(t)) ?? SLACK_REFUSED_SET_ASIDE) < SLACK_REFUSED_SET_ASIDE,
    );
  const markAfter = markAfterImport.filter((p) => !holdsSweep(p));
  if (markAfter.length) applySlackSweep(db, account.id, markAfter, sweepOutcomes, sweptAt);
  const holdAfter = [...markAfterImport.filter(holdsSweep), ...held.filter((p) => sweptIn.has(p.conversationId))];
  if (holdAfter.length) holdSlackSweep(db, account.id, holdAfter, sweepOutcomes, sweptAt);
  const profiles = await importSlackProfilePass(c);
  if (profiles) return profiles;
  finishSlackCheck(db, account.id, account.generation, slackFirstImportDone(db, account.id), now());
  return result(totals);
}

/** Deliver profiles left due by a yielded import, even when no messages are walked this check. */
export async function importSlackProfilePass(c: SlackStepContext): Promise<SlackRunResult | null> {
  const { db, spec, o, account, source, result, totals } = c;
  if (!slackProfilesDueConversationIds(db, account.id).length) return null;
  const imported = await importSlackStore(db, spec, [], o, { walk: false }, source);
  totals.batches += imported.batches;
  totals.seen += imported.seen;
  return imported.yielded ? result({ ...totals, yielded: true }) : null;
}

/** Read only what the workspace source already holds, never a remote walk or directory. */
export function reconcileSlackChatMentionStore(
  db: Db,
  spec: SlackSourceSpec,
  o: SlackDriverOptions,
  source: SlackWorkspaceSource = o.workspaceSource,
): number {
  const account = spec.sourceAccount,
    row = slackAccount(db, account.id);
  if (!row) return 0;
  o.signal.throwIfAborted();
  let reader: SlackWorkspaceView;
  try {
    reader = source.view();
  } catch {
    return 0;
  }
  try {
    return reconcileSlackChatMentions(
      db,
      account,
      spec.storeEpoch,
      sourceRecordSignatures(db, 'slack').get(account.id) ?? '',
      (target) => {
        o.signal.throwIfAborted();
        const native = reader.chatMentionMessage(target.conversation_id, target.ts, row.user_id);
        const held = slackRepository.readStored(db, getSourceRecord(db, target.id)!)?.payload;
        if (!native || held?.source !== 'slack' || held.type !== 'message') return null;
        const name = (id: string): string | null => {
          const u = reader.user(id);
          return u?.display_name ?? u?.real_name ?? u?.name ?? null;
        };
        const payload = mapSlackMessage(native, {
          teamId: row.team_id,
          selfId: row.user_id,
          conversationId: target.conversation_id,
          conversationKind: held.conversation.kind,
          conversationName: held.conversation.name,
          members: held.conversation.members.map((m) => m.userId),
          userName: name,
          isBot: (id) => id.startsWith('B') || reader.user(id)?.is_bot === 1 || reader.user(id)?.is_app === 1,
          channelName: (id) => reader.conversation(id)?.name ?? null,
          files: reader.files(target.conversation_id, target.ts),
        });
        return payload
          ? { nativeKey: payload.nativeKey, inputHash: fingerprint(payload), mask: slackBroadcastMask(native.text) }
          : null;
      },
      (o.now ?? Date.now)(),
    );
  } finally {
    reader.close();
  }
}

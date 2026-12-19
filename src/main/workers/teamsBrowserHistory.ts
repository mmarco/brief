import { withTeamsMaintenance } from '../../shared/node/browser-session/requestTurns';
import { randomUUID } from 'node:crypto';
import type { Db } from '../../db';
import { getTeamsImportSettings } from '../../db/teams/teamsImportSettings';
import { otherTeamsAccountEnabled, teamsSourceGenerationCurrent } from '../../db/teams/teamsSourceAccounts';
import { readTeamsCache, TeamsCacheUnavailableError } from '../../connectors/teams/teamsCache';
import { runTeamsSource } from '../teamsSourceDriver';
import { TeamsStore, type TeamsBatch } from '../../db/teams/store';
import { selectDiscoveredTeams } from '../../db/teams/teamsImportSettings';
import { openTeamsMemberPage } from '../../connectors/teams/memberPage';
import { openSelfChat } from '../../connectors/teams/selfChat';
import { withTeamsIdentity, type OutlookPrincipal, type TeamsIdentity } from '../../connectors/teams/identity';
import type { TeamsReadPort } from '../../connectors/teams/connector';
import {
  HISTORY_QUERY,
  openTeamsHistoryClient,
  TEAMS_HISTORY_READ_VERSION,
  TeamsHistoryNotObservedError,
  TeamsHistoryStopError,
  type TeamsHistoryClient,
  type TeamsHistoryClientOptions,
  type TeamsHistoryMessage,
  type TeamsHistoryPageStep,
} from '../../connectors/teams/browser/client';
import {
  historyComplete,
  historyCounted,
  historyCoverage,
  historyScope,
  historyStream,
  parseHistoryCursor,
  parseHistoryPass,
  passAfter,
  passBlocks,
  serializeHistoryCursor,
  serializeHistoryPass,
  stopBlocks,
  stoppedCursor,
  streamConversation,
  type HistoryCursor,
  type HistoryStopReason,
} from '../../source/teamsHistoryStreams';
import { accountPacer, type Pacer } from '../../shared/node/browser-session/pacing';
import { abortableSleep, systemClock } from '../../shared/node/browser-session/clock';
import { teamsUnreadPositions, type StoreFacts } from '../../connectors/teams/teamsCache';
import { stablePositions, type ChatSample } from '../../connectors/teams/readPositions';
import { inboxReadBounds } from '../../shared/web/inboxDateRange';
import { reconcileTeamsReadPositions } from '../../db/teams/teamsReadPositions';
import { TEAMS_SELF_CHAT } from '../../connectors/teams/pages';
import { positionChanged, settleBaseline, UNREAD_SETTLE_MS, waitForStore } from '../../connectors/teams/readSafety';
import type { Page } from '../../shared/node/browser-session/attach';
import { outlookForTeams } from '../sources/microsoft/teamsBrowser';
import type { TeamsHistoryResult, TeamsHistoryWork } from './backfill-protocol';
import { withWorkerAccountPage } from './browserLeaseClient';

const DAY = 86_400_000;
/** The page budget of 1 history pass, over all its conversations (the default of `runTeamsSource`). */
export const HISTORY_PASS_PAGES = 50;

/** The Teams member page of 1 Teams document: its identity check and its end. */
export interface TeamsMember {
  identity(): Promise<TeamsIdentity | null>;
  close(): Promise<void>;
}

/** What the worker uses of the browser page and the clock. Tests replace them; production uses the defaults. */
export interface TeamsBrowserHistoryDeps {
  now(): number;
  principal(page: Page, work: TeamsHistoryWork, signal: AbortSignal): Promise<OutlookPrincipal>;
  member(page: Page, held: OutlookPrincipal, signal: AbortSignal): Promise<TeamsMember>;
  /**
   * The self-chat step of the cold load (`openSelfChat`): true when it opened the self-chat. False when it found no
   * unique "(You)" result or the page left the Teams origin; it clicked no result then.
   */
  selfChat(page: Page, held: OutlookPrincipal, signal: AbortSignal): Promise<boolean>;
  cache(
    page: Page,
    held: OutlookPrincipal,
    selected: string[],
    current: () => boolean,
    since: number,
  ): ReturnType<typeof readTeamsCache>;
  history(page: Page, o: TeamsHistoryClientOptions): Promise<TeamsHistoryClient>;
  pacer(accountKey: string): Pacer;
  /** The unread positions of the conversation store (`teamsUnreadPositions`, in the page). */
  positions(page: Page, args: Parameters<typeof teamsUnreadPositions>[0]): Promise<StoreFacts>;
  chatSamples(page: Page, held: OutlookPrincipal, selected: string[], from: number): Promise<ChatSample[]>;
  /** Waits `ms`; rejects when `signal` aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

/** One pace per Microsoft account for the life of this worker (`accountPacer`). */
const PACE_OWNER = {};

const DEFAULTS: TeamsBrowserHistoryDeps = {
  now: () => Date.now(),
  principal: (page, work, signal) => outlookForTeams(page, work.browser.origins, work.accountKey, signal),
  member: (page, held, signal) => openTeamsMemberPage(page, held, signal),
  selfChat: (page, held, signal) => openSelfChat(page, held, { signal }),
  cache: (page, held, selected, current, since) => readTeamsCache(page, held, selected, current, since),
  history: (page, o) => openTeamsHistoryClient(page, o),
  pacer: (accountKey) => accountPacer(PACE_OWNER, 'microsoft', accountKey),
  positions: (page, args) => page.evaluate(teamsUnreadPositions, args),
  chatSamples: async (page, held, selected, from) =>
    (
      await page.evaluate(teamsUnreadPositions, {
        tenant: held.tenant,
        objectId: held.objectId,
        ids: [],
        sampleChats: { selected, from },
      })
    ).samples ?? [],
  wait: (ms, signal) => abortableSleep(systemClock, ms, signal),
};

/** The proof prefers a test chat with more messages than 1 history page (design decision 4). */
const PROOF_MIN_MESSAGES = Number(HISTORY_QUERY.pageSize);
/** The proof's controls: up to 8 other unread chats (the reader's limit) and up to 3 channels. */
const PROOF_CONTROL_CHANNELS = 3;
/** The read-position fields of a conversation: the baseline of the test chat must hold at least 1 (design decision 4). */
const READ_HORIZON_FIELDS: ReadonlySet<string> = new Set([
  'properties.consumptionhorizon',
  'properties.consumptionHorizonBookmark',
]);

/** A stored read-safety proof older than this is proved again: the Teams client can change without a Brief update. */
export const READ_SAFETY_MAX_AGE_DAYS = 30;

/**
 * True when `value` is a stored read-safety proof (`read-safety:v<n>:<YYYY-MM-DD>`) of the current read method, made at
 * most `READ_SAFETY_MAX_AGE_DAYS` days before `now` (design decision 4).
 */
export function readSafetyCurrent(value: string | null, now: number): boolean {
  const m = /^read-safety:v(\d+):(\d{4}-\d{2}-\d{2})/.exec(value ?? '');
  if (!m || Number(m[1]) < TEAMS_HISTORY_READ_VERSION) return false;
  const provedAt = Date.parse(`${m[2]}T00:00:00.000Z`);
  return Number.isFinite(provedAt) && now - provedAt <= READ_SAFETY_MAX_AGE_DAYS * DAY;
}

/** The author id of a history message: the last segment of its `from` address (`8:orgid:<id>`). */
const authorOf = (from: string): string => from.split('/').pop() || from;

function historyOutcome(result: TeamsHistoryResult): NonNullable<TeamsHistoryResult['outcome']> {
  if (result.complete) return 'completed';
  if (result.errorCode === 'teams-waiting') return 'waiting';
  if (result.errorCode === 'teams-partial' || result.errorCode === 'teams-incomplete-page') return 'partial';
  if (result.errorCode === 'teams-history-shared-profile' || result.errorCode === 'teams-read-safety-unverified')
    return 'blocked';
  return 'interrupted';
}

export async function runTeamsBrowserHistory(
  db: Db,
  work: TeamsHistoryWork,
  signal: AbortSignal,
  lease: typeof withWorkerAccountPage = withWorkerAccountPage,
  overrides: Partial<TeamsBrowserHistoryDeps> = {},
): Promise<TeamsHistoryResult> {
  const d: TeamsBrowserHistoryDeps = { ...DEFAULTS, ...overrides };
  const { browser, accountKey, generation, selected } = work;
  const scope = new Set(selected);
  const current = () => {
    if (
      signal.aborted ||
      browser.account.provider !== 'microsoft' ||
      browser.account.accountKey !== accountKey ||
      !teamsSourceGenerationCurrent(db, accountKey, generation)
    )
      return false;
    const settings = getTeamsImportSettings(db, accountKey);
    return (
      settings.windowDays === work.windowDays &&
      (work.importAll === true ? selected.length === 0 : selected.length > 0) &&
      settings.selected.length === scope.size &&
      settings.selected.every((id) => scope.has(id))
    );
  };
  const stale = { complete: false, outcome: 'interrupted' as const, errorCode: 'teams-stale-selection' };
  if (!current()) return stale;
  let stage = 'lease';
  try {
    const result = await lease(
      { ...browser, feature: 'teams.history' },
      async (page) => {
        if (!current()) return stale;
        stage = 'identity';
        const held = await d.principal(page, work, signal);
        if (!current() || held.tenant !== work.tenant || held.address.toLowerCase() !== work.address.toLowerCase())
          return stale;
        stage = 'member';
        let member: TeamsMember | undefined = await d.member(page, held, signal);
        // The profile control can time out between local cache batches. Budget one fresh read per pass.
        // Never reuse an earlier identity or retry the batch, history request or self-chat operation.
        let retriedIdentity = false;
        const cacheIdentity = async () => {
          stage = 'cache-identity';
          try {
            return await member!.identity();
          } catch (error) {
            if (retriedIdentity || !(error instanceof Error) || error.name !== 'TimeoutError' || !current())
              throw error;
            retriedIdentity = true;
            console.warn('[teams-history] stage=cache-identity reason=timeout retry=1');
            await d.wait(350, signal);
            return current() ? member!.identity() : null;
          }
        };
        /** The identity of the current Teams document: the cache pass's, then the cold load's. */
        const activeIdentity = async (): Promise<TeamsIdentity | null> => (member ? member.identity() : null);
        try {
          if (!current() || !(await cacheIdentity())) return stale;
          const windowStart = d.now() - work.windowDays * DAY;
          const since = new Date(windowStart);
          const store = new TeamsStore(db, accountKey);
          const observedAt = d.now();
          const from = Math.max(windowStart, inboxReadBounds(observedAt).from);
          // Bracket the content read with independent samples from this same verified document.
          const sample = async () => d.chatSamples(page, held, selected, from).catch(() => []);
          const before = await sample();
          let snapshot: Awaited<ReturnType<typeof readTeamsCache>>;
          try {
            stage = 'cache';
            snapshot = await d.cache(page, held, selected, current, windowStart);
          } catch (error) {
            // A client store that an earlier history pass cleared and the client has not made again.
            if (!(error instanceof TeamsCacheUnavailableError)) throw error;
            snapshot = [];
          }
          if (!current()) return stale;
          const after = before.length ? await sample() : [];
          if (!current() || !(await cacheIdentity())) return stale;
          stage = 'save-cache';
          if (snapshot.length) {
            const conversations = snapshot.map((r) => r.conversation);
            const messages = snapshot.flatMap((r) => (scope.size && !scope.has(r.conversation.id) ? [] : r.messages));
            const stream = 'teams-cache',
              snapshotId = randomUUID();
            let offset = 0;
            const total = Math.max(conversations.length, messages.length);
            const result = await runTeamsSource(
              db,
              accountKey,
              {
                identity: cacheIdentity,
                current,
                checkpoint: (key) => store.checkpoint(key),
                streams: async () => [stream],
                page: async (_, previous) => {
                  stage = 'save-cache';
                  const batch: TeamsBatch = {
                    accountKey,
                    stream,
                    previous,
                    next: 'snapshot:' + snapshotId + ':' + offset,
                    conversations: offset < conversations.length ? conversations.slice(offset, offset + 400) : [],
                    messages: [],
                  };
                  // Store all parents before any message. A partial cache never proves loss of access.
                  if (offset >= conversations.length) {
                    const start = offset - conversations.length;
                    batch.messages = keepHeldPlacement(store, messages.slice(start, start + 400));
                    offset += batch.messages.length;
                  } else offset += batch.conversations.length;
                  return { batch, more: offset < conversations.length + messages.length, unsupported: 0 };
                },
              },
              { mode: work.mode ?? 'backfill', signal, since, maxCommittedPages: Math.ceil(total / 400) * 2 + 2 },
            );
            if (result.yielded || !current()) return stale;
            reconcileTeamsReadPositions(db, {
              accountKey,
              selected,
              observedAt,
              now: d.now,
              current,
              from,
              positions: stablePositions(before, after, observedAt),
              flags: messages.flatMap((m) =>
                typeof m.read === 'boolean' && !m.own && !m.deleted
                  ? [{ id: m.id, conversation: m.conversation, author: m.author, sentAt: m.sentAt, read: m.read }]
                  : [],
              ),
            });
            if (!current()) return stale;
            if (work.importAll)
              selectDiscoveredTeams(
                db,
                accountKey,
                conversations.map((c) => c.id),
                current,
              );
          } else if (!store.historyConversations(selected).length) {
            // No store to read and no saved catalog to continue from: as before this change.
            return { complete: false, errorCode: 'teams-incomplete-page' };
          }
          // The service read: only for a selection. An import of all conversations selects them in this run.
          if (!selected.length) return { complete: false, errorCode: 'teams-partial' };
          const scopeKey = historyScope(work.windowDays, selected);
          const startedAt = d.now();
          const cursorOf = (id: string) => parseHistoryCursor(store.checkpoint(historyStream(id)));
          // The selection rule of Settings (`historyCoverage`): selected, saved and accessible.
          const selection = () => store.historyConversations(selected).map((c) => ({ ...c, cursor: cursorOf(c.id) }));
          stage = 'coverage';
          const allComplete = () => historyCoverage(selection(), windowStart).complete;
          if (allComplete()) return { complete: true };
          // A conversation whose stop has not reached its retry time causes no cold clear (design decision 9).
          const eligible = historyCounted(selection()).filter(
            (c) => !historyComplete(c.cursor, windowStart) && !stopBlocks(c.cursor, startedAt, scopeKey),
          );
          if (!eligible.length) return { complete: false, errorCode: 'teams-waiting' };
          const lastPass = parseHistoryPass(store.checkpoint('history-pass'));
          if (passBlocks(lastPass, startedAt, scopeKey)) return { complete: false, errorCode: 'teams-waiting' };
          // The cold clear empties the Teams client stores of every Microsoft account in Brief's 1 browser profile, and
          // a worker holds only its own account's lease. While another account has Teams turned on, the cache pass alone
          // runs (design decision 9).
          if (otherTeamsAccountEnabled(db, accountKey))
            return { complete: false, errorCode: 'teams-history-shared-profile' };
          // The read-safety proof must be stored before any history read; a run without one proves it first.
          const proofNeeded = !readSafetyCurrent(store.checkpoint('read-safety'), startedAt);

          // The history pass: from the cold clear to the end of the service read.
          let progress = false;
          try {
            // The cold load: the client clears the Teams client stores, loads a fresh member page and opens the self-chat.
            stage = 'prepare-history';
            await member.close().catch(() => undefined);
            member = undefined;
            let client: TeamsHistoryClient;
            try {
              client = await withTeamsMaintenance(async () => {
                if (!current() || otherTeamsAccountEnabled(db, accountKey)) throw Error('teams-history-shared-profile');
                return d.history(page, {
                  tenant: held.tenant,
                  pacer: d.pacer(accountKey),
                  signal,
                  // The cold load, then the self-chat step: a cold page sends its properties request only after the
                  // self-chat opens (task 1.20). Without a unique "(You)" result nothing is clicked, and the pass ends as
                  // "no observed request".
                  load: async () => {
                    member = await d.member(page, held, signal);
                    if (!current() || !(await member.identity())) throw new Error('teams-stale-account');
                    if (!(await d.selfChat(page, held, signal))) throw new TeamsHistoryNotObservedError();
                  },
                });
              });
            } catch (error) {
              if (error instanceof Error && error.message === 'teams-history-shared-profile')
                return { complete: false, errorCode: 'teams-history-shared-profile' };
              if (error instanceof TeamsHistoryNotObservedError) return { complete: false, errorCode: 'teams-partial' };
              throw error;
            }
            const port = (conversation: string): TeamsReadPort => {
              const stream = historyStream(conversation);
              let steps: AsyncGenerator<TeamsHistoryPageStep, void> | undefined;
              return {
                identity: async () => (member ? member.identity() : null),
                current,
                checkpoint: (key) => store.checkpoint(key),
                streams: async () => [stream],
                page: async (key, previous) => {
                  if (streamConversation(key) !== conversation) throw new Error('teams-wrong-destination');
                  const cursor = parseHistoryCursor(previous);
                  steps ??= client.pages(conversation, {
                    since: windowStart,
                    ...(cursor?.link !== undefined ? { from: cursor.link } : {}),
                  });
                  const next = await steps.next();
                  if (next.done) throw new Error('teams-incomplete-page');
                  const step = next.value;
                  if (step.kind === 'access-denied') throw new HistoryAccessDenied();
                  return {
                    batch: historyBatch(store, held, stream, conversation, previous, cursor, step, windowStart),
                    more: !nextCursorDone(step),
                    unsupported: 0,
                  };
                },
              };
            };
            /**
             * A stop of 1 conversation: it keeps its saved position, and its cursor gets the stop with its retry time.
             * An access-denied stop also reports access loss (`accessLost`) and infers no deletion. The commit checks
             * the account and the member identity first. A stop marker is not progress.
             */
            const stopConversation = async (conversation: string, reason: HistoryStopReason): Promise<void> => {
              const stream = historyStream(conversation);
              await withTeamsIdentity(
                { provider: 'microsoft', accountKey },
                async () => (member ? member.identity() : null),
                current,
                async () => {
                  db.transaction(() => {
                    if (!current() || signal.aborted) throw new Error('teams-stale-account');
                    const previous = store.checkpoint(stream);
                    const next = stoppedCursor(parseHistoryCursor(previous), reason, d.now(), scopeKey);
                    store.commit({
                      accountKey,
                      stream,
                      previous,
                      next: serializeHistoryCursor(next),
                      conversations: [],
                      messages: [],
                      ...(reason === 'access-denied' ? { accessLost: [conversation] } : {}),
                    });
                  }).immediate();
                },
              );
            };
            if (proofNeeded) {
              if (!current() || !(await activeIdentity())) return stale;
              const proven = await proveReadSafety({
                read: (ids) =>
                  d.positions(page, {
                    tenant: held.tenant,
                    objectId: held.objectId,
                    ids,
                    minMessages: PROOF_MIN_MESSAGES,
                    now: d.now(),
                    ...(ids === null ? { among: selected } : {}),
                  }),
                wait: (ms) => d.wait(ms, signal),
                client,
                verified: async () => current() && !!(await activeIdentity()),
              });
              if (!proven) return { complete: false, errorCode: 'teams-read-safety-unverified' };
              if (!current()) return stale;
              store.putRunMarker(
                'read-safety',
                `read-safety:v${TEAMS_HISTORY_READ_VERSION}:${new Date(d.now()).toISOString().slice(0, 10)}`,
              );
            }
            stage = 'pages';
            let budget = HISTORY_PASS_PAGES;
            for (const conversation of eligible) {
              if (!current()) return stale;
              try {
                const result = await runTeamsSource(db, accountKey, port(conversation.id), {
                  mode: 'backfill',
                  since,
                  signal,
                  maxCommittedPages: budget,
                  afterCommit: () => {
                    budget -= 1;
                    progress = true;
                  },
                });
                if (result.yielded) return { complete: false, errorCode: 'teams-partial' };
              } catch (error) {
                // The observed request is gone with its Teams document: only a new cold load can observe it again, so
                // the pass ends here and keeps its progress. No conversation is at fault.
                if (error instanceof TeamsHistoryNotObservedError)
                  return { complete: false, errorCode: 'teams-partial' };
                if (!current()) return stale;
                // The driver refuses a page whose cursor repeats a saved one (`teams-cursor`): the links run in a cycle.
                const cycle = error instanceof Error && error.message === 'teams-cursor';
                if (!cycle && !(error instanceof TeamsHistoryStopError) && !(error instanceof HistoryAccessDenied))
                  throw error;
                // The conversation stops for this run and keeps its saved position; the others continue.
                await stopConversation(
                  conversation.id,
                  error instanceof HistoryAccessDenied
                    ? 'access-denied'
                    : error instanceof TeamsHistoryStopError
                      ? error.reason
                      : 'link',
                );
                if (budget < 1) return { complete: false, errorCode: 'teams-partial' };
              }
            }
            if (!current()) return stale;
            return allComplete() ? { complete: true } : { complete: false, errorCode: 'teams-partial' };
          } finally {
            // A pass with no progress delays the next one; a pass that the user stopped leaves no state.
            if (!signal.aborted && current())
              try {
                store.putRunMarker(
                  'history-pass',
                  serializeHistoryPass(passAfter(lastPass, progress, d.now(), scopeKey)),
                );
              } catch {
                // The pass state is a bound, never a reason to fail the run.
              }
          }
        } finally {
          await member?.close().catch(() => undefined);
        }
      },
      signal,
    );
    return { ...result, outcome: historyOutcome(result) };
  } catch (error) {
    if (!signal.aborted) {
      const reason =
        error instanceof Error &&
        (error.name === 'InPageCallTimeoutError' ||
          error.name === 'TimeoutError' ||
          error.message === 'in-page-call-timeout')
          ? 'timeout'
          : error instanceof Error && error.message === 'teams-unverified-account'
            ? 'identity'
            : 'interrupted';
      console.warn(`[teams-history] stage=${stage} reason=${reason}`);
    }
    return {
      complete: false,
      outcome: 'interrupted',
      errorCode:
        error instanceof Error && error.message === 'teams-unverified-account'
          ? 'teams-unverified-account'
          : 'teams-history-interrupted',
    };
  }
}

/**
 * The read-safety proof (design decision 4), after the cold load and before any other history read: waits for the
 * conversation store, chooses a selected test chat with unread messages and the controls, takes a settled baseline,
 * reads 1 page of the self-chat and of the test chat, and compares the test chat's unread position at once and after
 * `UNREAD_SETTLE_MS`. True only when no field of the test chat changed. A change also seen in a control still fails:
 * the proof cannot show that the read is safe. The proof's reads save nothing.
 */
async function proveReadSafety(o: {
  read(ids: string[] | null): Promise<StoreFacts>;
  wait(ms: number): Promise<void>;
  client: TeamsHistoryClient;
  verified(): Promise<boolean>;
}): Promise<boolean> {
  if (!(await waitForStore(() => o.read(null), o.wait)).ready) return false; // store-not-ready
  const facts = await o.read(null);
  const test = facts.chat;
  if (!test) return false; // no selected conversation with unread messages
  const channels = [facts.channel, ...(facts.controls?.channels ?? [])].filter((id): id is string => !!id);
  const ids = [...new Set([test, ...(facts.controls?.chats ?? []), ...channels.slice(0, PROOF_CONTROL_CHANNELS)])];
  const baseline = await settleBaseline(ids, (list) => o.read(list), o.wait);
  if (!baseline.settled) return false; // store-not-settled
  const before = baseline.last.picks[test] ?? [];
  // The reader also finds other unread fields (`isRead`, retention horizons). Only a read-horizon field is the read
  // position, so the baseline must hold one.
  if (!before.some((field) => READ_HORIZON_FIELDS.has(field.path))) return false;
  if (!(await o.verified())) throw new Error('teams-unverified-account');
  try {
    for (const conversation of [TEAMS_SELF_CHAT, test])
      if ((await o.client.read(conversation)).kind !== 'page') return false;
  } catch (error) {
    if (error instanceof TeamsHistoryStopError) return false;
    throw error;
  }
  const atOnce = await o.read(ids);
  if (positionChanged(before, atOnce.picks[test] ?? [])) return false;
  await o.wait(UNREAD_SETTLE_MS);
  const settled = await o.read(ids).catch(() => null);
  return !!settled && !positionChanged(before, settled.picks[test] ?? []);
}

/** Teams answered 403 for a conversation: its stream ends for the run, and the run reports access loss. */
class HistoryAccessDenied extends Error {
  constructor() {
    super('teams-history-access-denied');
    this.name = 'HistoryAccessDenied';
  }
}

/**
 * The cache pass keeps the saved parent and time of a held message, as the history read does (`historyBatch`). The
 * history answer gives the compose time and the cache gives the arrival time, so a message that the history read saved
 * first would otherwise look moved to the store (`teams-message-moved`) on every cache pass.
 */
function keepHeldPlacement(store: TeamsStore, messages: TeamsBatch['messages']): TeamsBatch['messages'] {
  const ids = new Map<string, string[]>();
  for (const m of messages) ids.set(m.conversation, [...(ids.get(m.conversation) ?? []), m.id]);
  const placement = new Map(
    [...ids].map(([conversation, list]) => [conversation, store.heldPlacement(conversation, list)]),
  );
  return messages.map((m) => {
    const saved = placement.get(m.conversation)?.get(m.id);
    return saved ? { ...m, parent: saved.parent, sentAt: saved.sentAt } : m;
  });
}

/** `done` of the cursor after `step`: an answer without an older-page link is the first message (origin). */
function nextCursorDone(step: Extract<TeamsHistoryPageStep, { kind: 'page' }>): HistoryCursor['done'] {
  return step.older === undefined ? 'origin' : step.done;
}

/**
 * The batch of 1 history page: its messages in the window (a deletion, and the root post of a reply in the window, are
 * kept as the cache pass keeps them) and the next cursor. A message that the account already holds keeps its saved
 * parent and time: the history answer does not carry the cache's reply-chain evidence. It also keeps its saved
 * mentions, self mention, files and reactions: no recorded history shape names them. A message that only the history
 * read knows has none of them.
 */
function historyBatch(
  store: TeamsStore,
  held: OutlookPrincipal,
  stream: string,
  conversation: string,
  previous: string | null,
  cursor: HistoryCursor | null,
  step: Extract<TeamsHistoryPageStep, { kind: 'page' }>,
  windowStart: number,
): TeamsBatch {
  const roots = new Set(step.messages.filter((m) => m.sentAt >= windowStart && m.root).map((m) => m.root));
  const kept = step.messages.filter((m) => m.deleted || m.sentAt >= windowStart || roots.has(m.id));
  const placement = store.heldPlacement(
    conversation,
    kept.map((m) => m.id),
  );
  // The history answer carries no mentions, files or reactions in a recorded shape: a held message keeps its saved ones.
  const details = store.heldDetails(
    conversation,
    kept.map((m) => m.id),
  );
  const times = kept.map((m) => placement.get(m.id)?.sentAt ?? m.sentAt).filter(Number.isFinite);
  const oldest = [...(cursor?.oldest !== undefined ? [cursor.oldest] : []), ...times];
  const done = nextCursorDone(step);
  const next: HistoryCursor = {
    v: 1,
    ...(done !== 'origin' && step.older !== undefined ? { link: step.older } : {}),
    ...(oldest.length ? { oldest: Math.max(0, Math.min(...oldest)) } : {}),
    ...(done ? { done } : {}),
    ...(done === 'window' ? { start: windowStart } : {}),
  };
  // The verified member's own author id: its messages are outgoing, as in the cache pass.
  const actor = '8:orgid:' + held.objectId;
  return {
    accountKey: held.accountKey,
    stream,
    previous,
    next: serializeHistoryCursor(next),
    conversations: [],
    messages: kept.map((m: TeamsHistoryMessage) => {
      const saved = placement.get(m.id);
      const author = authorOf(m.author);
      return {
        id: m.id,
        conversation,
        author,
        own: author === actor,
        body: m.body,
        sentAt: saved?.sentAt ?? m.sentAt,
        revision: m.revision,
        parent: saved ? saved.parent : (m.root ?? null),
        deleted: m.deleted,
        mentions: [],
        files: [],
        reactions: [],
        ...details.get(m.id),
      };
    }),
  };
}

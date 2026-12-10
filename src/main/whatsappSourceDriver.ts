/**
 * Shared worker/in-process WhatsApp source driver (add-whatsapp-source, add-browser-session-sources task 9.3). The
 * backfill worker runs it for every step; main's in-process arm (BRIEF_BACKFILL_IN_PROCESS=1) runs the same code. The
 * account's WhatsApp Web page is the source (`WhatsappSourceClient`, passed by sourceDispatch).
 *
 *   messages: read the chats that changed since the committed chat marks, in small batches ─▶ each batch accepted
 *             (committed) before the next ─▶ walk completion (fenced)
 *   history:  per chat short of the window, load older messages (bounded), record coverage, then import what arrived
 *   files:    download pending media one at a time into source-files/whatsapp
 *
 * One operation per account at a time: main's run slot serializes them.
 */
import { noteRunActivity } from '../shared/node/runActivity';
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { dueSetAside, SET_ASIDE_RETRY_LIMIT, setAsideKeys } from '../db/source/sourceSetAside';
import { ItemFaultTally } from '../connectors/shared/itemGuard';
import type { SetAsideKind } from '../source/itemErrors';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { whatsappRecordStates, whatsappRepository, whatsappStoredPayload } from '../db/whatsapp/whatsapp';
import {
  chatCoverage,
  finishWhatsappWalk,
  whatsappAccountCoverage,
  setChatCoverage,
  type WhatsappSourceAccount,
} from '../db/whatsapp/whatsappAccounts';
import type { WhatsappStarredRow } from '../connectors/whatsapp/rows';
import { WhatsappError } from '../connectors/whatsapp/errors';
import type { WhatsappSourceClient, WhatsappSourceView } from '../connectors/whatsapp/source-client';
import {
  parseWhatsappWebCheckpoint,
  WHATSAPP_WEB_STREAM,
  WhatsappWebConnector,
} from '../connectors/whatsapp/web-connector';
import { requireSource, type SourceEnvelope } from '../source/contract';
import type { RunBackfillResult, WhatsappSourceSpec } from './workers/backfill-protocol.js';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import { downloadWhatsappFiles } from './storage/whatsappFileStore';
import type { SourceFileHooks } from './storage/sourceFileStore';
import { deferOlderWhatsappFiles, type WhatsappFileJob } from '../db/whatsapp/whatsappFiles';
import { publishWhatsappChatPreferences } from '../db/whatsapp/whatsappChatPreferences';
import { clearWhatsappGroupJidNames, publishWhatsappGroupNames } from '../db/whatsapp/whatsappGroupNames';
import {
  observeWhatsappStars,
  publishWhatsappStarred,
  whatsappStarredFact,
  type WhatsappStarredFact,
} from '../db/whatsapp/whatsappStarred';

const DAY = 86_400_000;
/** Chats asked for older history per scheduled dispatch, and per Connect. */
export const HISTORY_CHATS_PER_DISPATCH = 2;
export const HISTORY_CHATS_PER_CONNECT = 20;
/** `history backfill --requests` per chat per run (500 messages each). */
export const HISTORY_REQUESTS_PER_CHAT = 2;

export type { WhatsappSourceSpec } from './workers/backfill-protocol.js';

export interface WhatsappRunResult extends RunBackfillResult {
  walkComplete: boolean;
  /** The page did not load this run; what earlier reads brought was still imported. */
  unreachable?: boolean;
  /** The last page read left due chats, so the module reads the next batch at once. */
  moreDue?: boolean;
}

export interface WhatsappDriverOptions {
  signal: AbortSignal;
  region: string;
  filesRoot: string;
  now?: () => number;
  maxCommittedPages?: number;
  pageSize?: number;
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  /** Crash-test seams around a download's write and publication; never set by main. */
  fileHooks?: SourceFileHooks<WhatsappFileJob>;
  /** The account's reads (add-browser-session-sources D14): the account's page source, or a test's fake. */
  source: WhatsappSourceClient;
  /** The most due chats that one page read opens before its import commits them. Default `WHATSAPP_CHATS_PER_READ`. */
  chatsPerRead?: number;
  /**
   * True after the run was asked to give the page back (`runYieldingBrowserWork`), for example for a waiting write. An
   * older-history step then asks the phone for no next chat: it imports what the asked chats brought and yields.
   */
  yieldAsked?: () => boolean;
}

/**
 * The most due chats that one page read opens before the import commits them (real account, 2026-12-06: 1 chat takes
 * about 4.5 s). A small batch commits within a turn on the page, so a yield never loses the chats that were read.
 */
export const WHATSAPP_CHATS_PER_READ = 10;

function fence(db: Db, account: WhatsappSourceAccount): void {
  const c = getSourceConnection(db, account.id);
  requireSource(c.enabled && c.generation === account.generation, 'stale-whatsapp-request');
}

/** The whole starred table as facts, and how many rows were malformed (a walk with any clears no star). */
async function readStarred(
  reader: WhatsappSourceView,
  signal: AbortSignal,
): Promise<{ stars: WhatsappStarredFact[]; malformed: number }> {
  const stars: WhatsappStarredFact[] = [];
  let malformed = 0;
  let key: { chatJid: string; msgId: string } | null = null;
  for (;;) {
    signal.throwIfAborted();
    const page: WhatsappStarredRow[] = reader.starredMessages(key, 500) ?? [];
    if (!page.length) return { stars, malformed };
    for (const row of page) {
      const fact = whatsappStarredFact(row);
      if (fact) stars.push(fact);
      else malformed += 1;
    }
    const last: WhatsappStarredRow = page.at(-1)!;
    key = { chatJid: last.chat_jid, msgId: last.msg_id };
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function importStore(
  db: Db,
  spec: WhatsappSourceSpec,
  source: WhatsappSourceClient,
  o: WhatsappDriverOptions,
  aside: { due?: ReadonlySet<string>; dueChats?: ReadonlySet<string> } = {},
): Promise<{ batches: number; seen: number; yielded: boolean; walkComplete: boolean; moreDue: boolean }> {
  const account = spec.sourceAccount;
  const now = o.now ?? Date.now;
  const reader = source.view();
  const stream = WHATSAPP_WEB_STREAM;
  // Due chats that the last page read left keep the check open: the pass ends without its terminal batch. Before any
  // read in this worker, only the first walk stays open.
  const left = reader.dueLeft?.() ?? null;
  // A due set-aside chat that the chat list of this read no longer has leaves the list with the first batch.
  const listed = new Set(reader.pageChats().map((chat) => chat.jid));
  const gone = [...(aside.dueChats ?? [])].filter((jid) => !listed.has(jid));
  const partial = left === null ? firstWalk(db, spec) : left > 0;
  const ports = {
    progress: () => ({
      checkpoint: sourceCheckpoint(db, account.id, stream),
      sequence: getSourceConnection(db, account.id).last_sequence,
    }),
    states: (keys: readonly string[]) => whatsappRecordStates(db, account.id, keys),
    storedPayload: (key: string) => whatsappStoredPayload(db, account.id, key),
    setAsideKeys: (kind: SetAsideKind) => setAsideKeys(db, account.id, kind),
  };
  let walkComplete = false;
  try {
    const walk = await runSourceStream({
      db,
      account,
      stream,
      repositories: { whatsapp: whatsappRepository },
      limits: { records: 2000, bytes: 32 * 1024 * 1024 },
      staleCode: 'stale-whatsapp-request',
      connector: (operationId) =>
        new WhatsappWebConnector({
          view: reader,
          accountId: account.id,
          generation: account.generation,
          operationId,
          region: o.region,
          ownJid: spec.ownJid,
          ownLid: spec.ownLid ?? null,
          epoch: spec.storeEpoch,
          days: spec.backfillDays,
          signal: o.signal,
          now,
          ports,
          ...(partial ? { partial: true } : {}),
          ...(aside.due ? { due: aside.due } : {}),
          ...(gone.length ? { gone } : {}),
        }),
      onAccepted: (envelope) => {
        if (envelope.type === 'batch' && envelope.terminal) walkComplete = true;
      },
      // The first empty envelope only saves the pass boundary; it does not consume the budget.
      consumesBudget: (_envelope, index) => index > 1,
      signal: o.signal,
      now,
      ...budgetAndBarriers(o),
    });
    if (walkComplete) finishWhatsappWalk(db, account.id, account.generation, now());
    let after = '';
    for (;;) {
      o.signal.throwIfAborted();
      const preferences = reader.chatPreferences(after, 500);
      if (!preferences.length) break;
      publishWhatsappChatPreferences(db, account, spec.storeEpoch, preferences, now(), o.signal.aborted);
      after = preferences.at(-1)!.jid;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    // Group chat names come from the source's group subjects, so a stored name, or a rename with no new message, is corrected.
    after = '';
    for (;;) {
      o.signal.throwIfAborted();
      const names = reader.groupNames(after, 500);
      if (!names.length) break;
      publishWhatsappGroupNames(db, account, spec.storeEpoch, names, o.signal.aborted);
      after = names.at(-1)!.jid;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    // Starred messages (consolidate-inbox-filters, Decision 10): every page, then one publish. A source that cannot
    // tell stars leaves them unknown; an abort, error or malformed row publishes nothing.
    if (reader.starsAvailable) {
      const { stars, malformed } = await readStarred(reader, o.signal);
      // A fixed code and a count only: no JID, message id or value reaches the log.
      if (malformed) console.warn(`[whatsapp] starred facts not published: malformed-starred-row n=${malformed}`);
      else
        requireSource(
          publishWhatsappStarred(db, {
            accountId: account.id,
            generation: account.generation,
            storeEpoch: spec.storeEpoch,
            rows: stars,
            aborted: o.signal.aborted,
            now: now(),
          }) === 'published',
          'stale-whatsapp-request',
        );
    }
    // A source that shows stars only on read messages (WhatsApp Web): the stars of the messages that reads brought. A
    // message that no read brought keeps its stored star.
    const observed = reader.starObservations?.() ?? [];
    if (observed.length > 0)
      requireSource(
        observeWhatsappStars(db, {
          accountId: account.id,
          generation: account.generation,
          storeEpoch: spec.storeEpoch,
          observed,
          aborted: o.signal.aborted,
          now: now(),
        }) === 'published',
        'stale-whatsapp-request',
      );
    clearWhatsappGroupJidNames(db, account, spec.storeEpoch, o.signal.aborted);
    deferOlderWhatsappFiles(db, account.id, now());
    return {
      batches: walk.batchesProcessed,
      seen: walk.seen,
      yielded: walk.yielded,
      walkComplete,
      moreDue: left !== null && left > 0,
    };
  } finally {
    reader.close();
  }
}

/**
 * Ask the phone for older history of the chats that stop short of the window. True when the run was asked to yield
 * and the step left chats unasked: each chat is a safe point, and a later turn asks the chats that are left.
 */
async function historyStep(
  db: Db,
  spec: WhatsappSourceSpec,
  source: WhatsappSourceClient,
  o: WhatsappDriverOptions,
): Promise<boolean> {
  const account = spec.sourceAccount;
  const now = (o.now ?? Date.now)();
  // The window start frozen at link time: recomputing it from now would let a chat count as reached only because days passed.
  const lower = whatsappAccountCoverage(db, account.id)?.lower_bound ?? now - spec.backfillDays * DAY;
  const reader = source.view();
  let spans: Array<{ chat_jid: string; oldest: number; newest: number }>;
  try {
    spans = reader.chatSpans();
  } finally {
    reader.close();
  }
  const candidates: Array<{ chat: string; newest: number }> = [];
  for (const span of spans) {
    const oldestMs = span.oldest * 1000;
    const row = chatCoverage(db, account.id, span.chat_jid);
    if (oldestMs <= lower) {
      if (row?.state !== 'reached')
        setChatCoverage(db, account.id, span.chat_jid, 'reached', { oldestAt: oldestMs, now });
      continue;
    }
    if (!row) setChatCoverage(db, account.id, span.chat_jid, 'pending', { oldestAt: oldestMs, now });
    const state = row?.state ?? 'pending';
    if (state === 'exhausted' || state === 'reached') continue;
    if (state === 'unanswered' && row?.next_attempt_at && row.next_attempt_at > now) continue;
    candidates.push({ chat: span.chat_jid, newest: span.newest });
  }
  candidates.sort((a, b) => b.newest - a.newest || a.chat.localeCompare(b.chat));
  for (const { chat } of candidates.slice(0, spec.historyChats ?? HISTORY_CHATS_PER_DISPATCH)) {
    o.signal.throwIfAborted();
    // A waiting write may end the turn early (owner decision 2026-12-08): no next chat is asked.
    if (o.yieldAsked?.()) return true;
    fence(db, account);
    let outcome: Awaited<ReturnType<WhatsappSourceClient['olderHistory']>> | undefined;
    let errorCode: string | undefined;
    // Settings says the import waits on the user's phone while it answers (show-import-progress D5).
    noteRunActivity({ accountId: account.id, slowReason: 'waiting-on-phone' });
    try {
      outcome = await source.olderHistory(chat, HISTORY_REQUESTS_PER_CHAT, { signal: o.signal });
    } catch (e) {
      if (o.signal.aborted) throw e;
      if (!(e instanceof WhatsappError)) throw e;
      errorCode = e.code;
    }
    const after = source.view();
    let oldestMs: number | null = null;
    try {
      oldestMs = (after.chatSpans().find((s) => s.chat_jid === chat)?.oldest ?? NaN) * 1000;
    } finally {
      after.close();
    }
    if (!Number.isFinite(oldestMs)) oldestMs = null;
    const reached = oldestMs !== null && oldestMs <= lower;
    // Only the phone saying there is nothing older ends a chat for good; an empty answer is retried with backoff.
    if (!reached && !errorCode && outcome?.stop === 'no-messages-returned') errorCode = 'whatsapp-history-empty';
    // A request with an error code is tried again with backoff. Its code tells what the row counts it as: a chat that
    // could not be read (`whatsapp-history-unavailable`) or that waits until it is read (`whatsapp-chat-unread`) does not
    // wait for the phone (make-source-imports-resilient 10.5, `whatsappHistorySummary`).
    const state = reached ? 'reached' : errorCode ? 'unanswered' : outcome?.stop ? 'exhausted' : 'pending';
    setChatCoverage(db, account.id, chat, state, { oldestAt: oldestMs, now, errorCode: errorCode ?? null });
    noteRunActivity({ accountId: account.id, clearSlow: true });
  }
  return false;
}

export function runWhatsappSpec(
  db: Db,
  spec: WhatsappSourceSpec,
  o: WhatsappDriverOptions,
): Promise<WhatsappRunResult> {
  // Messages and history both import; downloads never touch records and run beside them.
  const slot = spec.step === 'files' ? `${spec.sourceAccount.id}:files` : spec.sourceAccount.id;
  return runExclusive(db, slot, 'whatsapp-import-already-running', () => runPageStep(db, spec, o));
}

/** Chats a page reconciliation reads again per check: the ones read longest ago. */
export const WHATSAPP_REVISIT_CHATS = 3;

/** The page's change point for a check: the committed chat marks, and the chats a reconciliation reads again. */
function pageSyncPoint(
  db: Db,
  spec: WhatsappSourceSpec,
  now: number = Date.now(),
): { marks: Map<string, string>; revisit: string[]; since: number } {
  const cp = parseWhatsappWebCheckpoint(sourceCheckpoint(db, spec.sourceAccount.id, WHATSAPP_WEB_STREAM));
  const current = cp && cp.epoch === spec.storeEpoch && cp.days === spec.backfillDays ? cp : null;
  const chats = Object.entries(current?.chats ?? {});
  return {
    // The history window: the walk opens no chat below 4 chats in a row with no message since then.
    since: now - spec.backfillDays * 86_400_000,
    // A pending outgoing row can gain an acknowledgement without changing the chat list mark. Keep it due after a
    // restart; the browser client paces repeated reads of a held pending row within this process.
    marks: new Map(chats.filter(([, c]) => c.pendingAck !== true).map(([jid, c]) => [jid, c.mark])),
    revisit: spec.reconcile
      ? chats
          .sort((a, b) => a[1].visited - b[1].visited || a[0].localeCompare(b[0]))
          .slice(0, WHATSAPP_REVISIT_CHATS)
          .map(([jid]) => jid)
      : [],
  };
}

/**
 * One step (add-browser-session-sources task 9.3): the account's WhatsApp Web page through the source that
 * sourceDispatch passes. A check reads the chats that changed since the committed chat marks (and, for a
 * reconciliation, the chats read longest ago), then imports what it read.
 */
async function runPageStep(db: Db, spec: WhatsappSourceSpec, o: WhatsappDriverOptions): Promise<WhatsappRunResult> {
  const started = Date.now();
  const account = spec.sourceAccount;
  fence(db, account);
  const source = o.source;
  const result = (r: {
    batches?: number;
    seen?: number;
    yielded?: boolean;
    walkComplete?: boolean;
    unreachable?: boolean;
    moreDue?: boolean;
  }): WhatsappRunResult => ({
    batchesProcessed: r.batches ?? 0,
    contentSeen: r.seen ?? 0,
    contactsSeen: 0,
    durationMs: Date.now() - started,
    walkComplete: r.walkComplete ?? false,
    ...(r.yielded ? { yielded: true } : {}),
    ...(r.moreDue ? { moreDue: true } : {}),
    ...(r.unreachable
      ? {
          unreachable: true,
          accountOutcomes: [
            {
              accountId: account.id,
              generation: account.generation,
              state: 'failed' as const,
              errorCode: 'whatsapp-unreachable',
            },
          ],
        }
      : {}),
  });
  if (spec.step === 'files') {
    // Media of held messages through the page (task 9.4), one at a time, fenced by the generation.
    await downloadWhatsappFiles(db, o.filesRoot, source.media, account.id, account.generation, o.signal, {
      hooks: o.fileHooks ?? {},
      maxJobs: spec.maxFileJobs,
      now: o.now ?? Date.now,
    });
    return result({});
  }
  if (spec.step === 'history') {
    // Older history on request (task 9.4): the chats short of the window load older messages through the page.
    const stoppedEarly = await historyStep(db, spec, source, o);
    // Only a check that leaves no due chat completes the first walk (importStore keeps the pass open). A step that a
    // waiting write ended early still imports what its asked chats brought, and says that it yielded, so the
    // scheduler asks the chats that are left later.
    const imported = await importStore(db, { ...spec, reconcile: false }, source, o);
    return result({
      ...imported,
      walkComplete: false,
      moreDue: false,
      yielded: imported.yielded || stoppedEarly,
    });
  }
  let unreachable = false;
  if (spec.sync === false) return result({ ...(await importStore(db, spec, source, o)), unreachable });
  // The due chats in batches: each read opens at most `chatsPerRead` chats and its import commits them before the next
  // read. The walk completes only with the batch that leaves no due chat behind. A run with a page budget (1 page for
  // each dispatch) reads 1 batch, and its result says when more chats are due, so the module reads the next batch.
  let batches = 0;
  let seen = 0;
  // 1 tally for the run's reads (make-source-imports-resilient D2, D7): many chats that do not open, or many message
  // rows of another form, stop the account.
  const tally = new ItemFaultTally();
  // The retry of the set-aside items (D6): a due chat, and the chat of a due message, are read again first. The due
  // items are looked at, not taken: an item whose chat this check does not open keeps its turn, and each chat that it
  // opens writes the entries of its items (review S6).
  const dueItems = dueSetAside(db, account.id, (o.now ?? Date.now)(), SET_ASIDE_RETRY_LIMIT);
  const due = new Set(dueItems.map((item) => item.key));
  const retry = dueItems.flatMap((item) =>
    item.kind === 'chat' ? [item.key] : item.containerKey ? [item.containerKey] : [],
  );
  const dueChats = new Set(dueItems.flatMap((item) => (item.kind === 'chat' ? [item.key] : [])));
  // A set-aside chat that is not due is not opened again before its wait ends (review S8).
  const asideChats = setAsideKeys(db, account.id, 'chat');
  const open = (chat: { jid: string }): boolean => !asideChats.has(chat.jid) || dueChats.has(chat.jid);
  for (let read = 0; ; read++) {
    let more = 0;
    let opened = 0;
    try {
      const point = pageSyncPoint(db, spec);
      const synced = await source.sync({
        signal: o.signal,
        marks: point.marks,
        // The chats of a reconciliation and of the retry are read again once, in the first batch.
        revisit: read === 0 ? [...new Set([...retry, ...point.revisit])] : [],
        maxChats: o.chatsPerRead ?? WHATSAPP_CHATS_PER_READ,
        tally,
        open,
      });
      more = synced.more;
      opened = synced.opened;
    } catch (e) {
      if (o.signal.aborted) throw e;
      // The page did not load: what earlier reads brought is still imported, and the check is not complete.
      if (e instanceof WhatsappError && e.code === 'whatsapp-unreachable') unreachable = true;
      else throw e;
    }
    fence(db, account);
    // Counts only: never a chat name or id.
    if (!unreachable) console.log(`[whatsapp] chats read: ${opened}, due left: ${more}`);
    // A batch that opened no chat leaves no due chat for this check (`dueLeft`): those chats are due at the next check.
    const imported = await importStore(db, spec, source, o, {
      due,
      ...(read === 0 && !unreachable ? { dueChats } : {}),
    });
    batches += imported.batches;
    seen += imported.seen;
    if (!imported.moreDue || imported.yielded || unreachable || o.maxCommittedPages !== undefined)
      return result({ ...imported, batches, seen, unreachable });
  }
}

/** The account's first walk is still open: no check has left 0 due chats since the walk began. */
function firstWalk(db: Db, spec: WhatsappSourceSpec): boolean {
  const cp = parseWhatsappWebCheckpoint(sourceCheckpoint(db, spec.sourceAccount.id, WHATSAPP_WEB_STREAM));
  return !cp || cp.epoch !== spec.storeEpoch || cp.days !== spec.backfillDays || cp.phase === 'walk';
}

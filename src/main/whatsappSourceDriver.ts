import { fixtureHelperOptions } from './devFixturePort.js';
/**
 * Shared worker/in-process WhatsApp source driver (add-whatsapp-source). The
 * backfill worker runs it for every step; main's in-process arm
 * (BRIEF_BACKFILL_IN_PROCESS=1) runs the same code.
 *
 *   messages: wacli sync --once (offline is fine) ─▶ open wacli.db read-only,
 *             verify the pinned schema ─▶ walk + reconcile, each page accepted
 *             (committed) before the next ─▶ walk completion (fenced)
 *   history:  per chat short of the window, ask the phone for older messages
 *             (bounded), record coverage, then import what arrived
 *   files:    download pending media one at a time into source-files/whatsapp
 *
 * One helper operation per account at a time: main's run slot serializes
 * them, and wacli's own store lock backs that up (a held lock yields).
 */
import { noteRunActivity } from '../shared/node/runActivity';
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { whatsappRecordStates, whatsappRepository, whatsappStoredPayload } from '../db/whatsapp/whatsapp';
import {
  chatCoverage,
  finishWhatsappWalk,
  whatsappAccountCoverage,
  markWhatsappLinkLost,
  setChatCoverage,
  type WhatsappSourceAccount,
} from '../db/whatsapp/whatsappAccounts';
import {
  WhatsappSourceConnector,
  WHATSAPP_RECONCILE_STREAM,
  WHATSAPP_SOURCE_STREAM,
} from '../connectors/whatsapp/source-connector';
import { WacliStoreReader, type WacliStarredRow } from '../connectors/whatsapp/store-reader';
import { WacliClient, WacliError, WhatsappLinkLostError, type WacliSpawnFn } from '../connectors/whatsapp/wacli-client';
import { requireSource, SourceContractError, type SourceEnvelope } from '../source/contract';
import type { RunBackfillResult, WhatsappSourceSpec } from './workers/backfill-protocol.js';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import { downloadWhatsappFiles } from './storage/whatsappFileStore';
import { whatsappStoreOwnership } from './workers/whatsappWorkOwnership';
import type { SourceFileHooks } from './storage/sourceFileStore';
import { deferOlderWhatsappFiles, type WhatsappFileJob } from '../db/whatsapp/whatsappFiles';
import { publishWhatsappChatPreferences } from '../db/whatsapp/whatsappChatPreferences';
import { clearWhatsappGroupJidNames, publishWhatsappGroupNames } from '../db/whatsapp/whatsappGroupNames';
import { publishWhatsappStarred, whatsappStarredFact, type WhatsappStarredFact } from '../db/whatsapp/whatsappStarred';

const DAY = 86_400_000;
/** Chats asked for older history per scheduled dispatch, and per Connect. */
export const HISTORY_CHATS_PER_DISPATCH = 2;
export const HISTORY_CHATS_PER_CONNECT = 20;
/** `history backfill --requests` per chat per run (500 messages each). */
export const HISTORY_REQUESTS_PER_CHAT = 2;

export type { WhatsappSourceSpec } from './workers/backfill-protocol.js';

export interface WhatsappRunResult extends RunBackfillResult {
  walkComplete: boolean;
  /** The helper could not reach WhatsApp this run; the store was still read. */
  unreachable?: boolean;
}

export interface WhatsappDriverOptions {
  signal: AbortSignal;
  region: string;
  filesRoot: string;
  spawnFn?: WacliSpawnFn;
  now?: () => number;
  maxCommittedPages?: number;
  pageSize?: number;
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  /** Crash-test seams around a download's write and publication; never set by main. */
  fileHooks?: SourceFileHooks<WhatsappFileJob>;
}

function fence(db: Db, account: WhatsappSourceAccount): void {
  const c = getSourceConnection(db, account.id);
  requireSource(c.enabled && c.generation === account.generation, 'stale-whatsapp-request');
}

function openReader(storeDir: string): WacliStoreReader {
  try {
    return WacliStoreReader.open(storeDir);
  } catch (e) {
    throw new SourceContractError((e as { code?: string }).code ?? 'whatsapp-store-unreadable');
  }
}

/** A revoked device stops this account's acquisition; the caller shows Link again. */
function onHelperError(db: Db, account: WhatsappSourceAccount, storeEpoch: string, e: unknown): never {
  if (e instanceof WhatsappLinkLostError || (e instanceof WacliError && e.code === 'whatsapp-not-linked')) {
    markWhatsappLinkLost(db, account.id, storeEpoch);
    throw new WhatsappLinkLostError();
  }
  throw e;
}

/** The whole starred table as facts, and how many rows were malformed (a walk with any clears no star). */
async function readStarred(
  reader: WacliStoreReader,
  signal: AbortSignal,
): Promise<{ stars: WhatsappStarredFact[]; malformed: number }> {
  const stars: WhatsappStarredFact[] = [];
  let malformed = 0;
  let key: { chatJid: string; msgId: string } | null = null;
  for (;;) {
    signal.throwIfAborted();
    const page: WacliStarredRow[] = reader.starredMessages(key, 500) ?? [];
    if (!page.length) return { stars, malformed };
    for (const row of page) {
      const fact = whatsappStarredFact(row);
      if (fact) stars.push(fact);
      else malformed += 1;
    }
    const last: WacliStarredRow = page.at(-1)!;
    key = { chatJid: last.chat_jid, msgId: last.msg_id };
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function importStore(
  db: Db,
  spec: WhatsappSourceSpec,
  o: WhatsappDriverOptions,
): Promise<{ batches: number; seen: number; yielded: boolean; walkComplete: boolean }> {
  const account = spec.sourceAccount;
  const now = o.now ?? Date.now;
  const stream = spec.reconcile ? WHATSAPP_RECONCILE_STREAM : WHATSAPP_SOURCE_STREAM;
  const reader = openReader(spec.storeDir);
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
        new WhatsappSourceConnector({
          reader,
          accountId: account.id,
          generation: account.generation,
          operationId,
          region: o.region,
          ownJid: spec.ownJid,
          ownLid: spec.ownLid ?? reader.ownLid(),
          epoch: spec.storeEpoch,
          days: spec.backfillDays,
          signal: o.signal,
          now,
          ...(spec.reconcile ? { reconcile: true } : {}),
          ...(o.pageSize ? { pageSize: o.pageSize } : {}),
          ports: {
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, stream),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
            states: (keys) => whatsappRecordStates(db, account.id, keys),
            storedPayload: (key) => whatsappStoredPayload(db, account.id, key),
          },
        }),
      onAccepted: (envelope) => {
        if (envelope.type === 'batch' && envelope.terminal) walkComplete = true;
      },
      // The first empty envelope only saves the pass boundary; it does not consume the budget.
      consumesBudget: (_envelope, index) => index > 1,
      signal: o.signal,
      ...budgetAndBarriers(o),
    });
    if (walkComplete && !spec.reconcile) finishWhatsappWalk(db, account.id, account.generation, now());
    let after = '';
    for (;;) {
      o.signal.throwIfAborted();
      const preferences = reader.chatPreferences(after, 500);
      if (!preferences.length) break;
      publishWhatsappChatPreferences(db, account, spec.storeEpoch, preferences, now(), o.signal.aborted);
      after = preferences.at(-1)!.jid;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    // Group chat names come from wacli's groups rows, so a name stored before the fix, or a rename with no new message, is corrected.
    after = '';
    for (;;) {
      o.signal.throwIfAborted();
      const names = reader.groupNames(after, 500);
      if (!names.length) break;
      publishWhatsappGroupNames(db, account, spec.storeEpoch, names, o.signal.aborted);
      after = names.at(-1)!.jid;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    // Starred messages (consolidate-inbox-filters, Decision 10): every page, then one publish. A store without
    // wacli's starred table leaves the stars unknown; an abort, error or malformed row publishes nothing.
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
    clearWhatsappGroupJidNames(db, account, spec.storeEpoch, o.signal.aborted);
    deferOlderWhatsappFiles(db, account.id, now());
    return { batches: walk.batchesProcessed, seen: walk.seen, yielded: walk.yielded, walkComplete };
  } finally {
    reader.close();
  }
}

/** Ask the phone for older history of the chats that stop short of the window, then import it. */
async function historyStep(
  db: Db,
  spec: WhatsappSourceSpec,
  client: WacliClient,
  o: WhatsappDriverOptions,
): Promise<void> {
  const account = spec.sourceAccount;
  const now = (o.now ?? Date.now)();
  // The window start frozen at link time: recomputing it from now would let a chat count as reached only because days passed.
  const lower = whatsappAccountCoverage(db, account.id)?.lower_bound ?? now - spec.backfillDays * DAY;
  const reader = openReader(spec.storeDir);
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
    fence(db, account);
    let outcome: Awaited<ReturnType<WacliClient['historyBackfill']>> | undefined;
    let errorCode: string | undefined;
    // Settings says the import waits on the user's phone while it answers (show-import-progress D5).
    noteRunActivity({ accountId: account.id, slowReason: 'waiting-on-phone' });
    try {
      outcome = await client.historyBackfill(chat, HISTORY_REQUESTS_PER_CHAT, { signal: o.signal });
    } catch (e) {
      if (o.signal.aborted) throw e;
      if (e instanceof WhatsappLinkLostError || (e instanceof WacliError && e.code === 'whatsapp-not-linked'))
        onHelperError(db, account, spec.storeEpoch, e);
      errorCode = e instanceof WacliError ? e.code : 'whatsapp-helper-failed';
    }
    const after = openReader(spec.storeDir);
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
    const state = reached ? 'reached' : errorCode ? 'unanswered' : outcome?.stop ? 'exhausted' : 'pending';
    setChatCoverage(db, account.id, chat, state, { oldestAt: oldestMs, now, errorCode: errorCode ?? null });
    noteRunActivity({ accountId: account.id, clearSlow: true });
  }
}

export function runWhatsappSpec(
  db: Db,
  spec: WhatsappSourceSpec,
  o: WhatsappDriverOptions,
): Promise<WhatsappRunResult> {
  // Messages and history both import; downloads never touch records and run beside them.
  const slot = spec.step === 'files' ? `${spec.sourceAccount.id}:files` : spec.sourceAccount.id;
  return runExclusive(db, slot, 'whatsapp-import-already-running', () => runStep(db, spec, o));
}

async function runStep(db: Db, spec: WhatsappSourceSpec, o: WhatsappDriverOptions): Promise<WhatsappRunResult> {
  const started = Date.now();
  const account = spec.sourceAccount;
  fence(db, account);
  const client = new WacliClient({
    ...fixtureHelperOptions('wacli'),
    binaryPath: spec.binaryPath,
    storeDir: spec.storeDir,
    ownership: whatsappStoreOwnership,
    ...(o.spawnFn ? { spawnFn: o.spawnFn } : {}),
    ...(spec.fixtureEnv ? { fixtureEnv: spec.fixtureEnv } : {}),
  });
  const result = (r: {
    batches?: number;
    seen?: number;
    yielded?: boolean;
    walkComplete?: boolean;
    unreachable?: boolean;
  }): WhatsappRunResult => ({
    batchesProcessed: r.batches ?? 0,
    contentSeen: r.seen ?? 0,
    contactsSeen: 0,
    durationMs: Date.now() - started,
    walkComplete: r.walkComplete ?? false,
    ...(r.yielded ? { yielded: true } : {}),
    // The local store was imported, but WhatsApp was not checked: never a completed check.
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
    await downloadWhatsappFiles(db, o.filesRoot, client, account.id, account.generation, o.signal, {
      storeDir: spec.storeDir,
      hooks: o.fileHooks ?? {},
      maxJobs: spec.maxFileJobs,
      now: o.now ?? Date.now,
    });
    return result({});
  }
  if (spec.step === 'history') {
    await historyStep(db, spec, client, o);
    const imported = await importStore(db, { ...spec, reconcile: false }, o);
    return result({ ...imported, walkComplete: false });
  }
  let unreachable = false;
  if (spec.sync !== false && !spec.reconcile) {
    try {
      await client.syncOnce({ signal: o.signal });
    } catch (e) {
      if (o.signal.aborted) throw e;
      if (e instanceof WacliError && e.code === 'whatsapp-unreachable') unreachable = true;
      // Another helper holds the store (a download, a pairing): try again next dispatch.
      else if (e instanceof WacliError && e.code === 'whatsapp-store-locked') return result({ yielded: true });
      else onHelperError(db, account, spec.storeEpoch, e);
    }
    fence(db, account);
  }
  const imported = await importStore(db, spec, o);
  return result({ ...imported, unreachable });
}

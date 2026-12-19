/**
 * Shared worker/in-process iMessage source driver. No legacy upserts, no
 * Markdown/QMD writes and no Address Book reads.
 *
 *   recover ─▶ enabled at this generation? ─▶ resume or begin operation
 *     ─▶ for each envelope: accept (commit) before asking for the next
 *     ─▶ terminal batch: record walk completion (fenced)
 *     ─▶ copy pass: one attachment at a time into source-files/imessage/<account>/
 */
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setAsideKeys, setAsidePorts } from '../db/source/sourceSetAside';
import {
  imessageReadTop,
  imessageRepository,
  imessageChatTips,
  imessageChatReactionTips,
} from '../db/imessage/imessage';
import { finishImessageWalk, type ImessageSourceAccount } from '../db/imessage/imessageAccounts';
import {
  ImessageSourceConnector,
  IMESSAGE_SOURCE_STREAM,
  IMESSAGE_RECONCILE_STREAM,
} from '../connectors/imessage/source-connector';
import { requireSource, type SourceEnvelope } from '../source/contract';
import { ImsgClient, type SpawnFn } from '../connectors/imessage/imsg-client';
import { mapImessageSource, type ImsgSourceChat, type ImsgSourceMessage } from '../connectors/imessage/source-mapper';
import type { ImessageSourceSpec, RunBackfillResult } from './workers/backfill-protocol.js';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import { copyImessageFiles, type ImessageCopyHooks } from './storage/imessageFileStore';

export interface ImessageDriverOptions {
  maxCommittedPages?: number;
  days?: number;
  region: string;
  signal: AbortSignal;
  /** source-files/imessage; omitted, the copy pass is skipped. */
  filesRoot?: string;
  /** Where originals may be read from: ~/Library/Messages/Attachments, or the fixture's. */
  attachmentsRoot?: string;
  now?: () => number;
  pageSize?: number;
  overlapMs?: number;
  reconcile?: boolean;
  /** Injectable barriers for crash testing; never populated by main's request protocol. */
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  fileHooks?: ImessageCopyHooks;
}
export interface ImessageRunResult extends RunBackfillResult {
  walkComplete: boolean;
}

export function runImessageSource(
  db: Db,
  client: Pick<ImsgClient<'read'>, 'request'>,
  account: ImessageSourceAccount,
  opts: ImessageDriverOptions,
): Promise<ImessageRunResult> {
  return runExclusive(db, account.id, 'imessage-import-already-running', () =>
    importImessageSource(db, client, account, opts),
  );
}

/** Publish one already validated native history row through the ordinary source boundary. */
export function publishExactImessageNativeMessage(
  db: Db,
  account: ImessageSourceAccount,
  chat: ImsgSourceChat,
  message: ImsgSourceMessage,
  opts: { region: string; signal: AbortSignal },
): Promise<void> {
  return runExclusive(db, account.id, 'imessage-import-already-running', async () => {
    const current = getSourceConnection(db, account.id);
    const stream = current.stream_id === IMESSAGE_RECONCILE_STREAM ? IMESSAGE_RECONCILE_STREAM : IMESSAGE_SOURCE_STREAM;
    await runSourceStream({
      db,
      account,
      stream,
      repositories: { imessage: imessageRepository },
      limits: { records: 2000, bytes: 32 * 1024 * 1024 },
      staleCode: 'stale-imessage-request',
      signal: opts.signal,
      connector: (operationId) => ({
        initialize: async () => {},
        backfill: async function* () {
          const connection = getSourceConnection(db, account.id);
          const sequence = connection.last_sequence + 1;
          const envelope: SourceEnvelope = {
            contractVersion: 1,
            source: 'imessage',
            accountId: account.id,
            streamId: stream,
            ingestionOperationId: operationId,
            generation: account.generation,
            batchId: `page-${sequence}`,
            sequence,
            checkpoint: sourceCheckpoint(db, account.id, stream) ?? null,
            type: 'batch',
            terminal: false,
            mutations: [{ type: 'upsert', payload: mapImessageSource(message, chat, { region: opts.region }) }],
          };
          yield envelope;
        },
      }),
    });
  });
}

async function importImessageSource(
  db: Db,
  client: Pick<ImsgClient<'read'>, 'request'>,
  account: ImessageSourceAccount,
  opts: ImessageDriverOptions,
): Promise<ImessageRunResult> {
  const started = Date.now();
  const now = opts.now ?? Date.now;
  const stream = opts.reconcile ? IMESSAGE_RECONCILE_STREAM : IMESSAGE_SOURCE_STREAM;
  let walkComplete = false;
  const walk = await runSourceStream({
    db,
    account,
    stream,
    repositories: { imessage: imessageRepository },
    limits: { records: 2000, bytes: 32 * 1024 * 1024 },
    staleCode: 'stale-imessage-request',
    connector: (operationId) =>
      new ImessageSourceConnector({
        client,
        accountId: account.id,
        generation: account.generation,
        operationId,
        region: opts.region,
        signal: opts.signal,
        now,
        ...(opts.reconcile ? { reconcile: true } : {}),
        ...(opts.days === undefined ? {} : { days: opts.days }),
        ...(opts.pageSize === undefined ? {} : { pageSize: opts.pageSize }),
        ...(opts.overlapMs === undefined ? {} : { overlapMs: opts.overlapMs }),
        ports: {
          progress: () => ({
            checkpoint: sourceCheckpoint(db, account.id, stream),
            sequence: getSourceConnection(db, account.id).last_sequence,
          }),
          readTop: (before) => imessageReadTop(db, account.id, before, now()),
          tips: (guids) => imessageChatTips(db, account.id, guids),
          reactionTips: () => imessageChatReactionTips(db, account.id),
          // The set-aside messages and chats (make-source-imports-resilient 15.3): the due ones are read again first.
          ...setAsidePorts(db, account.id, now),
          setAsideKeys: (kind) => setAsideKeys(db, account.id, kind),
        },
      }),
    now,
    countSeen: (envelope) => envelope.mutations.length,
    onAccepted: (envelope) => {
      if (envelope.type === 'batch' && envelope.terminal) walkComplete = true;
    },
    // The first empty envelope only saves the pass boundary; it is not a
    // provider page and must not consume the cooperative slice budget.
    consumesBudget: (_envelope, index) => index > 1,
    signal: opts.signal,
    ...budgetAndBarriers(opts),
  });
  if (walk.yielded)
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: walk.seen,
      contactsSeen: 0,
      durationMs: Date.now() - started,
      walkComplete: false,
      yielded: true,
    };
  // Message completion is recorded before any copy, so Content can say the
  // import finished while attachments are still copying.
  if (walkComplete && !opts.reconcile) finishImessageWalk(db, account.id, account.generation, now());
  if (opts.filesRoot && opts.attachmentsRoot)
    await copyImessageFiles(
      db,
      opts.filesRoot,
      opts.attachmentsRoot,
      account.id,
      account.generation,
      opts.signal,
      opts.fileHooks,
    );
  return {
    batchesProcessed: walk.batchesProcessed,
    contentSeen: walk.seen,
    contactsSeen: 0,
    durationMs: Date.now() - started,
    walkComplete,
  };
}

export type { ImessageSourceSpec } from './workers/backfill-protocol.js';
/** A helper request that has not answered in this long is treated as unavailable. */
export const IMSG_REQUEST_TIMEOUT_MS = 60_000;

/**
 * The ONE place the source path builds its imsg client, shared by the backfill
 * worker and main's in-process fallback. Cancelling kills and reaps the helper.
 */
export async function runImessageSpec(
  db: Db,
  spec: ImessageSourceSpec,
  opts: {
    signal: AbortSignal;
    region: string;
    filesRoot: string;
    spawnFn?: SpawnFn;
    maxCommittedPages?: number;
    afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  },
): Promise<ImessageRunResult> {
  if (spec.step === 'files') {
    // No helper: copies read originals only, fenced by the same generation.
    const started = Date.now();
    const c = getSourceConnection(db, spec.sourceAccount.id);
    requireSource(c.enabled && c.generation === spec.sourceAccount.generation, 'stale-imessage-request');
    await copyImessageFiles(
      db,
      opts.filesRoot,
      spec.attachmentsRoot,
      spec.sourceAccount.id,
      spec.sourceAccount.generation,
      opts.signal,
      {},
      spec.maxFileJobs,
    );
    return {
      batchesProcessed: 0,
      contentSeen: 0,
      contactsSeen: 0,
      durationMs: Date.now() - started,
      walkComplete: false,
    };
  }
  const client = new ImsgClient<'read'>({
    binaryPath: spec.binaryPath,
    capabilities: ['read'] as const,
    dbPath: spec.chatDbPath,
    respawn: false,
    // 1 chat that the helper does not answer for is set aside, and the next request starts a new helper (15.3).
    restartAfterTimeout: true,
    requestTimeoutMs: IMSG_REQUEST_TIMEOUT_MS,
    stderr: (line) => console.error(`[imsg] ${line.slice(0, 200)}`),
    ...(opts.spawnFn ? { spawnFn: opts.spawnFn } : {}),
  });
  const kill = (): void => {
    void client.kill();
  };
  opts.signal.addEventListener('abort', kill, { once: true });
  try {
    return await runImessageSource(db, client, spec.sourceAccount, {
      region: opts.region,
      signal: opts.signal,
      attachmentsRoot: spec.attachmentsRoot,
      ...(spec.step === 'messages' ? {} : { filesRoot: opts.filesRoot }),
      ...(spec.backfillDays === undefined ? {} : { days: spec.backfillDays }),
      ...(spec.reconcile ? { reconcile: true } : {}),
      ...(opts.afterAccept ? { afterAccept: opts.afterAccept } : {}),
      ...(opts.maxCommittedPages ? { maxCommittedPages: opts.maxCommittedPages } : {}),
    });
  } finally {
    opts.signal.removeEventListener('abort', kill);
    await client.kill();
  }
}

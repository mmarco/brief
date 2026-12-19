/**
 * The shared shape of a per-account source walk (design.md Decision 7, task
 * 11.7): one run per account and connection, the generation fence, the
 * source operation, the accept loop with its crash-test barriers, and the
 * cooperative page budget. Each driver supplies only its stream, repository,
 * limits, connector and what one accepted page means to it.
 *
 * Every envelope is accepted (committed with its checkpoint) before the
 * connector reads the next page, so an abort or crash keeps every committed
 * page and its checkpoint, and a result for a disconnected account is refused
 * by the fence before anything is written.
 */
import { noteRunActivity } from '../shared/node/runActivity';
import { SOURCE_DESCRIPTORS } from '../shared/web/sourceDescriptors';
import type { Db } from '../db';
import { beginSourceOperation, getSourceConnection } from '../db/source/sourceAccounts';
import { requireSource, type SourceEnvelope } from '../source/contract';
import type { SourceRepositories } from '../db/source/sourceRepository';
import { SourceIngestion } from './sourceIngestion';

/** Yield only at a durable, nonterminal page boundary. On-complete snapshots
 * deliberately never yield here: their buffered pages are not yet published. */
export function shouldYieldSourcePage(
  envelope: SourceEnvelope,
  committed: boolean,
  committedPages: number,
  maxCommittedPages?: number,
): boolean {
  return (
    maxCommittedPages !== undefined &&
    Number.isSafeInteger(maxCommittedPages) &&
    maxCommittedPages > 0 &&
    committed &&
    envelope.type === 'batch' &&
    !envelope.terminal &&
    committedPages >= maxCommittedPages
  );
}

const owners = new WeakMap<Db, Set<string>>();
/** One run per account on one connection; a second is refused with `busyCode`. */
export async function runExclusive<T>(db: Db, accountId: string, busyCode: string, work: () => Promise<T>): Promise<T> {
  const active = owners.get(db) ?? new Set<string>();
  owners.set(db, active);
  requireSource(!active.has(accountId), busyCode);
  active.add(accountId);
  try {
    return await work();
  } finally {
    active.delete(accountId);
  }
}

// Mail transfers and metadata own separate queues. A combined import must hold both.
export function runMailStep<T>(
  db: Db,
  account: string,
  step: 'metadata' | 'files' | undefined,
  busy: string,
  work: () => Promise<T>,
): Promise<T> {
  const files = () => runExclusive(db, 'mail-files:' + account, busy, work);
  if (step === 'files') return files();
  return runExclusive(db, account, busy, step === 'metadata' ? work : files);
}

/** What a walk hands back; each driver builds its own result from it. */
export interface SourceStreamResult {
  batchesProcessed: number;
  /** Mutations the driver counts as seen (by default, upserts). */
  seen: number;
  /** The walk stopped at its page budget before the terminal page. */
  yielded: boolean;
}

export interface SourceStreamOptions {
  db: Db;
  account: { id: string; generation: number };
  stream: string;
  repositories: SourceRepositories;
  limits: { records: number; bytes: number };
  /** The code a result for a disabled or re-generated account is refused with. */
  staleCode: string;
  /** Build the connector for this operation; called once the fence has passed. */
  connector(operationId: string): {
    initialize(ctx: { stateDir: string }): Promise<void>;
    backfill(): AsyncIterable<SourceEnvelope>;
  };
  signal: AbortSignal;
  /** When this check started, before any provider read (D6); repositories fence provider star observations on it. */
  checkStartedAt?: number;
  /** The clock of the commit times (set-aside items, `last_committed_at`). Default `Date.now`; a test gives its own. */
  now?: () => number;
  maxCommittedPages?: number;
  /** Whether a committed page consumes the budget; by default every one does. `index` counts accepted envelopes from 1. */
  consumesBudget?(envelope: SourceEnvelope, index: number): boolean;
  /** How many of a batch's mutations count as seen; by default its upserts. */
  countSeen?(envelope: SourceEnvelope & { type: 'batch' }): number;
  /** Runs after each accept, inside the loop (a driver's per-page bookkeeping). */
  onAccepted?(envelope: SourceEnvelope, committed: boolean): void;
  /** Injectable barriers for crash testing; the worker uses afterAccept to report committed pages. */
  beforeAccept?(envelope: SourceEnvelope): Promise<void>;
  afterAccept?(envelope: SourceEnvelope, committed: boolean): Promise<void>;
}

type Barriers = Pick<SourceStreamOptions, 'maxCommittedPages' | 'beforeAccept' | 'afterAccept'>;
/** A driver's page budget and crash-test barriers, passed through without writing an explicit undefined. */
export function budgetAndBarriers(o: {
  maxCommittedPages?: number | undefined;
  beforeAccept?: Barriers['beforeAccept'] | undefined;
  afterAccept?: Barriers['afterAccept'] | undefined;
}): Barriers {
  return {
    ...(o.maxCommittedPages !== undefined ? { maxCommittedPages: o.maxCommittedPages } : {}),
    ...(o.beforeAccept ? { beforeAccept: o.beforeAccept } : {}),
    ...(o.afterAccept ? { afterAccept: o.afterAccept } : {}),
  };
}

export async function runSourceStream(o: SourceStreamOptions): Promise<SourceStreamResult> {
  const ingest = new SourceIngestion(o.db, o.repositories, {
    limits: o.limits,
    ...(o.checkStartedAt === undefined ? {} : { checkStartedAt: o.checkStartedAt }),
    ...(o.now === undefined ? {} : { now: o.now }),
  });
  ingest.recover(o.account.id);
  let connection = getSourceConnection(o.db, o.account.id);
  requireSource(connection.enabled && connection.generation === o.account.generation, o.staleCode);
  if (connection.ingestion_status !== 'active' || connection.stream_id !== o.stream)
    connection = beginSourceOperation(o.db, o.account.id, o.stream);
  const connector = o.connector(connection.ingestion_operation_id!);
  await connector.initialize({ stateDir: '' });
  return acceptPages(ingest, connector.backfill(), o);
}

export type PageLoopOptions = Pick<
  SourceStreamOptions,
  'signal' | 'maxCommittedPages' | 'consumesBudget' | 'countSeen' | 'onAccepted' | 'beforeAccept' | 'afterAccept'
> & {
  /** Checks or rewrites a page after the barriers and just before it is accepted (a store binding, a control generation). */
  guard?(envelope: SourceEnvelope): void;
};

/**
 * The accept loop: every envelope is accepted (committed with its checkpoint)
 * before the connector reads the next, abort is checked around the barriers,
 * and the walk stops at a durable page boundary once its budget is spent.
 */
export async function acceptPages(
  ingest: SourceIngestion,
  envelopes: AsyncIterable<SourceEnvelope>,
  o: PageLoopOptions,
): Promise<SourceStreamResult> {
  const countSeen = o.countSeen ?? ((envelope) => envelope.mutations.filter((m) => m.type === 'upsert').length);
  let batchesProcessed = 0,
    seen = 0,
    committedPages = 0,
    committedSeen = 0;
  for await (const envelope of envelopes) {
    o.signal.throwIfAborted();
    await o.beforeAccept?.(envelope);
    o.signal.throwIfAborted();
    o.guard?.(envelope);
    const committed = ingest.accept(envelope, 'available').state === 'committed';
    batchesProcessed++;
    // Count the accepted page before any yield, so a budgeted slice reports its own work.
    if (envelope.type === 'batch') seen += countSeen(envelope);
    o.onAccepted?.(envelope, committed);
    // Each committed page is the import's progress for its account, which Settings shows (show-import-progress D1).
    if (committed && envelope.type === 'batch') {
      committedSeen += countSeen(envelope);
      noteRunActivity({
        accountId: envelope.accountId,
        step: 'reading',
        read: { noun: SOURCE_DESCRIPTORS[envelope.source].recordNoun, count: committedSeen },
        lastCommitAt: Date.now(),
        clearSlow: true,
      });
    }
    await o.afterAccept?.(envelope, committed);
    if (committed && (o.consumesBudget?.(envelope, batchesProcessed) ?? true)) committedPages++;
    if (shouldYieldSourcePage(envelope, committed, committedPages, o.maxCommittedPages))
      return { batchesProcessed, seen, yielded: true };
  }
  return { batchesProcessed, seen, yielded: false };
}

/** One account's outcome in a store-wide run (the scheduler records it per account). */
export type StoreAccountOutcome =
  | { accountId: string; generation: number; state: 'completed'; checkedAt: number }
  | { accountId: string; generation: number; state: 'yielded' }
  | { accountId: string; generation: number; state: 'failed'; errorCode: string };

/**
 * Apple Mail and Apple Notes read one local store holding several accounts.
 * Each account runs on its own: one that fails is recorded and the others go
 * on; an abort stops them all. The run fails, carrying every outcome, when any
 * account failed.
 */
export async function runStoreWideSources<A extends { id: string }>(o: {
  accounts: readonly A[];
  signal: AbortSignal;
  generation(account: A): number;
  /** Walk one account; returns its generation as run and whether it yielded. */
  run(account: A): Promise<{ generation: number; yielded: boolean }>;
  failed(account: A, code: string): void;
  fallbackCode: string;
  now(): number;
}): Promise<{ accountOutcomes: StoreAccountOutcome[]; yielded: boolean }> {
  const failures: string[] = [];
  const accountOutcomes: StoreAccountOutcome[] = [];
  let yielded = false;
  for (const account of o.accounts) {
    let generation = o.generation(account);
    try {
      o.signal.throwIfAborted();
      const result = await o.run(account);
      generation = result.generation;
      if (result.yielded) {
        yielded = true;
        accountOutcomes.push({ accountId: account.id, generation, state: 'yielded' });
        continue;
      }
      accountOutcomes.push({ accountId: account.id, generation, state: 'completed', checkedAt: o.now() });
    } catch (e) {
      if (o.signal.aborted) throw e;
      const code = (e as { code?: string }).code ?? o.fallbackCode;
      o.failed(account, code);
      failures.push(code);
      accountOutcomes.push({ accountId: account.id, generation, state: 'failed', errorCode: code });
    }
  }
  if (failures.length) throw Object.assign(new Error(failures[0] ?? o.fallbackCode), { accountOutcomes });
  return { accountOutcomes, yielded };
}

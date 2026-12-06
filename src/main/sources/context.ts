/**
 * What every source module needs from main (design.md Decision 6). main builds
 * one context at startup; a module reads the database, the connector status
 * map and the run slots through it and never through module-level state of
 * its own, so boot, Connect, Cancel, Disconnect and quit all see one truth.
 */
import type { ImportProgressStore } from '../importProgressStore.js';
import type { Db } from '../../db/index.js';
import type { ConnectorState, ConnectorStatus } from '../../shared/web/types.js';
import type { BackfillSpec, RunBackfillResult } from '../workers/backfill-protocol.js';
import type { RunIntent } from '../sourceSyncCoordinator.js';
import type { RunSlots } from './runSlots.js';
import type { SyncRunResult } from '../sourceSyncScheduler.js';
import type { ConnectorStatusFlags } from '../connectorStatusNotifier.js';

export interface SourceContext {
  /** The open database, or undefined before boot opens it and after quit closes it. */
  readonly db: Db | undefined;
  /** What each source import has done so far, in memory (show-import-progress D2); absent in tests that need none. */
  readonly importProgress?: ImportProgressStore;
  /** Every in-flight source operation (Cancel, Disconnect and quit iterate it). */
  readonly runs: RunSlots;
  /** Each connector row's current state, as Settings reads it. */
  readonly connectorStatus: Map<string, ConnectorState>;
  /**
   * Set a row's state and tell the window when it changed. Every row write goes
   * through here, `scopeMissing` included, never `connectorStatus.set` (task 14.1).
   */
  setStatus(id: string, status: ConnectorStatus, error?: string, flags?: ConnectorStatusFlags): ConnectorState;
  /** Run a source spec through the coordinator, in the worker or in process. */
  backfill(
    spec: BackfillSpec,
    signal?: AbortSignal,
    priority?: RunIntent['priority'],
    maxCommittedPages?: number,
  ): Promise<RunBackfillResult>;
  /** Scheduled checks in flight, keyed by execution key, which quiesce and quit also cancel. */
  readonly scheduledAborts: Map<string, AbortController>;
  readonly scheduledSettlements: Map<string, Promise<void>>;
  /**
   * Drop queued and scheduled checks whose execution key starts with
   * `prefix`, abort a running one and wait, bounded, for it.
   */
  stopScheduled(prefix: string): Promise<void>;
  /**
   * Tell the window the statuses changed although no row's status did: a
   * per-account state on a row with several accounts (the Google sources).
   */
  statusChanged?(): void;
}

export { CLEANUP_PENDING_MSG } from './status.js';

/** Wait for a run, bounded: generation fencing makes a late write harmless, so this only bounds the wait. */
export async function settleBounded(run: Promise<unknown> | null, ms = 10_000): Promise<void> {
  if (!run) return;
  await Promise.race([run.catch(() => undefined), new Promise((r) => setTimeout(r, ms))]);
}

/**
 * One scheduled check, registered so quiesce and quit can abort it and wait
 * for it: the abort is held under the execution key until the check settles.
 */
export async function runScheduledCheck(
  ctx: SourceContext,
  executionKey: string,
  work: (signal: AbortSignal) => Promise<SyncRunResult>,
): Promise<SyncRunResult> {
  const abort = new AbortController();
  ctx.scheduledAborts.set(executionKey, abort);
  const run = work(abort.signal);
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  ctx.scheduledSettlements.set(executionKey, settled);
  try {
    return await run;
  } finally {
    if (ctx.scheduledAborts.get(executionKey) === abort) ctx.scheduledAborts.delete(executionKey);
    if (ctx.scheduledSettlements.get(executionKey) === settled) ctx.scheduledSettlements.delete(executionKey);
  }
}

/**
 * Main's side of Delete from Brief (retain-deleted-source-records, design Decision 5). Acceptance is one small
 * transaction (`acceptRecordDeletion`) that `acceptRecordPurge` here runs without holding the window's thread, then
 * broadcasts to every window that the record's loaded evidence is gone (plan section 6); this runs an accepted job to
 * completion and resumes it at boot:
 *
 *   acceptance: media revoked at once (grants, streams, conversions, PDF windows) ─▶ evidence broadcast
 *   worker pages (records: typed rows, versions, relations, file and helper receipts)
 *     ─▶ main: the record's derived media outputs (its `media:<source>` receipt, added at acceptance)
 *     ─▶ main: the account's helper erases a WhatsApp or Slack message from its own store (`helperErase`, run on the
 *        backfill worker under the account's helper ownership); its `helper-store:<source>` receipt is done only
 *        on the helper's confirmed erase (erase-helper-cached-records)
 *     ─▶ main: the source's own file journal (its retention `cleanupFiles`, the existing owner of Brief's copies)
 *     ─▶ worker pages again (settle receipts) ─▶ complete | pending (named reason) | failed (Retry)
 *
 * Nothing here deletes a path itself or contacts a provider. A run carries only the job identity; duplicate runs of
 * one job join the same execution, as account retention's do.
 */
import type { Db } from '../db';
import type { SourceKind } from '../source/contract';
import type { RecordDeletePreview, RecordPurgeJob, SourceEvidencePurge } from '../shared/web/sourceLifecycle';
import { writeWithoutHolding } from '../db/writeRetry';
import { clearLaunchLocationNaming } from '../db/launchLocation';
import {
  acceptRecordDeletion,
  addRecordPurgeReceipt,
  confirmHelperCacheErase,
  confirmRecordMediaCleanup,
  helperEraseTarget,
  openRecordPurges,
  recordPurgeStatus,
  retryRecordPurge,
  type HelperEraseTarget,
  type RecordPurgeOptions,
  type RecordPurgeStatus,
} from '../db/source/sourceRecordPurge';
import { describeSyncError } from './sourceSyncErrors';

/** A transfer that prepared publication before acceptance fails at its fenced finish within moments; wait this long. */
const IN_FLIGHT_WAITS = 20;
const defaultPause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250));

/**
 * A job left pending is run again later in the same session, backing off from 5 s to 5 min, at most `MAX_RERUNS`
 * times; past that Retry or the next launch's replay finishes it: a records phase still held by a slow transfer (a
 * large WhatsApp or Slack download) after the wait above, a helper erase that could not run yet (store busy, helper
 * unavailable, the message's own send unsettled), or a files phase whose cleanup is still pending (a busy media helper,
 * a removal still queued). One rerun is scheduled per job at a time, so nothing busy-loops; a failed job waits for
 * Retry.
 */
const RERUN_FIRST_MS = 5_000;
const RERUN_MAX_MS = 300_000;
const MAX_RERUNS = 30;
const defaultLater = (run: () => void, delayMs: number): void => {
  setTimeout(run, delayMs).unref?.();
};

export interface RecordPurgePorts {
  /** Run the job's bounded pages on the backfill worker until it completes or waits on cleanup. */
  runPages(jobId: string, options?: RecordPurgeOptions): Promise<RecordPurgeStatus>;
  /** Drain the account's file journal through the source's own file owner; may throw while removals remain. */
  cleanupFiles(source: SourceKind, accountId: string): Promise<void>;
  /** Open views re-read the account's data. */
  announce?(accountId: string): void;
  /** Every window drops loaded evidence of these records at once (`onSourceEvidencePurged`). */
  invalidateEvidence?(change: SourceEvidencePurge): void;
  /** The clock for main's own writes to the job (tests inject one). Default: `Date.now`. */
  now?(): number;
  /** Between tries while a transfer of the record is still publishing (tests inject one). */
  pause?(): Promise<void>;
  /** Run `run` once after `delayMs` (a rerun of a job left pending; tests inject one). Default: a timer. */
  later?(run: () => void, delayMs: number): void;
  /**
   * Main's media owner (src/main/media/contentMedia.ts). With it, acceptance adds the job's `media:<source>` receipt,
   * revokes the record's media at once, and the run completes only after `cleanup` removed its derived outputs.
   */
  media?: {
    revoke(recordId: string, epoch: number): void;
    cleanup(source: SourceKind, accountId: string, recordId: string): Promise<void>;
  };
  /**
   * Erase one message from the account's own helper store (wacli, slacrawl) and resolve only when the helper re-read
   * its store and reported nothing of it left; throw otherwise. Without it a helper receipt waits for the store's
   * release, as before.
   */
  helperErase?(target: HelperEraseTarget): Promise<void>;
}

/** Sources whose derived media outputs (conversions, stills) live in main's private cache. */
const MEDIA_CACHE_SOURCES: readonly SourceKind[] = [
  'gmail',
  'apple-mail',
  'imessage',
  'whatsapp',
  'slack',
  'outlook-mail',
];

const executions = new WeakMap<Db, Map<string, Promise<RecordPurgeStatus | null>>>();
/** Per job: how many reruns this session has made, and whether one is scheduled now. */
const reruns = new WeakMap<Db, Map<string, { count: number; scheduled: boolean }>>();

/** One step after the acceptance commit: a failure is logged (class and origin only) and never skips the next step. */
function afterCommit(step: string, run: () => void): void {
  try {
    run();
  } catch (error) {
    console.warn(`[purge] ${step} failed after acceptance: ${describeSyncError(error)}`);
  }
}

/**
 * Accept Delete from Brief: the one acceptance owner on main, whatever asks for it. The acceptance transaction commits
 * through `writeWithoutHolding` (from then on no read, capture, replay or provider dispatch carries the record's
 * evidence), every window is told at once to drop what it has loaded of it, and the job then runs in the background.
 * A changed record (stale preview token) is refused with nothing written or broadcast.
 */
export async function acceptRecordPurge(
  db: Db,
  preview: Pick<RecordDeletePreview, 'recordId' | 'token'>,
  ports: RecordPurgePorts,
  now: () => number = Date.now,
): Promise<RecordPurgeJob> {
  const job = await writeWithoutHolding(db, () => {
    const at = now();
    const accepted = acceptRecordDeletion(db, preview, at);
    // The saved launch location names nothing of a record deleted from Brief (complete-uat-ws10-navigation-recovery D7).
    clearLaunchLocationNaming(db, { recordId: accepted.recordId });
    // The derived outputs main's media cache holds are owned files too: a durable receipt, confirmed by main.
    const source = recordPurgeStatus(db, accepted.id)!.source;
    if (ports.media && MEDIA_CACHE_SOURCES.includes(source))
      addRecordPurgeReceipt(db, accepted.id, `media:${source}`, accepted.recordId, at);
    return accepted;
  });
  // The record is Deleted from Brief from here on, whatever fails below: every step runs, and the caller always gets
  // the job (a rejection would tell the person nothing was removed). Every read is already fenced by the commit.
  // Nothing of the record is displayed from now on: grants, streams, conversions and PDF windows end first.
  afterCommit('media revoke', () => ports.media?.revoke(job.recordId, job.epoch));
  afterCommit('evidence broadcast', () => ports.invalidateEvidence?.({ recordIds: [job.recordId], accountIds: [] }));
  afterCommit('run', () => {
    runRecordPurge(db, job.id, ports).catch((error: unknown) => {
      // A failure is recorded on the job (Retry, or the next launch); only its class and origin are logged.
      console.warn(`[purge] run failed: ${describeSyncError(error)}`);
    });
  });
  return job;
}

/** Run (or resume) one accepted job. Resolves with its honest status; null for an unknown job. */
export function runRecordPurge(
  db: Db,
  jobId: string,
  ports: RecordPurgePorts,
  options: RecordPurgeOptions = {},
): Promise<RecordPurgeStatus | null> {
  let running = executions.get(db);
  if (!running) {
    running = new Map();
    executions.set(db, running);
  }
  const existing = running.get(jobId);
  if (existing) return existing;
  const promise = Promise.resolve()
    .then(() => execute(db, jobId, ports, options))
    .finally(() => running!.delete(jobId));
  running.set(jobId, promise);
  return promise;
}

async function execute(
  db: Db,
  jobId: string,
  ports: RecordPurgePorts,
  options: RecordPurgeOptions,
): Promise<RecordPurgeStatus | null> {
  const known = recordPurgeStatus(db, jobId);
  if (!known || known.status === 'complete') return known;
  let status = await ports.runPages(jobId, options);
  // The records phase waits for a transfer still linking a copy of the record (its fenced finish ends it).
  for (let i = 0; i < IN_FLIGHT_WAITS && status.phase === 'records' && status.status !== 'complete'; i++) {
    await (ports.pause ?? defaultPause)();
    status = await ports.runPages(jobId, options);
  }
  let rerun = status.phase === 'records' && status.status !== 'complete';
  if (status.status !== 'complete' && status.phase === 'files' && status.accountId && status.recordId && ports.media) {
    try {
      // Revoked at acceptance (a boot replay displays nothing of it: every read is fenced); its outputs go now.
      await ports.media.cleanup(status.source, status.accountId, status.recordId);
      await writeWithoutHolding(db, () => confirmRecordMediaCleanup(db, jobId, (ports.now ?? Date.now)()));
    } catch {
      // The media receipt stays pending (the job says file-cleanup-pending); Retry or the next launch runs it again.
    }
  }
  const target = status.status !== 'complete' && ports.helperErase ? helperEraseTarget(db, jobId) : null;
  if (target && ports.helperErase) {
    try {
      // The helper confirmed nothing of the message remains in its store, and its identity is suppressed there.
      await ports.helperErase(target);
      await writeWithoutHolding(db, () =>
        confirmHelperCacheErase(db, jobId, target.storeId, (ports.now ?? Date.now)()),
      );
    } catch (error) {
      // The receipt stays pending (helper-cache-retained) and the job is run again later; never waived.
      console.warn(`[purge] ${target.source} helper erase pending: ${describeSyncError(error)}`);
      rerun = true;
    }
  }
  if (status.status !== 'complete' && status.phase === 'files' && status.accountId) {
    try {
      await ports.cleanupFiles(status.source, status.accountId);
    } catch {
      // The settle step reports what remains; a removal still queued is pending, a failed one fails the job.
    }
    status = await ports.runPages(jobId, options);
  }
  // Only a pending job is run again: a failed one waits for Retry, and one pending only on a helper store no erase can
  // address (`helper-cache-retained` without a target) waits for the store's release.
  const waiting = status.status === 'pending' && (rerun || status.errorCode === 'file-cleanup-pending');
  if (waiting) scheduleRerun(db, jobId, ports, options);
  else reruns.get(db)?.delete(jobId);
  if (status.accountId) ports.announce?.(status.accountId);
  if (status.status !== 'complete')
    console.warn(`[purge] ${status.source} cleanup ${status.status}: ${status.errorCode}`);
  return status;
}

/**
 * Schedule one later run of a pending job (bounded backoff; see above): a records phase a transfer still holds, a
 * helper erase that could not run yet, or a files phase whose file or media cleanup is still pending.
 */
function scheduleRerun(db: Db, jobId: string, ports: RecordPurgePorts, options: RecordPurgeOptions): void {
  let jobs = reruns.get(db);
  if (!jobs) {
    jobs = new Map();
    reruns.set(db, jobs);
  }
  const state = jobs.get(jobId) ?? { count: 0, scheduled: false };
  jobs.set(jobId, state);
  if (state.scheduled || state.count >= MAX_RERUNS) return;
  state.scheduled = true;
  const delay = Math.min(RERUN_FIRST_MS * 2 ** state.count, RERUN_MAX_MS);
  state.count++;
  (ports.later ?? defaultLater)(() => {
    state.scheduled = false;
    // A profile closed meanwhile (quit, account switch): the next launch's replay resumes the job.
    if (!db.open) return;
    runRecordPurge(db, jobId, ports, options).catch((error: unknown) => {
      console.warn(`[purge] rerun failed: ${describeSyncError(error)}`);
    });
  }, delay);
}

/** Retry by identity: a failed job goes back to pending and runs again. */
export async function retryRecordPurgeJob(
  db: Db,
  jobId: string,
  ports: RecordPurgePorts,
): Promise<RecordPurgeStatus | null> {
  if (!retryRecordPurge(db, jobId)) return null;
  return runRecordPurge(db, jobId, ports);
}

/**
 * Boot: resume every job a previous launch accepted and did not finish (a failed one is retried). It runs before any
 * acquisition starts, so a transfer row an ended process left mid-publication holds nothing back.
 */
export async function replayRecordPurges(db: Db, ports: RecordPurgePorts): Promise<RecordPurgeStatus[]> {
  const out: RecordPurgeStatus[] = [];
  for (const open of openRecordPurges(db)) {
    if (open.status === 'failed') retryRecordPurge(db, open.jobId);
    const status = await runRecordPurge(db, open.jobId, ports, { inFlightAbandoned: true });
    if (status) out.push(status);
  }
  return out;
}

/**
 * A helper store was released (Disconnect, Keep or Delete): run the released accounts' open jobs now, so a job that
 * waited on that store settles in the same session instead of at the next launch (erase-helper-cached-records).
 */
export async function settleReleasedPurges(
  db: Db,
  source: SourceKind,
  scope: { accountIds: readonly string[]; allAccounts: boolean },
  ports: RecordPurgePorts,
): Promise<RecordPurgeStatus[]> {
  const out: RecordPurgeStatus[] = [];
  for (const open of openRecordPurges(db)) {
    if (open.source !== source || open.status === 'failed' || !open.accountId) continue;
    if (!scope.allAccounts && !scope.accountIds.includes(open.accountId)) continue;
    const status = await runRecordPurge(db, open.jobId, ports);
    if (status) out.push(status);
  }
  return out;
}

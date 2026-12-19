import { lstatFile as lstat } from '../../shared/node/fileStat';
import { nodeIdsEqual } from '../../shared/node/fileNodeId';
/**
 * Account-owned source files, shared by every source that keeps local copies
 * (Gmail and Apple Mail downloads, iMessage copies). Bytes never cross
 * main/renderer IPC.
 *
 *   claim ─▶ acquire into an opaque exclusive account-level staging file
 *     ─▶ chmod 0600 ─▶ streamed hash ─▶ journal bytes+digest (publishing)
 *     ─▶ reserve a readable leaf ─▶ exclusive hard link ─▶ ready + staging cleanup
 *   any failure before ready ─▶ fail + journal both paths for cleanup
 *
 * Each source supplies a job port over its own tables (static SQL there). The
 * store keeps its roots private (0700); path safety (account-scoped relative
 * paths, no traversal, no symlink from the store's parent down) and hashing are
 * sourceFileSafety.ts, shared with Apple Mail.
 */
import { mkdir, link, unlink, chmod, readdir, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { Db } from '../../db/index';
import { requireSource } from '../../source/contract';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { safeSourceFilePath, hashSourceFile } from './sourceFileSafety';
import { watchSourceFileProgress } from './sourceFileProgress';
import { noteRunActivity } from '../../shared/node/runActivity';
import {
  deleteAccountFileNames,
  fileNameReservation,
  reserveFileName,
  retireFileName,
} from '../../db/source/sourceFileNames';
import { needsSourceFileHeader, sourceFileLeaf, SOURCE_FILE_STAGING_PREFIX } from '../../shared/node/sourceFileName';
import { readSourceFileHeader } from '../../shared/node/sourceFileType';
import type { SourceFileJob, SourceFileJobs } from './sourceFilePaths';
import { recoverFileRelocations } from './sourceFileNaming';
import type { FileJobRow, createFileJobs } from '../../db/source/sourceFileJobs';
export type { SourceFileJob, SourceFileJobs, SourceLocalFile } from './sourceFilePaths';

/** A source's job port over its file-job engine (src/db/source/sourceFileJobs.ts), bound to one connection. */
export function fileJobsPort<J extends FileJobRow>(
  db: Db,
  jobs: ReturnType<typeof createFileJobs<J>>,
  readyState: string,
): SourceFileJobs<J> {
  return {
    readyState,
    db,
    source: jobs.source,
    snapshot: (id) => jobs.snapshot(db, id),
    pathInUse: (p) => jobs.pathInUse(db, p),
    pathQueued: (p) => jobs.pathQueued(db, p),
    assignPath: (j, p) => jobs.assignPath(db, j, p),
    relocate: (o, p, g, e) => jobs.relocate(db, o, p, g, e),
    recover: (a) => jobs.recover(db, a),
    pending: (a) => jobs.pending(db, a),
    queuePathCleanup: (a, p, e) => jobs.queuePathCleanup(db, a, p, e),
    claim: (id, g, t, r) => jobs.claim(db, id, g, t, r),
    current: (j) => jobs.current(db, j),
    preparePublication: (j, b, d) => jobs.preparePublication(db, j, b, d),
    finish: (j) => jobs.finish(db, j),
    fail: (j, c) => jobs.fail(db, j, c),
    release: (j) => jobs.release(db, j),
    cleanupPage: (a) => jobs.cleanupPage(db, a),
    finishCleanup: (id, e) => jobs.finishCleanup(db, id, e),
    local: (id) => jobs.local(db, id),
    markMissing: (id) => jobs.markMissing(db, id),
  };
}

export async function cleanupSourceFiles<J extends SourceFileJob>(
  jobs: SourceFileJobs<J>,
  root: string,
  account?: string,
  recoverRelocations = true,
): Promise<void> {
  if (recoverRelocations) await recoverFileRelocations(jobs, root, account);
  for (;;) {
    const rows = jobs.cleanupPage(account);
    if (!rows.length) {
      if (account && getSourceConnection(jobs.db, account).phase === 'deleting')
        deleteAccountFileNames(jobs.db, jobs.source, account);
      return;
    }
    let failed = false;
    for (const row of rows)
      try {
        const path = await safeSourceFilePath(root, row.account_id, row.relative_path);
        if (jobs.pathInUse(row.relative_path)) {
          jobs.finishCleanup(row.id);
          continue;
        }
        const reservation = fileNameReservation(
          jobs.db,
          jobs.source,
          row.account_id,
          row.relative_path.slice(row.account_id.length + 1),
        );
        const stat = await lstat(path).catch((e) => {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw e;
        });
        if (
          stat &&
          row.expected_device !== null &&
          row.expected_inode !== null &&
          (!nodeIdsEqual(stat.dev, row.expected_device) || !nodeIdsEqual(stat.ino, row.expected_inode))
        ) {
          jobs.finishCleanup(row.id);
          continue;
        }
        if (stat && !stat.isFile()) throw new Error('file-cleanup-obstructed');
        if (
          reservation &&
          stat &&
          (reservation.token === '' ||
            !nodeIdsEqual(stat.dev, reservation.device) ||
            !nodeIdsEqual(stat.ino, reservation.inode))
        ) {
          jobs.finishCleanup(row.id);
          continue; // An unrelated occupant is never deleted.
        }
        if (jobs.pathInUse(row.relative_path)) {
          jobs.finishCleanup(row.id);
          continue;
        }
        try {
          await unlink(path);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
        jobs.finishCleanup(row.id);
      } catch (e) {
        failed = true;
        jobs.finishCleanup(row.id, (e as NodeJS.ErrnoException).code ?? 'file-cleanup-failed');
      }
    if (failed) return;
  }
}
/**
 * The verified local path for a stored file ID, or null (and marked missing).
 * With `verifyDigest`, the bytes are re-hashed too (Apple Mail's Reveal).
 */
export async function verifiedSourceFile<J extends SourceFileJob>(
  jobs: SourceFileJobs<J>,
  root: string,
  id: string,
  verifyDigest = false,
): Promise<string | null> {
  const job = jobs.local(id);
  if (!job || job.state !== jobs.readyState || !job.relative_path) return null;
  try {
    const path = await safeSourceFilePath(root, job.account_id, job.relative_path);
    const info = await lstat(path);
    if (!info.isFile() || info.size !== job.byte_count) throw new Error('file-missing');
    if (verifyDigest && (await hashSourceFile(path)).digest !== job.digest) throw new Error('file-changed');
    return path;
  } catch {
    jobs.markMissing(id);
    return null;
  }
}
export interface SourceFileHooks<J extends SourceFileJob = SourceFileJob> {
  afterWrite?: () => Promise<void>;
  afterRename?: () => Promise<void>;
  onPublished?: (job: J, path: string) => Promise<void>;
}
export interface PublishOptions<J extends SourceFileJob> {
  /** Writes the job's bytes to tempPath; throws a coded error on failure. */
  acquire(job: J, tempPath: string, signal: AbortSignal): Promise<void>;
  /** Rejects a written file before publication (e.g. a declared-size mismatch). */
  verify?(job: J, bytes: number, digest: string): void;
  /** Errors that end the whole pass after the failed job is recorded and cleaned. `reason` is the transfer's abort reason (a stall). */
  stopOn?(error: unknown, reason: unknown): boolean;
  /** The code a failed job is recorded with, from the settled code, the error and the transfer's abort reason (a source's own states). */
  failCode?(code: string, error: unknown, reason: unknown): string;
  cancelledCode: string;
  failedCode: string;
  maxJobs?: number;
  /** Only sources using the message attachment policy set this. */
  automaticLimitBytes?: number | (() => number);
  automaticLimitExempt?(job: J): boolean;
  progressOptions?: Parameters<typeof watchSourceFileProgress>[2];
}
/**
 * The transfer staging folders a source's acquire step may leave beside a
 * job's temp path (`<temp>.staging`): `current` is the publisher's
 * `.brief-transfer-<uuid>.tmp.staging`; `legacy-digest` is the
 * pre-readable-name `<sha256>-<uuid>.tmp.staging` an older build wrote.
 */
export type TransferStagingName = 'current' | 'legacy-digest';
const STAGING_UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const STAGING_NAME_PREFIX: Record<TransferStagingName, string> = {
  current: SOURCE_FILE_STAGING_PREFIX.replace('../index', '\\.'),
  'legacy-digest': '[0-9a-f]{64}-',
};
/**
 * Remove the staging folders a crash left in an account's directory, of the
 * accepted names only: a readable copy such as `report.staging` is never one.
 * Never runs while a download of the account can be live: callers sweep
 * before a pass and in cleanup, inside the account's file run slot or after
 * Disconnect quiesced it.
 */
export async function sweepTransferStaging(
  root: string,
  account: string,
  names: readonly TransferStagingName[],
): Promise<void> {
  const dir = join(root, account);
  // Never sweep through a linked account folder: the recursive removal below would follow it.
  const info = await lstat(dir).catch(() => null);
  if (!info || !info.isDirectory() || info.isSymbolicLink()) return;
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  const owned = new RegExp(
    `^(?:${names.map((n) => STAGING_NAME_PREFIX[n]).join('|')})${STAGING_UUID}\\.tmp\\.staging$`,
  );
  for (const name of entries.filter((n) => owned.test(n))) {
    const path = join(dir, name),
      entry = await lstat(path).catch(() => null);
    if (entry?.isDirectory() && !entry.isSymbolicLink()) await rm(path, { recursive: true, force: true });
  }
}
/**
 * A coded error's string code. An AbortController's default reason is a
 * DOMException whose numeric `code` (20) is not a Brief error code.
 */
export function stringErrorCode(value: unknown): string | undefined {
  const code = (value as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}
/**
 * How a failed transfer ends. The pass's own cancellation (quit, Cancel, a
 * scheduled run's abort) is not a property of the file, so the job goes back to
 * pending; a stall or any other failure is recorded on the job for Retry.
 */
export function settleFailedTransfer(
  passSignal: AbortSignal,
  transfer: AbortSignal,
  error: unknown,
  codes: { cancelledCode: string; failedCode: string },
): { release: true } | { release: false; code: string } {
  if (passSignal.aborted) return { release: true };
  const code =
    stringErrorCode(transfer.reason) ??
    (transfer.aborted ? codes.cancelledCode : (stringErrorCode(error) ?? codes.failedCode));
  return { release: false, code };
}
/** Publish every pending job for one account, one at a time, fenced by generation. */
export async function publishSourceFiles<J extends SourceFileJob>(
  db: Db,
  jobs: SourceFileJobs<J>,
  root: string,
  account: string,
  generation: number,
  signal: AbortSignal,
  options: PublishOptions<J>,
  hooks: SourceFileHooks<J> = {},
): Promise<void> {
  jobs.recover(account);
  await cleanupSourceFiles(jobs, root, account, false);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const directory = await safeSourceFilePath(root, account, account + '/placeholder');
  await chmod(root, 0o700);
  await mkdir(resolve(directory, '..'), { recursive: true, mode: 0o700 });
  await chmod(resolve(directory, '..'), 0o700);
  let processed = 0;
  for (;;) {
    if (options.maxJobs !== undefined && processed >= options.maxJobs) break;
    signal.throwIfAborted();
    const c = getSourceConnection(db, account);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    const pending = jobs.pending(account);
    if (!pending) break;
    // Each job is the run's progress, as a page is (refactoring-roadmap-2026-10 D9).
    noteRunActivity();
    const temp = account + '/' + SOURCE_FILE_STAGING_PREFIX + randomUUID() + '.tmp';
    let job = jobs.claim(pending.id, generation, temp, temp);
    const abort = new AbortController();
    const cancel = (): void => abort.abort(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setInterval(() => {
      if (!jobs.current(job)) abort.abort(new Error(options.cancelledCode));
    }, 100);
    let published = false;
    let stop: unknown;
    let stopWatching = (): void => {};
    try {
      const tempPath = await safeSourceFilePath(root, account, temp);
      const configuredLimit =
        typeof options.automaticLimitBytes === 'function' ? options.automaticLimitBytes() : options.automaticLimitBytes;
      const automaticLimit =
        options.automaticLimitBytes !== undefined && job.requested_at == null && !options.automaticLimitExempt?.(job)
          ? configuredLimit
          : undefined;
      stopWatching = watchSourceFileProgress(tempPath, abort, {
        ...options.progressOptions,
        ...(automaticLimit === undefined ? {} : { maxBytes: automaticLimit }),
      });
      await options.acquire(job, tempPath, abort.signal);
      abort.signal.throwIfAborted();
      if (automaticLimit !== undefined) {
        const staged = await lstat(tempPath);
        requireSource(staged.size < automaticLimit, 'attachment-auto-size-limit');
      }
      await chmod(tempPath, 0o600);
      await hooks.afterWrite?.();
      const info = await hashSourceFile(tempPath, abort.signal);
      if (automaticLimit !== undefined) requireSource(info.bytes < automaticLimit, 'attachment-auto-size-limit');
      options.verify?.(job, info.bytes, info.digest);
      const descriptor = jobs.snapshot(job.id)!;
      const detected = needsSourceFileHeader(descriptor) ? await readSourceFileHeader(tempPath) : undefined;
      const leaf = sourceFileLeaf(descriptor, detected),
        stat = await lstat(tempPath);
      let path = '';
      for (;;) {
        abort.signal.throwIfAborted();
        requireSource(jobs.current(job), 'stale-file-publication');
        const reservation = reserveFileName(
          db,
          jobs.source,
          account,
          job.id,
          job.fingerprint,
          leaf,
          descriptor.timestamp,
          temp,
          stat.dev,
          stat.ino,
          (p) => jobs.pathQueued(p) || jobs.pathInUse(p),
        );
        const relative = account + '/' + reservation.basename;
        path = await safeSourceFilePath(root, account, relative);
        job = jobs.assignPath(job, relative);
        jobs.preparePublication(job, info.bytes, info.digest);
        abort.signal.throwIfAborted();
        try {
          await link(tempPath, path);
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
          // Never queue the external occupant for removal, including on a later failure.
          job = jobs.assignPath(job, temp);
          retireFileName(db, reservation);
        }
      }
      await hooks.afterRename?.();
      jobs.finish(job);
      published = true;
      await hooks.onPublished?.(job, path);
    } catch (e) {
      if (published) throw e;
      const outcome = settleFailedTransfer(signal, abort.signal, e, options);
      if (outcome.release) jobs.release(job);
      else jobs.fail(job, options.failCode?.(outcome.code, e, abort.signal.reason) ?? outcome.code);
      if (options.stopOn?.(e, abort.signal.reason)) stop = e;
    } finally {
      stopWatching();
      clearInterval(timer);
      signal.removeEventListener('abort', cancel);
    }
    processed++;
    await cleanupSourceFiles(jobs, root, account, false);
    if (stop) throw stop;
  }
}

/**
 * Slack file downloads (add-slack-source, D120): the shared source-file store
 * plus an acquire step that has the workspace source download the file into a
 * private staging folder beside the job's temp path, then moves the one file
 * it wrote to that temp path. A failed or interrupted download removes the
 * folder; one a crash left behind is swept before the account's next pass
 * (`sweepTransferStaging`, shared with WhatsApp), and its temp file goes through the shared
 * recover and cleanup. A download may stream to `<output>.part` and rename it complete, at
 * the file pace Brief passes (D119), so the no-progress watcher measures that
 * stream (`slackDownloadSize`), never only the temp path that exists at the end.
 */
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '../../db/index';
import { requireSource } from '../../source/contract';
import {
  freeSlackFiles,
  pendingSlackFile,
  requeueTransientSlackFiles,
  settleFreedSlackFiles,
  slackFileEngine,
  SLACK_TRANSIENT_DOWNLOAD_CODES,
  type SlackFileJob,
} from '../../db/slack/slackFiles';
import { SLACK_FILE_GONE, SLACK_FILE_NOT_DOWNLOADABLE } from '../../db/slack/slack';
import type { SlackPace } from '../../connectors/slack/workspace-source';
import { SlackError } from '../../connectors/slack/errors';
import {
  cleanupSourceFiles,
  fileJobsPort,
  publishSourceFiles,
  stringErrorCode,
  sweepTransferStaging,
  verifiedSourceFile,
  type SourceFileHooks,
  type SourceFileJobs,
} from './sourceFileStore';
import type { SourceFileProgressOptions } from './sourceFileProgress';
import { automaticDownloadLimitBytesFor } from '../../shared/web/messageAttachmentSize';

/** The shared port, with Slack's explicit requests before automatic small files. */
export function slackFileJobs(db: Db, now: () => number = Date.now): SourceFileJobs<SlackFileJob> {
  return { ...fileJobsPort(db, slackFileEngine, 'downloaded'), pending: (a) => pendingSlackFile(db, a, now()) };
}
/** A download with no byte progress for this long fails for Retry. */
export const SLACK_DOWNLOAD_IDLE_MS = 5 * 60_000;
const STAGING = '.staging';
const stagedFile = (tempPath: string): string => join(`${tempPath}${STAGING}`, 'file');
/** Slack shipped with readable names: only the current staging name exists. */
const sweepStaging = (root: string, account: string): Promise<void> => sweepTransferStaging(root, account, ['current']);

/**
 * How much of a download is on disk: the download's `.part` stream, the file it
 * renamed complete, or the temp path it was moved to, looked up in that order
 * so a rename between two looks still finds it. Missing everywhere is ENOENT,
 * which the watcher treats as no progress yet.
 */
export async function slackDownloadSize(tempPath: string): Promise<{ size: number }> {
  const target = stagedFile(tempPath);
  let failure: unknown;
  for (const path of [`${target}.part`, target, tempPath]) {
    try {
      return { size: (await lstat(path)).size };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') failure ??= e;
    }
  }
  throw failure ?? Object.assign(new Error('slack-download-not-started'), { code: 'ENOENT' });
}

/** Downloads one held file to a Brief-chosen absolute path, at the file pace (the workspace source's `downloadFile`). */
export interface SlackFileClient {
  filesFetch(
    fileId: string,
    outputPath: string,
    pace: SlackPace,
    o?: { signal?: AbortSignal },
  ): Promise<{ size: number; sha256: string }>;
}

async function download(
  client: SlackFileClient,
  job: SlackFileJob,
  tempPath: string,
  pace: SlackPace,
  signal: AbortSignal,
  automaticLimit: number,
): Promise<void> {
  requireSource(job.downloadable === 1, SLACK_FILE_NOT_DOWNLOADABLE);
  const staging = `${tempPath}${STAGING}`;
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const target = stagedFile(tempPath);
    try {
      await client.filesFetch(job.attachment_key, target, pace, { signal });
    } catch (e) {
      // The client reports Slack no longer serving the file with the same code the file engine marks unavailable.
      if (stringErrorCode(e) === SLACK_FILE_GONE) requireSource(false, SLACK_FILE_GONE);
      throw e;
    }
    // Only a regular file the download wrote moves on: never a link the publisher would chmod through.
    const written = await lstat(target).catch(() => null);
    requireSource(written?.isFile() && !written.isSymbolicLink(), 'slack-helper-failed');
    signal.throwIfAborted();
    requireSource(
      job.requested_at !== null || (written?.size ?? Infinity) < automaticLimit,
      'attachment-auto-size-limit',
    );
    await rename(target, tempPath);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export interface SlackDownloadOptions {
  hooks?: SourceFileHooks<SlackFileJob>;
  maxJobs?: number | undefined;
  now?: () => number;
  /** Test seams for the no-progress watcher: its clock and poll timer. */
  progress?: Pick<SourceFileProgressOptions, 'now' | 'every' | 'pollMs'>;
}
/** Download every pending file of one account, one at a time. */
export async function downloadSlackFiles(
  db: Db,
  root: string,
  client: SlackFileClient,
  account: string,
  generation: number,
  signal: AbortSignal,
  pace: SlackPace,
  options: SlackDownloadOptions = {},
): Promise<void> {
  const { hooks = {}, maxJobs, now = Date.now, progress = {} } = options;
  await sweepStaging(root, account);
  requeueTransientSlackFiles(db, account, now());
  /** Files in a row that Slack gave no usable answer for (make-source-imports-resilient D2, D9). */
  let failedInARow = 0;
  try {
    await publishSourceFiles(
      db,
      slackFileJobs(db, now),
      root,
      account,
      generation,
      signal,
      {
        cancelledCode: 'download-cancelled',
        failedCode: 'download-failed',
        automaticLimitBytes: () => automaticDownloadLimitBytesFor('slack'),
        ...(maxJobs === undefined ? {} : { maxJobs }),
        progressOptions: { ...progress, idleMs: SLACK_DOWNLOAD_IDLE_MS, stat: slackDownloadSize },
        acquire: async (job, tempPath, abortSignal) => {
          await download(client, job, tempPath, pace, abortSignal, automaticDownloadLimitBytesFor('slack'));
          failedInARow = 0;
        },
        // Offline, the session lost or the workspace paused: every other download would fail the same way. 1 file that
        // Slack does not give fails alone (`slack-file-read-failed`), and the pass goes on, unless 5 fail in a row.
        stopOn: (error) => {
          const code = stringErrorCode(error) ?? '';
          if (code === SLACK_FILE_READ_FAILED) return ++failedInARow >= SLACK_FILE_OUTAGE_RUN;
          return (SLACK_TRANSIENT_DOWNLOAD_CODES as readonly string[]).includes(code);
        },
      },
      hooks,
    );
  } catch (error) {
    // 5 files in a row with no usable answer: Slack itself does not answer.
    if (stringErrorCode(error) === SLACK_FILE_READ_FAILED) throw new SlackError('slack-offline');
    throw error;
  }
}

/** The item code of 1 file that Slack gave no usable answer for (make-source-imports-resilient 16.2). */
const SLACK_FILE_READ_FAILED = 'slack-file-read-failed';
/** This many such files in a row stop the pass as `slack-offline` (make-source-imports-resilient D2). */
const SLACK_FILE_OUTAGE_RUN = 5;
export async function cleanupSlackFiles(db: Db, root: string, account?: string): Promise<void> {
  if (account) await sweepStaging(root, account);
  await cleanupSourceFiles(slackFileJobs(db), root, account);
}
/**
 * Free up space (D120): journal the reclaimable copies, delete them through the
 * shared cleanup, and report only what it actually deleted; a copy the cleanup
 * could not delete stays downloaded (settleFreedSlackFiles).
 */
export async function freeSlackSpace(
  db: Db,
  root: string,
  account: string,
  now: number,
): Promise<{ files: number; bytes: number }> {
  const freeing = freeSlackFiles(db, account, now);
  let freed = { files: 0, bytes: 0 };
  try {
    await cleanupSlackFiles(db, root, account);
  } finally {
    // Settled even when the pass throws, so no copy is left on disk as on demand.
    freed = settleFreedSlackFiles(db, account, freeing, now);
  }
  return freed;
}
export async function verifiedSlackFile(db: Db, root: string, id: string): Promise<string | null> {
  return verifiedSourceFile(slackFileJobs(db), root, id);
}

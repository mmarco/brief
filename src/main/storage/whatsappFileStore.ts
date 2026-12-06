/**
 * WhatsApp media downloads (add-whatsapp-source): the shared source-file store
 * plus an acquire step that runs `wacli --read-only media download --output`
 * (no store lock, no session) into a private staging folder beside the job's
 * temp path, then moves the one file it wrote to that temp path. The helper
 * writes its own `.wacli-download-*` temp and renames it, so the staging
 * folder keeps its leftovers out of the account directory; a failed or
 * interrupted download removes the folder, and a boot sweep removes any a
 * crash left.
 *
 * wacli writes `<staging>/.wacli-download-<random>` (`os.CreateTemp`), renames
 * it to `<staging>/media`, and Brief then moves that to the temp path, so the
 * no-progress watcher measures those three in that order
 * (`whatsappDownloadSize`), never only the temp path that exists at the end.
 * In `--read-only` mode wacli v0.19.0 holds the whole file in memory and
 * writes nothing until it is complete, so a slow download shows no progress on
 * disk at all: the stall window is a minute longer than the `--timeout` Brief
 * pins (WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS), and the helper's own timeout reports
 * first. The window still catches a phone re-upload copy that stops growing.
 *
 * WhatsApp's servers keep media for about four weeks, then answer 403/404/410.
 * For a file the user explicitly requested, Brief then
 * asks the user's own phone to re-upload it (`media retry`, narrowed to that
 * message by WacliStoreReader.mediaRetryPlan) and copies wacli's recovered
 * file from `<store>/media/` into the temp path: no symlink on the way, a
 * regular file, opened O_NOFOLLOW and unchanged across the copy. Media nobody
 * asked for is reported unavailable and never costs the phone a request.
 */
import { constants, createWriteStream, type Stats } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Db } from '../../db/index';
import { requireSource } from '../../source/contract';
import {
  pendingWhatsappFile,
  requeueSentWhatsappAttachment,
  requeueTransientWhatsappFiles,
  sentWhatsappAttachmentJob,
  whatsappFileEngine,
  WHATSAPP_TRANSIENT_DOWNLOAD_CODES,
  type WhatsappFileJob,
} from '../../db/whatsapp/whatsappFiles';
import { validateWhatsappAcceptedBinding } from '../../db/whatsapp/whatsappSendAttempts';
import { getWhatsappOperationExecution } from '../../db/whatsapp/whatsappSendExecution';
import { whatsappFileLease } from '../../db/whatsapp/whatsappSendFiles';
import { openSourceFile } from './sourceFileSafety';
import {
  WHATSAPP_MEDIA_EXPIRED,
  WHATSAPP_MEDIA_LIMIT_BYTES,
  WHATSAPP_MEDIA_NOT_ON_PHONE,
  WHATSAPP_MEDIA_OVER_LIMIT,
  WHATSAPP_PHONE_NO_RESPONSE,
} from '../../db/whatsapp/whatsapp';
import { WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS, type WacliClient } from '../../connectors/whatsapp/wacli-client';
import { WacliStoreReader } from '../../connectors/whatsapp/store-reader';
import { runWhatsappWork } from '../workers/whatsappWork';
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
import { MESSAGE_ATTACHMENT_AUTO_LIMIT } from '../../shared/web/messageAttachmentSize';

/** The shared port, with WhatsApp's explicit requests before automatic small media. */
export function whatsappFileJobs(db: Db, now: () => number = Date.now): SourceFileJobs<WhatsappFileJob> {
  return { ...fileJobsPort(db, whatsappFileEngine, 'downloaded'), pending: (a) => pendingWhatsappFile(db, a, now()) };
}
export const WHATSAPP_DOWNLOAD_IDLE_MS = WACLI_MEDIA_DOWNLOAD_TIMEOUT_MS + 60_000;
const STAGING = '.staging';
/** wacli's own stream file, created beside the output it is renamed to. */
const WACLI_STREAM_PREFIX = '.wacli-download-';
const stagedFile = (tempPath: string): string => join(`${tempPath}${STAGING}`, 'media');

/**
 * How much of a download is on disk: wacli's `.wacli-download-*` stream, the
 * file it renamed complete (or a phone re-upload being copied there), or the
 * temp path it was moved to, looked up in that order so a rename between two
 * looks still finds it. Missing everywhere is ENOENT, which the watcher treats
 * as no progress yet.
 */
export async function whatsappDownloadSize(tempPath: string): Promise<{ size: number }> {
  const staging = `${tempPath}${STAGING}`;
  let failure: unknown;
  const note = (e: unknown): void => {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') failure ??= e;
  };
  let streams: string[] = [];
  try {
    streams = (await readdir(staging)).filter((n) => n.startsWith(WACLI_STREAM_PREFIX)).map((n) => join(staging, n));
  } catch (e) {
    note(e);
  }
  for (const path of [...streams, stagedFile(tempPath), tempPath]) {
    try {
      return { size: (await lstat(path)).size };
    } catch (e) {
      note(e);
    }
  }
  throw failure ?? Object.assign(new Error('whatsapp-download-not-started'), { code: 'ENOENT' });
}
/** WhatsApp shipped before readable names, so a crash may have left either staging name. */
const sweepStaging = (root: string, account: string): Promise<void> =>
  sweepTransferStaging(root, account, ['current', 'legacy-digest']);

type MediaClient = Pick<WacliClient, 'mediaDownload' | 'mediaRetry'>;
/** How far back one re-upload request may reach within a chat's day before Brief gives up on it. */
const MEDIA_RETRY_MAX = 100;

/**
 * wacli's recovered file, verified to sit inside `<store>/media/` with no
 * symlink on the way: the media folder itself must be a real directory (a
 * symlinked one could point anywhere), and the path is taken relative to it
 * as Brief spelled the store, never through a resolved target.
 */
export async function storeMediaFile(storeDir: string, path: string): Promise<string> {
  return (await storeMediaEntry(storeDir, path)).path;
}
async function storeMediaEntry(storeDir: string, path: string): Promise<{ path: string; stat: Stats }> {
  const root = resolve(storeDir, 'media');
  let info;
  try {
    info = await lstat(root);
  } catch {
    return requireSource(false, 'whatsapp-helper-failed') as never;
  }
  requireSource(info.isDirectory() && !info.isSymbolicLink(), 'unsafe-helper-path');
  const rel = relative(root, resolve(path));
  requireSource(rel !== '' && !rel.startsWith('..') && !isAbsolute(rel), 'unsafe-helper-path');
  let cursor = root;
  for (const part of rel.split(sep)) {
    cursor = join(cursor, part);
    requireSource(!(await lstat(cursor)).isSymbolicLink(), 'unsafe-helper-path');
  }
  const stat = await lstat(cursor);
  requireSource(stat.isFile(), 'unsafe-helper-path');
  return { path: cursor, stat };
}
async function copyStoreMedia(storeDir: string, path: string, target: string, signal: AbortSignal): Promise<void> {
  const { path: file, stat: before } = await storeMediaEntry(storeDir, path);
  // The helper's limit holds for a phone re-upload too, whatever size the message declared.
  requireSource(before.size <= WHATSAPP_MEDIA_LIMIT_BYTES, WHATSAPP_MEDIA_OVER_LIMIT);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    // The file opened must be the one the walk checked: a folder swapped for a link in between opens another inode.
    const opened = await handle.stat();
    requireSource(opened.ino === before.ino && opened.dev === before.dev, 'unsafe-helper-path');
    await pipeline(
      handle.createReadStream({ autoClose: false }),
      createWriteStream(target, { flags: 'wx', mode: 0o600 }),
      { signal },
    );
  } finally {
    await handle.close();
  }
  const after = await lstat(file);
  requireSource(after.size === before.size && after.mtimeMs === before.mtimeMs, 'attachment-changed');
}
/** The media expired off WhatsApp's servers and the user asked for it: ask their phone. */
async function fromPhone(
  client: MediaClient,
  account: string,
  storeDir: string,
  job: WhatsappFileJob,
  target: string,
  signal: AbortSignal,
): Promise<void> {
  let plan;
  try {
    const reader = WacliStoreReader.open(storeDir);
    try {
      plan = reader.mediaRetryPlan(job.chat_jid, job.message_id);
    } finally {
      reader.close();
    }
  } catch {
    return requireSource(false, WHATSAPP_MEDIA_EXPIRED) as never;
  }
  requireSource(plan, WHATSAPP_MEDIA_EXPIRED);
  requireSource(!plan.gone, WHATSAPP_MEDIA_NOT_ON_PHONE);
  let path = plan.localPath;
  if (!path) {
    requireSource(plan.limit > 0 && plan.limit <= MEDIA_RETRY_MAX, 'whatsapp-helper-failed');
    const outcome = await runWhatsappWork(account, 'acquisition', signal, () =>
      client.mediaRetry(job.chat_jid, job.message_id, plan, { signal }),
    );
    requireSource(outcome.status !== 'not_on_phone', WHATSAPP_MEDIA_NOT_ON_PHONE);
    requireSource(outcome.status !== 'no_response' && outcome.status !== 'not-requested', WHATSAPP_PHONE_NO_RESPONSE);
    requireSource(outcome.status === 'recovered' && outcome.path, 'whatsapp-helper-failed');
    path = outcome.path;
  }
  await copyStoreMedia(storeDir, path, target, signal);
}

async function download(
  client: MediaClient,
  account: string,
  storeDir: string,
  job: WhatsappFileJob,
  tempPath: string,
  signal: AbortSignal,
): Promise<void> {
  // A message deleted since the job was queued is never downloaded (D89).
  requireSource(job.deleted_at === null, 'whatsapp-message-deleted');
  if (job.declared_size !== null && job.declared_size > WHATSAPP_MEDIA_LIMIT_BYTES)
    requireSource(false, WHATSAPP_MEDIA_OVER_LIMIT);
  const staging = `${tempPath}${STAGING}`;
  await mkdir(staging, { recursive: true, mode: 0o700 });
  try {
    const target = stagedFile(tempPath);
    try {
      await client.mediaDownload(job.chat_jid, job.message_id, target, { signal });
    } catch (e) {
      const code = stringErrorCode(e);
      if (code === 'whatsapp-media-over-limit') requireSource(false, WHATSAPP_MEDIA_OVER_LIMIT);
      if (code !== 'whatsapp-media-expired') throw e;
      requireSource(job.requested_at !== null, WHATSAPP_MEDIA_EXPIRED);
      await rm(target, { force: true });
      await fromPhone(client, account, storeDir, job, target, signal);
    }
    // Only a regular file the helper wrote moves on: never a link the publisher would chmod through.
    const written = await lstat(target).catch(() => null);
    requireSource(written?.isFile() && !written.isSymbolicLink(), 'whatsapp-helper-failed');
    signal.throwIfAborted();
    requireSource((written?.size ?? Infinity) <= WHATSAPP_MEDIA_LIMIT_BYTES, WHATSAPP_MEDIA_OVER_LIMIT);
    requireSource(
      job.requested_at !== null || (written?.size ?? Infinity) < MESSAGE_ATTACHMENT_AUTO_LIMIT,
      'attachment-auto-size-limit',
    );
    await rename(target, tempPath);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export interface WhatsappDownloadOptions {
  /** The account's wacli store, where a phone re-upload lands (`<store>/media/`). */
  storeDir: string;
  hooks?: SourceFileHooks<WhatsappFileJob>;
  maxJobs?: number | undefined;
  now?: () => number;
  /** Test seams for the no-progress watcher: its clock and poll timer. */
  progress?: Pick<SourceFileProgressOptions, 'now' | 'every' | 'pollMs'>;
}
/** Download every pending attachment of one account, one at a time. */
export async function downloadWhatsappFiles(
  db: Db,
  root: string,
  client: MediaClient,
  account: string,
  generation: number,
  signal: AbortSignal,
  options: WhatsappDownloadOptions,
): Promise<void> {
  const { storeDir, hooks = {}, maxJobs, now = Date.now, progress = {} } = options;
  await sweepStaging(root, account);
  requeueTransientWhatsappFiles(db, account);
  await publishSourceFiles(
    db,
    whatsappFileJobs(db, now),
    root,
    account,
    generation,
    signal,
    {
      cancelledCode: 'download-cancelled',
      failedCode: 'download-failed',
      automaticLimitBytes: MESSAGE_ATTACHMENT_AUTO_LIMIT,
      ...(maxJobs === undefined ? {} : { maxJobs }),
      progressOptions: { ...progress, idleMs: WHATSAPP_DOWNLOAD_IDLE_MS, stat: whatsappDownloadSize },
      acquire: (job, tempPath, abortSignal) => download(client, account, storeDir, job, tempPath, abortSignal),
      // Offline, or the link is gone: every other download would fail the same way.
      stopOn: (error) =>
        (WHATSAPP_TRANSIENT_DOWNLOAD_CODES as readonly string[]).includes(stringErrorCode(error) ?? ''),
    },
    hooks,
  );
}
export async function cleanupWhatsappFiles(db: Db, root: string, account?: string): Promise<void> {
  if (account) await sweepStaging(root, account);
  await cleanupSourceFiles(whatsappFileJobs(db), root, account);
}
export async function verifiedWhatsappFile(db: Db, root: string, id: string): Promise<string | null> {
  return verifiedSourceFile(whatsappFileJobs(db), root, id);
}

/** Publish the exact accepted outbound bytes through the source file owner after native ack. */
export async function publishWhatsappSentFile(
  db: Db,
  root: string,
  draftRoot: string,
  account: string,
  generation: number,
  operationId: string,
  draftFileId: string,
  chatJid: string,
  messageId: string,
  signal: AbortSignal,
): Promise<void> {
  const execution = getWhatsappOperationExecution(db, account, operationId);
  if (
    !execution ||
    execution.operation.state !== 'sent' ||
    execution.operation.nativeMessageId !== messageId ||
    execution.accountGeneration !== generation ||
    execution.targetJid !== chatJid ||
    execution.part.kind !== 'file' ||
    execution.part.file.id !== draftFileId
  )
    throw new Error('whatsapp-send-file-publication-mismatch');
  validateWhatsappAcceptedBinding(db, execution.snapshot);
  const lease = whatsappFileLease(db, operationId, draftFileId);
  const source = sentWhatsappAttachmentJob(db, account, chatJid, messageId);
  if (
    !lease ||
    lease.account_id !== account ||
    !source ||
    source.generation !== generation ||
    source.chat_jid !== chatJid ||
    source.message_id !== messageId
  )
    throw new Error('whatsapp-send-file-publication-mismatch');
  const jobs = whatsappFileJobs(db);
  if (source.state === 'downloaded') {
    if (
      source.digest !== lease.digest ||
      source.byte_count !== lease.bytes ||
      !(await verifiedSourceFile(jobs, root, source.id, true))
    )
      throw new Error('whatsapp-send-file-published-copy-changed');
    return;
  }
  if (
    source.state !== 'pending' &&
    !requeueSentWhatsappAttachment(db, account, generation, chatJid, messageId, source.id)
  )
    throw new Error('whatsapp-send-file-publication-busy');
  await publishSourceFiles(
    db,
    {
      ...jobs,
      pending: (a) =>
        a === account
          ? (() => {
              const current = sentWhatsappAttachmentJob(db, account, chatJid, messageId);
              return current?.state === 'pending' && current.id === source.id ? current : undefined;
            })()
          : undefined,
    },
    root,
    account,
    generation,
    signal,
    {
      cancelledCode: 'whatsapp-send-file-copy-cancelled',
      failedCode: 'whatsapp-send-file-copy-failed',
      maxJobs: 1,
      acquire: async (_job, tempPath, abortSignal) => {
        const current = whatsappFileLease(db, operationId, draftFileId);
        if (
          !current ||
          current.account_id !== account ||
          current.digest !== lease.digest ||
          current.bytes !== lease.bytes ||
          current.expected_device !== lease.expected_device ||
          current.expected_inode !== lease.expected_inode
        )
          throw new Error('whatsapp-send-file-lease-changed');
        const opened = await openSourceFile(draftRoot, account, current.relative_path, {
          size: current.bytes,
          device: current.expected_device,
          inode: current.expected_inode,
        });
        try {
          await pipeline(
            opened.file.createReadStream({ autoClose: false }),
            createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }),
            { signal: abortSignal },
          );
        } finally {
          await opened.file.close();
        }
      },
      verify: (_job, bytes, digest) => {
        if (bytes !== lease.bytes || digest !== lease.digest) throw new Error('whatsapp-send-file-copy-changed');
      },
    },
  );
  const finished = sentWhatsappAttachmentJob(db, account, chatJid, messageId);
  if (
    !finished ||
    finished.state !== 'downloaded' ||
    finished.digest !== lease.digest ||
    finished.byte_count !== lease.bytes
  )
    throw new Error('whatsapp-send-file-copy-pending');
}

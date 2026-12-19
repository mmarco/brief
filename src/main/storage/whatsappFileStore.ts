/**
 * WhatsApp media downloads (add-whatsapp-source, add-browser-session-sources task 9.4): the shared source-file store
 * plus an acquire step that downloads one message's media through the account's WhatsApp Web page
 * (`WhatsappPageMedia`) into a private staging folder beside the job's temp path, then moves the one file it wrote to
 * that temp path. A failed or interrupted download removes the folder, and a boot sweep removes any a crash left.
 *
 * The page writes the file only when its download is complete, so a slow download shows no progress on disk: the
 * no-progress watcher measures the staged file, then the temp path (`whatsappDownloadSize`), with a window long enough
 * for a whole file at a slow rate.
 *
 * WhatsApp's servers keep media for about four weeks. For a file the user explicitly requested, Brief then asks the
 * user's own phone to send it again through the page (`mediaRerequest`). Media nobody asked for is reported
 * unavailable and never costs the phone a request.
 */
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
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
} from '../../db/whatsapp/whatsapp';
import { runWhatsappWork } from '../workers/whatsappWork';
import type { WhatsappPageMedia } from '../../connectors/whatsapp/browser/client';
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

/** The shared port, with WhatsApp's explicit requests before automatic small media. */
export function whatsappFileJobs(db: Db, now: () => number = Date.now): SourceFileJobs<WhatsappFileJob> {
  return { ...fileJobsPort(db, whatsappFileEngine, 'downloaded'), pending: (a) => pendingWhatsappFile(db, a, now()) };
}
/** A whole 100 MiB file at about 470 kbit/s, and a minute more: the page writes nothing until a download is complete. */
export const WHATSAPP_DOWNLOAD_IDLE_MS = 31 * 60_000;
const STAGING = '.staging';
const stagedFile = (tempPath: string): string => join(`${tempPath}${STAGING}`, 'media');

/**
 * How much of a download is on disk: the file the page wrote, or the temp path it was moved to, looked up in that
 * order so a rename between two looks still finds it. Missing everywhere is ENOENT, which the watcher treats as no
 * progress yet.
 */
export async function whatsappDownloadSize(tempPath: string): Promise<{ size: number }> {
  let failure: unknown;
  for (const path of [stagedFile(tempPath), tempPath]) {
    try {
      return { size: (await lstat(path)).size };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') failure ??= e;
    }
  }
  throw failure ?? Object.assign(new Error('whatsapp-download-not-started'), { code: 'ENOENT' });
}
/** WhatsApp shipped before readable names, so a crash may have left either staging name. */
const sweepStaging = (root: string, account: string): Promise<void> =>
  sweepTransferStaging(root, account, ['current', 'legacy-digest']);

async function download(
  client: WhatsappPageMedia,
  account: string,
  job: WhatsappFileJob,
  tempPath: string,
  signal: AbortSignal,
  automaticLimit: number,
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
      // The page asks the user's own phone for this one message, in the account's page turn.
      try {
        await runWhatsappWork(account, 'acquisition', signal, () =>
          client.mediaRerequest(job.chat_jid, job.message_id, target, { signal }),
        );
      } catch (again) {
        if (stringErrorCode(again) === 'whatsapp-media-over-limit') requireSource(false, WHATSAPP_MEDIA_OVER_LIMIT);
        if (stringErrorCode(again) === 'whatsapp-media-expired') requireSource(false, WHATSAPP_MEDIA_NOT_ON_PHONE);
        throw again;
      }
    }
    // Only a regular file the page wrote moves on: never a link the publisher would chmod through.
    const written = await lstat(target).catch(() => null);
    requireSource(written?.isFile() && !written.isSymbolicLink(), 'whatsapp-media-unavailable');
    signal.throwIfAborted();
    requireSource((written?.size ?? Infinity) <= WHATSAPP_MEDIA_LIMIT_BYTES, WHATSAPP_MEDIA_OVER_LIMIT);
    requireSource(
      job.requested_at !== null || (written?.size ?? Infinity) < automaticLimit,
      'attachment-auto-size-limit',
    );
    await rename(target, tempPath);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export interface WhatsappDownloadOptions {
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
  client: WhatsappPageMedia,
  account: string,
  generation: number,
  signal: AbortSignal,
  options: WhatsappDownloadOptions,
): Promise<void> {
  const { hooks = {}, maxJobs, now = Date.now, progress = {} } = options;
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
      automaticLimitBytes: () => automaticDownloadLimitBytesFor('whatsapp'),
      ...(maxJobs === undefined ? {} : { maxJobs }),
      progressOptions: { ...progress, idleMs: WHATSAPP_DOWNLOAD_IDLE_MS, stat: whatsappDownloadSize },
      acquire: (job, tempPath, abortSignal) =>
        download(client, account, job, tempPath, abortSignal, automaticDownloadLimitBytesFor('whatsapp')),
      // Offline, or the link is gone: every other download would fail the same way. A file that the page could not
      // read (`whatsapp-media-read-failed`, make-source-imports-resilient 16.2) fails only its own job.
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

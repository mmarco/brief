/**
 * Apple Mail's attachment files: the shared source-file store plus the iCloud file pass. A part's bytes come from the
 * account's iCloud Mail page. Bytes never cross main/renderer IPC.
 */
import { writeFile } from 'node:fs/promises';
import { automaticDownloadLimitBytesFor, isMailBodyOrInlineImage } from '../../shared/web/messageAttachmentSize';
import type { Db } from '../../db/index';
import { requireSource } from '../../source/contract';
import { appleMailCleanupPage, appleMailFileEngine, type AppleMailFileJob } from '../../db/apple/appleMailFiles';
import {
  cleanupSourceFiles,
  fileJobsPort,
  publishSourceFiles,
  verifiedSourceFile,
  type SourceFileJobs,
} from './sourceFileStore';
export { safeSourceFilePath as safeAppleMailPath } from './sourceFileSafety';

/** Apple Mail's job port over apple_mail_attachment_downloads and apple_mail_file_cleanup. */
export function appleMailFileJobs(db: Db): SourceFileJobs<AppleMailFileJob> {
  return fileJobsPort(db, appleMailFileEngine, 'downloaded');
}

/** A Disconnect's file stage for one account: remove its journaled copies, or throw while any removal is pending. */
export async function cleanupAppleMailAccountFiles(db: Db, root: string, accountId: string): Promise<void> {
  await cleanupAppleMailFiles(db, root, accountId);
  if (appleMailCleanupPage(db, accountId).length) throw new Error('Apple Mail file cleanup pending');
}
export async function cleanupAppleMailFiles(db: Db, root: string, account?: string): Promise<void> {
  await cleanupSourceFiles(appleMailFileJobs(db), root, account);
}
/** Content's check of a stored copy (size only); Reveal also re-hashes it (verifiedAppleMailFile). */
export async function inspectedAppleMailFile(
  db: Db,
  root: string,
  id: string,
  verifyDigest = false,
): Promise<string | null> {
  return verifiedSourceFile(appleMailFileJobs(db), root, id, verifyDigest);
}
export const verifiedAppleMailFile = (db: Db, root: string, id: string): Promise<string | null> =>
  inspectedAppleMailFile(db, root, id, true);

/** What the iCloud file pass reads: 1 part of a message, with "do not mark as read" (task 10.2). */
export interface IcloudMailPartReader {
  partBytes(folder: string, uid: number, partId: string): Promise<Buffer>;
}

/**
 * The iCloud Mail file pass: each queued attachment's bytes from the account's iCloud Mail page. A message's id names
 * its folder, UID validity and UID (`icloudMailKey`).
 */
export async function downloadIcloudMailFiles(
  db: Db,
  root: string,
  account: string,
  generation: number,
  reader: IcloudMailPartReader,
  signal: AbortSignal,
  maxJobs?: number,
): Promise<void> {
  await publishSourceFiles(db, appleMailFileJobs(db), root, account, generation, signal, {
    cancelledCode: 'download-cancelled',
    failedCode: 'download-failed',
    automaticLimitBytes: () => automaticDownloadLimitBytesFor('apple-mail'),
    automaticLimitExempt: (job) => isMailBodyOrInlineImage(job),
    ...(maxJobs === undefined ? {} : { maxJobs }),
    async acquire(job, tempPath) {
      const match = /^(.*):(\d+):(\d+)$/.exec(job.message_id);
      requireSource(match, 'mail-file-not-downloaded');
      const bytes = await reader.partBytes(match[1]!, Number(match[3]), job.part_key);
      await writeFile(tempPath, bytes, { mode: 0o600, flag: 'wx' });
    },
    // The declared size comes from the part list: the file's size or an upper bound of it (`icloudPartFileSize`), as
    // Outlook's listed size is. A file may be smaller than declared, never larger.
    verify: (job, bytes) =>
      requireSource(job.declared_size === null || bytes <= job.declared_size, 'attachment-size-mismatch'),
    // An unread message's part is not downloaded until the message is read (`partBytes`): Retry-able, not failed.
    failCode: (code, error) =>
      (error as Error | undefined)?.message === 'mail-file-not-downloaded' ? 'mail-file-not-downloaded' : code,
    // A lost session or a changed web app stops the pass; the jobs stay queued for the next one. A part that the
    // message does not hold (`apple-mail-part-missing`, make-source-imports-resilient 11.4, D9) fails only its own
    // job: the pass goes on, and the Apple Account stays connected.
    stopOn: (error) => /^Browser(SignInNeeded|NeedsUpdate)Error$/.test((error as Error | undefined)?.name ?? ''),
  });
}

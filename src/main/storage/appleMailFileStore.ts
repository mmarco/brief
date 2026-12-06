/**
 * Apple Mail's attachment files: the shared source-file store plus Mail's
 * acquisition step. A part is streamed out of Mail's own .emlx (or its
 * attachment file) through its transfer decoder, only while that source file
 * still has the fingerprint the walk recorded. Bytes never cross main/renderer
 * IPC.
 */
import { writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Db } from '../../db/index';
import { appleMailAccountAuthority } from '../../db/apple/appleMailAccounts';
import type { AppleMailAttachment } from '../../source/contract';
import { requireSource } from '../../source/contract';
import { safeMailSourcePath, mailFileFingerprint } from '../../connectors/apple-mail/source-mime';
import { MailTransferDecoder } from '../../connectors/apple-mail/transfer-decoder';
import { appleMailCleanupPage, appleMailFileEngine, type AppleMailFileJob } from '../../db/apple/appleMailFiles';
import { MESSAGE_ATTACHMENT_AUTO_LIMIT, isMailBodyOrInlineImage } from '../../shared/web/messageAttachmentSize';
import { limitSourceFileStream } from '../../shared/node/limitSourceFileStream';
import {
  cleanupSourceFiles,
  fileJobsPort,
  publishSourceFiles,
  stringErrorCode,
  verifiedSourceFile,
  type SourceFileJobs,
} from './sourceFileStore';
export { safeSourceFilePath as safeAppleMailPath, hashSourceFile as hashAppleMailFile } from './sourceFileSafety';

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

export interface AppleMailFileHooks {
  afterWrite?: () => Promise<void>;
  afterRename?: () => Promise<void>;
  onDownloaded?: (job: AppleMailFileJob, path: string) => Promise<void>;
}

async function acquirePart(
  db: Db,
  account: string,
  sourceRoot: string,
  job: AppleMailFileJob,
  tempPath: string,
  signal: AbortSignal,
): Promise<void> {
  const locator = job.locator_json === null ? null : (JSON.parse(job.locator_json) as AppleMailAttachment['locator']);
  requireSource(locator, 'mail-file-not-downloaded');
  const source = await safeMailSourcePath(sourceRoot, locator.path);
  const owner = appleMailAccountAuthority(db, account);
  requireSource(owner && locator.path.split('/')[0] === owner.authority, 'mail-file-account-mismatch');
  requireSource((await mailFileFingerprint(source)) === locator.fingerprint, 'mail-source-file-changed');
  if (locator.end > locator.start)
    await pipeline(
      createReadStream(source, { start: locator.start, end: locator.end - 1, signal }),
      new MailTransferDecoder(locator.encoding),
      limitSourceFileStream(
        job.requested_at == null && !isMailBodyOrInlineImage(job) ? MESSAGE_ATTACHMENT_AUTO_LIMIT : undefined,
      ),
      createWriteStream(tempPath, { mode: 0o600, flags: 'wx' }),
      { signal },
    );
  else await writeFile(tempPath, Buffer.alloc(0), { mode: 0o600, flag: 'wx' });
  requireSource((await mailFileFingerprint(source)) === locator.fingerprint, 'mail-source-file-changed');
}

export async function downloadAppleMailFiles(
  db: Db,
  root: string,
  account: string,
  generation: number,
  sourceRoot: string,
  signal: AbortSignal,
  hooks: AppleMailFileHooks = {},
  maxJobs?: number,
): Promise<void> {
  await publishSourceFiles(
    db,
    appleMailFileJobs(db),
    root,
    account,
    generation,
    signal,
    {
      cancelledCode: 'download-cancelled',
      failedCode: 'download-failed',
      automaticLimitBytes: MESSAGE_ATTACHMENT_AUTO_LIMIT,
      automaticLimitExempt: isMailBodyOrInlineImage,
      ...(maxJobs === undefined ? {} : { maxJobs }),
      acquire: (job, tempPath, abortSignal) => acquirePart(db, account, sourceRoot, job, tempPath, abortSignal),
      verify: (job, bytes) =>
        requireSource(
          job.declared_size === null ||
            job.declared_size === bytes ||
            (job.error_code === 'attachment-auto-size-limit' && bytes >= MESSAGE_ATTACHMENT_AUTO_LIMIT),
          'attachment-size-mismatch',
        ),
      // A part whose source file is gone, or was never downloaded by Mail, is not a failure Brief can retry alone.
      // A stall's own code (the transfer's abort reason) wins over the error's, as before the move.
      failCode: (code, error, reason) =>
        (stringErrorCode(reason) ?? stringErrorCode(error)) === 'ENOENT' ||
        (error as Error | undefined)?.message === 'mail-file-not-downloaded'
          ? 'mail-file-not-downloaded'
          : code,
      // Lost Full Disk Access fails every later file too.
      stopOn: (error, reason) => ['EPERM', 'EACCES'].includes(stringErrorCode(reason) ?? stringErrorCode(error) ?? ''),
    },
    {
      ...(hooks.afterWrite ? { afterWrite: hooks.afterWrite } : {}),
      ...(hooks.afterRename ? { afterRename: hooks.afterRename } : {}),
      ...(hooks.onDownloaded ? { onPublished: hooks.onDownloaded } : {}),
    },
  );
}

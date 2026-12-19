/** Gmail's attachment files: the shared source-file store plus Gmail's download step. */
import { writeFile } from 'node:fs/promises';
import type { Db } from '../../db/index';
import type { GmailSourceClient } from '../../connectors/gmail/source-client';
import { BrowserSignInNeededError } from '../../shared/node/browser-session/errors';
import { requireSource } from '../../source/contract';
import { gmailFileEngine, type GmailFileJob } from '../../db/gmail/gmailFiles';
import {
  cleanupSourceFiles,
  fileJobsPort,
  verifiedSourceFile,
  publishSourceFiles,
  type SourceFileJobs,
} from './sourceFileStore';
import type { watchSourceFileProgress } from './sourceFileProgress';
import { automaticDownloadLimitBytesFor, isMailBodyOrInlineImage } from '../../shared/web/messageAttachmentSize';

export { safeSourceFilePath as safeGmailPath, hashSourceFile as hashGmailFile } from './sourceFileSafety';
/** Gmail's job port over gmail_attachment_downloads and gmail_file_cleanup. */
export function gmailFileJobs(db: Db): SourceFileJobs<GmailFileJob> {
  return fileJobsPort(db, gmailFileEngine, 'downloaded');
}
export async function cleanupGmailFiles(db: Db, root: string, account?: string): Promise<void> {
  await cleanupSourceFiles(gmailFileJobs(db), root, account);
}
export async function verifiedGmailFile(db: Db, root: string, id: string): Promise<string | null> {
  return verifiedSourceFile(gmailFileJobs(db), root, id);
}
export interface GmailFileHooks {
  afterWrite?: () => Promise<void>;
  afterRename?: () => Promise<void>;
  onDownloaded?: (job: GmailFileJob, path: string) => Promise<void>;
}
export async function downloadGmailFiles(
  db: Db,
  root: string,
  account: string,
  generation: number,
  client: Pick<GmailSourceClient, 'downloadSourceAttachment'>,
  signal: AbortSignal,
  hooks: GmailFileHooks = {},
  maxJobs?: number,
  progressOptions?: Parameters<typeof watchSourceFileProgress>[2],
): Promise<void> {
  await publishSourceFiles(
    db,
    gmailFileJobs(db),
    root,
    account,
    generation,
    signal,
    {
      cancelledCode: 'download-cancelled',
      failedCode: 'download-failed',
      automaticLimitBytes: () => automaticDownloadLimitBytesFor('gmail'),
      automaticLimitExempt: isMailBodyOrInlineImage,
      ...(maxJobs === undefined ? {} : { maxJobs }),
      ...(progressOptions === undefined ? {} : { progressOptions }),
      async acquire(job, tempPath, abortSignal) {
        if (job.inline_data !== null) {
          requireSource(/^[A-Za-z0-9_-]*={0,2}$/.test(job.inline_data), 'invalid-attachment-data');
          const bytes = Buffer.from(job.inline_data, 'base64url');
          if (job.requested_at == null && !isMailBodyOrInlineImage(job))
            requireSource(bytes.length < automaticDownloadLimitBytesFor('gmail'), 'attachment-auto-size-limit');
          await writeFile(tempPath, bytes, {
            mode: 0o600,
            flag: 'wx',
            signal: abortSignal,
          });
        } else {
          requireSource(job.provider_id, 'attachment-unavailable');
          await client.downloadSourceAttachment(job.message_id, job.provider_id, tempPath, abortSignal);
        }
      },
      verify: (job, bytes) =>
        requireSource(
          job.declared_size === null ||
            job.declared_size === bytes ||
            (job.error_code === 'attachment-auto-size-limit' && bytes >= automaticDownloadLimitBytesFor('gmail')),
          'attachment-size-mismatch',
        ),
      // A lost browser session ends the pass once the failed job is recorded and cleaned.
      stopOn: (e) => e instanceof BrowserSignInNeededError,
    },
    {
      ...(hooks.afterWrite ? { afterWrite: hooks.afterWrite } : {}),
      ...(hooks.afterRename ? { afterRename: hooks.afterRename } : {}),
      ...(hooks.onDownloaded ? { onPublished: hooks.onDownloaded } : {}),
    },
  );
}

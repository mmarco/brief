/** Outlook Mail's attachment files: the shared source-file store plus the download step of the acquisition seam. */
import type { Db } from '../../db/index';
import type { OutlookMailReadBase } from '../../connectors/outlook-mail/source-client';
import { requireSource } from '../../source/contract';
import { outlookMailFileEngine, type OutlookMailFileJob } from '../../db/outlook-mail/outlookMailFiles';
import { MESSAGE_ATTACHMENT_AUTO_LIMIT } from '../../shared/web/messageAttachmentSize';
import {
  cleanupSourceFiles,
  fileJobsPort,
  verifiedSourceFile,
  publishSourceFiles,
  type SourceFileJobs,
} from './sourceFileStore';

export const decorativeOutlookInline = (job: OutlookMailFileJob): boolean =>
  job.kind === 'file' && Boolean(job.content_id) && job.mime_type?.toLowerCase().startsWith('image/') === true;

const SESSION_FAILURES = new Set([
  'BrowserSignInNeededError',
  'BrowserNeedsUpdateError',
  'AccountNotUsableError',
  'BrowserLeaseDeniedError',
  'ChromeUnavailableError',
]);
const sessionFailure = (error: unknown): boolean =>
  error instanceof Error && (error.message === 'reconnect-needed' || SESSION_FAILURES.has(error.name));

/** Outlook Mail's job port over outlook_mail_attachment_downloads and outlook_mail_file_cleanup. */
export function outlookMailFileJobs(db: Db): SourceFileJobs<OutlookMailFileJob> {
  return fileJobsPort(db, outlookMailFileEngine, 'downloaded');
}
export async function cleanupOutlookMailFiles(db: Db, root: string, account?: string): Promise<void> {
  await cleanupSourceFiles(outlookMailFileJobs(db), root, account);
}
export async function verifiedOutlookMailFile(db: Db, root: string, id: string): Promise<string | null> {
  return verifiedSourceFile(outlookMailFileJobs(db), root, id);
}
export async function downloadOutlookMailFiles(
  db: Db,
  root: string,
  account: string,
  generation: number,
  client: Pick<OutlookMailReadBase, 'downloadAttachment'>,
  signal: AbortSignal,
  maxJobs?: number,
): Promise<void> {
  const jobs = outlookMailFileJobs(db);
  await publishSourceFiles(
    db,
    {
      ...jobs,
      // A lost page says nothing about the file. Keep it queued for a later connected pass.
      fail: (job, code) => (code === 'outlook-mail-session-unavailable' ? jobs.release(job) : jobs.fail(job, code)),
    },
    root,
    account,
    generation,
    signal,
    {
      cancelledCode: 'download-cancelled',
      failedCode: 'download-failed',
      automaticLimitBytes: MESSAGE_ATTACHMENT_AUTO_LIMIT,
      automaticLimitExempt: decorativeOutlookInline,
      ...(maxJobs === undefined ? {} : { maxJobs }),
      async acquire(job, tempPath, abortSignal) {
        // A cloud link's job starts settled as missing; this refuses one that ever reaches a pass.
        requireSource(job.kind === 'file' || job.kind === 'item', 'attachment-unavailable');
        const limit =
          job.requested_at == null && !decorativeOutlookInline(job) ? MESSAGE_ATTACHMENT_AUTO_LIMIT : undefined;
        await client.downloadAttachment(job.message_id, job.attachment_key, job.kind, tempPath, abortSignal, limit);
      },
      // An attached email's MIME is not its declared item size; only file attachments are checked. The declared `size`
      // is the stored attachment, overhead included (240 bytes over its content on a real mailbox), so content may be
      // smaller than declared but never larger.
      verify: (job, bytes) =>
        requireSource(
          job.kind !== 'file' ||
            job.declared_size === null ||
            bytes <= job.declared_size ||
            (job.error_code === 'attachment-auto-size-limit' && bytes >= MESSAGE_ATTACHMENT_AUTO_LIMIT),
          'attachment-size-mismatch',
        ),
      failCode: (code, error) => (sessionFailure(error) ? 'outlook-mail-session-unavailable' : code),
      stopOn: sessionFailure,
    },
  );
}

/** Outlook Mail's attachment files: the shared source-file store plus the Graph download step. */
import type { Db } from '../../db/index';
import {
  OutlookGraphError,
  OutlookTokenExpiredError,
  type OutlookMailGraph,
} from '../../connectors/outlook-mail/graph-client';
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

const TOKEN_CODES: ReadonlySet<string> = new Set([new OutlookTokenExpiredError().code, 'outlook-mail-token-rejected']);

export const decorativeOutlookInline = (job: OutlookMailFileJob): boolean =>
  job.kind === 'file' && Boolean(job.content_id) && job.mime_type?.toLowerCase().startsWith('image/') === true;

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
  graph: Pick<OutlookMailGraph, 'downloadAttachment'>,
  signal: AbortSignal,
  maxJobs?: number,
): Promise<void> {
  const jobs = outlookMailFileJobs(db);
  await publishSourceFiles(
    db,
    {
      ...jobs,
      // An expired or rejected access token says nothing about the file: like a cancelled pass's transfer, the job
      // goes back to the queue (its partial bytes still journalled for cleanup) for the next pass with a fresh token.
      fail: (job, code) => (TOKEN_CODES.has(code) ? jobs.release(job) : jobs.fail(job, code)),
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
        await graph.downloadAttachment(job.message_id, job.attachment_key, job.kind, tempPath, abortSignal, limit);
      },
      // An attached email's MIME is not its declared item size; only file attachments are checked. Graph's `size` is
      // the stored attachment, overhead included (240 bytes over its content on a real mailbox), so content may be
      // smaller than declared but never larger.
      verify: (job, bytes) =>
        requireSource(
          job.kind !== 'file' ||
            job.declared_size === null ||
            bytes <= job.declared_size ||
            (job.error_code === 'attachment-auto-size-limit' && bytes >= MESSAGE_ATTACHMENT_AUTO_LIMIT),
          'attachment-size-mismatch',
        ),
      // An expired token or a rejected credential ends the pass once the job is settled and cleaned.
      stopOn: (e) =>
        e instanceof OutlookTokenExpiredError ||
        (e as { code?: unknown } | null)?.code === 'outlook-mail-token-expired' ||
        (e instanceof OutlookGraphError &&
          (e.code === 'outlook-mail-credential-rejected' || e.code === 'outlook-mail-token-rejected')),
    },
  );
}

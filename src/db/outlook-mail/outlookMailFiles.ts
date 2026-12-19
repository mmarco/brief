import { outlookInlineImageSql } from '../source/mailAttachmentPolicy';
import type { Db } from '../index';
import { queueOutlookMailFileRemoval, type OutlookAttachmentRow } from './outlookMail';
import { createFileJobs, fileRetrySql } from '../source/sourceFileJobs';
import { stmt } from '../statements';
import { hasRetainedVersionStore } from '../source/sourceLifecycle';
import { acquisitionRetiredSql } from '../source/sourceRecordFiles';
import { automaticDownloadLimitBytesFor } from '../../shared/web/messageAttachmentSize';
export interface OutlookMailFileJob extends OutlookAttachmentRow {
  account_id: string;
  message_id: string;
  generation: number;
  state: string;
  relative_path: string | null;
  temp_path: string | null;
  digest: string | null;
  byte_count: number | null;
  requested_at: number | null;
  error_code: string | null;
}
/** Outlook Mail attachment downloads on the shared file-job engine (src/db/source/sourceFileJobs.ts). */
export const outlookMailFileEngine = createFileJobs<OutlookMailFileJob>({
  table: 'outlook_mail_attachment_downloads',
  attachmentsTable: 'outlook_mail_attachments',
  automaticExemptSql: outlookInlineImageSql,
  cleanupTable: 'outlook_mail_file_cleanup',
  filenameSql: `SELECT a.filename,a.mime_type mime,NULL bodyFormat,m.timestamp,a.fingerprint,d.generation,r.revision FROM outlook_mail_attachments a
 JOIN outlook_mail_attachment_downloads d ON d.attachment_id=a.id JOIN outlook_mail_messages m ON m.record_id=a.record_id
 JOIN source_records r ON r.id=m.record_id WHERE a.id=?`,
  jobSql: `SELECT a.*,d.account_id,d.generation,d.state,d.relative_path,d.temp_path,d.digest,d.byte_count,d.error_code,d.requested_at,m.message_id
 FROM outlook_mail_attachments a JOIN outlook_mail_attachment_downloads d ON d.attachment_id=a.id
 JOIN outlook_mail_messages m ON m.record_id=a.record_id WHERE a.id=?`,
  active: 'downloading',
  done: 'downloaded',
  code: 'outlook-mail',
  retryableExtra: [],
  failState: () => 'failed',
  queueRemoval: queueOutlookMailFileRemoval,
});
export const {
  job: outlookMailFileJob,
  local: outlookMailLocalFile,
  pending: pendingOutlookMailFile,
  current: currentOutlookMailFile,
  claim: claimOutlookMailFile,
  preparePublication: prepareOutlookMailFilePublication,
  finish: finishOutlookMailFile,
  queuePathCleanup: queueOutlookMailPathCleanup,
  fail: failOutlookMailFile,
  release: releaseOutlookMailFile,
  recover: recoverOutlookMailFiles,
  change: changeOutlookMailFile,
  markMissing: markOutlookMailFileMissing,
  cleanupPage: outlookMailCleanupPage,
  finishCleanup: finishOutlookMailCleanup,
} = outlookMailFileEngine;
/**
 * The account's attachments still to download, as the file drain's count ('' when none): the waiting files and a
 * failed file whose next try came (make-source-imports-resilient D9). A message Deleted at source (or from Brief)
 * downloads nothing more, so none of its files waits (retain-deleted-source-records).
 */
export function outlookMailRemainingFiles(db: Db, accountId: string, now: number = Date.now()): string {
  const retired = hasRetainedVersionStore(db)
    ? ` AND NOT ${acquisitionRetiredSql('outlook_mail_attachments', 'j.attachment_id')}`
    : '';
  const n = (
    stmt(
      db,
      `SELECT count(*) n FROM outlook_mail_attachment_downloads j JOIN outlook_mail_attachments a ON a.id=j.attachment_id
       WHERE j.account_id=? AND (j.state='pending' OR ${fileRetrySql('j').due}) AND
       (j.requested_at IS NOT NULL OR ${outlookInlineImageSql} OR (a.declared_size IS NOT NULL AND a.declared_size>=0 AND a.declared_size<?))${retired}`,
    ).get(accountId, now, automaticDownloadLimitBytesFor('outlook-mail')) as { n: number }
  ).n;
  return n ? String(n) : '';
}
/** A cloud link attachment: never downloaded, so it has no file action at all (spec "Outlook Mail attachments"). */
export function outlookMailCloudLink(db: Db, id: string): boolean {
  return !!stmt(db, "SELECT 1 FROM outlook_mail_attachments WHERE id=? AND kind='reference'").get(id);
}

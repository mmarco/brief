/** iMessage attachment copy jobs: static SQL over imessage_attachment_copies and imessage_file_cleanup. */
import { stmt } from '../statements';
import type { Db } from '../index';
import { queueImessageFileRemoval, type ImessageAttachmentRow } from './imessage';
import { createFileJobs } from '../source/sourceFileJobs';

export interface ImessageFileJob extends ImessageAttachmentRow {
  account_id: string;
  generation: number;
  state: string;
  relative_path: string | null;
  temp_path: string | null;
  digest: string | null;
  byte_count: number | null;
  error_code: string | null;
  requested_at: number | null;
}
/** Absent at the source: deleted in Messages or kept only in iCloud. */
export const SOURCE_FILE_UNAVAILABLE = 'source-file-unavailable';

/** iMessage copies on the shared file-job engine (src/db/source/sourceFileJobs.ts). */
export const imessageFileEngine = createFileJobs<ImessageFileJob>({
  table: 'imessage_attachment_copies',
  attachmentsTable: 'imessage_attachments',
  cleanupTable: 'imessage_file_cleanup',
  filenameSql: `SELECT COALESCE(NULLIF(a.transfer_name,''),a.filename) filename,a.mime_type mime,a.uti,CASE WHEN a.is_sticker=1 THEN 'sticker' ELSE NULL END media,1 imessage,m.timestamp,a.fingerprint,d.generation,r.revision FROM imessage_attachments a JOIN imessage_attachment_copies d ON d.attachment_id=a.id JOIN imessage_messages m ON m.record_id=a.record_id JOIN source_records r ON r.id=m.record_id WHERE a.id=?`,
  jobSql: `SELECT a.*,c.account_id,c.generation,c.state,c.relative_path,c.temp_path,c.digest,c.byte_count,c.error_code,c.requested_at
    FROM imessage_attachments a JOIN imessage_attachment_copies c ON c.attachment_id=a.id WHERE a.id=?`,
  active: 'copying',
  done: 'copied',
  code: 'imessage',
  retryableExtra: ['unavailable'],
  failState: (code) => (code === SOURCE_FILE_UNAVAILABLE ? 'unavailable' : 'failed'),
  queueRemoval: queueImessageFileRemoval,
});
export const {
  job: imessageFileJob,
  local: imessageLocalFile,
  pending: pendingImessageFile,
  current: currentImessageFile,
  claim: claimImessageFile,
  preparePublication: prepareImessageFilePublication,
  finish: finishImessageFile,
  fail: failImessageFile,
  release: releaseImessageFile,
  recover: recoverImessageFiles,
  change: changeImessageFile,
  markMissing: markImessageFileMissing,
  cleanupPage: imessageCleanupPage,
  finishCleanup: finishImessageCleanup,
} = imessageFileEngine;
/** Jobs whose original was absent at the source, for a cheap re-check on each run. */
export function unavailableImessageFiles(db: Db, account: string): Array<{ id: string; original_path: string | null }> {
  return stmt(
    db,
    `SELECT c.attachment_id id,a.original_path FROM imessage_attachment_copies c JOIN imessage_attachments a ON a.id=c.attachment_id
    WHERE c.account_id=? AND c.state='unavailable' ORDER BY c.attachment_id`,
  ).all(account) as Array<{ id: string; original_path: string | null }>;
}
export function requeueImessageFile(db: Db, id: string): void {
  stmt(
    db,
    "UPDATE imessage_attachment_copies SET state='pending',phase='queued',error_code=NULL,updated_at=? WHERE attachment_id=? AND state='unavailable'",
  ).run(Date.now(), id);
}

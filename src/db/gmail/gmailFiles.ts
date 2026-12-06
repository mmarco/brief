import { mailBodyOrInlineSql } from '../source/mailAttachmentPolicy';
import type { Db } from '../index';
import { queueGmailFileRemoval, type AttachmentRow } from './gmail';
import { createFileJobs } from '../source/sourceFileJobs';
import { stmt } from '../statements';
export interface GmailFileJob extends AttachmentRow {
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
/** Gmail downloads on the shared file-job engine (src/db/source/sourceFileJobs.ts). */
export const gmailFileEngine = createFileJobs<GmailFileJob>({
  table: 'gmail_attachment_downloads',
  attachmentsTable: 'gmail_attachments',
  automaticExemptSql: mailBodyOrInlineSql,
  cleanupTable: 'gmail_file_cleanup',
  filenameSql: `SELECT a.filename,a.mime_type mime,a.body_format bodyFormat,m.timestamp,a.fingerprint,d.generation,r.revision FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id JOIN gmail_messages m ON m.record_id=a.record_id JOIN source_records r ON r.id=m.record_id WHERE a.id=?`,
  jobSql: `SELECT a.*,d.account_id,d.generation,d.state,d.relative_path,d.temp_path,d.digest,d.byte_count,d.error_code,d.requested_at,m.message_id
 FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id JOIN gmail_messages m ON m.record_id=a.record_id WHERE a.id=?`,
  active: 'downloading',
  done: 'downloaded',
  code: 'gmail',
  retryableExtra: [],
  failState: () => 'failed',
  queueRemoval: queueGmailFileRemoval,
});
export const {
  job: gmailFileJob,
  local: gmailLocalFile,
  pending: pendingGmailFile,
  current: currentGmailFile,
  claim: claimGmailFile,
  preparePublication: prepareGmailFilePublication,
  finish: finishGmailFile,
  queuePathCleanup: queueGmailPathCleanup,
  fail: failGmailFile,
  release: releaseGmailFile,
  recover: recoverGmailFiles,
  change: changeGmailFile,
  markMissing: markGmailFileMissing,
  cleanupPage: gmailCleanupPage,
  finishCleanup: finishGmailCleanup,
  markBodyUnhydratable: markGmailBodyUnhydratable,
} = gmailFileEngine;
export function* downloadedGmailBodies(db: Db, account: string): Iterable<string> {
  let after = '';
  for (;;) {
    const rows = stmt(
      db,
      `SELECT a.id FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id
   JOIN gmail_messages m ON m.record_id=a.record_id WHERE d.account_id=? AND a.body_format IS NOT NULL
   AND d.state='downloaded' AND d.error_code IS NULL AND m.body_status='not-downloaded' AND a.id>? ORDER BY a.id LIMIT 100`,
    ).all(account, after) as { id: string }[];
    if (!rows.length) return;
    for (const row of rows) {
      after = row.id;
      yield row.id;
    }
  }
}

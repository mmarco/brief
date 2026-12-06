import { mailBodyOrInlineSql } from '../source/mailAttachmentPolicy';
import type { Db } from '../index';
import { queueAppleMailFileRemoval, type AttachmentRow } from './appleMail';
import { createFileJobs } from '../source/sourceFileJobs';
import { stmt } from '../statements';
export interface AppleMailFileJob extends AttachmentRow {
  account_id: string;
  message_id: string;
  revision: number;
  generation: number;
  state: string;
  relative_path: string | null;
  temp_path: string | null;
  digest: string | null;
  byte_count: number | null;
  requested_at: number | null;
  error_code: string | null;
}
/** Apple Mail downloads on the shared file-job engine (src/db/source/sourceFileJobs.ts). */
export const appleMailFileEngine = createFileJobs<AppleMailFileJob>({
  table: 'apple_mail_attachment_downloads',
  attachmentsTable: 'apple_mail_attachments',
  automaticExemptSql: mailBodyOrInlineSql,
  cleanupTable: 'apple_mail_file_cleanup',
  filenameSql: `SELECT a.filename,a.mime_type mime,a.body_format bodyFormat,m.timestamp,a.fingerprint,d.generation,r.revision FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id JOIN apple_mail_messages m ON m.record_id=a.record_id JOIN source_records r ON r.id=m.record_id WHERE a.id=?`,
  jobSql: `SELECT a.*,d.account_id,d.generation,d.state,d.relative_path,d.temp_path,d.digest,d.byte_count,d.error_code,d.requested_at,m.message_id,r.revision
 FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id JOIN apple_mail_messages m ON m.record_id=a.record_id JOIN source_records r ON r.id=m.record_id WHERE a.id=?`,
  active: 'downloading',
  done: 'downloaded',
  code: 'appleMail',
  retryableExtra: ['not-downloaded'],
  // A server-only attachment Brief cannot fetch: download it in Mail, then Retry.
  failState: (code) => (code === 'mail-file-not-downloaded' ? 'not-downloaded' : 'failed'),
  // A copy belongs to the message revision it was made from.
  sameJob: (row, job) => row.revision === job.revision,
  queueRemoval: queueAppleMailFileRemoval,
});
export const {
  job: appleMailFileJob,
  local: appleMailLocalFile,
  pending: pendingAppleMailFile,
  current: currentAppleMailFile,
  claim: claimAppleMailFile,
  preparePublication: prepareAppleMailFilePublication,
  finish: finishAppleMailFile,
  queuePathCleanup: queueAppleMailPathCleanup,
  fail: failAppleMailFile,
  release: releaseAppleMailFile,
  recover: recoverAppleMailFiles,
  change: changeAppleMailFile,
  markMissing: markAppleMailFileMissing,
  cleanupPage: appleMailCleanupPage,
  finishCleanup: finishAppleMailCleanup,
  markBodyUnhydratable: markAppleMailBodyUnhydratable,
} = appleMailFileEngine;
export function* downloadedAppleMailBodies(db: Db, account: string): Iterable<string> {
  let after = '';
  for (;;) {
    const rows = stmt(
      db,
      `SELECT a.id FROM apple_mail_attachments a JOIN apple_mail_attachment_downloads d ON d.attachment_id=a.id
   JOIN apple_mail_messages m ON m.record_id=a.record_id WHERE d.account_id=? AND a.body_format IS NOT NULL
   AND d.state='downloaded' AND d.error_code IS NULL AND m.body_status IN ('not-downloaded','partial') AND m.body='' AND a.id>? ORDER BY a.id LIMIT 100`,
    ).all(account, after) as {
      id: string;
    }[];
    if (!rows.length) return;
    for (const row of rows) {
      after = row.id;
      yield row.id;
    }
  }
}

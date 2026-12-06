/**
 * Brief-owned attachment copies of retained records (retain-deleted-source-records, design Decision 1, plan section 7).
 *
 * - A record Deleted at source acquires nothing more: its waiting, failed and in-flight transfers are cancelled at
 *   the deletion (`cancelSourceDeletedFiles`), and the file-job engines never offer, claim or retry a job of a record
 *   whose lifecycle is not current (`acquisitionRetiredSql`). A copy already held stays exactly as it is.
 * - Attachment ownership by version: when a newer delivery replaces or drops an attachment whose published copy an
 *   older retained version holds, the copy stays owned by that version (`source_version_attachment_copies`) instead
 *   of being queued for removal (`retainReplacedAttachmentCopy`), so a historical reader never gets newer bytes and
 *   an older still-owned copy is never destroyed. The source's download table keeps only the current copy.
 * - Only local purge (Delete from Brief, account Delete) journals those copies into the source's own cleanup
 *   journal and removes the rows (`dropVersionAttachmentCopies`), before it deletes the versions.
 *
 * Static table names only (never data), one owner per source with Brief-owned copies.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import type { SourceKind } from '../../source/contract';
import { hasRetainedVersionStore } from './sourceLifecycle';

/** Brief-owned copies of a source's attachments: the attachment rows, their file jobs and the cleanup journal. */
export interface RecordFileOwner {
  attachments: string;
  jobs: string;
  cleanup: string;
  /** The job state of a transfer in flight. */
  active: 'downloading' | 'copying';
  /** The job state of a published copy. */
  done: 'downloaded' | 'copied';
}
export const RECORD_FILE_OWNERS: Partial<Record<SourceKind, RecordFileOwner>> = {
  gmail: {
    attachments: 'gmail_attachments',
    jobs: 'gmail_attachment_downloads',
    cleanup: 'gmail_file_cleanup',
    active: 'downloading',
    done: 'downloaded',
  },
  'apple-mail': {
    attachments: 'apple_mail_attachments',
    jobs: 'apple_mail_attachment_downloads',
    cleanup: 'apple_mail_file_cleanup',
    active: 'downloading',
    done: 'downloaded',
  },
  imessage: {
    attachments: 'imessage_attachments',
    jobs: 'imessage_attachment_copies',
    cleanup: 'imessage_file_cleanup',
    active: 'copying',
    done: 'copied',
  },
  whatsapp: {
    attachments: 'whatsapp_attachments',
    jobs: 'whatsapp_attachment_downloads',
    cleanup: 'whatsapp_file_cleanup',
    active: 'downloading',
    done: 'downloaded',
  },
  slack: {
    attachments: 'slack_attachments',
    jobs: 'slack_attachment_downloads',
    cleanup: 'slack_file_cleanup',
    active: 'downloading',
    done: 'downloaded',
  },
  'outlook-mail': {
    attachments: 'outlook_mail_attachments',
    jobs: 'outlook_mail_attachment_downloads',
    cleanup: 'outlook_mail_file_cleanup',
    active: 'downloading',
    done: 'downloaded',
  },
};

/** The error code a transfer cancelled by its record's source deletion carries. */
export const SOURCE_DELETED_FILE_CODE = 'source-deleted';

/**
 * SQL (static table name, attachment-id expression): the attachment's record is no longer acquired. It is Deleted at
 * source (a retained record never acquires a missing file) or Deleted from Brief (local purge fences every transfer).
 * Callers guard it with `hasRetainedVersionStore`.
 */
export function acquisitionRetiredSql(attachmentsTable: string, attachment: string): string {
  return `EXISTS(SELECT 1 FROM ${attachmentsTable} ra JOIN source_record_lifecycle rl ON rl.record_id=ra.record_id
    WHERE ra.id=${attachment} AND rl.state<>'current')`;
}

function journal(db: Db, owner: RecordFileOwner, account: string, path: string | null): void {
  if (!path) return;
  stmt(
    db,
    `INSERT INTO ${owner.cleanup}(id,account_id,relative_path) VALUES(?,?,?) ON CONFLICT(account_id,relative_path) DO NOTHING`,
  ).run(randomUUID(), account, path);
}

/**
 * The source's own deletion of the record (inside its transaction): every transfer of the record that is waiting,
 * failed or in flight is cancelled with `source-deleted`, an in-flight transfer's staging and named paths are
 * journaled (its fenced finish can no longer publish), and a copy already held is left exactly as it is. The record
 * acquires nothing more; Settings counts no file of it as waiting or failed. Returns how many were cancelled.
 */
export function cancelSourceDeletedFiles(db: Db, source: SourceKind, recordId: string, now: number): number {
  const owner = RECORD_FILE_OWNERS[source];
  if (!owner) return 0;
  const rows = stmt(
    db,
    `SELECT j.attachment_id id,j.account_id,j.state,j.relative_path,j.temp_path FROM ${owner.jobs} j
     JOIN ${owner.attachments} a ON a.id=j.attachment_id
     WHERE a.record_id=? AND j.state IN ('pending','on-demand','failed','${owner.active}')`,
  ).all(recordId) as Array<{
    id: string;
    account_id: string;
    state: string;
    relative_path: string | null;
    temp_path: string | null;
  }>;
  const cancel = stmt(
    db,
    `UPDATE ${owner.jobs} SET state='cancelled',phase='queued',error_code=?,temp_path=NULL,relative_path=NULL,
       byte_count=NULL,digest=NULL,updated_at=? WHERE attachment_id=?`,
  );
  for (const row of rows) {
    if (row.state === owner.active) {
      journal(db, owner, row.account_id, row.temp_path);
      journal(db, owner, row.account_id, row.relative_path);
    }
    cancel.run(SOURCE_DELETED_FILE_CODE, now, row.id);
  }
  return rows.length;
}

/**
 * A newer delivery replaces or drops the attachment (inside the repository write, before its row goes): when the
 * record's retained current version holds its published copy, that version keeps owning the copy (path, size and
 * digest), and the caller must not queue it for removal. False when there is nothing to retain: no retained version
 * (a record acquired before versions existed), no published copy, or a transfer still holding a staging path.
 */
export function retainReplacedAttachmentCopy(
  db: Db,
  source: SourceKind,
  recordId: string,
  attachmentId: string,
  now: number,
): boolean {
  const owner = RECORD_FILE_OWNERS[source];
  if (!owner || !hasRetainedVersionStore(db)) return false;
  const version = stmt(
    db,
    `SELECT current_version_id v FROM source_record_lifecycle
     WHERE record_id=? AND state<>'deleted-from-brief' AND current_version_id IS NOT NULL`,
  ).get(recordId) as { v: string } | undefined;
  if (!version) return false;
  const job = stmt(
    db,
    `SELECT account_id,fingerprint,state,relative_path,temp_path,byte_count,digest FROM ${owner.jobs} WHERE attachment_id=?`,
  ).get(attachmentId) as
    | {
        account_id: string;
        fingerprint: string;
        state: string;
        relative_path: string | null;
        temp_path: string | null;
        byte_count: number | null;
        digest: string | null;
      }
    | undefined;
  if (!job || job.state !== owner.done || !job.relative_path || job.temp_path || job.byte_count === null || !job.digest)
    return false;
  const inserted = stmt(
    db,
    `INSERT OR IGNORE INTO source_version_attachment_copies
     (version_id,record_id,source,account_id,attachment_id,fingerprint,relative_path,byte_count,digest,retained_at)
     VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    version.v,
    recordId,
    source,
    job.account_id,
    attachmentId,
    job.fingerprint,
    job.relative_path,
    job.byte_count,
    job.digest,
    now,
  ).changes;
  if (inserted > 0) return true;
  // An owner row for these bytes already exists: the copy is owned only if it is that row's own path. Otherwise the
  // caller journals this copy (nothing would own it), and the existing row keeps its own.
  const existing = stmt(
    db,
    'SELECT relative_path FROM source_version_attachment_copies WHERE attachment_id=? AND fingerprint=?',
  ).get(attachmentId, job.fingerprint) as { relative_path: string } | undefined;
  return existing !== undefined && existing.relative_path === job.relative_path;
}

/**
 * The delivery brings back exactly the bytes an older version still owns (same attachment, same fingerprint): the
 * current job adopts that copy instead of downloading it again under a second name. Inside the repository write.
 */
export function adoptRetainedAttachmentCopy(
  db: Db,
  source: SourceKind,
  attachmentId: string,
  fingerprint: string,
  now: number,
): void {
  const owner = RECORD_FILE_OWNERS[source];
  if (!owner || !hasRetainedVersionStore(db)) return;
  const held = stmt(
    db,
    'SELECT relative_path,byte_count,digest FROM source_version_attachment_copies WHERE attachment_id=? AND fingerprint=?',
  ).get(attachmentId, fingerprint) as { relative_path: string; byte_count: number; digest: string } | undefined;
  if (!held) return;
  const adopted = stmt(
    db,
    `UPDATE ${owner.jobs} SET state='${owner.done}',phase='ready',relative_path=?,byte_count=?,digest=?,error_code=NULL,
       updated_at=? WHERE attachment_id=? AND fingerprint=? AND state='pending'`,
  ).run(held.relative_path, held.byte_count, held.digest, now, attachmentId, fingerprint).changes;
  // A job that is not waiting (an original found unavailable) adopts nothing: the version keeps owning its copy.
  if (adopted > 0)
    stmt(db, 'DELETE FROM source_version_attachment_copies WHERE attachment_id=? AND fingerprint=?').run(
      attachmentId,
      fingerprint,
    );
}

/**
 * The source delivered a record Deleted at source again (a valid reappearance: `restoreSourceRecord`): the transfers
 * its deletion cancelled are waiting again, so its files are acquired as any current record's are (a source that
 * defers older media marks them on demand after the import, as it does for every waiting file). Returns how many.
 */
export function restoreSourceDeletedFiles(db: Db, source: SourceKind, recordId: string, now: number): number {
  const owner = RECORD_FILE_OWNERS[source];
  if (!owner) return 0;
  return stmt(
    db,
    `UPDATE ${owner.jobs} SET state='pending',phase='queued',error_code=NULL,updated_at=?
     WHERE state='cancelled' AND error_code=? AND attachment_id IN (SELECT id FROM ${owner.attachments} WHERE record_id=?)`,
  ).run(now, SOURCE_DELETED_FILE_CODE, recordId).changes;
}

/** The record's version-owned copies (paths under the source's own root), for purge scope and receipts. */
export function versionAttachmentCopies(
  db: Db,
  recordId: string,
): Array<{ source: SourceKind; account_id: string; attachment_id: string; relative_path: string }> {
  if (!hasRetainedVersionStore(db)) return [];
  return stmt(
    db,
    'SELECT source,account_id,attachment_id,relative_path FROM source_version_attachment_copies WHERE record_id=?',
  ).all(recordId) as Array<{ source: SourceKind; account_id: string; attachment_id: string; relative_path: string }>;
}

/**
 * Local purge (record or account): journal each version-owned copy of these records into its source's own cleanup
 * journal, then remove the rows, before the versions themselves go. Inside the purge's transaction.
 */
export function dropVersionAttachmentCopies(db: Db, recordIds: readonly string[]): void {
  if (!hasRetainedVersionStore(db)) return;
  for (const id of recordIds) {
    for (const copy of versionAttachmentCopies(db, id)) {
      const owner = RECORD_FILE_OWNERS[copy.source];
      if (owner) journal(db, owner, copy.account_id, copy.relative_path);
    }
    stmt(db, 'DELETE FROM source_version_attachment_copies WHERE record_id=?').run(id);
  }
}

/**
 * Slack file downloads (add-slack-source, D120): static SQL over
 * slack_attachment_downloads and slack_file_cleanup, on the shared file-job
 * engine. Eligible files below 25 MB download by themselves, newest first.
 * Larger and unknown-size files wait for Download. Only the user's Free up
 * space action removes a private copy.
 */
import { hasRetainedVersionStore } from '../source/sourceLifecycle';
import { acquisitionRetiredSql } from '../source/sourceRecordFiles';
import { stmt } from '../statements';
import type { Db } from '../index';
import { queueSlackFileRemoval, SLACK_FILE_GONE, SLACK_FILE_NOT_DOWNLOADABLE, type SlackAttachmentRow } from './slack';
import { createFileJobs, fileRetrySql } from '../source/sourceFileJobs';
import { getSourceConnection } from '../source/sourceAccounts';
import { requireSource } from '../../source/contract';
import { MESSAGE_ATTACHMENT_AUTO_LIMIT } from '../../shared/web/messageAttachmentSize';

export interface SlackFileJob extends SlackAttachmentRow {
  account_id: string;
  generation: number;
  state: string;
  relative_path: string | null;
  temp_path: string | null;
  digest: string | null;
  byte_count: number | null;
  error_code: string | null;
  conversation_id: string;
  ts: string;
  /** When the user last asked for this file (opened its message, or Retry); null when nobody has. */
  requested_at: number | null;
}

export const slackFileEngine = createFileJobs<SlackFileJob>({
  table: 'slack_attachment_downloads',
  attachmentsTable: 'slack_attachments',
  cleanupTable: 'slack_file_cleanup',
  filenameSql: `SELECT a.name filename,a.mime_type mime,NULL media,m.timestamp,a.fingerprint,d.generation,r.revision FROM slack_attachments a JOIN slack_attachment_downloads d ON d.attachment_id=a.id JOIN slack_messages m ON m.record_id=a.record_id JOIN source_records r ON r.id=m.record_id WHERE a.id=?`,
  jobSql: `SELECT a.*,d.account_id,d.generation,d.state,d.relative_path,d.temp_path,d.digest,d.byte_count,d.error_code,d.requested_at,m.conversation_id,m.ts
    FROM slack_attachments a JOIN slack_attachment_downloads d ON d.attachment_id=a.id JOIN slack_messages m ON m.record_id=a.record_id WHERE a.id=?`,
  active: 'downloading',
  done: 'downloaded',
  code: 'slack',
  retryableExtra: ['unavailable'],
  // Slack serving no bytes, or no longer serving the file, is a property of the file: unavailable.
  failState: (code) =>
    code === 'attachment-auto-size-limit'
      ? 'on-demand'
      : [SLACK_FILE_GONE, SLACK_FILE_NOT_DOWNLOADABLE].includes(code)
        ? 'unavailable'
        : 'failed',
  queueRemoval: queueSlackFileRemoval,
});
export const {
  job: slackFileJob,
  local: slackLocalFile,
  current: currentSlackFile,
  change: changeSlackFile,
  cleanupPage: slackCleanupPage,
} = slackFileEngine;

/** Free up space applies only to files from messages older than this. */
export const SLACK_AUTO_DOWNLOAD_MS = 90 * 24 * 60 * 60_000;
/** Free up space leaves a copy alone when its message was opened this recently. */
export const SLACK_FREE_MIN_VIEW_AGE_MS = 30 * 24 * 60 * 60_000;
/** Settings suggests Free up space from this much reclaimable space. */
export const SLACK_FREE_SUGGEST_BYTES = 100 * 1024 * 1024;
const recentFrom = (now: number): number => now - SLACK_AUTO_DOWNLOAD_MS;

/**
 * The next download: explicit requests first, then eligible small files by newest message. A file that failed for a
 * reason of its own goes behind them, and comes again after the wait of D6 (make-source-imports-resilient D9).
 */
export function pendingSlackFile(db: Db, account: string, now: number = Date.now()): SlackFileJob | undefined {
  const retry = fileRetrySql('d');
  const row = stmt(
    db,
    `SELECT d.attachment_id id FROM slack_attachment_downloads d
    JOIN slack_attachments a ON a.id=d.attachment_id JOIN slack_messages m ON m.record_id=a.record_id
    WHERE d.account_id=? AND (d.state='pending' OR ${retry.due})
      AND (d.requested_at IS NOT NULL OR (a.declared_size>=0 AND a.declared_size<?))
    ${hasRetainedVersionStore(db) ? `AND NOT ${acquisitionRetiredSql('slack_attachments', 'd.attachment_id')}` : ''}
    ORDER BY ${retry.nextTry}, d.requested_at IS NULL, d.requested_at DESC, m.timestamp DESC, d.attachment_id LIMIT 1`,
  ).get(account, now, MESSAGE_ATTACHMENT_AUTO_LIMIT) as { id: string } | undefined;
  return row ? slackFileJob(db, row.id) : undefined;
}
/**
 * Reconcile old queue states in bounded batches after import. Requested,
 * cancelled, verified and user-freed work keeps its state.
 */
export function deferOlderSlackFiles(db: Db, account: string, now: number): number {
  const deferred = stmt(
    db,
    `UPDATE slack_attachment_downloads SET state='on-demand',updated_at=?
    WHERE attachment_id IN (SELECT d.attachment_id FROM slack_attachment_downloads d
      JOIN slack_attachments a ON a.id=d.attachment_id
      WHERE d.account_id=? AND d.state='pending' AND d.requested_at IS NULL
        AND (a.declared_size IS NULL OR a.declared_size<0 OR a.declared_size>=?) LIMIT 100)`,
  ).run(now, account, MESSAGE_ATTACHMENT_AUTO_LIMIT).changes;
  const queued = stmt(
    db,
    `UPDATE slack_attachment_downloads SET state='pending',updated_at=?
    WHERE attachment_id IN (SELECT d.attachment_id FROM slack_attachment_downloads d
      JOIN slack_attachments a ON a.id=d.attachment_id
      WHERE d.account_id=? AND d.state='on-demand' AND d.requested_at IS NULL AND d.error_code IS NULL
        AND a.downloadable=1 AND a.declared_size>=0 AND a.declared_size<? LIMIT 100)`,
  ).run(now, account, MESSAGE_ATTACHMENT_AUTO_LIMIT).changes;
  return deferred + queued;
}
/**
 * Explicit Download stamps when the user requested a file and queues it
 * ahead of automatic files. Refused
 * while the account is disconnected; false when there was nothing to queue.
 */
export function requestSlackFile(db: Db, id: string, now: number = Date.now()): boolean {
  return db
    .transaction(() => {
      const row = slackLocalFile(db, id);
      requireSource(row, 'missing-slack-file');
      // Refused before anything is written: a disconnected account's file is neither stamped nor queued.
      requireSource(getSourceConnection(db, row.account_id).enabled, 'reconnect-required');
      stmt(db, 'UPDATE slack_attachment_downloads SET last_viewed_at=? WHERE attachment_id=?').run(now, id);
      return (
        stmt(
          db,
          `UPDATE slack_attachment_downloads SET state='pending',phase='queued',error_code=NULL,requested_at=?,updated_at=?
      WHERE attachment_id=? AND state IN ('on-demand','pending')`,
        ).run(now, now, id).changes > 0
      );
    })
    .immediate();
}
/** A verified local copy was opened. This does not change its queue or request state. */
export function markSlackFileViewed(db: Db, id: string, now: number = Date.now()): boolean {
  return (
    stmt(
      db,
      `UPDATE slack_attachment_downloads
    SET last_viewed_at=max(coalesce(last_viewed_at,0),?)
    WHERE attachment_id=? AND state='downloaded' AND relative_path IS NOT NULL AND digest IS NOT NULL`,
    ).run(now, id).changes === 1
  );
}
/** A file Slack serves no bytes for: Retry cannot succeed. */
export function slackRetryRefused(db: Db, id: string): boolean {
  const row = stmt(db, 'SELECT state,error_code FROM slack_attachment_downloads WHERE attachment_id=?').get(id) as
    { state: string; error_code: string | null } | undefined;
  return row?.state === 'unavailable' && row.error_code === SLACK_FILE_NOT_DOWNLOADABLE;
}

/** Failures that say nothing about the file (offline, session lost, paused): queued again on the next pass. */
export const SLACK_TRANSIENT_DOWNLOAD_CODES = [
  'slack-offline',
  'slack-invalid-auth',
  'slack-rate-paused',
  'slack-helper-missing',
  'slack-helper-stalled',
] as const;
export function requeueTransientSlackFiles(db: Db, account: string, now: number): void {
  stmt(
    db,
    `UPDATE slack_attachment_downloads SET state='pending',phase='queued',error_code=NULL,updated_at=?
    WHERE account_id=? AND state='failed' AND error_code IN (${SLACK_TRANSIENT_DOWNLOAD_CODES.map(() => '?').join(',')})`,
  ).run(now, account, ...SLACK_TRANSIENT_DOWNLOAD_CODES);
}

const RECLAIMABLE = `FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id JOIN slack_messages m ON m.record_id=a.record_id
  WHERE d.account_id=? AND d.state='downloaded' AND d.relative_path IS NOT NULL AND m.timestamp<?
  AND (d.last_viewed_at IS NULL OR d.last_viewed_at<?) AND (d.requested_at IS NULL OR d.requested_at<?)`;
const reclaimArgs = (account: string, now: number): unknown[] => {
  const viewed = now - SLACK_FREE_MIN_VIEW_AGE_MS;
  return [account, recentFrom(now), viewed, viewed];
};

/** What Free up space would delete: copies of messages older than 3 months not opened for 30 days. */
export function slackReclaimable(
  db: Db,
  account: string,
  now: number,
): { files: number; bytes: number; suggest: boolean } {
  const row = stmt(
    db,
    `SELECT count(*) files, coalesce(sum(coalesce(d.byte_count,a.declared_size,0)),0) bytes ${RECLAIMABLE}`,
  ).get(...reclaimArgs(account, now)) as { files: number; bytes: number };
  return { ...row, suggest: row.bytes >= SLACK_FREE_SUGGEST_BYTES };
}

/** One copy Free up space journaled, with what its download row said before, so an undrained copy can be put back. */
export interface SlackFreeing {
  id: string;
  bytes: number;
  relative_path: string;
  phase: string;
  digest: string | null;
  byte_count: number | null;
  error_code: string | null;
  requested_at: number | null;
}

/**
 * Free up space (the user confirmed), first half: journal exactly those copies
 * into the file cleanup and return their files to on demand (the cleanup
 * deletes only a path no download row holds). Messages and metadata stay.
 * `settleFreedSlackFiles` then counts what the cleanup drained.
 */
export function freeSlackFiles(db: Db, account: string, now: number): SlackFreeing[] {
  return db
    .transaction(() => {
      const rows = stmt(
        db,
        `SELECT d.attachment_id id, coalesce(d.byte_count,a.declared_size,0) bytes, d.relative_path, d.phase, d.digest, d.byte_count,
      d.error_code, d.requested_at ${RECLAIMABLE}`,
      ).all(...reclaimArgs(account, now)) as SlackFreeing[];
      const reset = stmt(
        db,
        `UPDATE slack_attachment_downloads SET state='on-demand',phase='queued',relative_path=NULL,temp_path=NULL,digest=NULL,byte_count=NULL,
      error_code='slack-space-freed',requested_at=NULL,updated_at=? WHERE attachment_id=?`,
      );
      for (const r of rows) {
        queueSlackFileRemoval(db, r.id);
        reset.run(now, r.id);
      }
      return rows;
    })
    .immediate();
}

/**
 * Second half, after the cleanup pass: a copy whose journal row is gone was
 * deleted and is counted. One still journaled (its delete failed, or the pass
 * stopped before it) is still on disk: its row goes back to downloaded as it
 * was and its journal row is withdrawn, so the copy stays readable, Free up
 * space reports only what it freed, and the suggestion still counts it.
 */
export function settleFreedSlackFiles(
  db: Db,
  account: string,
  freeing: readonly SlackFreeing[],
  now: number,
): { files: number; bytes: number } {
  return db
    .transaction(() => {
      const journaled = stmt(db, 'SELECT id FROM slack_file_cleanup WHERE account_id=? AND relative_path=?');
      const withdraw = stmt(db, 'DELETE FROM slack_file_cleanup WHERE id=?');
      // Only while nothing took the row over meanwhile (a new download publishes a path of its own).
      const restore = stmt(
        db,
        `UPDATE slack_attachment_downloads SET state='downloaded',phase=?,relative_path=?,digest=?,byte_count=?,error_code=?,requested_at=coalesce(requested_at,?),updated_at=?
      WHERE attachment_id=? AND relative_path IS NULL AND state IN ('on-demand','pending')`,
      );
      let files = 0,
        bytes = 0;
      for (const f of freeing) {
        const row = journaled.get(account, f.relative_path) as { id: string } | undefined;
        if (!row) {
          files++;
          bytes += f.bytes;
          continue;
        }
        // Withdrawn only when the row took its copy back; a row that moved on (a download cancelled
        // meanwhile) leaves the entry, so the shared cleanup drains the orphaned copy later.
        if (
          restore.run(f.phase, f.relative_path, f.digest, f.byte_count, f.error_code, f.requested_at, now, f.id)
            .changes > 0
        )
          withdraw.run(row.id);
      }
      return { files, bytes };
    })
    .immediate();
}

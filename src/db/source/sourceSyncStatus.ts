import { mailBodyOrInlineSql, outlookInlineImageSql } from './mailAttachmentPolicy';
import type { Db } from '../index';
import type { SourceSyncSnapshot } from '../../shared/web/sourceSyncStatus';
import { rowFailure } from '../../shared/web/sourceFailureCodes';
import { stmt } from '../statements';
import { hasRetainedVersionStore } from './sourceLifecycle';
import { acquisitionRetiredSql } from './sourceRecordFiles';
import { oldestInWindow } from './accountWindow';
import { automaticDownloadLimitBytesFor, type AutomaticDownloadSource } from '../../shared/web/messageAttachmentSize';

type BaseRow = Omit<
  SourceSyncSnapshot,
  'status' | 'filePending' | 'fileFailed' | 'projectionPending' | 'projectionFailed'
> & {
  phase: string;
  blockedReason: SourceSyncSnapshot['status'] | null;
  failureCount: number;
  /** 1 while the recorded failure is current: no page was committed after it (D10). */
  failureCurrent: number;
};

/**
 * The failure that an account's row shows (make-source-imports-resilient D10, review M6): the failure that the last run
 * recorded while no page was committed after it. Source reader incompatibility stays visible until the affected
 * operation passes. A shared browser identity failure is shown by the account state.
 */
export function accountRowFailure(db: Db, accountId: string, now: number = Date.now()): string | null {
  return rowFailure(sourceSyncBase(db, now, accountId)[0]?.errorCode, { browserState: true });
}

/**
 * Small account/schedule rows, safe for main to compose with worker-owned counts. A recorded failure is given only while
 * no page was committed after it (make-source-imports-resilient D10): `last_committed_at` is null, or not after
 * `failed_at`. A source reader warning stays given until its failed read passes. A failure recorded before migration
 * 107 has no time and stays given. `last_sequence` cannot serve,
 * because each new operation resets it.
 */
export function sourceSyncBase(
  db: Db,
  now: number,
  accountId?: string,
): Omit<SourceSyncSnapshot, 'filePending' | 'fileFailed' | 'projectionPending' | 'projectionFailed'>[] {
  const rows = stmt(
    db,
    `SELECT a.id accountId,a.source,a.label,c.enabled,c.phase,
    s.last_attempt_at lastAttemptAt,s.last_success_at lastSuccessAt,
    s.next_eligible_at nextEligibleAt,s.error_code errorCode,
    s.blocked_reason blockedReason,COALESCE(s.failure_count,0) failureCount,
    (s.error_code='source-needs-update' OR s.failed_at IS NULL OR c.last_committed_at IS NULL OR
      c.last_committed_at<=s.failed_at) failureCurrent
    FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    LEFT JOIN source_sync_schedule s ON s.account_id=a.id
    ${accountId === undefined ? '' : 'WHERE a.id=?'} ORDER BY a.source,a.label,a.id`,
  ).all(...(accountId === undefined ? [] : [accountId])) as BaseRow[];
  return rows.map((row) => {
    const status: SourceSyncSnapshot['status'] = !row.enabled
      ? 'disconnected'
      : row.phase !== 'idle'
        ? 'queued'
        : (row.blockedReason ??
          (row.nextEligibleAt !== null && row.nextEligibleAt > now && row.failureCount > 0 && row.failureCurrent
            ? 'waiting-to-retry'
            : 'idle'));
    return {
      accountId: row.accountId,
      source: row.source,
      label: row.label,
      enabled: Boolean(row.enabled),
      status,
      lastAttemptAt: row.lastAttemptAt,
      lastSuccessAt: row.lastSuccessAt,
      nextEligibleAt: row.nextEligibleAt,
      errorCode: row.failureCurrent ? row.errorCode : null,
    };
  });
}

/**
 * The file-job tables the counts read, in binding order. A size-gated table waits only for a requested file, a file
 * below the automatic limit, or a file that `exempt` names (mail bodies and inline images, alias `a`).
 */
const FILE_JOBS: ReadonlyArray<{
  source: AutomaticDownloadSource;
  jobs: string;
  attachments: string;
  active: string;
  sizeGated?: true;
  exempt?: string;
}> = [
  {
    source: 'gmail',
    jobs: 'gmail_attachment_downloads',
    attachments: 'gmail_attachments',
    active: 'downloading',
    sizeGated: true,
    exempt: mailBodyOrInlineSql,
  },
  {
    source: 'apple-mail',
    jobs: 'apple_mail_attachment_downloads',
    attachments: 'apple_mail_attachments',
    active: 'downloading',
    sizeGated: true,
    exempt: mailBodyOrInlineSql,
  },
  {
    source: 'imessage',
    jobs: 'imessage_attachment_copies',
    attachments: 'imessage_attachments',
    active: 'copying',
    sizeGated: true,
  },
  {
    source: 'whatsapp',
    jobs: 'whatsapp_attachment_downloads',
    attachments: 'whatsapp_attachments',
    active: 'downloading',
  },
  { source: 'slack', jobs: 'slack_attachment_downloads', attachments: 'slack_attachments', active: 'downloading' },
  // Outlook Mail (make-source-imports-resilient 16.3): its row shows its waiting and failed files as the others do.
  {
    source: 'outlook-mail',
    jobs: 'outlook_mail_attachment_downloads',
    attachments: 'outlook_mail_attachments',
    active: 'downloading',
    sizeGated: true,
    exempt: outlookInlineImageSql,
  },
];
/**
 * A file of a record that acquires nothing more (Deleted at source or Deleted from Brief) is never waiting or failed:
 * nothing will download it (retain-deleted-source-records).
 */
const retiredFilter = (db: Db, attachments: string): string =>
  hasRetainedVersionStore(db) ? ` AND NOT ${acquisitionRetiredSql(attachments, 'j.attachment_id')}` : '';

/** Read-only account freshness; source, file and projection work never share a success flag. */
export function listSourceSyncSnapshots(db: Db, now: number, accountId?: string): SourceSyncSnapshot[] {
  const rows = sourceSyncBase(db, now, accountId);
  const pending = FILE_JOBS.map(
    (t) =>
      `(SELECT count(*) FROM ${t.jobs} j WHERE j.account_id=? AND j.state IN ('pending','${t.active}') AND
       (j.state<>'pending' OR (j.state='pending'${
         t.sizeGated
           ? ` AND (j.requested_at IS NOT NULL OR EXISTS(
         SELECT 1 FROM ${t.attachments} a WHERE a.id=j.attachment_id AND
         (${t.exempt ? `${t.exempt} OR ` : ''}
         (a.declared_size IS NOT NULL AND a.declared_size>=0 AND a.declared_size<${automaticDownloadLimitBytesFor(t.source)}))))`
           : ''
       }))${retiredFilter(db, t.attachments)})`,
  ).join('+');
  const failed = FILE_JOBS.map(
    (t) =>
      `(SELECT count(*) FROM ${t.jobs} j WHERE j.account_id=? AND j.state='failed' AND coalesce(j.error_code,'')<>'attachment-auto-size-limit'${retiredFilter(db, t.attachments)})`,
  ).join('+');
  const counts = stmt(
    db,
    `SELECT ${pending} filePending, ${failed} fileFailed,
    (SELECT count(*) FROM source_projection_work w JOIN source_records r ON r.id=w.record_id
      WHERE r.account_id=? AND w.state='pending') projectionPending,
    (SELECT count(*) FROM source_projection_work w JOIN source_records r ON r.id=w.record_id
      WHERE r.account_id=? AND w.state='error') projectionFailed`,
  );
  return rows.map((row) => {
    const c = counts.get(...Array(2 * FILE_JOBS.length + 2).fill(row.accountId)) as Pick<
      SourceSyncSnapshot,
      'filePending' | 'fileFailed' | 'projectionPending' | 'projectionFailed'
    >;
    // The oldest date held inside the import window, for the folded "back to {date}" (show-import-progress D4).
    const oldest = oldestInWindow(db, row.source, row.accountId);
    return { ...row, ...c, ...(oldest === undefined ? {} : { oldestInWindow: oldest }) };
  });
}

import type { FileNodeId } from '../../shared/node/fileNodeId';
/**
 * Durable private-file jobs, one engine for Gmail downloads, Apple Mail
 * downloads and iMessage copies (design.md Decision 7, task 12.1). A
 * descriptor names the tables, the job query, the state vocabulary and the
 * per-source details that differ today; every statement is static SQL built
 * once from the descriptor and cached per connection (stmt).
 *
 *   pending ─claim─▶ active (writing ─prepare─▶ publishing) ─finish─▶ done
 *                     │ fail ─▶ failed | a source's own fail state
 *                     │ release (cancelled pass) ─▶ pending
 *   failed with an item code of its own ─after the wait of D6─▶ claim, behind every pending job (D9)
 *   recover (boot): every active job ─▶ pending, its paths queued for cleanup
 *   change: retry (a retryable state ─▶ pending) or cancel (pending|active ─▶ cancelled)
 *
 * Every write re-checks the account's generation and the job's own
 * fingerprint, generation, state and paths, so a stale transfer never
 * publishes and a late one never overwrites a newer claim.
 *
 * Delete from Brief fences every job of a purged record at acceptance (retain-deleted-source-records): it is never
 * offered (`pending`), claimed, kept current (so no path is assigned, nothing is prepared, published or finished)
 * or relocated, before the purge's own page removes the rows and journals the paths. A record Deleted at source
 * acquires nothing more either: its jobs are never offered, claimed, kept current or retried (its held copy stays
 * and may still be relocated; `cancelSourceDeletedFiles` cancelled the rest at the deletion).
 *
 * byte_count and digest describe the job's published copy and nothing else:
 * only preparePublication sets them, and every transition that drops the copy
 * (fail, release, recover, Retry, Cancel) clears them with relative_path, and
 * markMissing clears them for a copy found gone, so Content never shows
 * "N bytes stored" for a copy that is gone (task 14.4).
 */
import type { SourceFileNameDescriptor } from '../../shared/node/sourceFileName';
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { getSourceConnection } from './sourceAccounts';
import { stmt } from '../statements';
import { requireSource } from '../../source/contract';
import { hasRetainedVersionStore } from './sourceLifecycle';
import { acquisitionRetiredSql } from './sourceRecordFiles';
import { MESSAGE_ATTACHMENT_AUTO_LIMIT } from '../../shared/web/messageAttachmentSize';
import { SOURCE_FAILURE_CODES } from '../../shared/web/sourceFailureCodes';
import { setAsideWaitSql } from './sourceSetAside';

/**
 * The codes of 1 file's own fault: the item codes with a fault (make-source-imports-resilient D9). A file job that
 * failed with one of them stays `failed` (Settings counts it as a file that needs attention), and its queue tries it
 * again by itself, after the wait of D6 from its last failure. A failure of the account or the source keeps its place
 * as before: a source's own pass queues it again, or it waits for Retry.
 */
let retryCodesSql: string | undefined;
function fileRetryCodesSql(): string {
  retryCodesSql ??=
    Object.entries(SOURCE_FAILURE_CODES)
      .filter(([, c]) => c.scope === 'item' && c.fault !== undefined)
      .map(([code]) => `'${code}'`)
      .join(',') || "''";
  return retryCodesSql;
}

/**
 * The SQL of a file queue's retry (D9) for the job alias `j`. The job table needs `attempts` and `updated_at`: a claim
 * adds 1 to `attempts`, and a failure stamps `updated_at`, so the wait of D6 for `attempts` tries runs from
 * `updated_at`.
 * - `retrying`: the job failed with an item code of its own.
 * - `due`: such a job whose wait ended. 1 parameter: now.
 * - `nextTry`: the order key. A waiting job is 0, so every waiting job goes before a failed one.
 */
export function fileRetrySql(j: string): { retrying: string; due: string; nextTry: string } {
  const retrying = `(${j}.state='failed' AND ${j}.error_code IN (${fileRetryCodesSql()}))`;
  const nextAt = `${j}.updated_at+${setAsideWaitSql(`${j}.attempts`)}`;
  return {
    retrying,
    due: `(${retrying} AND ${nextAt}<=?)`,
    nextTry: `CASE WHEN ${j}.state='pending' THEN 0 ELSE ${nextAt} END`,
  };
}

/** The fields every job row carries, whatever the source joins in. */
export interface FileJobRow {
  id: string;
  fingerprint: string;
  account_id: string;
  generation: number;
  state: string;
  relative_path: string | null;
  temp_path: string | null;
  digest: string | null;
  byte_count: number | null;
  requested_at?: number | null;
  error_code?: string | null;
}

export interface FileJobsDesc<J extends FileJobRow> {
  /** The per-attachment job table (`attachment_id` keyed). */
  table: string;
  /** The source's attachment rows (`id`, `record_id`): a job of a record deleted from Brief is fenced. */
  attachmentsTable: string;
  /** The journal of private paths still to remove. */
  cleanupTable: string;
  /** One job by attachment id, with the source's own joined columns. */
  jobSql: string;
  /** Metadata only: never select inline source bytes for a file action. */
  filenameSql: string;
  /** Mail body and inline parts keep their existing acquisition path. SQL refers to attachment alias `a`. */
  automaticExemptSql?: string;
  /** The in-flight and finished states: 'downloading'/'downloaded' or 'copying'/'copied'. */
  active: string;
  done: string;
  /** Error-code stem: `missing-<code>-file`, `<code>-file-not-pending`, `stale-<code>-file`, … */
  code: string;
  /** Extra states a Retry accepts beside failed, missing and cancelled. */
  retryableExtra: readonly string[];
  /** The state a failure lands in, by its code ('failed' unless the source knows better). */
  failState(code: string): string;
  /** A further currency check on the re-read row (Apple Mail's record revision). */
  sameJob?(row: J, job: J): boolean;
  /** Queue the job's published copy for removal (the source's own journal). */
  queueRemoval(db: Db, id: string): void;
}

export type LocalFile = Pick<FileJobRow, 'id' | 'account_id' | 'state' | 'relative_path' | 'byte_count' | 'digest'>;
export type FileNameSnapshot = LocalFile &
  SourceFileNameDescriptor & { fingerprint: string; generation: number; revision: number };
export interface FileOwnership {
  device: FileNodeId;
  inode: FileNodeId;
}
export interface CleanupRow {
  id: string;
  account_id: string;
  relative_path: string;
  expected_device: FileNodeId | null;
  expected_inode: FileNodeId | null;
}

export function createFileJobs<J extends FileJobRow>(d: FileJobsDesc<J>) {
  const retryable = ['failed', 'missing', 'cancelled', ...d.retryableExtra];
  const purgedOf = (attachment: string): string =>
    `EXISTS(SELECT 1 FROM ${d.attachmentsTable} a JOIN source_record_lifecycle l ON l.record_id=a.record_id
     WHERE a.id=${attachment} AND l.state='deleted-from-brief')`;
  const source = d.code === 'appleMail' ? 'apple-mail' : d.code;
  /**
   * A path journaled for a job of a record whose Delete from Brief is still open joins that purge's receipts, so the
   * purge cannot report completion before the copy or staging file is physically gone.
   */
  function receiptPurgedPaths(db: Db, id: string, account: string, paths: ReadonlyArray<string | null>): void {
    if (!hasRetainedVersionStore(db)) return;
    const purge = stmt(
      db,
      `SELECT p.id FROM source_record_purges p JOIN ${d.attachmentsTable} a ON a.record_id=p.record_id
       WHERE a.id=? AND p.status<>'complete' ORDER BY p.accepted_at DESC LIMIT 1`,
    ).get(id) as { id: string } | undefined;
    if (!purge) return;
    for (const path of paths) {
      if (!path) continue;
      const queued = stmt(db, `SELECT id FROM ${d.cleanupTable} WHERE account_id=? AND relative_path=?`).get(
        account,
        path,
      ) as { id: string } | undefined;
      if (queued)
        stmt(
          db,
          `INSERT OR IGNORE INTO source_record_purge_receipts(purge_id,owner,item_id,state,updated_at) VALUES(?,?,?,'pending',?)`,
        ).run(purge.id, `files:${source}`, queued.id, Date.now());
    }
  }
  /** Delete from Brief was accepted for the record this job's attachment belongs to. */
  function purged(db: Db, id: string): boolean {
    return hasRetainedVersionStore(db) && (stmt(db, `SELECT ${purgedOf('?')} p`).get(id) as { p: number }).p === 1;
  }
  /** The job's record acquires nothing more: Deleted at source or Deleted from Brief. */
  function retired(db: Db, id: string): boolean {
    return (
      hasRetainedVersionStore(db) &&
      (stmt(db, `SELECT ${acquisitionRetiredSql(d.attachmentsTable, '?')} p`).get(id) as { p: number }).p === 1
    );
  }

  function job(db: Db, id: string): J | undefined {
    return stmt(db, d.jobSql).get(id) as J | undefined;
  }
  /** Main's file actions need local state only, never inline MIME bytes. */
  function local(db: Db, id: string): LocalFile | undefined {
    return stmt(
      db,
      `SELECT attachment_id id,account_id,state,relative_path,byte_count,digest FROM ${d.table} WHERE attachment_id=?`,
    ).get(id) as LocalFile | undefined;
  }
  function snapshot(db: Db, id: string): FileNameSnapshot | undefined {
    const row = local(db, id);
    const name = stmt(db, d.filenameSql).get(id) as
      (SourceFileNameDescriptor & { fingerprint: string; generation: number; revision: number }) | undefined;
    return row && name ? { ...row, ...name } : undefined;
  }
  function pathInUse(db: Db, path: string): boolean {
    return !!stmt(db, `SELECT 1 FROM ${d.table} WHERE relative_path=? OR temp_path=? LIMIT 1`).get(path, path);
  }
  function pathQueued(db: Db, path: string): boolean {
    return !!stmt(db, `SELECT 1 FROM ${d.cleanupTable} WHERE relative_path=? LIMIT 1`).get(path);
  }
  function relocate(
    db: Db,
    old: FileNameSnapshot,
    path: string,
    connectionGeneration: number,
    ownership: FileOwnership,
  ): void {
    db.transaction(() => {
      const row = snapshot(db, old.id),
        c = getSourceConnection(db, old.account_id);
      requireSource(
        !purged(db, old.id) &&
          c.phase !== 'deleting' &&
          c.generation === connectionGeneration &&
          row &&
          row.revision === old.revision &&
          row.fingerprint === old.fingerprint &&
          row.generation === old.generation &&
          row.state === d.done &&
          row.relative_path === old.relative_path &&
          row.digest === old.digest &&
          row.byte_count === old.byte_count,
        'stale-file-relocation',
      );
      stmt(db, `UPDATE ${d.table} SET relative_path=?,updated_at=? WHERE attachment_id=?`).run(
        path,
        Date.now(),
        old.id,
      );
      queuePathCleanup(db, old.account_id, old.relative_path!, ownership);
    }).immediate();
  }
  function assignPath(db: Db, claimed: J, path: string): J {
    return db
      .transaction(() => {
        requireSource(current(db, claimed), `stale-${d.code}-file`);
        stmt(db, `UPDATE ${d.table} SET relative_path=? WHERE attachment_id=?`).run(path, claimed.id);
        return job(db, claimed.id)!;
      })
      .immediate();
  }
  /** The next job: the waiting jobs first, then a failed job whose next try came (D9), each by its own order. */
  function pending(db: Db, account: string, now: number = Date.now()): J | undefined {
    const retry = fileRetrySql('j');
    const row = stmt(
      db,
      `SELECT j.attachment_id id FROM ${d.table} j JOIN ${d.attachmentsTable} a ON a.id=j.attachment_id
       WHERE j.account_id=? AND (j.state='pending' OR ${retry.due}) AND
       (j.requested_at IS NOT NULL ${d.automaticExemptSql ? `OR (${d.automaticExemptSql})` : ''}
        OR (a.declared_size IS NOT NULL AND a.declared_size>=0 AND a.declared_size<?))
       ${hasRetainedVersionStore(db) ? `AND NOT ${acquisitionRetiredSql(d.attachmentsTable, 'j.attachment_id')}` : ''}
       ORDER BY ${retry.nextTry},(j.requested_at IS NULL),j.requested_at,j.attachment_id LIMIT 1`,
    ).get(account, now, MESSAGE_ATTACHMENT_AUTO_LIMIT) as { id: string } | undefined;
    return row ? job(db, row.id) : undefined;
  }
  /** The job's tries and its last failure code: a drain compares them before and after 1 batch (D9). */
  function tryOf(db: Db, id: string): { attempts: number; error_code: string | null } | undefined {
    return stmt(db, `SELECT attempts,error_code FROM ${d.table} WHERE attachment_id=?`).get(id) as
      { attempts: number; error_code: string | null } | undefined;
  }
  /** A failed job that its queue tries again by itself (D9): `pending` offers it once its wait ended. */
  function retrying(db: Db, id: string): boolean {
    return !!stmt(db, `SELECT 1 FROM ${d.table} j WHERE j.attachment_id=? AND ${fileRetrySql('j').retrying}`).get(id);
  }
  /** Is this claimed transfer still the one the database expects? */
  function current(db: Db, claimed: J): boolean {
    const c = getSourceConnection(db, claimed.account_id),
      row = job(db, claimed.id);
    return !!(
      c.enabled &&
      c.generation === claimed.generation &&
      row &&
      !retired(db, claimed.id) &&
      (d.sameJob?.(row, claimed) ?? true) &&
      row.fingerprint === claimed.fingerprint &&
      row.generation === claimed.generation &&
      row.state === d.active &&
      row.temp_path === claimed.temp_path &&
      row.relative_path === claimed.relative_path
    );
  }
  function claim(db: Db, id: string, generation: number, temp: string, path: string): J {
    return db
      .transaction(() => {
        const row = job(db, id);
        requireSource(row && (row.state === 'pending' || retrying(db, id)), `${d.code}-file-not-pending`);
        requireSource(!retired(db, id), `stale-${d.code}-file`);
        const c = getSourceConnection(db, row.account_id);
        requireSource(c.enabled && c.generation === generation, 'stale-generation');
        stmt(
          db,
          `UPDATE ${d.table} SET state='${d.active}',phase='writing',generation=?,temp_path=?,relative_path=?,attempts=attempts+1,
           error_code=CASE WHEN requested_at IS NOT NULL AND error_code='attachment-auto-size-limit' THEN error_code ELSE NULL END,updated_at=? WHERE attachment_id=?`,
        ).run(generation, temp, path, Date.now(), id);
        return job(db, id)!;
      })
      .immediate();
  }
  function preparePublication(db: Db, claimed: J, bytes: number, digest: string): void {
    db.transaction(() => {
      requireSource(current(db, claimed), `stale-${d.code}-file`);
      stmt(db, `UPDATE ${d.table} SET phase='publishing',byte_count=?,digest=?,updated_at=? WHERE attachment_id=?`).run(
        bytes,
        digest,
        Date.now(),
        claimed.id,
      );
    }).immediate();
  }
  function finish(db: Db, claimed: J): void {
    db.transaction(() => {
      requireSource(current(db, claimed), `stale-${d.code}-file`);
      if (claimed.temp_path) queuePathCleanup(db, claimed.account_id, claimed.temp_path);
      stmt(
        db,
        `UPDATE ${d.table} SET state='${d.done}',phase='ready',temp_path=NULL,error_code=NULL,updated_at=? WHERE attachment_id=?`,
      ).run(Date.now(), claimed.id);
    }).immediate();
  }
  function queuePathCleanup(db: Db, account: string, path: string, ownership?: FileOwnership): void {
    stmt(
      db,
      `INSERT INTO ${d.cleanupTable}(id,account_id,relative_path,expected_device,expected_inode) VALUES(?,?,?,?,?)
      ON CONFLICT(account_id,relative_path) DO UPDATE SET expected_device=coalesce(excluded.expected_device,expected_device),expected_inode=coalesce(excluded.expected_inode,expected_inode)`,
    ).run(randomUUID(), account, path, ownership?.device ?? null, ownership?.inode ?? null);
  }
  const claimedPaths = (db: Db, claimed: J): void => {
    for (const p of [claimed.temp_path, claimed.relative_path]) if (p) queuePathCleanup(db, claimed.account_id, p);
    receiptPurgedPaths(db, claimed.id, claimed.account_id, [claimed.temp_path, claimed.relative_path]);
  };
  const SAME_CLAIM = `attachment_id=? AND fingerprint=? AND generation=? AND state='${d.active}' AND temp_path=? AND relative_path=?`;
  const claimArgs = (c: J) => [c.id, c.fingerprint, c.generation, c.temp_path, c.relative_path] as const;
  function fail(db: Db, claimed: J, code: string): void {
    db.transaction(() => {
      claimedPaths(db, claimed);
      stmt(
        db,
        `UPDATE ${d.table} SET state=?,phase='queued',error_code=?,temp_path=NULL,relative_path=NULL,byte_count=NULL,digest=NULL,updated_at=? WHERE ${SAME_CLAIM}`,
      ).run(d.failState(code), code, Date.now(), ...claimArgs(claimed));
    }).immediate();
  }
  /** A cancelled pass hands its claimed transfer back to the queue; nothing about the file failed. */
  function release(db: Db, claimed: J): void {
    db.transaction(() => {
      claimedPaths(db, claimed);
      stmt(
        db,
        `UPDATE ${d.table} SET state='pending',phase='queued',error_code=CASE WHEN requested_at IS NOT NULL AND error_code='attachment-auto-size-limit' THEN error_code ELSE NULL END,temp_path=NULL,relative_path=NULL,byte_count=NULL,digest=NULL,updated_at=? WHERE ${SAME_CLAIM}`,
      ).run(Date.now(), ...claimArgs(claimed));
    }).immediate();
  }
  /** Boot: a transfer a previous process left in flight goes back to the queue, its paths to cleanup. */
  function recover(db: Db, account: string): void {
    db.transaction(() => {
      const rows = stmt(
        db,
        `SELECT attachment_id id,relative_path,temp_path FROM ${d.table} WHERE account_id=? AND state='${d.active}'`,
      ).all(account) as { id: string; relative_path: string | null; temp_path: string | null }[];
      for (const r of rows) {
        d.queueRemoval(db, r.id);
        receiptPurgedPaths(db, r.id, account, [r.relative_path, r.temp_path]);
      }
      stmt(
        db,
        `UPDATE ${d.table} SET state='pending',phase='queued',relative_path=NULL,temp_path=NULL,byte_count=NULL,digest=NULL WHERE account_id=? AND state='${d.active}'`,
      ).run(account);
    }).immediate();
  }
  function change(db: Db, id: string, action: 'retry' | 'cancel' | 'fetch'): void {
    db.transaction(() => {
      const row = local(db, id);
      requireSource(row, `missing-${d.code}-file`);
      if (action === 'retry' || action === 'fetch') {
        // A record Deleted at source (or from Brief) never acquires a missing file again.
        requireSource(!retired(db, id), `${d.code}-file-not-retryable`);
        requireSource(getSourceConnection(db, row.account_id).enabled, 'reconnect-required');
        requireSource(
          action === 'fetch'
            ? (row.state === 'pending' ||
                (row.state === 'failed' && job(db, id)?.error_code === 'attachment-auto-size-limit')) &&
                job(db, id)?.requested_at == null
            : retryable.includes(row.state),
          `${d.code}-file-not-retryable`,
        );
      } else requireSource(['pending', d.active].includes(row.state), `${d.code}-file-not-cancellable`);
      d.queueRemoval(db, id);
      receiptPurgedPaths(db, id, row.account_id, [row.relative_path]);
      const state = action === 'cancel' ? 'cancelled' : 'pending';
      stmt(
        db,
        `UPDATE ${d.table} SET state=?,phase='queued',temp_path=NULL,relative_path=NULL,byte_count=NULL,digest=NULL,
         error_code=CASE WHEN ?='fetch' AND error_code='attachment-auto-size-limit' THEN error_code ELSE NULL END,
         requested_at=?,updated_at=? WHERE attachment_id=?`,
      ).run(state, action, action === 'cancel' ? null : Date.now(), Date.now(), id);
    }).immediate();
  }
  function markMissing(db: Db, id: string): void {
    stmt(
      db,
      `UPDATE ${d.table} SET state='missing',error_code='local-file-missing',byte_count=NULL,digest=NULL WHERE attachment_id=? AND state='${d.done}'`,
    ).run(id);
  }
  function cleanupPage(db: Db, account?: string): CleanupRow[] {
    return (
      account
        ? stmt(
            db,
            `SELECT id,account_id,relative_path,expected_device,expected_inode FROM ${d.cleanupTable} WHERE account_id=? ORDER BY id LIMIT 100`,
          ).all(account)
        : stmt(
            db,
            `SELECT id,account_id,relative_path,expected_device,expected_inode FROM ${d.cleanupTable} ORDER BY id LIMIT 100`,
          ).all()
    ) as CleanupRow[];
  }
  function finishCleanup(db: Db, id: string, error?: string): void {
    if (error) stmt(db, `UPDATE ${d.cleanupTable} SET attempts=attempts+1,error_code=? WHERE id=?`).run(error, id);
    else stmt(db, `DELETE FROM ${d.cleanupTable} WHERE id=?`).run(id);
  }
  /**
   * A body copy that cannot be hydrated for a deterministic reason (over the
   * body envelope budget) keeps its private file and is marked, so the body
   * queue skips it instead of retrying it first on every drain. A new copy
   * (Retry, boot recovery) clears the mark when it is claimed.
   */
  function markBodyUnhydratable(db: Db, id: string, code: string): void {
    stmt(db, `UPDATE ${d.table} SET error_code=?,updated_at=? WHERE attachment_id=? AND state='${d.done}'`).run(
      code,
      Date.now(),
      id,
    );
  }
  return {
    source: d.code === 'appleMail' ? 'apple-mail' : d.code,
    snapshot,
    pathInUse,
    pathQueued,
    relocate,
    assignPath,
    job,
    local,
    pending,
    tryOf,
    current,
    claim,
    preparePublication,
    finish,
    queuePathCleanup,
    fail,
    release,
    recover,
    change,
    markMissing,
    cleanupPage,
    finishCleanup,
    markBodyUnhydratable,
  };
}

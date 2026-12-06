import { stmt } from '../statements';
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import type { SourceRecord } from './sourceRecords';
import { checkSourceModel } from './sourceAccounts';
import { requireSource } from '../../source/contract';
export interface ProjectionTarget {
  id: string;
  index_generation: number;
  recipe: string;
  phase: 'enumerating' | 'draining' | 'ready';
  /** A coverage repair's own wrapping cursor (the rag index; migration 036). */
  repair_after_id: string;
  cleanup_after_id: string;
  next_eligible_at: number;
}
export interface ProjectionWork {
  id: string;
  record_id: string;
  revision: number;
  action: 'upsert' | 'delete';
  connection_generation: number;
  target_id: string;
  index_generation: number;
  recipe: string;
  state: 'pending' | 'error';
  attempts: number;
  next_eligible_at: number;
  error_code: string | null;
}
export function getProjectionTarget(db: Db, id: string): ProjectionTarget {
  checkSourceModel(db);
  const row = stmt(db, 'SELECT * FROM source_projection_targets WHERE id=?').get(id) as ProjectionTarget | undefined;
  requireSource(row, 'unknown-target');
  return row;
}
/** IDs come from the application's static projector map, never arbitrary connector fields. */
export function ensureProjectionTarget(db: Db, id: string, recipe: string): void {
  checkSourceModel(db);
  requireSource(id.length > 0 && recipe.length > 0, 'invalid-target');
  stmt(db, 'INSERT OR IGNORE INTO source_projection_targets(id,recipe) VALUES(?,?)').run(id, recipe);
  requireSource(getProjectionTarget(db, id).recipe === recipe, 'recipe-requires-rebuild');
}
export function enqueueProjection(db: Db, record: SourceRecord, generation: number, target?: ProjectionTarget): void {
  const targets = target ? [target] : (stmt(db, 'SELECT * FROM source_projection_targets').all() as ProjectionTarget[]);
  for (const t of targets) {
    stmt(
      db,
      'INSERT OR IGNORE INTO source_projection_work(id,record_id,revision,action,connection_generation,target_id,index_generation,recipe) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      randomUUID(),
      record.id,
      record.revision,
      record.state === 'live' ? 'upsert' : 'delete',
      generation,
      t.id,
      t.index_generation,
      t.recipe,
    );
    stmt(
      db,
      "UPDATE source_projection_targets SET phase=CASE WHEN phase='ready' THEN 'draining' ELSE phase END WHERE id=?",
    ).run(t.id);
  }
}
const CURRENT = `r.revision=w.revision AND (CASE r.state WHEN 'live' THEN 'upsert' ELSE 'delete' END)=w.action AND c.generation=w.connection_generation AND t.index_generation=w.index_generation AND t.recipe=w.recipe`;
const JOIN = `FROM source_projection_work w JOIN source_records r ON r.id=w.record_id JOIN source_connections c ON c.account_id=r.account_id JOIN source_projection_targets t ON t.id=w.target_id`;
export function currentProjectionWork(db: Db, id: string): ProjectionWork | undefined {
  return stmt(db, `SELECT w.* ${JOIN} WHERE w.id=? AND ${CURRENT}`).get(id) as ProjectionWork | undefined;
}
export function eligibleProjectionWork(db: Db, target: string, now: number): ProjectionWork | undefined {
  return stmt(
    db,
    `SELECT w.* ${JOIN} WHERE w.target_id=? AND ${CURRENT} AND c.phase='idle' AND w.state='pending' AND w.next_eligible_at<=? AND t.next_eligible_at<=? ORDER BY w.next_eligible_at,w.id LIMIT 1`,
  ).get(target, now, now) as ProjectionWork | undefined;
}
export function retireObsoleteProjectionWork(db: Db, target: string, limit = 100): number {
  requireSource(Number.isSafeInteger(limit) && limit > 0, 'invalid-limit');
  return db
    .transaction(() => {
      const cursor = getProjectionTarget(db, target).cleanup_after_id;
      // Bound examined candidates, not just matching deletions. Persist the keyset
      // cursor so an all-current prefix cannot starve obsolete work after restart.
      const candidates = stmt(
        db,
        'SELECT id FROM source_projection_work WHERE target_id=? AND id>? ORDER BY id LIMIT ?',
      ).all(target, cursor, limit) as Array<{ id: string }>;
      let removed = 0;
      const retire = stmt(
        db,
        `DELETE FROM source_projection_work WHERE id IN (SELECT w.id ${JOIN} WHERE w.id=? AND NOT (${CURRENT}))`,
      );
      for (const candidate of candidates) removed += retire.run(candidate.id).changes;
      stmt(db, 'UPDATE source_projection_targets SET cleanup_after_id=? WHERE id=?').run(
        candidates.length < limit ? '' : candidates.at(-1)!.id,
        target,
      );
      return removed;
    })
    .immediate();
}
export function projectionStatus(db: Db, target: string): 'current' | 'indexing' | 'unavailable' {
  const t = getProjectionTarget(db, target);
  if (
    t.next_eligible_at > 0 ||
    stmt(db, `SELECT 1 ${JOIN} WHERE w.target_id=? AND ${CURRENT} AND w.state='error' LIMIT 1`).get(target)
  )
    return 'unavailable';
  return t.phase === 'ready' && !stmt(db, `SELECT 1 ${JOIN} WHERE w.target_id=? AND ${CURRENT} LIMIT 1`).get(target)
    ? 'current'
    : 'indexing';
}
export function settleProjectionTarget(db: Db, target: string): void {
  db.transaction(() => {
    const t = getProjectionTarget(db, target);
    if (
      t.phase !== 'enumerating' &&
      !stmt(db, `SELECT 1 ${JOIN} WHERE w.target_id=? AND ${CURRENT} LIMIT 1`).get(target)
    )
      stmt(db, "UPDATE source_projection_targets SET phase='ready',next_eligible_at=0 WHERE id=?").run(target);
  }).immediate();
}
export function retryProjection(db: Db, target: string): void {
  checkSourceModel(db);
  db.transaction(() => {
    stmt(
      db,
      "UPDATE source_projection_work SET state='pending',attempts=0,next_eligible_at=0,error_code=NULL WHERE target_id=?",
    ).run(target);
    stmt(db, 'UPDATE source_projection_targets SET next_eligible_at=0 WHERE id=?').run(target);
  }).immediate();
}
export function invalidateProjection(db: Db, target: string, recipe: string, clear: (db: Db) => void): number {
  return db
    .transaction(() => {
      getProjectionTarget(db, target);
      requireSource(recipe.length > 0, 'invalid-recipe');
      stmt(
        db,
        "UPDATE source_projection_targets SET index_generation=index_generation+1,recipe=?,phase='enumerating',repair_after_id='',next_eligible_at=0 WHERE id=?",
      ).run(recipe, target);
      clear(db);
      return getProjectionTarget(db, target).index_generation;
    })
    .immediate();
}
/** One account still to enumerate for a target: its current generation and the record id to resume after. */
export interface AccountToEnumerate {
  accountId: string;
  generation: number;
  after: string;
}
/**
 * A target's per-account enumeration progress, in the target's own table
 * (Contacts: contact_projection_progress; the rag index: rag_account_state).
 */
export interface AccountEnumeration {
  /** The next account still to enumerate, or undefined when every account is. */
  next(db: Db): AccountToEnumerate | undefined;
  /** Records one page's progress: the last record id queued, and whether the account is done. */
  advance(db: Db, account: AccountToEnumerate, after: string, done: boolean): void;
}
/**
 * The one projection enumeration (task 13.1): one bounded keyset page of one
 * account's records, retained records of a disconnected account included,
 * queued for `targetId` at the account's generation. The target is
 * 'enumerating' while an account is, then 'draining' until its work is done.
 * Returns whether an account was still enumerating.
 */
export function enumerateAccounts(db: Db, targetId: string, enumeration: AccountEnumeration, limit = 100): boolean {
  requireSource(Number.isSafeInteger(limit) && limit > 0, 'invalid-limit');
  return db
    .transaction(() => {
      const target = getProjectionTarget(db, targetId);
      const drained = (): void => {
        stmt(
          db,
          "UPDATE source_projection_targets SET phase=CASE WHEN phase='enumerating' THEN 'draining' ELSE phase END WHERE id=?",
        ).run(targetId);
      };
      const account = enumeration.next(db);
      if (!account) {
        drained();
        return false;
      }
      const rows = stmt(db, 'SELECT * FROM source_records WHERE account_id=? AND id>? ORDER BY id LIMIT ?').all(
        account.accountId,
        account.after,
        limit,
      ) as SourceRecord[];
      for (const row of rows) enqueueProjection(db, row, account.generation, target);
      enumeration.advance(db, account, rows.at(-1)?.id ?? account.after, rows.length < limit);
      // The page that finishes the last account moves the target on, as the old target-wide walk did.
      if (enumeration.next(db))
        stmt(db, "UPDATE source_projection_targets SET phase='enumerating' WHERE id=?").run(targetId);
      else drained();
      return true;
    })
    .immediate();
}
export function acknowledgeProjection(db: Db, work: ProjectionWork): void {
  stmt(db, 'DELETE FROM source_projection_work WHERE id=?').run(work.id);
  stmt(db, 'UPDATE source_projection_targets SET next_eligible_at=0 WHERE id=?').run(work.target_id);
}
export function failProjection(
  db: Db,
  work: ProjectionWork,
  next: number,
  exhausted: boolean,
  unavailable: boolean,
): void {
  if (!currentProjectionWork(db, work.id)) return;
  if (unavailable)
    stmt(db, 'UPDATE source_projection_targets SET next_eligible_at=? WHERE id=?').run(next, work.target_id);
  else
    stmt(
      db,
      'UPDATE source_projection_work SET attempts=attempts+1,next_eligible_at=?,state=?,error_code=? WHERE id=?',
    ).run(next, exhausted ? 'error' : 'pending', 'projection-failed', work.id);
}

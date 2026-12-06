import type { Db } from '../index';
import { getSourceRecord, type SourceRecord } from './sourceRecords';
import { getSourceConnection } from './sourceAccounts';
import {
  acknowledgeProjection,
  failProjection,
  currentProjectionWork,
  eligibleProjectionWork,
  ensureProjectionTarget,
  getProjectionTarget,
  retireObsoleteProjectionWork,
  settleProjectionTarget,
  type ProjectionWork,
} from './sourceProjection';
import { requireSource } from '../../source/contract';
import { readSource, sourceRepository, type SourceRead, type SourceRepositories } from './sourceRepository';
export interface SourceProjector<V = SourceRead> {
  readonly id: string;
  readonly recipe: string;
  /**
   * The projector's own read of a live record, taken once, in one read
   * transaction with the record row; `compute` receives it (task 13.1: no
   * second read). Default: the repository's SourceRead.
   */
  read?(db: Db, record: SourceRecord): V;
  /**
   * The projector's read of a record the registry tombstoned (`delete` work), in the same transaction: what it still
   * projects of a record retained Deleted at source (retain-deleted-source-records), or null to withdraw its outputs.
   * Without it a tombstone always withdraws (compute receives null).
   */
  readDeleted?(db: Db, record: SourceRecord): V | null;
  compute(value: V | null, work: Readonly<ProjectionWork>): Promise<unknown>;
  /** Synchronous SQLite effects only; called inside output + acknowledgment transaction. */
  publish(db: Db, output: unknown, work: Readonly<ProjectionWork>): void;
  /** In-memory publication notification after output and acknowledgment commit. */
  committed?(work: Readonly<ProjectionWork>): void;
}
export class ProjectionUnavailable extends Error {}
export interface ReplayPolicy {
  maxAttempts: number;
  delayMs: number;
  maxDelayMs: number;
  budget: number;
  now: () => number;
}
/** One owner per DB connection + target. Production uses one worker/connection owner. */
const owners = new WeakMap<Db, Map<string, Promise<void>>>();
export function replaySourceProjection<V = SourceRead>(
  db: Db,
  repositories: SourceRepositories,
  projector: SourceProjector<V>,
  policy: ReplayPolicy,
  signal?: AbortSignal,
): Promise<void> {
  let targets = owners.get(db);
  if (!targets) {
    targets = new Map();
    owners.set(db, targets);
  }
  const existing = targets.get(projector.id);
  if (existing) return existing;
  requireSource(
    Number.isSafeInteger(policy.maxAttempts) &&
      policy.maxAttempts > 0 &&
      Number.isSafeInteger(policy.budget) &&
      policy.budget > 0 &&
      policy.delayMs > 0 &&
      policy.maxDelayMs >= policy.delayMs,
    'invalid-retry-policy',
  );
  const recipe = projector.recipe;
  ensureProjectionTarget(db, projector.id, recipe);
  // Install ownership before the first compute call can reenter the runner.
  const promise = Promise.resolve()
    .then(async () => {
      retireObsoleteProjectionWork(db, projector.id);
      for (let n = 0; n < policy.budget && !signal?.aborted; n++) {
        if (getProjectionTarget(db, projector.id).recipe !== recipe) break;
        const work = eligibleProjectionWork(db, projector.id, policy.now());
        if (!work || work.recipe !== recipe) break;
        try {
          const value = db.transaction((): V | null => {
            const record = getSourceRecord(db, work.record_id);
            requireSource(record, 'missing-record');
            if (work.action === 'delete') return projector.readDeleted ? projector.readDeleted(db, record) : null;
            const read = projector.read
              ? projector.read(db, record)
              : (readSource(db, sourceRepository(repositories, record.kind), record) as V | undefined);
            requireSource(read !== undefined, 'source-registry-inconsistent');
            return read;
          })();
          const output = await projector.compute(value, work);
          if (signal?.aborted) break;
          // compute -> transaction: exact job + all durable fences -> output + remove
          // stale   -> no output; retire only proven obsolete work, preserve replacements
          const published = db
            .transaction(() => {
              if (signal?.aborted) return false;
              const current = currentProjectionWork(db, work.id);
              if (!current || current.recipe !== recipe) return false;
              const fresh = getSourceRecord(db, work.record_id)!;
              if (getSourceConnection(db, fresh.account_id).phase !== 'idle') return false;
              projector.publish(db, output, work);
              acknowledgeProjection(db, work);
              return true;
            })
            .immediate();
          if (published) projector.committed?.(work);
          retireObsoleteProjectionWork(db, projector.id);
        } catch (error) {
          if (signal?.aborted) break;
          const unavailable = error instanceof ProjectionUnavailable;
          db.transaction(() => {
            if (currentProjectionWork(db, work.id)?.recipe !== recipe) return;
            const delay = Math.min(policy.maxDelayMs, policy.delayMs * 2 ** Math.min(work.attempts, 30));
            failProjection(db, work, policy.now() + delay, work.attempts + 1 >= policy.maxAttempts, unavailable);
          }).immediate();
          if (unavailable) break;
        }
      }
      // Do not clear an unavailable target's persisted delay without a successful retry.
      const target = getProjectionTarget(db, projector.id);
      if (target.recipe === recipe && target.next_eligible_at === 0) settleProjectionTarget(db, projector.id);
    })
    .finally(() => targets!.delete(projector.id));
  targets.set(projector.id, promise);
  return promise;
}

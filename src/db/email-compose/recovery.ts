import type { Db } from '../index';
import { cancelEmailAuthorization, getEmailAttempt, recordEmailOutcome } from './attempts';
import type { EmailAttempt } from './types';

/** Startup repairs private rows only; no authorization is ever consumed here. */
export function repairEmailAttemptBatch(
  db: Db,
  accountId: string,
  after: string,
  now: number,
): { attempts: EmailAttempt[]; cursor: string | null } {
  return db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT id FROM email_compose_attempts WHERE account_id=? AND id>? AND state IN ('prepared','dispatching','accepted','unknown') ORDER BY id LIMIT 50`,
      )
      .all(accountId, after) as { id: string }[];
    const attempts: EmailAttempt[] = [];
    for (const row of rows) {
      const held = getEmailAttempt(db, row.id)!;
      if (held.state === 'prepared') cancelEmailAuthorization(db, row.id, now);
      else if (held.state === 'dispatching') recordEmailOutcome(db, row.id, { kind: 'unknown' }, now);
      attempts.push(getEmailAttempt(db, row.id)!);
    }
    return { attempts, cursor: rows.at(-1)?.id ?? null };
  })();
}

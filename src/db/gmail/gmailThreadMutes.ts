/** Complete acquired Gmail thread-mute facts; never inferred from Inbox labels. */
import type { Db } from '../index';
import { stmt } from '../statements';
import { getSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { requireSource } from '../../source/contract';

/** Coverage is authoritative only for the source generation that acquired it. */
export function gmailMuteCoverageGeneration(db: Db, accountId: string): string | null {
  return (
    (stmt(db, 'SELECT generation FROM gmail_mute_state WHERE account_id=?').pluck().get(accountId) as
      string | undefined) ?? null
  );
}

export function publishGmailThreadMutes(
  db: Db,
  accountId: string,
  generation: string,
  threadIds: readonly string[],
  complete: boolean,
): boolean {
  requireSource(
    threadIds.every((id) => /^[A-Za-z0-9_-]+$/.test(id)) && new Set(threadIds).size === threadIds.length,
    'invalid-gmail-muted-threads',
  );
  return db
    .transaction(() => {
      const account = getSourceAccount(db, accountId);
      const connection = getSourceConnection(db, accountId);
      requireSource(
        account.source === 'gmail' &&
          connection.enabled &&
          String(connection.generation) === generation &&
          connection.phase !== 'deleting' &&
          connection.phase !== 'disconnecting',
        'stale-gmail-request',
      );
      // A failed current walk cannot prove that an absent thread is unmuted.
      // Keep the positive facts, but withdraw complete-set coverage.
      if (!complete) return stmt(db, 'DELETE FROM gmail_mute_state WHERE account_id=?').run(accountId).changes > 0;
      const now = Date.now();
      let changed =
        stmt(
          db,
          `DELETE FROM gmail_muted_threads WHERE account_id=?
      AND native_thread_id NOT IN (SELECT value FROM json_each(?))`,
        ).run(accountId, JSON.stringify(threadIds)).changes > 0;
      const insert = stmt(
        db,
        `INSERT INTO gmail_muted_threads(account_id,native_thread_id,observed_at)
      VALUES(?,?,?) ON CONFLICT DO NOTHING`,
      );
      for (const id of threadIds) changed = insert.run(accountId, id, now).changes > 0 || changed;
      const state = stmt(
        db,
        `INSERT INTO gmail_mute_state(account_id,generation,acquired_at) VALUES(?,?,?)
      ON CONFLICT(account_id) DO UPDATE SET generation=excluded.generation,acquired_at=excluded.acquired_at
      WHERE gmail_mute_state.generation<>excluded.generation`,
      ).run(accountId, generation, now);
      return changed || state.changes > 0;
    })
    .immediate();
}

/**
 * Test-only: the 'fixture' projection target's per-account enumeration
 * progress, durable in its own table like Contacts' and the rag index's
 * (src/db/source/sourceProjection.ts `enumerateAccounts`). A rebuild restarts it from
 * its clear callback, as theirs do.
 */
import type { Db } from '../../db';
import { enumerateAccounts, type AccountEnumeration } from '../../db/source/sourceProjection';

const ensure = (db: Db): void => {
  db.exec(
    'CREATE TABLE IF NOT EXISTS fixture_enumeration(account_id TEXT PRIMARY KEY, after_id TEXT NOT NULL, enumerated INTEGER NOT NULL)',
  );
};

const FIXTURE_ACCOUNTS: AccountEnumeration = {
  next(db) {
    ensure(db);
    const row = db
      .prepare(
        `SELECT c.account_id, c.generation, coalesce(e.after_id,'') after_id FROM source_connections c
            LEFT JOIN fixture_enumeration e ON e.account_id=c.account_id WHERE coalesce(e.enumerated,0)=0 ORDER BY c.account_id LIMIT 1`,
      )
      .get() as { account_id: string; generation: number; after_id: string } | undefined;
    return row && { accountId: row.account_id, generation: row.generation, after: row.after_id };
  },
  advance(db, account, after, done) {
    db.prepare(
      'INSERT INTO fixture_enumeration VALUES(?,?,?) ON CONFLICT(account_id) DO UPDATE SET after_id=excluded.after_id,enumerated=excluded.enumerated',
    ).run(account.accountId, after, Number(done));
  },
};

/** One page of the 'fixture' target's enumeration; whether an account was still enumerating. */
export const enumerateFixture = (db: Db, limit = 100): boolean =>
  enumerateAccounts(db, 'fixture', FIXTURE_ACCOUNTS, limit);
/** Restart every account's walk (a rebuild's clear callback calls it). */
export function restartFixtureEnumeration(db: Db): void {
  ensure(db);
  db.prepare('DELETE FROM fixture_enumeration').run();
}
/** An account's stored cursor. */
export function fixtureEnumerationCursor(db: Db, accountId: string): string | undefined {
  ensure(db);
  return (
    db.prepare('SELECT after_id FROM fixture_enumeration WHERE account_id=?').get(accountId) as
      { after_id: string } | undefined
  )?.after_id;
}

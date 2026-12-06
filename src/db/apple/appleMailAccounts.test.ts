/**
 * recordAppleMailOwnAddresses reads the store's accounts and then writes their
 * own address. As a deferred transaction, a write another connection committed
 * between that read and that write made SQLite refuse the upgrade at once
 * (SQLITE_BUSY; busy_timeout cannot wait for it): at boot the retrieval and
 * reader workers write beside the backfill worker, and the Apple Mail run
 * aborted before its walk (e2e/apple-mail-source-content.spec.ts stayed at
 * 200 of 204 messages under parallel load).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { recordAppleMailOwnAddresses } from './appleMailAccounts';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-mail-own-address-'));
  db = open(join(dir, 'brief.db'));
  const account = ensureSourceAccount(db, 'apple-mail', 'mail-account:a').id;
  db.prepare("INSERT INTO apple_mail_stores(epoch,path,device,inode) VALUES('e1','/x','1','1')").run();
  db.prepare("INSERT INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,'e1','auth-a')").run(account);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it('takes the write lock before reading, so a write committed by another connection cannot fail it', () => {
  const other = new Database(join(dir, 'brief.db'));
  other.pragma('busy_timeout = 0');
  // Between the function's read of the accounts and its write, another connection commits a write,
  // as a worker does at boot. Holding the write lock from the start makes that writer wait instead.
  const prepare = db.prepare.bind(db);
  let interleaved = false;
  (db as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!sql.startsWith('SELECT account_id,authority FROM apple_mail_accounts')) return statement;
    const all = statement.all.bind(statement);
    return Object.assign(Object.create(statement), {
      all: (...args: unknown[]) => {
        const rows = all(...args);
        try {
          other.prepare("UPDATE apple_mail_stores SET path='/y' WHERE epoch='e1'").run();
          interleaved = true;
        } catch {
          /* waits for the lock: the fixed behaviour */
        }
        return rows;
      },
    });
  }) as typeof prepare;
  try {
    expect(() => recordAppleMailOwnAddresses(db, 'e1', new Map([['auth-a', 'me@icloud.test']]))).not.toThrow();
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
    other.close();
  }
  expect(interleaved).toBe(false);
  expect(db.prepare('SELECT own_address FROM apple_mail_accounts').pluck().get()).toBe('me@icloud.test');
});

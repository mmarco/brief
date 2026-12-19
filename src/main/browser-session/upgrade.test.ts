import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { LATEST_SCHEMA_VERSION, open, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { browserAccounts, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { accountLimit } from './limits';
import { repairCandidates } from './repairIpc';
import { createUpgradeNotice } from './appleUpgrade';
import { slackAccountKey } from '../../db/slack/slackAccounts';
import { runBrowserSessionUpgrade, UPGRADE_CREDENTIAL_PATHS } from './upgrade';

let root: string;
let userData: string;
let outside: string;
let db: Db;

/** Every row count of every table but the browser session's own, so an upgrade that removes a record shows. */
function counts(): Record<string, number> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'browser_%' AND name NOT LIKE 'sqlite_%'",
    )
    .pluck()
    .all() as string[];
  return Object.fromEntries(
    tables.map((t) => [t, (db.prepare(`SELECT count(*) FROM "${t}"`).pluck().get() as number) ?? 0]),
  );
}

function plant(path: string): void {
  mkdirSync(dirname(join(userData, path)), { recursive: true });
  writeFileSync(join(userData, path), 'credential');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-upgrade-'));
  userData = join(root, 'data');
  outside = join(root, 'outside');
  mkdirSync(userData);
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), 'outside');
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  activateGmail(db, 'ada@example.com', 0);
  activateAccount(db, 'whatsapp', 'whatsapp:+15550001', '+15550001', 'refused');
  activateAccount(db, 'whatsapp', 'whatsapp:+15550002', '+15550002', 'refused');
  plant('connector-state/google-accounts/abc.bin');
  plant('connector-state/gmail-tokens.bin');
  plant('gog-home/config.json');
  plant('connector-state/microsoft-accounts/def.bin');
  plant('connector-state/slack-accounts/ghi.bin');
  plant('slack/stores/s1/store.db');
  plant('whatsapp/stores/w1/session.db');
  // The upgrade removes the link inside the data folder. The linked directory stays intact.
  symlinkSync(
    outside,
    join(userData, 'whatsapp', 'stores', 'w1', 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

describe('runBrowserSessionUpgrade', () => {
  it('asks every moved account to sign in again, deletes the earlier credentials and keeps every record', async () => {
    // Spec: "Accounts connected before this capability sign in again", scenario "First start after the upgrade".
    const before = counts();
    const report = await runBrowserSessionUpgrade({ db, userData, now: () => 7 });
    expect(report.upgraded).toEqual(['google', 'microsoft', 'slack', 'whatsapp']);
    expect(browserAccounts(db).map((row) => [row.account.accountKey, row.state])).toEqual([
      ['ada@example.com', 'sign-in-again'],
      ['whatsapp:+15550001', 'sign-in-again'],
      ['whatsapp:+15550002', 'sign-in-again'],
    ]);
    for (const path of UPGRADE_CREDENTIAL_PATHS.flatMap((p) => p.paths))
      expect(existsSync(join(userData, path)), path).toBe(false);
    expect(existsSync(join(userData, 'connector-state', 'slack-accounts', 'ghi.bin'))).toBe(false);
    expect(counts()).toEqual(before);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('outside');
    expect(report.signInAgain).toBe(3);

    // A second run does nothing.
    setBrowserAccountState(db, { provider: 'google', accountKey: 'ada@example.com' }, 'connected', 8);
    plant('connector-state/google-accounts/new.bin');
    expect((await runBrowserSessionUpgrade({ db, userData, now: () => 9 })).upgraded).toEqual([]);
    expect(browserAccounts(db, 'google')[0]).toMatchObject({ state: 'connected', updatedAt: 8 });
    expect(existsSync(join(userData, 'connector-state', 'google-accounts', 'new.bin'))).toBe(true);
  });

  it('refuses the second WhatsApp number after the first signs in again, and keeps its records', async () => {
    // Spec: scenario "Two WhatsApp numbers before the upgrade".
    await runBrowserSessionUpgrade({ db, userData, now: () => 7 });
    const first = { provider: 'whatsapp' as const, accountKey: 'whatsapp:+15550001' };
    const second = { provider: 'whatsapp' as const, accountKey: 'whatsapp:+15550002' };
    expect(accountLimit(db, 'whatsapp', first)).toEqual({ kind: 'allowed' });
    setBrowserAccountState(db, first, 'connected', 8, { label: '+15550001', signedInAt: 8 });
    expect(accountLimit(db, 'whatsapp', second)).toEqual({ kind: 'limit', connectedLabel: '+15550001' });
    expect(db.prepare("SELECT count(*) FROM source_accounts WHERE source='whatsapp'").pluck().get()).toBe(2);
  });
});

describe('Sign in again through Repair sign-ins', () => {
  it('offers every upgraded account to Repair sign-ins with the count', async () => {
    // Spec: scenario "Sign in again to every account at once".
    activateAccount(db, 'outlook-mail', 'tenant:dan@example.com', 'dan@example.com', 'refused');
    activateAccount(db, 'slack', slackAccountKey('T0001', 'U0001'), 'Team', 'refused');
    const report = await runBrowserSessionUpgrade({ db, userData, now: () => 7 });
    expect(report.signInAgain).toBe(5);
    expect(repairCandidates(db).map((c) => [c.account.provider, c.state])).toEqual([
      ['google', 'sign-in-again'],
      ['microsoft', 'sign-in-again'],
      ['whatsapp', 'sign-in-again'],
      ['whatsapp', 'sign-in-again'],
      ['slack', 'sign-in-again'],
    ]);
    // The upgrade notice of Settings offers Repair sign-ins with that count.
    expect(createUpgradeNotice({ db: () => db, now: () => 8 }).notice()).toEqual({
      appleSources: [],
      signInAgain: 5,
    });
  });
});

describe('runBrowserSessionUpgrade and another writer (review 14.1, finding 12)', () => {
  it('holds the write lock from the first read of its transaction', async () => {
    // A deferred transaction reads the accounts, another connection (the backfill worker) commits, and SQLite then
    // refuses the transaction's first write at once (SQLITE_BUSY; busy_timeout cannot wait for it).
    db.close();
    db = open(join(root, 'profile.db'));
    activateGmail(db, 'ada@example.com', 0);
    const other = new Database(join(root, 'profile.db'));
    other.pragma('busy_timeout = 0');
    other.exec('CREATE TABLE lock_probe(n INTEGER)');
    const prepare = db.prepare.bind(db);
    let interleaved = 0;
    (db as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
      const statement = prepare(sql);
      if (!sql.includes('SELECT DISTINCT a.account_key')) return statement;
      const all = statement.all.bind(statement);
      return Object.assign(Object.create(statement), {
        pluck: () =>
          Object.assign(Object.create(statement.pluck()), {
            all: (...args: unknown[]) => {
              const rows = statement.pluck().all(...args);
              try {
                other.prepare('INSERT INTO lock_probe(n) VALUES(1)').run();
                interleaved++;
              } catch (error) {
                // Waits for the lock: the fixed behaviour.
                expect((error as { code?: string }).code).toBe('SQLITE_BUSY');
              }
              return rows;
            },
          }),
        all,
      });
    }) as typeof prepare;
    try {
      const report = await runBrowserSessionUpgrade({ db, userData, now: () => 7 });
      expect(report.signInAgain).toBe(1);
    } finally {
      delete (db as unknown as { prepare?: unknown }).prepare;
      other.close();
    }
    expect(interleaved).toBe(0);
  });
});

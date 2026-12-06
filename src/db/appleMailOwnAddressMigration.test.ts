/**
 * Migration 050 (redesign-contact-page) on owned temporary profiles: a 049
 * profile's Apple Mail accounts gain a nullable own_address, nothing else moves,
 * and the version is stamped once. The address arrives at the next import.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS } from './index';
import { openAt } from './testing/openAt';
import { ensureSourceAccount } from './source/sourceAccounts';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-mail-050-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("adds a nullable own address to an upgraded profile's Apple Mail accounts and nothing else", () => {
  const db = openAt(path, 49);
  try {
    const account = ensureSourceAccount(db, 'apple-mail', 'k', 'iCloud');
    db.prepare("INSERT INTO apple_mail_stores(epoch,path,device,inode) VALUES('e','/x','1','2')").run();
    db.prepare("INSERT INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,'e','UUID')").run(account.id);
    const before = db.prepare('SELECT * FROM apple_mail_accounts').all();
    expect(MIGRATIONS.find((m) => m.version === 50)).toMatchObject({ name: '050_apple_mail_own_address' });
    expect(MIGRATIONS.find((m) => m.version === 50)).not.toHaveProperty('precheck');
    expect(MIGRATIONS.find((m) => m.version === 50)).not.toHaveProperty('foreignKeysOff');
    applyMigrations(db, MIGRATIONS);
    expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=50').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT * FROM apple_mail_accounts').all()).toEqual(
      before.map((row) => ({ ...(row as object), own_address: null })),
    );
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
  } finally {
    db.close();
  }
});

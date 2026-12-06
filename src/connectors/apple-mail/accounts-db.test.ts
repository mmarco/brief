import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mailAccountsDbPath, PROPERTY_KEYS, readMailAccountAddresses } from './accounts-db';
import { writeFixtureAccountsDb } from './test-fixtures';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-accounts-db-'));
  path = join(dir, 'Accounts4.sqlite');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});
const ICLOUD = 'AAAAAAAA-0000-0000-0000-000000000001',
  GMAIL = 'AAAAAAAA-0000-0000-0000-000000000002',
  OWN = 'AAAAAAAA-0000-0000-0000-000000000003',
  BARE = 'AAAAAAAA-0000-0000-0000-000000000004';

it('finds the address on the account, on its outgoing-mail account, or as its user name, in that order', () => {
  writeFixtureAccountsDb(path, [
    { uuid: ICLOUD, username: null, smtp: { uuid: 'SMTP-1', identity: 'Me@iCloud.example' } },
    { uuid: GMAIL, username: 'me.gmail@example.test' },
    {
      uuid: OWN,
      username: 'someone-else@example.test',
      identity: ['first@own.test', 'alias@own.test'],
      smtp: { uuid: 'SMTP-2', identity: 'smtp@own.test' },
    },
    { uuid: BARE, username: 'not an address' },
  ]);
  expect(Object.fromEntries(readMailAccountAddresses(path, [ICLOUD, GMAIL, OWN, BARE, 'UNKNOWN']))).toEqual({
    [ICLOUD]: 'me@icloud.example',
    [GMAIL]: 'me.gmail@example.test',
    [OWN]: 'first@own.test',
  });
});

it('reads only account rows and the two named properties, read-only, and leaves the database unchanged', () => {
  writeFixtureAccountsDb(path, [{ uuid: ICLOUD, smtp: { uuid: 'SMTP-1', identity: 'me@icloud.example' } }]);
  const before = createHash('sha256').update(readFileSync(path)).digest('hex');
  const prepare = vi.spyOn(Database.prototype, 'prepare');
  expect(readMailAccountAddresses(path, [ICLOUD]).get(ICLOUD)).toBe('me@icloud.example');
  const sql = prepare.mock.calls.map(([text]) => String(text));
  expect(sql.length).toBeGreaterThan(0);
  for (const text of sql) {
    expect(text).toMatch(/^SELECT /);
    expect(text).not.toMatch(/CREDENTIAL|AUTHORIZATION|ZVALUE.*ZACCOUNT\b(?!PROPERTY)/i);
    if (text.includes('ZACCOUNTPROPERTY')) expect(text).toMatch(/ZKEY IN \(\?,\?\)/);
  }
  expect(PROPERTY_KEYS).toEqual(['IdentityEmailAddress', 'SendingAccountIdentifier']);
  expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(before);
});

it('yields no address, never an error, for a missing file, another schema, a corrupt value or no authorities', () => {
  expect(readMailAccountAddresses(join(dir, 'absent.sqlite'), [ICLOUD]).size).toBe(0);
  const other = new Database(path);
  other.exec('CREATE TABLE unrelated(x)');
  other.close();
  expect(readMailAccountAddresses(path, [ICLOUD]).size).toBe(0);
  rmSync(path);
  writeFixtureAccountsDb(path, [{ uuid: ICLOUD, username: null }]);
  const db = new Database(path);
  db.prepare("INSERT INTO ZACCOUNTPROPERTY(ZOWNER,ZKEY,ZVALUE) VALUES(1,'IdentityEmailAddress',?)").run(
    Buffer.from('bplist00 not really'),
  );
  db.close();
  expect(readMailAccountAddresses(path, [ICLOUD]).size).toBe(0);
  expect(readMailAccountAddresses(path, []).size).toBe(0);
  writeFileSync(join(dir, 'garbage.sqlite'), 'not a database');
  expect(readMailAccountAddresses(join(dir, 'garbage.sqlite'), [ICLOUD]).size).toBe(0);
});

it('finds the Accounts database beside the Mail store', () => {
  expect(mailAccountsDbPath('/Users/me/Library/Mail/V10/MailData/Envelope Index')).toBe(
    join('/Users/me/Library/Accounts/Accounts4.sqlite'),
  );
});

it('never loads an oversized value, and bounds the rows it reads', () => {
  writeFixtureAccountsDb(path, [{ uuid: ICLOUD, username: null }]);
  const db = new Database(path);
  db.prepare("INSERT INTO ZACCOUNTPROPERTY(ZOWNER,ZKEY,ZVALUE) VALUES(1,'IdentityEmailAddress',?)").run(
    Buffer.alloc(2 * 1024 * 1024, 0x61),
  );
  db.close();
  const all = vi.spyOn(Database.prototype, 'prepare');
  expect(readMailAccountAddresses(path, [ICLOUD]).size).toBe(0);
  for (const [text] of all.mock.calls)
    if (String(text).includes('ZACCOUNTPROPERTY')) expect(String(text)).toMatch(/length\(ZVALUE\) <= \d+ LIMIT \d+/);
});

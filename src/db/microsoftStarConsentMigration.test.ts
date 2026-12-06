/**
 * Migration 084 (complete-uat-ws03-chat-threads-stars D7, PR5) on owned temporary profiles: one new table holding each
 * Microsoft account's Outlook star-sync consent, added to an 083 profile without moving a row and stamped once, and
 * its one owner (src/db/microsoft/microsoftStarConsent.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { deleteMicrosoftAccount, upsertMicrosoftAccount } from './microsoft/microsoftAccounts';
import { setMailWriteConsent } from './email-compose/consent';
import { setStarWriteConsent, starWriteConsent } from './microsoft/microsoftStarConsent';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-microsoft-star-consent-084-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const KEY = '11111111-1111-1111-1111-111111111111:fixture-work@contoso.example';
const account = (db: Db) =>
  upsertMicrosoftAccount(
    db,
    {
      key: KEY,
      address: 'fixture-work@contoso.example',
      tenantId: '11111111-1111-1111-1111-111111111111',
      type: 'work',
      tenantDomain: 'contoso.example',
      homeAccountId: 'home',
    },
    [],
    1,
  );
const table = (db: Db) =>
  db
    .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='microsoft_star_write_consent'")
    .pluck()
    .get() as string | undefined;

describe('migration 084: Outlook star-sync consent', () => {
  it('adds a table only: no precheck and foreign keys on', () => {
    const migration = MIGRATIONS.find((m) => m.version === 84);
    expect(migration).toMatchObject({ version: 84, name: '084_microsoft_star_write_consent' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(migration!.sql.replace(/--.*$/gm, '')).not.toMatch(/\b(DROP|ALTER|UPDATE)\b|DELETE\s+FROM/i);
  });

  it('upgrades an 083 profile without moving a row, creating the table and one stamp', () => {
    const old = openAt(path, 83);
    try {
      account(old);
      setMailWriteConsent(old, KEY, 'granted', 2);
      expect(table(old)).toBeUndefined();
    } finally {
      old.close();
    }
    const reopened = openAt(path, 83);
    try {
      expect(applyMigrations(reopened, MIGRATIONS)).toEqual(MIGRATIONS.map((m) => m.version).filter((v) => v > 83));
    } finally {
      reopened.close();
    }
    const db = open(path);
    try {
      expect(db.prepare('SELECT state FROM microsoft_mail_write_consent').pluck().all()).toEqual(['granted']);
      const columns = (
        db.prepare('PRAGMA table_info(microsoft_star_write_consent)').all() as Array<{
          name: string;
          notnull: number;
          pk: number;
        }>
      ).map((c) => [c.name, c.notnull, c.pk]);
      expect(columns).toEqual([
        ['account_key', 0, 1],
        ['state', 1, 0],
        ['updated_at', 1, 0],
      ]);
      expect(db.prepare('PRAGMA foreign_key_list(microsoft_star_write_consent)').all()).toEqual([
        expect.objectContaining({
          table: 'microsoft_accounts',
          from: 'account_key',
          to: 'account_key',
          on_delete: 'CASCADE',
        }),
      ]);
      expect(db.prepare('SELECT count(*) FROM microsoft_star_write_consent').pluck().get()).toBe(0);
      expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=84').pluck().get()).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('keeps one state per account, refuses any other state, and goes with the Microsoft account', () => {
    const db = open(path);
    try {
      account(db);
      expect(starWriteConsent(db, KEY)).toBe('not-enabled');
      setStarWriteConsent(db, KEY, 'admin-approval-needed', 3);
      expect(starWriteConsent(db, KEY)).toBe('admin-approval-needed');
      setStarWriteConsent(db, KEY, 'granted', 4);
      expect(starWriteConsent(db, KEY)).toBe('granted');
      expect(() => db.prepare("INSERT INTO microsoft_star_write_consent VALUES('other','pending',1)").run()).toThrow();
      deleteMicrosoftAccount(db, KEY);
      expect(starWriteConsent(db, KEY)).toBe('not-enabled');
      expect(db.prepare('SELECT count(*) FROM microsoft_star_write_consent').pluck().get()).toBe(0);
    } finally {
      db.close();
    }
  });
});

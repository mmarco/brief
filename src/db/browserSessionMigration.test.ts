import { expect, it } from 'vitest';
import { applyMigrations, MIGRATIONS } from './index';
import { migrationsUpTo, openAt } from './testing/openAt';
import { BrowserSessionTablesExistError } from './browserSessionPrecheck';

const NEW_TABLES = [
  'browser_accounts',
  'browser_site_data_removals',
  'browser_upgrade_steps',
  'whatsapp_browser_dispatches',
];
const BROWSER_VERSION = MIGRATIONS.find((m) => m.name.endsWith('_browser_session'))?.version ?? -1;

function schemaOf(db: ReturnType<typeof openAt>): Array<{ type: string; name: string; sql: string | null }> {
  return db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<{ type: string; name: string; sql: string | null }>;
}

it('adds the browser account state, the site-data removal journal and the upgrade steps', () => {
  // The cleanup migration (task 17.11) follows it; this test stops at this version.
  const upTo = migrationsUpTo(BROWSER_VERSION);
  const db = openAt(':memory:', BROWSER_VERSION - 1);
  try {
    const before = schemaOf(db);
    expect(applyMigrations(db, upTo)).toEqual([BROWSER_VERSION]);
    const after = schemaOf(db);
    for (const table of NEW_TABLES) expect(after.some((row) => row.type === 'table' && row.name === table)).toBe(true);
    // No existing table, index or trigger changes.
    expect(
      after.filter((row) => !NEW_TABLES.includes(row.name) && !NEW_TABLES.some((t) => row.sql?.includes(t))),
    ).toEqual(before);
    expect(applyMigrations(db, upTo)).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

it('refuses an unknown provider or state', () => {
  const db = openAt(':memory:', BROWSER_VERSION);
  try {
    const insert = db.prepare(
      'INSERT INTO browser_accounts(provider, account_key, state, identity_label, signed_in_at, updated_at) VALUES (?, ?, ?, NULL, NULL, 1)',
    );
    expect(() => insert.run('google', 'a@example.com', 'connected')).not.toThrow();
    expect(() => insert.run('yahoo', 'a@example.com', 'connected')).toThrow(/CHECK/);
    expect(() => insert.run('slack', 'T1', 'gone')).toThrow(/CHECK/);
    expect(() =>
      db.prepare("INSERT INTO browser_site_data_removals(provider, requested_at) VALUES ('yahoo', 1)").run(),
    ).toThrow(/CHECK/);
  } finally {
    db.close();
  }
});

it('refuses a profile of a branch build that numbered this migration 102 or 104, and changes nothing (tasks 14.2, 17.13)', () => {
  // That build recorded its browser tables as version 102 (main's 102 and 103 never ran) or 104 (main's 104 never ran).
  const db = openAt(':memory:', BROWSER_VERSION - 1);
  try {
    db.exec('CREATE TABLE browser_accounts (provider TEXT, account_key TEXT)');
    const before = schemaOf(db);
    expect(() => applyMigrations(db, MIGRATIONS)).toThrow(BrowserSessionTablesExistError);
    expect(schemaOf(db)).toEqual(before);
  } finally {
    db.close();
  }
});

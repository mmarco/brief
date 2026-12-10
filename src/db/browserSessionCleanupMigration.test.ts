/**
 * The second migration of add-browser-session-sources D9 (task 17.11). It rebuilds `slack_accounts`, `whatsapp_stores`
 * and `microsoft_accounts` without the columns of the removed helper and MSAL paths, and drops the tables that only
 * those paths used. Every account and every child row stays.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { applyMigrations, MIGRATIONS, open } from './index';
import { migrationsUpTo, openAt } from './testing/openAt';
import { BrowserSessionCleanupDoneError } from './browserSessionPrecheck';

type Db = ReturnType<typeof openAt>;
const CLEANUP_VERSION = MIGRATIONS.find((m) => m.name.endsWith('_browser_session_cleanup'))?.version ?? -1;
const REBUILT = ['slack_accounts', 'whatsapp_stores', 'microsoft_accounts'];
const DROPPED = [
  'whatsapp_store_release_proofs',
  'microsoft_source_consent',
  'microsoft_mail_write_consent',
  'microsoft_star_write_consent',
];

const columns = (db: Db, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const rows = (db: Db, sql: string): unknown[] => db.prepare(sql).all();
const tableSql = (db: Db, table: string): string =>
  db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").pluck().get(table) as string;
function schemaOf(db: Db): Array<{ type: string; name: string; sql: string | null }> {
  return db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
    .all() as Array<{ type: string; name: string; sql: string | null }>;
}

/** A profile at the version before the cleanup, with accounts and child rows in every table it changes. */
function seeded(): Db {
  const db = openAt(':memory:', CLEANUP_VERSION - 1);
  const account = db.prepare('INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,?,?,?)');
  const connection = db.prepare(
    "INSERT INTO source_connections(account_id,enabled,generation,connection_operation_id) VALUES(?,1,?,'op')",
  );
  account.run('slack-1', 'slack', 'slack:T1:U1', 'Team 1');
  account.run('slack-2', 'slack', 'slack:T2:U2', 'Team 2');
  account.run('wa-pairing', 'whatsapp', 'whatsapp:+14155550001', '+14155550001');
  account.run('wa-linked', 'whatsapp', 'whatsapp:+14155550002', '+14155550002');
  account.run('wa-out', 'whatsapp', 'whatsapp:+14155550003', '+14155550003');
  for (const [id, generation] of [
    ['slack-1', 3],
    ['slack-2', 1],
    ['wa-pairing', 1],
    ['wa-linked', 4],
    ['wa-out', 2],
  ] as const)
    connection.run(id, generation);
  db.prepare(
    `INSERT INTO slack_accounts(account_id,store_id,store_epoch,team_id,enterprise_id,user_id,team_name,team_url,window_days,
      lower_bound,first_import_done_at,last_success_at,catalog_read_at,counts_read_at,suggest_read_at,catalog_failed_at,
      suggest_failed_at,selection_confirmed_at,paused_until,session_lost_at,created_at,threads_checked_at,threads_until,
      threads_failed_at,emoji_checked_at)
    VALUES('slack-1','store-s1','epoch-s1','T1','E1','U1','Team 1','https://t1.slack.com/',30,10,11,12,13,14,15,16,17,18,19,20,
      21,22,'1700000000.000100',23,24)`,
  ).run();
  db.prepare(
    `INSERT INTO slack_accounts(account_id,store_id,store_epoch,team_id,user_id,team_name,team_url,window_days,created_at)
    VALUES('slack-2','store-s2','epoch-s2','T2','U2','Team 2','https://t2.slack.com/',7,31)`,
  ).run();
  db.prepare(
    "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES('slack-1','C1','channel','general',25)",
  ).run();
  const store = db.prepare(
    'INSERT INTO whatsapp_stores(store_id,account_id,store_epoch,own_jid,own_lid,link_state,created_at,linked_at) VALUES(?,?,?,?,?,?,?,?)',
  );
  // A store in each earlier link_state, and an unbound store that a pairing left behind.
  store.run('store-w1', 'wa-pairing', 'epoch-w1', null, null, 'pairing', 40, null);
  store.run('store-w2', 'wa-linked', 'epoch-w2', '14155550002@s.whatsapp.net', '123@lid', 'linked', 41, 42);
  store.run('store-w3', 'wa-out', 'epoch-w3', '14155550003@s.whatsapp.net', null, 'logged-out', 43, 44);
  store.run('store-unbound', null, 'epoch-unbound', null, null, 'pairing', 45, null);
  const proof = db.prepare(
    "INSERT INTO whatsapp_store_release_proofs(store_id,store_epoch,account_id,account_generation,retention,mirrored_at) VALUES(?,?,?,?,'keep',50)",
  );
  proof.run('store-w2', 'epoch-w2', 'wa-linked', 4);
  proof.run('store-unbound', 'epoch-unbound', null, null);
  db.prepare(
    "INSERT INTO whatsapp_account_coverage(account_id,lower_bound,walk_completed_at,last_success_at) VALUES('wa-linked',1,2,3)",
  ).run();
  const microsoft = db.prepare(
    `INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,tenant_domain,home_account_id,created_at,verified_at)
    VALUES(?,?,?,?,?,?,?,?)`,
  );
  microsoft.run('ms-1', 'ada@contoso.com', 'tenant-1', 'work', 'contoso.com', 'home.tenant-1', 60, 61);
  microsoft.run('ms-2', 'ada@outlook.com', 'tenant-2', 'personal', null, '', 62, 63);
  const address = db.prepare('INSERT INTO microsoft_account_addresses(account_key,address) VALUES(?,?)');
  address.run('ms-1', 'ada@contoso.com');
  address.run('ms-1', 'ada.lovelace@contoso.com');
  address.run('ms-2', 'ada@outlook.com');
  db.prepare(
    "INSERT INTO microsoft_source_consent(account_key,source,state,updated_at) VALUES('ms-1','outlook-mail','granted',70)",
  ).run();
  db.prepare(
    "INSERT INTO microsoft_mail_write_consent(account_key,state,updated_at) VALUES('ms-1','granted',71)",
  ).run();
  db.prepare(
    "INSERT INTO microsoft_star_write_consent(account_key,state,updated_at) VALUES('ms-2','permission-missing',72)",
  ).run();
  return db;
}

it('is the migration after the first browser-session migration', () => {
  const first = MIGRATIONS.find((m) => m.name.endsWith('_browser_session'))?.version ?? -1;
  expect(CLEANUP_VERSION).toBe(first + 1);
  expect(MIGRATIONS.find((m) => m.version === CLEANUP_VERSION)?.foreignKeysOff).toBe(true);
});

it('removes the helper-store and MSAL columns and the consent tables, and keeps every account and child row', () => {
  const db = seeded();
  try {
    const slackBefore = rows(db, 'SELECT * FROM slack_accounts ORDER BY account_id');
    const conversationsBefore = rows(db, 'SELECT * FROM slack_conversations');
    const microsoftBefore = rows(db, 'SELECT * FROM microsoft_accounts ORDER BY account_key');
    const addressesBefore = rows(db, 'SELECT * FROM microsoft_account_addresses ORDER BY account_key,address');
    const coverageBefore = rows(db, 'SELECT * FROM whatsapp_account_coverage');
    const connectionsBefore = rows(db, 'SELECT * FROM source_connections ORDER BY account_id');
    const schemaBefore = schemaOf(db);

    // Up to this migration only: a later migration may add columns to the tables compared here.
    expect(applyMigrations(db, migrationsUpTo(CLEANUP_VERSION))).toEqual([CLEANUP_VERSION]);

    // The columns and tables are gone.
    expect(columns(db, 'slack_accounts')).not.toContain('store_id');
    expect(columns(db, 'slack_accounts')).not.toContain('store_epoch');
    expect(columns(db, 'whatsapp_stores')).toEqual([
      'account_id',
      'epoch',
      'own_jid',
      'own_lid',
      'link_state',
      'created_at',
      'linked_at',
    ]);
    expect(tableSql(db, 'whatsapp_stores')).not.toMatch(/CHECK/);
    expect(columns(db, 'microsoft_accounts')).not.toContain('home_account_id');
    expect(columns(db, 'microsoft_accounts')).toContain('tenant_id');
    for (const table of DROPPED) expect(tableSql(db, table)).toBeUndefined();

    // Every account and child row stays, with every value it kept.
    const without = (list: unknown[], ...names: string[]) =>
      list.map((row) => Object.fromEntries(Object.entries(row as object).filter(([k]) => !names.includes(k))));
    // The binding epoch keeps its value under its browser name, so every cursor and fence of the account holds.
    expect(rows(db, 'SELECT * FROM slack_accounts ORDER BY account_id')).toEqual(
      without(slackBefore, 'store_id', 'store_epoch').map((row, i) => ({
        ...row,
        epoch: (slackBefore[i] as { store_epoch: string }).store_epoch,
      })),
    );
    expect(rows(db, 'SELECT * FROM slack_conversations')).toEqual(conversationsBefore);
    expect(rows(db, 'SELECT * FROM whatsapp_stores ORDER BY account_id')).toEqual([
      {
        account_id: 'wa-linked',
        epoch: 'epoch-w2',
        own_jid: '14155550002@s.whatsapp.net',
        own_lid: '123@lid',
        link_state: 'linked',
        created_at: 41,
        linked_at: 42,
      },
      {
        account_id: 'wa-out',
        epoch: 'epoch-w3',
        own_jid: '14155550003@s.whatsapp.net',
        own_lid: null,
        link_state: 'logged-out',
        created_at: 43,
        linked_at: 44,
      },
      {
        account_id: 'wa-pairing',
        epoch: 'epoch-w1',
        own_jid: null,
        own_lid: null,
        link_state: 'pairing',
        created_at: 40,
        linked_at: null,
      },
    ]);
    expect(rows(db, 'SELECT * FROM whatsapp_account_coverage')).toEqual(coverageBefore);
    expect(rows(db, 'SELECT * FROM microsoft_accounts ORDER BY account_key')).toEqual(
      without(microsoftBefore, 'home_account_id'),
    );
    expect(rows(db, 'SELECT * FROM microsoft_account_addresses ORDER BY account_key,address')).toEqual(addressesBefore);
    expect(rows(db, 'SELECT * FROM source_connections ORDER BY account_id')).toEqual(connectionsBefore);
    expect(rows(db, 'SELECT id FROM source_accounts ORDER BY id')).toEqual(
      ['slack-1', 'slack-2', 'wa-linked', 'wa-out', 'wa-pairing'].map((id) => ({ id })),
    );

    // No other table, index, trigger or view changes.
    const touched = (name: string) => [...REBUILT, ...DROPPED].includes(name);
    expect(schemaOf(db).filter((row) => !touched(row.name))).toEqual(schemaBefore.filter((row) => !touched(row.name)));

    expect(applyMigrations(db, migrationsUpTo(CLEANUP_VERSION))).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  } finally {
    db.close();
  }
});

it('keeps the foreign keys of the rebuilt tables and of their children', () => {
  const db = seeded();
  try {
    applyMigrations(db, MIGRATIONS);
    const parents = (table: string) =>
      (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{ table: string; on_delete: string }>).map(
        (fk) => [fk.table, fk.on_delete],
      );
    expect(parents('slack_accounts')).toEqual([['source_accounts', 'CASCADE']]);
    expect(parents('whatsapp_stores')).toEqual([['source_accounts', 'CASCADE']]);
    expect(parents('microsoft_account_addresses')).toEqual([['microsoft_accounts', 'CASCADE']]);

    db.prepare("DELETE FROM source_accounts WHERE id IN ('slack-2','wa-out')").run();
    expect(db.prepare("SELECT count(*) FROM slack_accounts WHERE account_id='slack-2'").pluck().get()).toBe(0);
    expect(db.prepare("SELECT count(*) FROM whatsapp_stores WHERE account_id='wa-out'").pluck().get()).toBe(0);
    db.prepare("DELETE FROM microsoft_accounts WHERE account_key='ms-1'").run();
    expect(db.prepare('SELECT account_key FROM microsoft_account_addresses').pluck().all()).toEqual(['ms-2']);
    // A store row needs an account now, and accepts any link state.
    expect(() =>
      db
        .prepare("INSERT INTO whatsapp_stores(account_id,epoch,link_state,created_at) VALUES('missing','e','linked',1)")
        .run(),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      db
        .prepare("INSERT INTO whatsapp_stores(account_id,epoch,link_state,created_at) VALUES(NULL,'e','linked',1)")
        .run(),
    ).toThrow(/NOT NULL/);
    db.prepare("UPDATE whatsapp_stores SET link_state='sign-in-again' WHERE account_id='wa-linked'").run();
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

it('applies to a new profile', () => {
  const db = openAt(':memory:', CLEANUP_VERSION);
  try {
    expect(columns(db, 'slack_accounts')).not.toContain('store_epoch');
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

it('refuses a profile whose columns are gone without this version recorded, and changes nothing', () => {
  // A later renumbering of this migration (task 17.13) must not skip the migration of main that took its number.
  const db = openAt(':memory:', CLEANUP_VERSION - 1);
  try {
    db.exec('ALTER TABLE slack_accounts DROP COLUMN store_epoch');
    const before = schemaOf(db);
    expect(() => applyMigrations(db, migrationsUpTo(CLEANUP_VERSION))).toThrow(BrowserSessionCleanupDoneError);
    expect(schemaOf(db)).toEqual(before);
  } finally {
    db.close();
  }
});

it('refuses a profile of the branch build that numbered the 2 migrations 104 and 105, and changes no byte (task 17.13)', () => {
  // That build ran main's 1–103, then the browser session as 104 and this cleanup as 105. Main's own 104 never ran.
  // Version 106 is still pending, so open() would otherwise skip main's 104 for good.
  const first = MIGRATIONS.find((m) => m.name.endsWith('_browser_session'));
  const cleanup = MIGRATIONS.find((m) => m.version === CLEANUP_VERSION);
  if (!first || !cleanup) throw new Error('browser-session migrations not registered');
  const dir = mkdtempSync(join(tmpdir(), 'brief-old-numbers-'));
  const path = join(dir, 'brief.db');
  try {
    const db = openAt(path, 103);
    // The old build's entries: the same SQL under its old number and stamp, with no precheck of a later number.
    const renumbered = ({ precheck: _precheck, ...m }: typeof first, version: number) => ({
      ...m,
      version,
      sql: m.sql.replace(/VALUES\(\d+,unixepoch\(\)\*1000\);\s*$/, `VALUES(${version},unixepoch()*1000);`),
    });
    expect(applyMigrations(db, [...migrationsUpTo(103), renumbered(first, 104), renumbered(cleanup, 105)])).toEqual([
      104, 105,
    ]);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    const bytes = readFileSync(path);
    expect(() => open(path)).toThrow(BrowserSessionCleanupDoneError);
    expect(readFileSync(path).equals(bytes)).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

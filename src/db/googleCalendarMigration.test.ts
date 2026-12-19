/**
 * Migration 017: the source-kind registry rebuild of source_accounts (run with
 * foreign keys off) and the Google Calendar tables. The upgrade is applied to a
 * POPULATED v15 database, because a rebuild of the parent of every source table
 * that went wrong would cascade-delete every imported record.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyMigrations, MIGRATIONS, open, type Db, type Migration } from './index';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from './source/sourceAccounts';
import { gmailRepository } from './gmail/gmail';
import { imessageRepository } from './imessage/imessage';
import { SourceIngestion } from '../index/sourceIngestion';
import { ensureProjectionTarget } from './source/sourceProjection';
import { fixturePayload } from '../index/testing/sourceFixture';
import { SOURCE_KINDS, type SourceKind } from '../source/contract';
import { openAt } from './testing/openAt';

const through15 = MIGRATIONS.filter((m) => m.version <= 15);
const migration017 = MIGRATIONS.find((m) => m.version === 17)!;

function tables(db: Db): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name);
}
/** Every row of every table, keyed by table, in a stable order. */
function dump(db: Db, names: readonly string[]): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const name of names) {
    if (name === 'schema_migrations') continue;
    out[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY 1`).all();
  }
  return out;
}
function ingestOne(db: Db, source: SourceKind, key: string): string {
  const account = ensureSourceAccount(db, source, `${source}-account`, source).id;
  setSourceEnabled(db, account, true);
  const op = beginSourceOperation(db, account, `${source}-v1`);
  const repo = source === 'gmail' ? gmailRepository : imessageRepository;
  new SourceIngestion(db, { [source]: repo }, { limits: { records: 10, bytes: 1_000_000 } }).accept(
    {
      contractVersion: 1,
      source,
      accountId: account,
      streamId: `${source}-v1`,
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'b-0',
      sequence: 0,
      checkpoint: { cursor: key },
      type: 'batch',
      terminal: false,
      mutations: [{ type: 'upsert', payload: fixturePayload(key, source) }],
    },
    'available',
  );
  return account;
}
/** A v15 profile holding accounts, records, checkpoints, receipts, projection work and pending cleanup. */
function populatedV15(path: string): void {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, through15);
  ensureProjectionTarget(db, 'sqlite-retrieval', 'source-v1');
  const gmail = ingestOne(db, 'gmail', 'g1');
  ingestOne(db, 'imessage', 'i1');
  ensureSourceAccount(db, 'apple-mail', 'apple-mail-account', 'Mail');
  db.prepare("INSERT INTO gmail_cutover_state(account_id,phase,lower_bound) VALUES(?, 'complete', 1)").run(gmail);
  db.prepare("INSERT INTO source_legacy_cleanup(source,created_at) VALUES('imessage',1)").run();
  // Disabled with a later generation, so the test sees both fields survive.
  setSourceEnabled(db, ensureSourceAccount(db, 'apple-mail', 'apple-mail-account').id, false);
  db.close();
}

describe('017_google_calendar_source', () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-017-'));
    path = join(dir, 'brief.db');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('upgrades a populated v15 profile keeping every row, identity, enabled state and generation', () => {
    populatedV15(path);
    const old = new Database(path);
    const before = dump(old, tables(old));
    const connections = old
      .prepare('SELECT account_id,enabled,generation FROM source_connections ORDER BY account_id')
      .all();
    old.close();
    expect(Object.values(before).reduce((n, rows) => n + rows.length, 0)).toBeGreaterThan(10);

    // Later additive source migrations also apply on a v15 profile. It stops
    // at 034: 035 later drops the legacy cleanup journal this profile holds.
    const db = openAt(path, 34, (v) =>
      expect(v).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34]),
    );
    try {
      // 030 (basic-rag-search) retires the old search projection's target and work; everything else is unchanged.
      const oldSearch = (row: unknown): boolean =>
        ['sqlite-retrieval', 'sqlite-semantic'].includes(
          (row as { id?: string; target_id?: string }).target_id ?? (row as { id?: string }).id ?? '',
        );
      const expected = Object.fromEntries(
        Object.entries(before).map(([name, rows]) => [
          name,
          name.startsWith('source_projection_') ? rows.filter((row) => !oldSearch(row)) : rows,
        ]),
      );
      expect(dump(db, Object.keys(before))).toEqual(expected);
      expect(
        db.prepare('SELECT account_id,enabled,generation FROM source_connections ORDER BY account_id').all(),
      ).toEqual(connections);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      // Children still cascade from the rebuilt parent.
      const imessage = db.prepare("SELECT id FROM source_accounts WHERE source='imessage'").get() as { id: string };
      db.prepare('DELETE FROM source_accounts WHERE id=?').run(imessage.id);
      expect(db.prepare('SELECT count(*) n FROM imessage_messages').get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE source='google-calendar'").get()).toEqual({
        n: 0,
      });
    } finally {
      db.close();
    }
  });

  it('rolls back entirely when the migration fails partway, leaving v15 schema, data and foreign keys intact', () => {
    populatedV15(path);
    const db = new Database(path);
    db.pragma('foreign_keys = ON');
    const before = dump(db, tables(db));
    const failing: Migration = {
      ...migration017,
      sql: migration017.sql.replace(
        'INSERT INTO schema_migrations',
        'INSERT INTO no_such_table VALUES(1);\nINSERT INTO schema_migrations',
      ),
    };
    expect(() => applyMigrations(db, [...through15, failing])).toThrow(/no_such_table/);
    expect(dump(db, tables(db))).toEqual(before);
    expect(tables(db)).not.toContain('source_kinds');
    expect(
      (db.prepare("SELECT sql FROM sqlite_master WHERE name='source_accounts'").get() as { sql: string }).sql,
    ).toContain('CHECK(source IN');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.prepare('SELECT max(version) v FROM schema_migrations').get()).toEqual({ v: 15 });
    db.close();
    // The next launch applies it.
    const reopened = open(path);
    expect(tables(reopened)).toContain('source_kinds');
    reopened.close();
  });

  it('fails a foreign-keys-off migration that introduces a violation, but tolerates one already present', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, through15);
    const orphan: Migration = {
      version: 99,
      name: '099_orphan',
      foreignKeysOff: true,
      sql: "INSERT INTO source_connections(account_id,connection_operation_id) VALUES('missing','op'); INSERT INTO schema_migrations VALUES(99,1);",
    };
    expect(() => applyMigrations(db, [orphan])).toThrow(/foreign key violation/);
    expect(db.prepare('SELECT count(*) n FROM source_connections').get()).toEqual({ n: 0 });
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    // A violation that predates the migration does not block the upgrade.
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO source_connections(account_id,connection_operation_id) VALUES('pre-existing','op')").run();
    db.pragma('foreign_keys = ON');
    expect(applyMigrations(db, [migration017])).toEqual([17]);
    db.close();
  });

  // Review D2(b): a rebuild copies an old violation into a new rowid. It is the same violation, not a new one.
  it('tolerates an old violation that a table rebuild moves to a new rowid, and still refuses a new one', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 17),
    );
    db.pragma('foreign_keys = OFF');
    // A rowid child table whose orphan sits after a gap, and a WITHOUT ROWID child table, for which
    // foreign_key_check reports no rowid.
    db.exec(`CREATE TABLE orphan_rows(account_id TEXT REFERENCES source_accounts(id));
      INSERT INTO orphan_rows VALUES('gap'); INSERT INTO orphan_rows VALUES('pre-existing');
      DELETE FROM orphan_rows WHERE account_id='gap';
      CREATE TABLE orphan_keys(k TEXT PRIMARY KEY, account_id TEXT REFERENCES source_accounts(id)) WITHOUT ROWID;
      INSERT INTO orphan_keys VALUES('a','pre-existing');`);
    db.pragma('foreign_keys = ON');
    const rebuild = (version: number, extra: string): Migration => ({
      version,
      name: `${version}_rebuild`,
      foreignKeysOff: true,
      sql: `CREATE TABLE orphan_rows_new(account_id TEXT REFERENCES source_accounts(id));
        INSERT INTO orphan_rows_new SELECT account_id FROM orphan_rows; DROP TABLE orphan_rows;
        ALTER TABLE orphan_rows_new RENAME TO orphan_rows; ${extra}
        INSERT INTO schema_migrations VALUES(${version},1);`,
    });
    // The same dangling value a second time is a new violation.
    expect(() => applyMigrations(db, [rebuild(900, "INSERT INTO orphan_rows VALUES('pre-existing');")])).toThrow(
      /900_rebuild: 1 foreign key violation/,
    );
    expect(() => applyMigrations(db, [rebuild(901, "INSERT INTO orphan_keys VALUES('b','pre-existing');")])).toThrow(
      /901_rebuild: 1 foreign key violation/,
    );
    expect(applyMigrations(db, [rebuild(902, '')])).toEqual([902]);
    db.close();
  });

  it('registers exactly SOURCE_KINDS and rejects an unregistered kind before writing', () => {
    const db = open(':memory:');
    try {
      const rows = (db.prepare('SELECT source FROM source_kinds ORDER BY source').all() as { source: string }[]).map(
        (r) => r.source,
      );
      expect(rows).toEqual([...SOURCE_KINDS].sort());
      expect(() => ensureSourceAccount(db, 'outlook' as SourceKind, 'x')).toThrow('unregistered-source');
      expect(() =>
        db.prepare("INSERT INTO source_accounts(id,source,account_key) VALUES('x','outlook','x')").run(),
      ).toThrow(/FOREIGN KEY/);
      expect(db.prepare('SELECT count(*) n FROM source_accounts').get()).toEqual({ n: 0 });
      const account = ensureSourceAccount(db, 'google-calendar', 'me@example.com');
      expect(getSourceConnection(db, account.id).enabled).toBe(0);
    } finally {
      db.close();
    }
  });

  it('gives a fresh profile the Google Calendar tables and no Google Calendar account', () => {
    const db = open(':memory:');
    try {
      expect(tables(db)).toEqual(
        expect.arrayContaining([
          'google_calendar_calendars',
          'google_calendar_events',
          'google_calendar_event_participants',
          'google_calendar_series',
          'google_calendar_attachments',
          'source_kinds',
        ]),
      );
      expect(db.prepare('SELECT count(*) n FROM source_accounts').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('keeps the SQL file the runner applies', () => {
    const file = readFileSync(join(__dirname, 'migrations', '017_google_calendar_source.sql'), 'utf8');
    expect(migration017.sql).toBe(file);
    expect(migration017.foreignKeysOff).toBe(true);
  });
});

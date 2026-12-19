import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyMigrations, MIGRATIONS, open, readProfileVersion, type Db } from './index.js';
import { openAt } from './testing/openAt.js';

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'brief-migration-lineage-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function stamped(db: Db, version: number): number {
  return (db.prepare('SELECT applied_at FROM schema_migrations WHERE version=?').get(version) as { applied_at: number })
    .applied_at;
}

function hasTable(db: Db, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}

function browserBranch(path: string, oldLatest: 105 | 106 | 107): void {
  const old = openAt(path, 104);
  try {
    for (const [oldVersion, newVersion] of [
      [105, 107],
      [106, 108],
      [107, 109],
    ] as const) {
      if (oldVersion > oldLatest) break;
      const migration = MIGRATIONS.find((item) => item.version === newVersion);
      if (!migration) throw new Error(`Missing migration ${newVersion}`);
      const sql = migration.sql.replace(`VALUES(${newVersion},`, `VALUES(${oldVersion},`);
      expect(sql).not.toBe(migration.sql);
      expect(
        applyMigrations(old, [{ ...migration, version: oldVersion, name: `${oldVersion}_legacy_browser`, sql }]),
      ).toEqual([oldVersion]);
    }
    old
      .prepare(
        "INSERT INTO browser_accounts (provider,account_key,state,identity_label,updated_at) VALUES ('slack','saved','connected','Saved account',1)",
      )
      .run();
    old.prepare('UPDATE schema_migrations SET applied_at=version*1000 WHERE version>=105').run();
  } finally {
    old.close();
  }
}

test('a shipped priority profile keeps its cache data and gains browser and set-aside schema', () => {
  const path = join(directory, 'main.db');
  const old = openAt(path, 106);
  old
    .prepare(
      "INSERT INTO inbox_priorities (id, quadrant, rank, text, text_updated_at, created_at, updated_at) VALUES ('p',1,1,'Keep',1,1,1)",
    )
    .run();
  old.prepare("INSERT INTO inbox_priority_ranking_cache VALUES ('p','input','[0.7]')").run();
  old.prepare('UPDATE schema_migrations SET applied_at=105000 WHERE version=105').run();
  old.prepare('UPDATE schema_migrations SET applied_at=106000 WHERE version=106').run();
  old.close();

  const applied: number[] = [];
  const db = open(path, { onMigrated: (versions) => applied.push(...versions) });
  try {
    expect(applied).toEqual([
      107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129,
      130, 131, 132,
    ]);
    expect(stamped(db, 105)).toBe(105000);
    expect(stamped(db, 106)).toBe(106000);
    expect(db.prepare("SELECT scores_json FROM inbox_priority_ranking_cache WHERE priority_id='p'").get()).toEqual({
      scores_json: '[0.7]',
    });
    expect(hasTable(db, 'browser_accounts')).toBe(true);
    expect(hasTable(db, 'source_set_aside_items')).toBe(true);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

for (const oldLatest of [105, 106, 107] as const) {
  test(`a browser branch profile at ${oldLatest} keeps its data and gains the shipped priority schema`, () => {
    const path = join(directory, 'browser.db');
    browserBranch(path, oldLatest);

    expect(readProfileVersion(path)).toBe(oldLatest);
    const applied: number[] = [];
    const db = open(path, { onMigrated: (versions) => applied.push(...versions) });
    try {
      expect(applied).toEqual([
        105,
        106,
        ...[107, 108, 109].filter((version) => version > oldLatest + 2),
        110,
        111,
        112,
        113,
        114,
        115,
        116,
        117,
        118,
        119,
        120,
        121,
        122,
        123,
        124,
        125,
        126,
        127,
        128,
        129,
        130,
        131,
        132,
      ]);
      expect(readProfileVersion(path)).toBe(132);
      for (let oldVersion = 105; oldVersion <= oldLatest; oldVersion++) {
        expect(stamped(db, oldVersion + 2)).toBe(oldVersion * 1000);
      }
      expect(db.prepare("SELECT identity_label FROM browser_accounts WHERE account_key='saved'").get()).toEqual({
        identity_label: 'Saved account',
      });
      expect(hasTable(db, 'inbox_priority_decision_cache')).toBe(true);
      expect(hasTable(db, 'inbox_priority_row_summaries')).toBe(true);
      expect(hasTable(db, 'source_set_aside_items')).toBe(true);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    } finally {
      db.close();
    }
  });
}

test('two openers recheck legacy stamps after the other opener upgrades', () => {
  const path = join(directory, 'two-openers.db');
  browserBranch(path, 107);
  const transaction = Database.prototype.transaction;
  let interleave = true;
  const spy = vi.spyOn(Database.prototype, 'transaction').mockImplementation(function (this: Db, fn) {
    const run = transaction.call(this, fn);
    if (!interleave || this.readonly) return run;
    interleave = false;
    return Object.assign((...args: Parameters<typeof run>) => run(...args), {
      default: run.default,
      deferred: run.deferred,
      exclusive: run.exclusive,
      immediate: (...args: Parameters<typeof run.immediate>) => {
        const other = open(path);
        other.close();
        return run.immediate(...args);
      },
    });
  });
  try {
    const db = open(path);
    try {
      expect(interleave).toBe(false);
      expect(readProfileVersion(path)).toBe(132);
      expect(stamped(db, 109)).toBe(107000);
      expect(hasTable(db, 'inbox_priority_decision_cache')).toBe(true);
      expect(db.prepare("SELECT identity_label FROM browser_accounts WHERE account_key='saved'").get()).toEqual({
        identity_label: 'Saved account',
      });
    } finally {
      db.close();
    }
  } finally {
    spy.mockRestore();
  }
});

test('a read-only precheck keeps one WAL snapshot while another opener upgrades', () => {
  const path = join(directory, 'precheck-snapshot.db');
  browserBranch(path, 107);
  const prepare = Database.prototype.prepare;
  let interleaved = false;
  let observed: number[] | null = null;
  const spy = vi.spyOn(Database.prototype, 'prepare').mockImplementation(function (this: Db, sql) {
    const statement = prepare.call(this, sql);
    if (this.readonly && sql === 'SELECT version FROM schema_migrations' && !interleaved) {
      interleaved = true;
      const other = open(path);
      other.close();
      observed = (statement.all([]) as { version: number }[])
        .map((row) => row.version)
        .filter((version) => version >= 105);
    }
    return statement;
  });
  try {
    const db = open(path);
    try {
      expect(observed).toEqual([105, 106, 107]);
      expect(readProfileVersion(path)).toBe(132);
      expect(hasTable(db, 'inbox_priority_decision_cache')).toBe(true);
    } finally {
      db.close();
    }
  } finally {
    spy.mockRestore();
  }
});

test('a WAL profile reopens after remap but before the main migrations', () => {
  const path = join(directory, 'remap-gap.db');
  browserBranch(path, 107);
  const gap = new Database(path);
  try {
    gap.pragma('journal_mode = WAL');
    const last = MIGRATIONS.find((migration) => migration.version === 109)!;
    expect(applyMigrations(gap, [last])).toEqual([]);
    expect(stamped(gap, 109)).toBe(107000);
    expect(hasTable(gap, 'inbox_priority_decision_cache')).toBe(false);
  } finally {
    gap.close();
  }
  const applied: number[] = [];
  const reopened = open(path, { onMigrated: (versions) => applied.push(...versions) });
  try {
    expect(applied).toEqual([
      105, 106, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130,
      131, 132,
    ]);
    expect(stamped(reopened, 109)).toBe(107000);
    expect(hasTable(reopened, 'inbox_priority_decision_cache')).toBe(true);
    expect(reopened.prepare("SELECT identity_label FROM browser_accounts WHERE account_key='saved'").get()).toEqual({
      identity_label: 'Saved account',
    });
  } finally {
    reopened.close();
  }
});

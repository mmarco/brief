/**
 * Builders for owned test profiles in the states profile compatibility and
 * storage maintenance care about (complete-uat-ws10-navigation-recovery D8).
 *
 * Shared by `e2e/profile-too-new.spec.ts`, `e2e/storage-compaction.spec.ts`
 * and the UAT CLI `scripts/uat/owned-profile.ts`. Every function writes only
 * inside the directory it is given; callers own that directory. No
 * `@playwright/test` import and no `src/db` import (its `?raw` SQL imports
 * need Vite), so Playwright, Vitest and vite-node can all load this module.
 */
import Database from 'better-sqlite3';
import { statSync } from 'node:fs';
import { join } from 'node:path';

export const MB = 1024 * 1024;

/** A profile stamped by a Brief newer than any build: schema version 9999, plus a table this build does not know. */
export function createNewerProfile(dir: string): void {
  const db = new Database(join(dir, 'brief.db'));
  try {
    db.pragma('journal_mode = WAL');
    db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES(9999, 1);
      CREATE TABLE from_the_future(x); INSERT INTO from_the_future VALUES('keep');`);
  } finally {
    db.close();
  }
}

/** A database file as an older build left it: auto_vacuum none, before Brief's schema exists. */
export function createLegacyFile(dir: string): void {
  const db = new Database(join(dir, 'brief.db'));
  try {
    db.pragma('auto_vacuum = NONE');
    db.exec('CREATE TABLE made_by_an_older_build(x)');
  } finally {
    db.close();
  }
}

/**
 * Add `liveMb` of rows that stay and `freeMb` of rows that are deleted, plus
 * one saved chat. Needs Brief's schema (the `chats` table) to exist already.
 */
export function fill(dir: string, liveMb: number, freeMb: number): void {
  const db = new Database(join(dir, 'brief.db'));
  try {
    db.exec('CREATE TABLE IF NOT EXISTS filler(keep INTEGER, x TEXT)');
    const insert = db.prepare('INSERT INTO filler VALUES(?,?)');
    const chunk = 'x'.repeat(MB);
    db.transaction(() => {
      for (let i = 0; i < liveMb; i++) insert.run(1, chunk);
      for (let i = 0; i < freeMb; i++) insert.run(0, chunk);
    })();
    db.exec('DELETE FROM filler WHERE keep=0');
    db.prepare(
      "INSERT OR IGNORE INTO chats(id,title,created_at,last_active_at) VALUES('kept-chat','A chat from before the update',1,1)",
    ).run();
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

export interface ProfileFacts {
  /** `PRAGMA auto_vacuum`: 0 none, 1 full, 2 incremental. */
  mode: number;
  freeBytes: number;
  fileBytes: number;
  /** Rows `fill` kept. */
  live: number;
  /** 1 when `fill`'s saved chat is present. */
  chat: number;
  integrity: string;
}

/** Read-only facts about a profile `fill` wrote: sizes, mode, kept rows and integrity. */
export function inspect(dir: string): ProfileFacts {
  const db = new Database(join(dir, 'brief.db'), { readonly: true });
  try {
    return {
      mode: db.pragma('auto_vacuum', { simple: true }) as number,
      freeBytes:
        (db.pragma('freelist_count', { simple: true }) as number) *
        (db.pragma('page_size', { simple: true }) as number),
      fileBytes: statSync(join(dir, 'brief.db')).size,
      live: (db.prepare('SELECT count(*) n FROM filler WHERE keep=1').get() as { n: number }).n,
      chat: (db.prepare("SELECT count(*) n FROM chats WHERE id='kept-chat'").get() as { n: number }).n,
      integrity: db.pragma('integrity_check', { simple: true }) as string,
    };
  } finally {
    db.close();
  }
}

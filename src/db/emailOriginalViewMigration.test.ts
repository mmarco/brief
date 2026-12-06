/**
 * Migration 089 (native-email-rendering D8, D10) on an owned temporary profile: the last-open records, the image
 * cache index and its uses, and the progress row of the stored-mail normalization sweep. The version is stamped once,
 * and removing a `source_records` row cascades its opens and uses.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS } from './index';
import { openAt } from './testing/openAt';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-email-original-089-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const tables = (db: ReturnType<typeof openAt>): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: string }>).map(
    (r) => r.name,
  );

it('creates the tables at version 89 and stamps it once', () => {
  const db = openAt(path, 88);
  try {
    expect(tables(db)).not.toContain('email_record_opens');
    expect(applyMigrations(db, MIGRATIONS)).toContain(89);
    expect(tables(db)).toEqual(
      expect.arrayContaining([
        'email_record_opens',
        'email_image_cache',
        'email_image_uses',
        'source_renormalization_progress',
      ]),
    );
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(89);
    expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=89').get()).toEqual({ n: 1 });
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
  } finally {
    db.close();
  }
});

it('cascades opens and uses when a source_records row is removed', () => {
  const db = openAt(path, 89);
  try {
    db.prepare("INSERT INTO source_accounts(id,source,account_key,label) VALUES('a','gmail','k','k')").run();
    db.prepare(
      "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES('r','a','n','gmail',1,'i',1,'p','live')",
    ).run();
    db.prepare("INSERT INTO email_record_opens(record_id,last_opened_at) VALUES('r',1)").run();
    db.prepare("INSERT INTO email_image_uses(record_id,url_hash) VALUES('r','h')").run();
    db.prepare("DELETE FROM source_records WHERE id='r'").run();
    expect(db.prepare('SELECT count(*) n FROM email_record_opens').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM email_image_uses').get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

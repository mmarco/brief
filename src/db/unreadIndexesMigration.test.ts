/**
 * Migration 056 (inbox-unread-filter) on owned temporary profiles: three
 * partial indexes of unread rows, added to a 055 profile without moving a
 * row, stamped once, and applied by set membership like every migration.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources } from './rag/testing';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-unread-056-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const INDEXES = [
  { name: 'apple_mail_messages_unread', tbl_name: 'apple_mail_messages' },
  { name: 'gmail_message_labels_unread', tbl_name: 'gmail_message_labels' },
  { name: 'record_read_state_unread', tbl_name: 'record_read_state' },
];
// Migration 059 (add-ask-attention-filters) replaces the Gmail and Apple Mail ones with account- and time-ordered indexes.
const AFTER_059 = [
  { name: 'apple_mail_messages_unread', tbl_name: 'apple_mail_messages' },
  { name: 'gmail_messages_unread', tbl_name: 'gmail_messages' },
  { name: 'record_read_state_unread', tbl_name: 'record_read_state' },
];
/** The current schema's unread indexes: 059's, plus Outlook Mail's (072) and Teams' (128). */
const CURRENT = [
  ...AFTER_059,
  { name: 'outlook_mail_messages_unread', tbl_name: 'outlook_mail_messages' },
  { name: 'teams_messages_unread', tbl_name: 'teams_messages' },
].sort((a, b) => a.name.localeCompare(b.name));
const indexes = (db: Db) =>
  db
    .prepare(
      "SELECT name,tbl_name FROM sqlite_master WHERE type='index' AND name LIKE '%\\_unread' ESCAPE '\\' ORDER BY name",
    )
    .all();
/** Every row of the tables 056 indexes, and the records: an index must move none of them. */
function snapshot(db: Db) {
  return {
    records: db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all(),
    labels: db.prepare('SELECT record_id,label FROM gmail_message_labels ORDER BY record_id,label').all(),
    mail: db.prepare('SELECT record_id,account_id,read FROM apple_mail_messages ORDER BY record_id').all(),
    choices: db.prepare('SELECT record_id,read,updated_at FROM record_read_state ORDER BY record_id').all(),
  };
}

describe('migration 056: unread indexes', () => {
  it('is indexes only: no precheck and foreign keys on', () => {
    const migration = MIGRATIONS.find((m) => m.version === 56);
    expect(migration).toMatchObject({ version: 56, name: '056_unread_indexes' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(migration!.sql.replace(/--.*$/gm, '')).not.toMatch(/\b(DROP|DELETE|UPDATE|ALTER|CREATE TABLE)\b/i);
  });

  it('stamps its own row once and adds three partial indexes of unread rows', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(56);
    const db = openAt(path, 56);
    try {
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version=56')).toBe(1);
      expect(
        applyMigrations(
          db,
          MIGRATIONS.filter((m) => m.version <= 56),
        ),
      ).toEqual([]);
      expect(indexes(db)).toEqual(INDEXES);
      // Partial: each holds only unread rows.
      const partial = (
        db.prepare("SELECT name FROM pragma_index_list('gmail_message_labels') WHERE partial=1").all() as Array<{
          name: string;
        }>
      ).map((r) => r.name);
      expect(partial).toContain('gmail_message_labels_unread');
    } finally {
      db.close();
    }
  });

  it('upgrades a 055 profile without moving a row, and applies only what that profile lacks', () => {
    const old = openAt(path, 55);
    let before: ReturnType<typeof snapshot>;
    try {
      const records = seedAllSources(old);
      const mail = records.find((r) => r.kind === 'gmail')!;
      // The older build's stored choice, before 062 adds its race revision.
      old.prepare('INSERT INTO record_read_state(record_id,read,updated_at) VALUES(?,0,1)').run(mail.id);
      before = snapshot(old);
      expect(indexes(old)).toEqual([]);
    } finally {
      old.close();
    }
    const reopened = openAt(path, 55);
    // Set membership: a 055 profile is missing exactly 056 and what came after it.
    try {
      expect(applyMigrations(reopened, MIGRATIONS)).toEqual(MIGRATIONS.map((m) => m.version).filter((v) => v > 55));
    } finally {
      reopened.close();
    }
    const db = open(path);
    try {
      expect(snapshot(db)).toEqual(before);
      expect(indexes(db)).toEqual(CURRENT);
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version=56')).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('leaves a profile an older build refuses (its version is past 055)', () => {
    open(path).close();
    // ProfileTooNewError itself is pinned by migrationGuards.test.ts and e2e/profile-too-new.spec.ts.
    const db = open(path);
    try {
      expect(count(db, 'SELECT max(version) n FROM schema_migrations')).toBeGreaterThan(55);
    } finally {
      db.close();
    }
  });
});

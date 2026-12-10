/**
 * Migration tests — the 004 body columns, 005's join index, 006 dropping
 * content_fts, 007's contacts.doc_path, 008 turning calendar events into
 * Content, 009 converting contact identifiers in place, and idempotency.
 *
 * Upgrades are applied to POPULATED databases. Every early migration test
 * started from an empty schema, so the real upgrade path, existing rows and
 * an existing FTS index, first ran on a user's machine.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { open, readProfileVersion, type Db } from './index.js';
import { openAt } from './testing/openAt.js';

/**
 * Migration 035 drops the legacy tables these historical tests exercise, so
 * they open profiles at 034, the last schema that had them.
 */
const openDb = (path: string, opts?: { onMigrated?: (versions: readonly number[]) => void }): Db =>
  openAt(path, 34, opts?.onMigrated);

function insertContent(db: Db, id: string, body: string, opts?: { title?: string; preview?: string }): void {
  const ts = Date.now();
  // body_md mirrors body here. Production writes go through upsertContent,
  // which derives body_md from the raw body.
  db.prepare(
    `INSERT INTO content (id, source, context, timestamp, body, body_md, preview, title,
       thread_id, deep_link_uri, topic_hints_json, created_at, updated_at)
     VALUES (?, 'gmail', 'work', ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
  ).run(id, ts, body, body, opts?.preview ?? null, opts?.title ?? null, ts, ts);
}

function schemaNames(db: Db, type: 'table' | 'trigger' | 'index'): string[] {
  return (
    db.prepare(`SELECT name FROM sqlite_master WHERE type = ? ORDER BY name`).all(type) as {
      name: string;
    }[]
  ).map((r) => r.name);
}

const contentCount = (db: Db): number => (db.prepare(`SELECT COUNT(*) AS n FROM content`).get() as { n: number }).n;

describe('migration runner', () => {
  let dataDir: string;
  let db: Db;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-test-'));
    db = openDb(join(dataDir, 'brief.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('migrations are idempotent across re-open', () => {
    // The full, current list. A Contact nothing refers to is exactly what 035
    // deletes, so it surviving the re-open proves 035 did not run again.
    db.close();
    db = open(join(dataDir, 'brief.db'));
    const ts = Date.now();
    db.prepare(`INSERT INTO contacts (id, display_name, created_at, updated_at) VALUES ('m1', 'M', ?, ?)`).run(ts, ts);
    db.close();
    // Re-open same path: migrations should not re-run
    db = open(join(dataDir, 'brief.db'));
    expect((db.prepare(`SELECT COUNT(*) AS n FROM contacts`).get() as { n: number }).n).toBe(1);
    const versions = db.prepare(`SELECT version FROM schema_migrations ORDER BY version`).all() as {
      version: number;
    }[];
    // 003 (brief_jobs indexes) added by the Inc 12 ship review, 2026-09-11.
    // 004 (body_md + FTS repoint) added by the content-body ingestion work.
    // 005 (body_md_path index), 006 (content_fts dropped) and 007
    // (contacts.doc_path) by Increment 14. 008 (calendar events become
    // Content) by the calendar data work. 009 (contact identifiers converted
    // in place) by the contact documents work. 010 (a source-id belongs to one
    // contact) by its pre-landing review. 011 (the three chat tables) by
    // Stage 2 of the search/Ask work.
    expect(versions.map((v) => v.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
      32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59,
      60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87,
      88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109,
    ]);
    // 035 (the legacy tables dropped) and 036 (the rag repair's own cursor) by refactor-reliability-foundation.
    // 038 (memory policy, journal and the always-registered memory target) by integrate-hindsight-memory,
    // 039 (the same dropped again) by park-hindsight-memory, 040 (the Contact projection's own-address set) by add-multiple-google-accounts.
    // 044 (Gmail incomplete-body and People name-order indexes) by move-list-reads-off-main.
    // 055 (the Slack source, and Slack profiles as cards) by add-slack-source.
    // 059 (Slack mentions index, rag_documents.reply_thread_key) by add-ask-attention-filters.
    // 060 (slack_messages_thread with ts) by the add-slack-source review.
    // 053 (Brief's own Inbox read state) by inbox-read-state.
    // 054 (rag_documents.thread_key and a rag re-enumeration) by broaden-ask-tools.
    // 047 (all-day dates repaired in place, rag_documents.all_day) by fix-all-day-calendar-dates.
  });

  test('004: content carries body, body_md, body_md_path and body_status', () => {
    const columns = (db.prepare(`PRAGMA table_info('content')`).all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual(expect.arrayContaining(['body', 'body_md', 'body_md_path', 'body_status']));
    insertContent(db, 'm1', 'hello');
    expect(db.prepare(`SELECT body_status FROM content WHERE id = 'm1'`).get()).toEqual({
      body_status: 'ok',
    });
  });
});

describe('003_brief_jobs_indexes migration', () => {
  test('creates the entity and finished indexes on brief_jobs', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-003-'));
    const db = openDb(join(dataDir, 'brief.db'));
    try {
      const names = (db.prepare(`PRAGMA index_list('brief_jobs')`).all() as { name: string }[]).map((r) => r.name);
      expect(names).toEqual(expect.arrayContaining(['idx_brief_jobs_entity', 'idx_brief_jobs_finished']));
    } finally {
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

/** 005 indexes `content.body_md_path`, the column a qmd search hit joins on. */
describe('005_content_body_md_path_index migration', () => {
  let dataDir: string;
  let path: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-005-'));
    path = join(dataDir, 'brief.db');
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** Build a database that looks exactly like a v4 install with data in it. */
  function populatedV4(): void {
    const db = openDb(path);
    db.exec(`DROP INDEX idx_content_body_md_path;`);
    db.prepare(`DELETE FROM schema_migrations WHERE version = 5`).run();
    for (let i = 0; i < 50; i += 1) {
      insertContent(db, `gmail:${i}`, `body ${i}`, { title: `subject ${i}` });
      db.prepare(`UPDATE content SET body_md_path = ? WHERE id = ?`).run(`gmail/row-${i}.md`, `gmail:${i}`);
    }
    db.close();
  }

  test('creates idx_content_body_md_path on a fresh database', () => {
    const db = openDb(path);
    try {
      const names = (db.prepare(`PRAGMA index_list('content')`).all() as { name: string }[]).map((r) => r.name);
      expect(names).toContain('idx_content_body_md_path');
    } finally {
      db.close();
    }
  });

  test('upgrades a populated v4 database: reports 005, keeps every row, serves IN (…) from the index', () => {
    populatedV4();

    const applied: number[] = [];
    const db = openDb(path, { onMigrated: (v) => applied.push(...v) });
    try {
      expect(applied).toEqual([5]);
      expect(contentCount(db)).toBe(50);

      const hits = db
        .prepare(`SELECT id FROM content WHERE body_md_path IN (?, ?) ORDER BY id`)
        .all('gmail/row-3.md', 'gmail/row-41.md') as { id: string }[];
      expect(hits.map((h) => h.id)).toEqual(['gmail:3', 'gmail:41']);

      // The whole point of 005: the hot query must be index seeks, not a scan
      // of a table whose rows each carry an entire message body.
      const plan = (
        db
          .prepare(`EXPLAIN QUERY PLAN SELECT id FROM content WHERE body_md_path IN (?, ?)`)
          .all('gmail/row-3.md', 'gmail/row-41.md') as { detail: string }[]
      )
        .map((r) => r.detail)
        .join(' | ');
      expect(plan).toContain('idx_content_body_md_path');
    } finally {
      db.close();
    }
  });
});

/**
 * 006 drops content_fts and its three triggers: qmd replaced FTS5 as the
 * content search engine, and nothing reads the index any more.
 */
describe('006_drop_content_fts migration', () => {
  let dataDir: string;
  let path: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-006-'));
    path = join(dataDir, 'brief.db');
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  /** content_fts and its triggers exactly as migration 004 left them. */
  const FTS_AS_OF_004 = `
    CREATE VIRTUAL TABLE content_fts USING fts5(
      id UNINDEXED,
      body_md, title, preview,
      content='content', content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2'
    );
    CREATE TRIGGER content_ai AFTER INSERT ON content BEGIN
      INSERT INTO content_fts(rowid, id, body_md, title, preview)
        VALUES (new.rowid, new.id, new.body_md, new.title, new.preview);
    END;
    CREATE TRIGGER content_ad AFTER DELETE ON content BEGIN
      INSERT INTO content_fts(content_fts, rowid, id, body_md, title, preview)
        VALUES('delete', old.rowid, old.id, old.body_md, old.title, old.preview);
    END;
    CREATE TRIGGER content_au AFTER UPDATE ON content BEGIN
      INSERT INTO content_fts(content_fts, rowid, id, body_md, title, preview)
        VALUES('delete', old.rowid, old.id, old.body_md, old.title, old.preview);
      INSERT INTO content_fts(rowid, id, body_md, title, preview)
        VALUES (new.rowid, new.id, new.body_md, new.title, new.preview);
    END;
    INSERT INTO content_fts(content_fts) VALUES('rebuild');
  `;

  /** Build a database that looks exactly like a v5 install with data in it. */
  function populatedV5(): void {
    const db = openDb(path);
    for (let i = 0; i < 50; i += 1) {
      insertContent(db, `gmail:${i}`, `body ${i}`, { title: `subject ${i}` });
    }
    db.exec(FTS_AS_OF_004);
    db.prepare(`DELETE FROM schema_migrations WHERE version = 6`).run();
    // The fixture really is a working v5 index, not just its table name.
    const matched = db.prepare(`SELECT COUNT(*) AS n FROM content_fts WHERE content_fts MATCH 'subject'`).get() as {
      n: number;
    };
    expect(matched.n).toBe(50);
    db.close();
  }

  const ftsTables = (db: Db): string[] => schemaNames(db, 'table').filter((n) => n.startsWith('content_fts'));
  const ftsTriggers = (db: Db): string[] =>
    schemaNames(db, 'trigger').filter((n) => ['content_ai', 'content_ad', 'content_au'].includes(n));

  test('a fresh database has no content_fts, no shadow tables and no sync triggers', () => {
    const db = openDb(path);
    try {
      expect(ftsTables(db)).toEqual([]);
      expect(ftsTriggers(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('upgrades a populated v5 database: reports 006, removes the index, keeps every row', () => {
    populatedV5();

    const applied: number[] = [];
    const db = openDb(path, { onMigrated: (v) => applied.push(...v) });
    try {
      expect(applied).toEqual([6]);
      expect(ftsTables(db)).toEqual([]);
      expect(ftsTriggers(db)).toEqual([]);
      expect(contentCount(db)).toBe(50);
      expect(db.prepare(`SELECT body_md, title FROM content WHERE id = 'gmail:7'`).get()).toEqual({
        body_md: 'body 7',
        title: 'subject 7',
      });
    } finally {
      db.close();
    }
  });

  test('after the upgrade, every write path on content still works', () => {
    // A trigger left behind would fail each of these with
    // "no such table: main.content_fts".
    populatedV5();
    const db = openDb(path);
    try {
      insertContent(db, 'gmail:new', 'a new body');
      db.prepare(`UPDATE content SET body_md = 'edited' WHERE id = 'gmail:3'`).run();
      db.prepare(`DELETE FROM content WHERE id = 'gmail:4'`).run();
      expect(contentCount(db)).toBe(50);
      expect(db.prepare(`SELECT body_md FROM content WHERE id = 'gmail:3'`).get()).toEqual({ body_md: 'edited' });
    } finally {
      db.close();
    }
  });
});

/** 007 adds contacts.doc_path, the column a briefContacts hit joins on. */
describe('007_contacts_doc_path migration', () => {
  let dataDir: string;
  let path: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-007-'));
    path = join(dataDir, 'brief.db');
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('a fresh database has contacts.doc_path and its index', () => {
    const db = openDb(path);
    try {
      const columns = (db.prepare(`PRAGMA table_info('contacts')`).all() as { name: string }[]).map((c) => c.name);
      expect(columns).toContain('doc_path');
      expect(schemaNames(db, 'index')).toContain('idx_contacts_doc_path');
    } finally {
      db.close();
    }
  });

  test('upgrades a populated v6 database: reports 007, keeps every contact, serves IN (…) from the index', () => {
    {
      const db = openDb(path);
      const ts = Date.now();
      for (let i = 0; i < 30; i += 1) {
        db.prepare(
          `INSERT INTO contacts (id, display_name, avatar_uri, metadata_json, created_at, updated_at)
           VALUES (?, ?, NULL, NULL, ?, ?)`,
        ).run(`c${i}`, `Contact ${i}`, ts, ts);
      }
      db.exec(`DROP INDEX idx_contacts_doc_path; ALTER TABLE contacts DROP COLUMN doc_path;`);
      db.prepare(`DELETE FROM schema_migrations WHERE version = 7`).run();
      db.close();
    }

    const applied: number[] = [];
    const db = openDb(path, { onMigrated: (v) => applied.push(...v) });
    try {
      expect(applied).toEqual([7]);
      expect((db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE doc_path IS NULL`).get() as { n: number }).n).toBe(
        30,
      );
      db.prepare(`UPDATE contacts SET doc_path = id || '.md'`).run();
      const plan = (
        db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM contacts WHERE doc_path IN (?, ?)`).all('c3.md', 'c7.md') as {
          detail: string;
        }[]
      )
        .map((r) => r.detail)
        .join(' | ');
      expect(plan).toContain('idx_contacts_doc_path');
    } finally {
      db.close();
    }
  });
});

describe('008_calendar_as_content migration', () => {
  let dataDir: string;
  let path: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-008-'));
    path = join(dataDir, 'brief.db');
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('a fresh database has content.metadata_json and no calendar tables', () => {
    const db = openDb(path);
    try {
      const columns = (db.prepare(`PRAGMA table_info('content')`).all() as { name: string }[]).map((c) => c.name);
      expect(columns).toContain('metadata_json');
      expect(schemaNames(db, 'table')).not.toContain('calendar_events');
      expect(schemaNames(db, 'table')).not.toContain('event_contacts');
    } finally {
      db.close();
    }
  });

  test('upgrades a populated v7 database: reports 008, drops the calendar tables and meeting Briefs, keeps content and other Briefs', () => {
    {
      const db = openDb(path);
      const ts = Date.now();
      insertContent(db, 'gmail:1', 'hello');
      // Put the v7 schema back: no metadata_json, 001's calendar tables.
      db.exec(`
        ALTER TABLE content DROP COLUMN metadata_json;
        CREATE TABLE calendar_events (
          id TEXT PRIMARY KEY,
          source TEXT NOT NULL,
          context TEXT NOT NULL CHECK (context IN ('personal', 'work', 'ambiguous')),
          title TEXT NOT NULL,
          start_ts INTEGER NOT NULL,
          end_ts INTEGER NOT NULL,
          location TEXT,
          body TEXT,
          deep_link_uri TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX idx_calendar_start ON calendar_events(start_ts);
        CREATE TABLE event_contacts (
          event_id TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
          contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
          PRIMARY KEY (event_id, contact_id)
        );
      `);
      db.prepare(
        `INSERT INTO contacts (id, display_name, avatar_uri, metadata_json, created_at, updated_at)
         VALUES ('anna', 'Anna', NULL, NULL, ?, ?)`,
      ).run(ts, ts);
      db.prepare(
        `INSERT INTO calendar_events (id, source, context, title, start_ts, end_ts, created_at, updated_at)
         VALUES ('apple-calendar:e:1', 'apple-calendar', 'ambiguous', 'Sync', ?, ?, ?, ?)`,
      ).run(ts, ts + 1, ts, ts);
      db.prepare(`INSERT INTO event_contacts (event_id, contact_id) VALUES ('apple-calendar:e:1', 'anna')`).run();
      const brief = db.prepare(
        `INSERT INTO briefs (entity_type, entity_id, version, body, citations_json, generated_at, source_input_hash, generator)
         VALUES (?, ?, 1, '', '[]', ?, 'hash', 'template')`,
      );
      brief.run('meeting', 'apple-calendar:e:1', ts);
      brief.run('contact', 'anna', ts);
      const job = db.prepare(
        `INSERT INTO brief_jobs (entity_type, entity_id, status, enqueued_at) VALUES (?, ?, 'pending', ?)`,
      );
      job.run('meeting', 'apple-calendar:e:1', ts);
      job.run('contact', 'anna', ts);
      db.prepare(`DELETE FROM schema_migrations WHERE version = 8`).run();
      db.close();
    }

    const applied: number[] = [];
    const db = openDb(path, { onMigrated: (v) => applied.push(...v) });
    try {
      expect(applied).toEqual([8]);
      expect(schemaNames(db, 'table')).not.toContain('calendar_events');
      expect(schemaNames(db, 'table')).not.toContain('event_contacts');
      expect(schemaNames(db, 'index')).not.toContain('idx_calendar_start');
      expect(contentCount(db)).toBe(1);
      expect(
        (db.prepare(`SELECT metadata_json FROM content WHERE id = 'gmail:1'`).get() as { metadata_json: string | null })
          .metadata_json,
      ).toBeNull();
      expect(db.prepare(`SELECT entity_type FROM briefs ORDER BY entity_type`).all()).toEqual([
        { entity_type: 'contact' },
      ]);
      expect(db.prepare(`SELECT entity_type FROM brief_jobs ORDER BY entity_type`).all()).toEqual([
        { entity_type: 'contact' },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('009_contact_identifiers_in_place migration', () => {
  let dataDir: string;
  let path: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-009-'));
    path = join(dataDir, 'brief.db');
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('a fresh database applies 009 with nothing to convert', () => {
    const applied: number[] = [];
    openDb(path, { onMigrated: (v) => applied.push(...v) }).close();
    expect(applied).toContain(9);
  });

  test('two contacts can hold the same value under one source; one contact cannot hold it twice (D9)', () => {
    const db = openDb(path);
    try {
      const ts = Date.now();
      for (const id of ['sam', 'jo']) {
        db.prepare(`INSERT INTO contacts (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(
          id,
          id,
          ts,
          ts,
        );
      }
      const ident = db.prepare(
        `INSERT INTO contact_identifiers (contact_id, kind, value, source) VALUES (?, 'phone', '+16175550100', 'apple-contacts')`,
      );
      ident.run('sam');
      ident.run('jo');
      expect(() => ident.run('sam')).toThrow(/UNIQUE/);
      expect(
        db
          .prepare(
            `INSERT OR IGNORE INTO contact_identifiers (contact_id, kind, value, source) VALUES ('jo', 'phone', '+16175550100', NULL)`,
          )
          .run().changes,
      ).toBe(1);
      expect(
        db
          .prepare(
            `INSERT OR IGNORE INTO contact_identifiers (contact_id, kind, value, source) VALUES ('jo', 'phone', '+16175550100', NULL)`,
          )
          .run().changes,
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  test('upgrades a populated v8 database: tags old Address Book identifiers, drops raw card ids, clears stray fields, deletes nothing else', () => {
    {
      const db = openDb(path);
      const ts = Date.now();
      const contact = db.prepare(
        `INSERT INTO contacts (id, display_name, avatar_uri, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      contact.run('card', 'Anna Lopez', null, JSON.stringify({ organization: 'Acme' }), ts, ts);
      contact.run('stub', 'Bob', 'file:///stale.png', JSON.stringify({ organization: 'Stale' }), ts, ts);
      const ident = db.prepare(`INSERT INTO contact_identifiers (contact_id, kind, value, source) VALUES (?, ?, ?, ?)`);
      // Put 001's index back, as a v8 database has it.
      db.exec(`DROP INDEX idx_contact_identifiers_unique;
        CREATE UNIQUE INDEX idx_contact_identifiers_unique ON contact_identifiers(kind, value, COALESCE(source, ''));`);
      // v8 Apple Contacts: raw and prefixed card ids, emails and phones with no source.
      ident.run('card', 'source-id', 'CN-1', 'apple-contacts');
      ident.run('card', 'source-id', 'apple-contacts:CN-1', 'apple-contacts');
      ident.run('card', 'email', 'anna@acme.com', null);
      ident.run('card', 'phone', '5085551234', null);
      // iMessage entity resolution already wrote an apple-contacts copy of this value.
      ident.run('card', 'phone', '+15085551234', 'apple-contacts');
      ident.run('card', 'phone', '+15085551234', null);
      ident.run('stub', 'email', 'bob@example.com', 'gmail');
      ident.run('stub', 'source-id', 'gmail:bob@example.com', 'gmail');
      // Bob also has Anna's work email, with no source. Under 001's index the
      // re-tag would collide with Anna's row on another contact and drop it.
      ident.run('stub', 'email', 'shared@acme.com', null);
      ident.run('card', 'email', 'shared@acme.com', 'apple-contacts');
      insertContent(db, 'gmail:1', 'hello');
      db.prepare(`INSERT INTO content_contacts (content_id, contact_id) VALUES ('gmail:1', 'card')`).run();
      db.prepare(
        `INSERT INTO briefs (entity_type, entity_id, version, body, citations_json, generated_at, source_input_hash, generator)
         VALUES ('contact', 'card', 1, '', '[]', ?, 'hash', 'template')`,
      ).run(ts);
      db.prepare(`DELETE FROM schema_migrations WHERE version = 9`).run();
      db.close();
    }

    const applied: number[] = [];
    const db = openDb(path, { onMigrated: (v) => applied.push(...v) });
    try {
      expect(applied).toEqual([9]);
      expect(
        db
          .prepare(`SELECT kind, value, source FROM contact_identifiers WHERE contact_id = 'card' ORDER BY kind, value`)
          .all(),
      ).toEqual([
        { kind: 'email', value: 'anna@acme.com', source: 'apple-contacts' },
        { kind: 'email', value: 'shared@acme.com', source: 'apple-contacts' },
        { kind: 'phone', value: '+15085551234', source: 'apple-contacts' },
        { kind: 'phone', value: '5085551234', source: 'apple-contacts' },
        { kind: 'source-id', value: 'apple-contacts:CN-1', source: 'apple-contacts' },
      ]);
      expect(
        (db.prepare(`SELECT COUNT(*) AS n FROM contact_identifiers WHERE source IS NULL`).get() as { n: number }).n,
      ).toBe(0);
      expect(
        db
          .prepare(`SELECT kind, value, source FROM contact_identifiers WHERE contact_id = 'stub' ORDER BY kind, value`)
          .all(),
      ).toEqual([
        { kind: 'email', value: 'bob@example.com', source: 'gmail' },
        { kind: 'email', value: 'shared@acme.com', source: 'apple-contacts' },
        { kind: 'source-id', value: 'gmail:bob@example.com', source: 'gmail' },
      ]);
      expect(db.prepare(`SELECT id, avatar_uri, metadata_json FROM contacts ORDER BY id`).all()).toEqual([
        { id: 'card', avatar_uri: null, metadata_json: JSON.stringify({ organization: 'Acme' }) },
        { id: 'stub', avatar_uri: null, metadata_json: null },
      ]);
      expect(db.prepare(`SELECT content_id, contact_id FROM content_contacts`).all()).toEqual([
        { content_id: 'gmail:1', contact_id: 'card' },
      ]);
      expect((db.prepare(`SELECT COUNT(*) AS n FROM briefs`).get() as { n: number }).n).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe('010_card_keys_unique migration', () => {
  let dataDir: string;
  let path: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-010-'));
    path = join(dataDir, 'brief.db');
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('a card key belongs to one contact; a shared phone, and a marker next to its live key, stay allowed', () => {
    const db = openDb(path);
    try {
      const ts = Date.now();
      for (const id of ['x', 'y']) {
        db.prepare(`INSERT INTO contacts (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(
          id,
          id,
          ts,
          ts,
        );
      }
      const key = db.prepare(
        `INSERT OR IGNORE INTO contact_identifiers (contact_id, kind, value, source) VALUES (?, 'source-id', 'apple-contacts:CN-2', ?)`,
      );
      expect(key.run('x', 'apple-contacts').changes).toBe(1);
      // A build from before 009 creates a second contact for the card and inserts its key again.
      expect(key.run('y', 'apple-contacts').changes).toBe(0);
      expect(key.run('x', 'apple-contacts-former').changes).toBe(1);
      const phone = db.prepare(
        `INSERT INTO contact_identifiers (contact_id, kind, value, source) VALUES (?, 'phone', '+16175550100', 'apple-contacts')`,
      );
      phone.run('x');
      expect(() => phone.run('y')).not.toThrow();
      expect(
        db
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_contact_identifiers_contact'`)
          .all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
  });

  test('upgrading keeps the earliest copy of a source-id two contacts hold', () => {
    {
      const db = openDb(path);
      const ts = Date.now();
      for (const id of ['first', 'second']) {
        db.prepare(`INSERT INTO contacts (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)`).run(
          id,
          id,
          ts,
          ts,
        );
      }
      db.exec(`DROP INDEX idx_contact_identifiers_source_id`);
      const ident = db.prepare(
        `INSERT INTO contact_identifiers (contact_id, kind, value, source) VALUES (?, 'source-id', 'apple-contacts:CN-2', 'apple-contacts')`,
      );
      ident.run('first');
      ident.run('second');
      db.prepare(`DELETE FROM schema_migrations WHERE version = 10`).run();
      db.close();
    }

    const applied: number[] = [];
    const db = openDb(path, { onMigrated: (v) => applied.push(...v) });
    try {
      expect(applied).toEqual([10]);
      expect(db.prepare(`SELECT contact_id FROM contact_identifiers WHERE kind = 'source-id'`).all()).toEqual([
        { contact_id: 'first' },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('011_chats migration', () => {
  let dataDir: string;
  let path: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-011-'));
    path = join(dataDir, 'brief.db');
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('a fresh database has the three chat tables, their indexes, and no FK from an item to content', () => {
    const db = openDb(path);
    try {
      expect(schemaNames(db, 'table')).toEqual(
        expect.arrayContaining(['chats', 'chat_messages', 'chat_context_items']),
      );
      expect(schemaNames(db, 'index')).toEqual(
        expect.arrayContaining([
          'idx_chats_last_active',
          'idx_chat_messages_chat',
          'idx_chat_messages_parent',
          'idx_chat_messages_status',
          'idx_chat_context_message',
          'idx_chat_context_chat_content',
        ]),
      );
      // D50: content_id is deliberately NOT a foreign key, so a chat keeps its
      // copy of a source after Disconnect or Clear index deletes the row.
      const fks = (db.prepare(`PRAGMA foreign_key_list('chat_context_items')`).all() as { table: string }[]).map(
        (f) => f.table,
      );
      expect(fks.sort()).toEqual(['chat_messages', 'chats']);
    } finally {
      db.close();
    }
  });

  test('upgrades a populated v10 database: reports 011, adds the tables, keeps every row', () => {
    {
      const db = openDb(path);
      const ts = Date.now();
      insertContent(db, 'gmail:1', 'hello');
      db.prepare(
        `INSERT INTO contacts (id, display_name, avatar_uri, metadata_json, created_at, updated_at)
         VALUES ('anna', 'Anna', NULL, NULL, ?, ?)`,
      ).run(ts, ts);
      // Put the database back to v10: the tables 011 adds, and its version row.
      // chat_tool_calls (031) references chat_messages, so it goes first.
      db.exec(`DROP TABLE chat_tool_calls;
        DROP TABLE chat_context_items;
        DROP TABLE chat_messages;
        DROP TABLE chats;`);
      db.prepare(`DELETE FROM schema_migrations WHERE version = 11`).run();
      db.close();
    }

    const applied: number[] = [];
    const db = openDb(path, { onMigrated: (v) => applied.push(...v) });
    try {
      expect(applied).toEqual([11]);
      expect(schemaNames(db, 'table')).toEqual(
        expect.arrayContaining(['chats', 'chat_messages', 'chat_context_items']),
      );
      expect(contentCount(db)).toBe(1);
      expect(db.prepare(`SELECT id FROM contacts`).all()).toEqual([{ id: 'anna' }]);
      expect((db.prepare(`SELECT COUNT(*) AS n FROM chats`).get() as { n: number }).n).toBe(0);
    } finally {
      db.close();
    }
  });

  test('the CHECK constraints reject a bad status, role, tier, downgrade reason, context and origin', () => {
    const db = openDb(path);
    try {
      const ts = Date.now();
      db.prepare(
        `INSERT INTO chats (id, title, title_is_custom, created_at, last_active_at, draft)
         VALUES ('c1', 'q', 0, ?, ?, '')`,
      ).run(ts, ts);

      // `core` is role, content and status; `cols`/`extra` add one more column
      // at the END of both lists, so the two stay aligned.
      const message = (cols: string, core: string, extra = ''): void => {
        db.exec(
          `INSERT INTO chat_messages (id, chat_id, parent_id, depth, role, content, status,
             citations_removed, created_at, updated_at${cols})
           VALUES ('m-${Math.random()}', 'c1', NULL, 0, ${core}, 0, ${ts}, ${ts}${extra})`,
        );
      };
      const assistant = `'assistant', 'a', 'complete'`;

      // The valid row first, so the test is about the CHECKs and not the shape.
      expect(() => message('', `'user', 'q', 'complete'`)).not.toThrow();
      expect(() => message('', `'user', 'q', 'done'`)).toThrow(/CHECK/);
      expect(() => message('', `'system', 'q', 'complete'`)).toThrow(/CHECK/);
      expect(() => message(', tier', assistant, ', 3')).toThrow(/CHECK/);
      expect(() => message(', tier', assistant, ', 2')).not.toThrow();
      expect(() => message(', downgrade_reason', assistant, `, 'vibes'`)).toThrow(/CHECK/);
      expect(() => message(', downgrade_reason', assistant, `, 'no-key'`)).not.toThrow();
      expect(() => message(', finish', assistant, `, 'truncated'`)).toThrow(/CHECK/);
      expect(() => message(', finish', assistant, `, 'length'`)).not.toThrow();

      const userMessage = db
        .prepare<[], { id: string }>(`SELECT id FROM chat_messages WHERE role = 'user' LIMIT 1`)
        .get();
      const item = (context: string, origin: string): void => {
        db.exec(
          `INSERT INTO chat_context_items (id, chat_id, message_id, content_id, source, context,
             title, content_timestamp, entry_json, body_snapshot, origin, attached_at)
           VALUES ('i-${Math.random()}', 'c1', '${userMessage?.id ?? ''}', 'gmail:1', 'gmail',
             '${context}', NULL, ${ts}, '{}', 'body', '${origin}', ${ts})`,
        );
      };
      expect(() => item('work', 'retrieval')).not.toThrow();
      expect(() => item('secret', 'retrieval')).toThrow(/CHECK/);
      expect(() => item('work', 'guessed')).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});

/**
 * Regression from the pre-landing review (2026-09-12).
 *
 * Migration 004 repoints FTS onto `body_md`, which is NULL on every
 * pre-existing row. Its comment claimed "the next backfill rewrites them",
 * but Gmail resumes from a cursor marked complete and iMessage from per-chat
 * tips, so neither re-emits a row it has already indexed — those rows would
 * have stayed bodyless and unsearchable forever. `open()` reports what it
 * applied so main can clear the cursors, which a .sql file cannot reach.
 */
describe('open() migration reporting', () => {
  test('reports the versions it applied, and only on the run that applies them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-migrated-'));
    const path = join(dir, 'brief.db');

    const first: number[] = [];
    open(path, { onMigrated: (v) => first.push(...v) }).close();
    expect(first).toContain(4);

    // Second open has nothing to apply, so the hook must not fire at all —
    // otherwise every launch would clear the connector cursors and
    // re-backfill the whole account.
    let fired = false;
    open(path, {
      onMigrated: () => {
        fired = true;
      },
    }).close();
    expect(fired).toBe(false);

    rmSync(dir, { recursive: true, force: true });
  });
});

// Value: protects=a profile at 108 gains the set-aside table and the 2 status columns, and an older build refuses it;
// fails_when=109 is not registered, a column is missing, or the stamp is missing; why_new=make-source-imports-resilient
// 1.4 (D5); seam=none
describe('109_source_set_aside migration', () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-migration-109-'));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  const columns = (db: Db, table: string): string[] =>
    (db.prepare(`PRAGMA table_info('${table}')`).all() as { name: string }[]).map((c) => c.name);

  test('moves a profile at 108 to 109 with the table and the 2 columns', () => {
    const path = join(dataDir, 'brief.db');
    openAt(path, 108).close();
    const applied: number[] = [];
    const db = open(path, { onMigrated: (versions) => applied.push(...versions) });
    try {
      expect(applied).toEqual([109]);
      expect(columns(db, 'source_set_aside_items')).toEqual([
        'account_id',
        'kind',
        'item_key',
        'container_key',
        'reason_code',
        'first_failed_at',
        'last_tried_at',
        'tries',
        'next_try_at',
      ]);
      expect(columns(db, 'source_sync_schedule')).toContain('failed_at');
      expect(columns(db, 'source_connections')).toContain('last_committed_at');
      const indexes = (db.prepare(`PRAGMA index_list('source_set_aside_items')`).all() as { name: string }[]).map(
        (r) => r.name,
      );
      expect(indexes).toContain('source_set_aside_due');
    } finally {
      db.close();
    }
  });

  test('stamps 109, so a build that knows only 108 sees a newer profile and refuses it', () => {
    const path = join(dataDir, 'brief.db');
    open(path).close();
    // open() refuses every profile whose version is above the build's latest (migrationGuards.test.ts).
    expect(readProfileVersion(path)).toBe(109);
    expect(readProfileVersion(path)).toBeGreaterThan(108);
  });
});

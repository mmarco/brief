/**
 * Migration 059 (add-ask-attention-filters) on owned temporary profiles: the
 * Slack mentions index and `rag_documents.reply_thread_key` are added, and
 * Slack's search documents replay once, Slack accounts only, so existing
 * documents gain their reply chain without being re-chunked or re-embedded;
 * every other source's rag state stays as it was.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { indexAll, seedRecord } from './rag/testing';
import { ragIndexing } from './rag/indexer';
import { catalogEntry, party, slackHarness, slackMessage, slackTs } from './testing/slack';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-059-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const chunks = (db: Db, recordId: string) =>
  db.prepare('SELECT id,seq,text,embedded FROM rag_chunks WHERE record_id=? ORDER BY seq').all(recordId);
const enumerated = (db: Db) =>
  Object.fromEntries(
    (
      db
        .prepare('SELECT a.source,s.enumerated FROM rag_account_state s JOIN source_accounts a ON a.id=s.account_id')
        .all() as Array<{ source: string; enumerated: number }>
    ).map((r) => [r.source, r.enumerated]),
  );
const indexNames = (db: Db) =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('slack_messages_mentions','rag_documents_reply_thread','gmail_messages_unread','apple_mail_messages_unread','gmail_message_labels_unread') ORDER BY name",
    )
    .pluck()
    .all();
const AFTER = [
  'apple_mail_messages_unread',
  'gmail_messages_unread',
  'rag_documents_reply_thread',
  'slack_messages_mentions',
];
const unreadCopy = (db: Db) =>
  db.prepare('SELECT record_id,provider_unread,provider_inbox FROM gmail_messages ORDER BY record_id').all();

/**
 * A 058 profile with indexed documents: a Slack thread (parent and reply), a
 * top-level Slack message and a Gmail message, every chunk embedded. Today's
 * projector writes `reply_thread_key`, which a 058 build never had, so the
 * column exists only while this code indexes and is dropped before the close.
 */
async function oldProfile(
  withSlack: boolean,
): Promise<{ parent: string | null; reply: string | null; top: string | null; gmail: string }> {
  const old = openAt(path, 58);
  try {
    old.exec('ALTER TABLE rag_documents ADD COLUMN reply_thread_key TEXT');
    // So are 079's version_id and lifecycle_epoch (retain-deleted-source-records).
    old.exec('ALTER TABLE rag_documents ADD COLUMN version_id TEXT');
    old.exec('ALTER TABLE rag_documents ADD COLUMN lifecycle_epoch INTEGER NOT NULL DEFAULT 0');
    let parent: string | null = null,
      reply: string | null = null,
      top: string | null = null;
    if (withSlack) {
      const t = slackHarness([catalogEntry('C1', 'channel')], old);
      const anna = party('U1ANA', 'Anna');
      const p = slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_000),
        threadTs: slackTs(1_790_000_000),
        replyCount: 1,
        from: anna,
        body: 'launch plan',
      });
      const r = slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_060),
        threadTs: slackTs(1_790_000_000),
        from: anna,
        body: 'looks good',
      });
      const s = slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_120), from: anna, body: 'lunch?' });
      t.send([p, r, s]);
      [parent, reply, top] = [p, r, s].map((m) => t.record(m.nativeKey).id) as [string, string, string];
    }
    const gmail = seedRecord(old, 'gmail', 'g1', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX'];
      },
    }).id;
    seedRecord(old, 'gmail', 'g2', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX', 'UNREAD'];
      },
    });
    seedRecord(old, 'gmail', 'g3', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX', 'DRAFT', 'UNREAD'];
      },
    });
    await indexAll(old);
    expect(ragIndexing(old)).toBe(false);
    old.prepare('UPDATE rag_chunks SET embedded=1').run();
    old.exec('ALTER TABLE rag_documents DROP COLUMN reply_thread_key');
    old.exec('ALTER TABLE rag_documents DROP COLUMN version_id');
    old.exec('ALTER TABLE rag_documents DROP COLUMN lifecycle_epoch');
    return { parent, reply, top, gmail };
  } finally {
    old.close();
  }
}

describe('migration 059: Ask attention filters', () => {
  // Value: protects=CLAUDE.md migration rules (derived only, foreign keys on, no precheck, its own stamp); fails_when=059 rebuilds a table or rewrites source rows; why_new=new migration; seam=MIGRATIONS
  it('is derived only: no precheck and foreign keys on, and deletes or rebuilds nothing', () => {
    const migration = MIGRATIONS.find((m) => m.version === 59);
    expect(migration).toMatchObject({ version: 59, name: '059_ask_attention_filters' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    const sql = migration!.sql.replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\bDELETE\s+FROM\b|\bDROP\s+(TABLE|COLUMN)\b|\bCREATE\s+TABLE\b/i);
    // It drops only 056's two unread indexes, which it replaces; the only source rows it writes are Gmail's unread copy.
    expect(sql.match(/\bDROP\s+\w+\s+\w+/gi)).toEqual([
      'DROP INDEX gmail_message_labels_unread',
      'DROP INDEX apple_mail_messages_unread',
    ]);
    expect(sql.match(/^UPDATE \w+/gim)).toEqual([
      'UPDATE gmail_messages',
      'UPDATE rag_account_state',
      'UPDATE source_projection_targets',
    ]);
    // Its other writes are the triggers that keep Gmail's copies, and they write only those two columns.
    expect([...sql.matchAll(/UPDATE gmail_messages SET\s+provider_unread=[^;]*?provider_inbox=/g)]).toHaveLength(4);
  });

  // Value: protects=an upgraded 058 profile gains the indexes and its Slack reply chains through a Slack-only replay without re-embedding; fails_when=other sources re-enumerate, chunks are rewritten, or the key is not filled; why_new=new migration; seam=open() on a 058 file -> indexAll
  it('applies on a 058 profile, replays Slack only and fills reply chains without re-chunking', async () => {
    const { parent, reply, top, gmail } = await oldProfile(true);
    const before = openAt(path, 58);
    const kept = Object.fromEntries([parent!, reply!, top!, gmail].map((id) => [id, chunks(before, id)]));
    before.close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=59').pluck().get()).toBe(1);
      expect(indexNames(db)).toEqual(AFTER);
      // Gmail's unread and Inbox copies are filled from the stored labels (a draft is no Inbox item), and kept by triggers from then on.
      expect(unreadCopy(db)).toEqual([
        { record_id: 'gmail:g1', provider_unread: 0, provider_inbox: 1 },
        { record_id: 'gmail:g2', provider_unread: 1, provider_inbox: 1 },
        { record_id: 'gmail:g3', provider_unread: 1, provider_inbox: 0 },
      ]);
      db.prepare("INSERT INTO gmail_message_labels(record_id,label) VALUES('gmail:g1','UNREAD')").run();
      db.prepare("DELETE FROM gmail_message_labels WHERE record_id='gmail:g2' AND label IN ('UNREAD','INBOX')").run();
      db.prepare(
        "UPDATE gmail_message_labels SET label='Drafts-old' WHERE record_id='gmail:g3' AND label='DRAFT'",
      ).run();
      expect(unreadCopy(db)).toEqual([
        { record_id: 'gmail:g1', provider_unread: 1, provider_inbox: 1 },
        { record_id: 'gmail:g2', provider_unread: 0, provider_inbox: 0 },
        { record_id: 'gmail:g3', provider_unread: 1, provider_inbox: 1 },
      ]);
      expect(db.prepare('SELECT count(*) FROM rag_documents WHERE reply_thread_key IS NOT NULL').pluck().get()).toBe(0);
      expect(enumerated(db)).toEqual({ slack: 0, gmail: 1 });
      expect(db.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").pluck().get()).toBe(
        'enumerating',
      );
      expect(ragIndexing(db)).toBe(true);
      await indexAll(db);
      expect(ragIndexing(db)).toBe(false);
      const key = (id: string) =>
        db.prepare('SELECT reply_thread_key FROM rag_documents WHERE record_id=?').pluck().get(id);
      expect(key(parent!)).toMatch(/^rt:[0-9a-f]{16}$/);
      expect(key(reply!)).toBe(key(parent!));
      expect(key(top!)).toBeNull();
      expect(key(gmail)).toBeNull();
      // Unchanged text: the same chunk ids and text, still embedded, for every source.
      for (const [id, rows] of Object.entries(kept)) expect(chunks(db, id)).toEqual(rows);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  // Value: protects=a profile without Slack is not sent back to indexing by 059; fails_when=the target is reset unconditionally; why_new=new migration; seam=open() on a 058 file
  it('leaves a profile without Slack idle: nothing enumerated, the target untouched', async () => {
    await oldProfile(false);
    const before = openAt(path, 58);
    const phase = before.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").pluck().get();
    before.close();
    const db = open(path);
    try {
      expect(indexNames(db)).toEqual(AFTER);
      expect(enumerated(db)).toEqual({ gmail: 1 });
      expect(db.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").pluck().get()).toBe(phase);
      expect(ragIndexing(db)).toBe(false);
    } finally {
      db.close();
    }
  });
});

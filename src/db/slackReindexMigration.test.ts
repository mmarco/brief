/**
 * Migration 058 (add-slack-source) on owned temporary profiles: Slack's
 * search documents indexed with the older text (a raw `slack:<team>:<user>`
 * handle) are re-read once, Slack accounts only, so the projector rewrites
 * them; every other source's documents, chunks and vectors stay as they were.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { indexAll, seedRecord } from './rag/testing';
import { ragIndexing } from './rag/indexer';
import { catalogEntry, party, slackHarness, slackMessage, slackTs, TEAM } from './testing/slack';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-058-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const HANDLE = `slack:${TEAM}:U1ANA`;
const chunks = (db: Db, recordId: string) =>
  db.prepare('SELECT id,seq,text,embedded FROM rag_chunks WHERE record_id=? ORDER BY seq').all(recordId) as Array<{
    id: number;
    seq: number;
    text: string;
    embedded: number;
  }>;
const hash = (db: Db, recordId: string) =>
  db.prepare('SELECT text_hash FROM rag_documents WHERE record_id=?').pluck().get(recordId);
const enumerated = (db: Db) =>
  Object.fromEntries(
    (
      db
        .prepare('SELECT a.source,s.enumerated FROM rag_account_state s JOIN source_accounts a ON a.id=s.account_id')
        .all() as Array<{ source: string; enumerated: number }>
    ).map((r) => [r.source, r.enumerated]),
  );

/** A 057 profile whose Slack document carries the older text with a handle, and a Gmail document; every chunk embedded. */
async function oldProfile(withSlack: boolean): Promise<{ slack: string | null; gmail: string }> {
  const old = openAt(path, 57);
  try {
    // Today's projector writes reply_thread_key (059), which a 057 build never had: the column exists only while this code indexes.
    old.exec('ALTER TABLE rag_documents ADD COLUMN reply_thread_key TEXT');
    // So are 079's version_id and lifecycle_epoch (retain-deleted-source-records).
    old.exec('ALTER TABLE rag_documents ADD COLUMN version_id TEXT');
    old.exec('ALTER TABLE rag_documents ADD COLUMN lifecycle_epoch INTEGER NOT NULL DEFAULT 0');
    let slack: string | null = null;
    if (withSlack) {
      const t = slackHarness([catalogEntry('D1', 'im')], old);
      const message = slackMessage({
        conversation: 'D1',
        kind: 'im',
        ts: slackTs(1_790_000_000),
        from: party('U1ANA', 'Anna'),
        to: [party('U1ANA', 'Anna')],
        body: 'quarterly plan',
      });
      t.send([message]);
      slack = t.record(message.nativeKey).id;
    }
    const gmail = seedRecord(old, 'gmail', 'g1').id;
    await indexAll(old);
    expect(ragIndexing(old)).toBe(false);
    old.prepare('UPDATE rag_chunks SET embedded=1').run();
    if (slack) {
      // What an earlier build stored: the handle in the text, and that text's hash.
      old.prepare('UPDATE rag_chunks SET text=text||? WHERE record_id=?').run(`\n${HANDLE}`, slack);
      old.prepare("UPDATE rag_documents SET text_hash='before-058' WHERE record_id=?").run(slack);
    }
    old.exec('ALTER TABLE rag_documents DROP COLUMN reply_thread_key');
    old.exec('ALTER TABLE rag_documents DROP COLUMN version_id');
    old.exec('ALTER TABLE rag_documents DROP COLUMN lifecycle_epoch');
    return { slack, gmail };
  } finally {
    old.close();
  }
}

describe('migration 058: Slack search documents re-read', () => {
  it('is derived only: no precheck and foreign keys on', () => {
    const migration = MIGRATIONS.find((m) => m.version === 58);
    expect(migration).toMatchObject({ version: 58, name: '058_slack_reindex' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(migration!.sql.replace(/--.*$/gm, '')).not.toMatch(/\b(DROP|DELETE|ALTER|CREATE)\b/i);
  });

  it('replays Slack only: its document loses the handle, Gmail keeps its chunks and vectors', async () => {
    const { slack, gmail } = await oldProfile(true);
    const before = openAt(path, 57);
    const gmailChunks = chunks(before, gmail),
      gmailHash = hash(before, gmail);
    expect(chunks(before, slack!).some((c) => c.text.includes(HANDLE))).toBe(true);
    before.close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=58').pluck().get()).toBe(1);
      // Only the Slack account is enumerated again: Brief reports indexing until it ends.
      expect(enumerated(db)).toEqual({ slack: 0, gmail: 1 });
      expect(db.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").pluck().get()).toBe(
        'enumerating',
      );
      expect(ragIndexing(db)).toBe(true);
      await indexAll(db);
      expect(ragIndexing(db)).toBe(false);
      const replayed = chunks(db, slack!);
      expect(replayed.length).toBeGreaterThan(0);
      expect(replayed.some((c) => c.text.includes(HANDLE))).toBe(false);
      expect(replayed.some((c) => c.text.includes('quarterly plan'))).toBe(true);
      expect(hash(db, slack!)).not.toBe('before-058');
      // Changed text is re-chunked, so it waits for a new embedding.
      expect(replayed.every((c) => c.embedded === 0)).toBe(true);
      // Gmail: same chunk ids and text, still embedded, same hash.
      expect(chunks(db, gmail)).toEqual(gmailChunks);
      expect(hash(db, gmail)).toBe(gmailHash);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('leaves a profile without Slack idle: nothing enumerated, the target untouched', async () => {
    await oldProfile(false);
    const before = openAt(path, 57);
    const phase = before.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").pluck().get();
    before.close();
    const db = open(path);
    try {
      expect(enumerated(db)).toEqual({ gmail: 1 });
      expect(db.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").pluck().get()).toBe(phase);
      expect(ragIndexing(db)).toBe(false);
    } finally {
      db.close();
    }
  });
});

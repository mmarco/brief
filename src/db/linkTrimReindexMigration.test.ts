/**
 * Migration 034 (retrieval-link-trimming): the derived index is cleared so every
 * record re-derives from trimmed text. Nothing else in the profile moves.
 */
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS, open } from './index';
import { RAG_RECIPE, ragProjector, ragIndexing } from './rag/indexer';
import { seedRecord, indexAll } from './rag/testing';
import type { Db } from './index';
import { migrationsUpTo as upto } from './testing/openAt';

/**
 * The derived index 034 clears, written directly at schema 32: today's
 * indexing code needs migration 036's projection cursor, so it cannot run on
 * a profile this old.
 */
function seedIndex(db: Db): void {
  db.prepare("INSERT OR IGNORE INTO source_projection_targets(id,recipe,phase) VALUES('rag','rag-v1','ready')").run();
  for (const r of db.prepare('SELECT id,account_id,kind,revision FROM source_records').all() as Array<{
    id: string;
    account_id: string;
    kind: string;
    revision: number;
  }>) {
    db.prepare(
      "INSERT INTO rag_documents(record_id,account_id,kind,revision,title,text_hash,timestamp,context,body_status,indexed_at) VALUES(?,?,?,?,'title','hash',0,'work','ok',0)",
    ).run(r.id, r.account_id, r.kind, r.revision);
    db.prepare('INSERT INTO rag_chunks(record_id,seq,text) VALUES(?,0,?)').run(r.id, 'indexed text');
  }
  db.prepare("UPDATE rag_account_state SET enumerated=1,after_id='x'").run();
}

describe('migration 034: link-trimming reindex', () => {
  it('runs once and stays applied, so a launch never wipes the index twice', async () => {
    const db = open(':memory:');
    try {
      seedRecord(db, 'gmail', 'once');
      await indexAll(db);
      const chunks = db.prepare('SELECT count(*) n FROM rag_chunks').get() as { n: number };
      expect(chunks.n).toBeGreaterThan(0);
      // The migration is recorded, so re-running the list is a no-op and the
      // freshly built index survives.
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('SELECT count(*) n FROM rag_chunks').get()).toEqual(chunks);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=34').get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it('is the next version a profile at 33 receives', () => {
    // 033 was the parallel contact-consolidation worktree, now merged, so a
    // profile takes 033 then 034 in that order, and nothing sits between them.
    const versions = MIGRATIONS.map((m) => m.version);
    expect(versions).toContain(34);
    expect(versions.indexOf(34)).toBe(versions.indexOf(33) + 1);
    expect(Math.min(...versions.filter((v) => v > 33))).toBe(34);
  });

  it('clears the derived index and enumeration while leaving everything else alone', async () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys=ON');
      applyMigrations(db, upto(32));
      const typed = db as unknown as Parameters<typeof seedRecord>[0];
      seedRecord(typed, 'gmail', 'keep-1');
      seedRecord(typed, 'imessage', 'keep-2');
      seedIndex(typed);

      db.prepare(
        "INSERT INTO source_checkpoints(account_id,stream_id,checkpoint_json) SELECT id,'mail','{}' FROM source_accounts LIMIT 1",
      ).run();
      db.prepare(
        "UPDATE rag_model_state SET active_model='nomic-embed-text-v1.5',artifact_digest='digest',enabled=1 WHERE singleton=1",
      ).run();
      const before = {
        records: db.prepare('SELECT count(*) n FROM source_records').get(),
        accounts: db.prepare('SELECT count(*) n FROM source_accounts').get(),
        checkpoints: db.prepare('SELECT checkpoint_json FROM source_checkpoints').all(),
        model: db.prepare('SELECT active_model,artifact_digest,enabled FROM rag_model_state').get(),
        chats: db.prepare('SELECT count(*) n FROM chats').get(),
      };
      expect((db.prepare('SELECT count(*) n FROM rag_documents').get() as { n: number }).n).toBeGreaterThan(0);
      expect((db.prepare('SELECT count(*) n FROM rag_chunks').get() as { n: number }).n).toBeGreaterThan(0);

      // 033 (contact consolidation) rides along from 32; 034 is what clears
      // the derived index below.
      expect(applyMigrations(db, upto(34))).toEqual([33, 34]);

      expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT count(*) n FROM rag_chunks').get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT count(*) n FROM rag_account_state WHERE enumerated=1 OR after_id<>''").get()).toEqual({
        n: 0,
      });
      expect(db.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").get()).toEqual({
        phase: 'enumerating',
      });

      expect(db.prepare('SELECT count(*) n FROM source_records').get()).toEqual(before.records);
      expect(db.prepare('SELECT count(*) n FROM source_accounts').get()).toEqual(before.accounts);
      expect(db.prepare('SELECT checkpoint_json FROM source_checkpoints').all()).toEqual(before.checkpoints);
      expect(db.prepare('SELECT active_model,artifact_digest,enabled FROM rag_model_state').get()).toEqual(
        before.model,
      );
      expect(db.prepare('SELECT count(*) n FROM chats').get()).toEqual(before.chats);
    } finally {
      db.close();
    }
  });

  it('re-derives every record with trimmed text after the migration', async () => {
    const db = open(':memory:');
    try {
      const tracking = `https://e.e.mail.realtor.com/c2/${'t'.repeat(600)}`;
      seedRecord(db, 'gmail', 'trim-me', {
        edit: (payload) => {
          if (payload.source !== 'gmail') throw new Error('fixture');
          payload.body = `<p><a href="${tracking}">4-7 Sherborn Ct</a></p>`;
          payload.bodyFormat = 'html';
        },
      });
      await indexAll(db);
      const text = db.prepare('SELECT group_concat(text) t FROM rag_chunks').get() as { t: string };
      expect(text.t).toContain('4-7 Sherborn Ct (e.e.mail.realtor.com)');
      expect(text.t).not.toContain('realtor.com/c2');
      expect(ragIndexing(db)).toBe(false);
    } finally {
      db.close();
    }
  });

  it('leaves RAG_RECIPE unversioned, so rebuild behaves exactly as before', () => {
    expect(RAG_RECIPE).toBe('rag-v1');
    const db = open(':memory:');
    try {
      expect(ragProjector().recipe).toBe(RAG_RECIPE);
    } finally {
      db.close();
    }
  });
});

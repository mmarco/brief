/**
 * Migration 054 (broaden-ask-tools): rag documents gain their thread, and the
 * rag target re-enumerates so existing documents are filled without being
 * re-chunked or re-embedded.
 */
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { indexAll, seedRecord } from './rag/testing';
import { ragIndexing } from './rag/indexer';
import { migrationsUpTo as upto } from './testing/openAt';
import migration054 from './migrations/054_rag_thread_key.sql?raw';

const threaded = (db: Db) => {
  seedRecord(db, 'gmail', 'm1', {
    edit: (p) => {
      if (p.source === 'gmail') p.threadId = 'thread-1';
    },
  });
  seedRecord(db, 'gmail', 'm2', {
    edit: (p) => {
      if (p.source === 'gmail') p.threadId = 'thread-1';
    },
  });
  seedRecord(db, 'gmail', 'loose');
  seedRecord(db, 'whatsapp', 'w1');
  seedRecord(db, 'apple-notes', 'n1');
};

describe('migration 054: thread key on rag documents', () => {
  it('is derived columns only, with foreign keys on and no precheck', () => {
    const m054 = MIGRATIONS.find((m) => m.version === 54);
    expect(m054).toMatchObject({ version: 54, name: '054_rag_thread_key' });
    expect(m054).not.toHaveProperty('foreignKeysOff');
    expect(m054).not.toHaveProperty('precheck');
  });

  it('adds the columns and index, keeps every document and chunk, and re-enumerates the rag target', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys=ON');
      applyMigrations(db, upto(53));
      const typed = db as unknown as Db;
      seedRecord(typed, 'gmail', 'keep');
      db.prepare(
        "INSERT OR IGNORE INTO source_projection_targets(id,recipe,phase) VALUES('rag','rag-v1','ready')",
      ).run();
      db.prepare("UPDATE source_projection_targets SET phase='ready' WHERE id='rag'").run();
      const r = db.prepare('SELECT id,account_id,kind,revision FROM source_records').get() as {
        id: string;
        account_id: string;
        kind: string;
        revision: number;
      };
      db.prepare(
        "INSERT INTO rag_documents(record_id,account_id,kind,revision,title,text_hash,timestamp,context,body_status,indexed_at) VALUES(?,?,?,?,'t','h',0,'work','ok',0)",
      ).run(r.id, r.account_id, r.kind, r.revision);
      db.prepare("INSERT INTO rag_chunks(record_id,seq,text) VALUES(?,0,'indexed text')").run(r.id);
      db.prepare("UPDATE rag_account_state SET enumerated=1,after_id='x'").run();
      const chunks = db.prepare('SELECT id,record_id,text FROM rag_chunks').all();

      expect(applyMigrations(db, upto(54))).toEqual([54]);
      expect(db.prepare('SELECT thread_key,thread_name FROM rag_documents').all()).toEqual([
        { thread_key: null, thread_name: null },
      ]);
      expect(db.prepare('SELECT id,record_id,text FROM rag_chunks').all()).toEqual(chunks);
      expect(db.prepare('SELECT after_id,enumerated FROM rag_account_state').all()).toEqual([
        { after_id: '', enumerated: 0 },
      ]);
      expect(db.prepare("SELECT phase FROM source_projection_targets WHERE id='rag'").get()).toEqual({
        phase: 'enumerating',
      });
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='rag_documents_thread'").get(),
      ).toBeTruthy();
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=54').get()).toEqual({ n: 1 });
      expect(ragIndexing(typed)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('fills threads on the replay without re-chunking or queueing vector work', async () => {
    const db = open(':memory:');
    try {
      threaded(db);
      await indexAll(db);
      // A profile indexed before 054: no thread on any document.
      db.exec('UPDATE rag_documents SET thread_key=NULL,thread_name=NULL');
      const chunks = db.prepare('SELECT id,record_id,seq FROM rag_chunks ORDER BY id').all();
      const journal = db.prepare('SELECT count(*) n FROM rag_vec_cleanup').get();
      // The migration's own re-enumeration statements.
      db.exec(
        migration054
          .split('\n')
          .filter((l) => /^UPDATE /.test(l))
          .join('\n'),
      );
      await indexAll(db);
      expect(ragIndexing(db)).toBe(false);
      expect(db.prepare('SELECT id,record_id,seq FROM rag_chunks ORDER BY id').all()).toEqual(chunks);
      expect(db.prepare('SELECT count(*) n FROM rag_vec_cleanup').get()).toEqual(journal);
      const rows = new Map(
        (
          db.prepare('SELECT record_id,thread_key,thread_name FROM rag_documents').all() as {
            record_id: string;
            thread_key: string | null;
            thread_name: string | null;
          }[]
        ).map((r) => [r.record_id, r]),
      );
      expect(rows.get('gmail:m1')!.thread_key).toMatch(/^t:[0-9a-f]{16}$/);
      expect(rows.get('gmail:m2')!.thread_key).toBe(rows.get('gmail:m1')!.thread_key);
      expect(rows.get('gmail:loose')!.thread_key).toBeNull();
      expect(rows.get('whatsapp:w1')).toMatchObject({ thread_key: expect.stringMatching(/^t:/), thread_name: 'Ana' });
      expect(rows.get('apple-notes:n1')!.thread_key).toBeNull();
    } finally {
      db.close();
    }
  });
});

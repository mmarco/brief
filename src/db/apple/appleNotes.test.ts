import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import migration016 from '../migrations/016_apple_notes_source.sql?raw';
import { open } from '../index';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../source/sourceAccounts';
import { ensureProjectionTarget } from '../source/sourceProjection';
import { SourceIngestion } from '../../index/sourceIngestion';
import type { SourceEnvelope } from '../../source/contract';
import { appleNotesRepository, bindAppleNotesAccount, bindAppleNotesStore } from './appleNotes';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function database() {
  const dir = mkdtempSync(join(tmpdir(), 'brief-apple-notes-db-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  return { path, db: open(path) };
}

describe('Apple Notes source migration and binding', () => {
  it('adds disabled source tables without altering existing source accounts or children', () => {
    const { path, db } = database();
    const mail = ensureSourceAccount(db, 'gmail', 'person@example.test');
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES('existing',?,'native','gmail',1,'input',1,'payload','live')`,
    ).run(mail.id);
    db.prepare(
      `INSERT INTO gmail_messages(record_id,account_id,message_id,timestamp,context,title,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
      VALUES('existing',?,'native',1,'work','subject','body','text','ok','body','body','ok')`,
    ).run(mail.id);
    db.exec(`DROP TABLE apple_notes_disconnect_pending; DROP TABLE apple_notes_control; DROP TABLE apple_notes_cutover_state;
      DROP TABLE apple_notes_notes; DROP TABLE apple_notes_folders;
      DROP TABLE apple_notes_accounts; DROP TABLE apple_notes_stores;
      DELETE FROM schema_migrations WHERE version=16;`);
    db.close();

    const upgraded = open(path);
    try {
      expect(upgraded.prepare('SELECT id FROM source_records WHERE id=?').get('existing')).toEqual({ id: 'existing' });
      expect(upgraded.prepare('SELECT body FROM gmail_messages WHERE record_id=?').get('existing')).toEqual({
        body: 'body',
      });
      expect(getSourceConnection(upgraded, mail.id).enabled).toBe(0);
      expect(upgraded.pragma('foreign_key_check')).toEqual([]);
      const notes = ensureSourceAccount(upgraded, 'apple-notes', 'epoch:account');
      expect(getSourceConnection(upgraded, notes.id).enabled).toBe(0);
      expect(upgraded.prepare('SELECT version FROM schema_migrations WHERE version=15').get()).toEqual({ version: 15 });
      expect(upgraded.prepare('SELECT version FROM schema_migrations WHERE version=16').get()).toEqual({ version: 16 });
    } finally {
      upgraded.close();
    }
  });

  it('binds only the exact store and native account, keeping account keys separate', () => {
    const { db } = database();
    try {
      const path = '/fixture/NoteStore.sqlite';
      const store = bindAppleNotesStore(db, { path, device: '1', inode: '2' }, true);
      expect(bindAppleNotesStore(db, { path, device: '1', inode: '2' })).toEqual(store);
      expect(() => bindAppleNotesStore(db, { path, device: '1', inode: '3' })).toThrow('notestore-reimport-required');
      const first = ensureSourceAccount(db, 'apple-notes', `${store.epoch}:account-a`);
      const second = ensureSourceAccount(db, 'apple-notes', `${store.epoch}:account-b`);
      bindAppleNotesAccount(db, first.id, store.epoch, 'account-a');
      bindAppleNotesAccount(db, second.id, store.epoch, 'account-b');
      expect(() => bindAppleNotesAccount(db, first.id, store.epoch, 'account-b')).toThrow(
        'note-account-binding-conflict',
      );
      expect(db.prepare('SELECT count(*) n FROM apple_notes_accounts').get()).toEqual({ n: 2 });
      const replaced = bindAppleNotesStore(db, { path, device: '1', inode: '3' }, true);
      expect(replaced.epoch).not.toBe(store.epoch);
      expect(db.prepare('SELECT active FROM apple_notes_stores WHERE epoch=?').get(store.epoch)).toEqual({ active: 0 });
      expect(db.prepare('SELECT active FROM apple_notes_stores WHERE epoch=?').get(replaced.epoch)).toEqual({
        active: 1,
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('rolls back the entire migration when its final version write fails', () => {
    const { db } = database();
    try {
      db.exec(`DROP TABLE apple_notes_disconnect_pending; DROP TABLE apple_notes_control; DROP TABLE apple_notes_cutover_state;
        DROP TABLE apple_notes_notes; DROP TABLE apple_notes_folders;
        DROP TABLE apple_notes_accounts; DROP TABLE apple_notes_stores;
        DELETE FROM schema_migrations WHERE version=16;
        CREATE TRIGGER reject_notes_version BEFORE INSERT ON schema_migrations
          WHEN NEW.version=16 BEGIN SELECT RAISE(ABORT,'injected'); END;`);
      expect(() => db.transaction(() => db.exec(migration016)).immediate()).toThrow('injected');
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='apple_notes_notes'").get(),
      ).toBeUndefined();
      expect(db.prepare('SELECT version FROM schema_migrations WHERE version=16').get()).toBeUndefined();
      db.exec('DROP TRIGGER reject_notes_version');
      db.transaction(() => db.exec(migration016)).immediate();
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.prepare('SELECT version FROM schema_migrations WHERE version=16').get()).toEqual({ version: 16 });
    } finally {
      db.close();
    }
  });

  it('rechecks the migration version after two stale concurrent opens acquire the writer lock', async () => {
    const { path, db } = database();
    db.exec(`DROP TABLE apple_notes_disconnect_pending; DROP TABLE apple_notes_control; DROP TABLE apple_notes_cutover_state;
      DROP TABLE apple_notes_notes; DROP TABLE apple_notes_folders;
      DROP TABLE apple_notes_accounts; DROP TABLE apple_notes_stores;
      DELETE FROM schema_migrations WHERE version=16;`);
    db.close();
    const script = `
      const {parentPort,workerData}=require('node:worker_threads');
      const Database=require('better-sqlite3');
      const db=new Database(workerData.path);
      db.pragma('journal_mode = WAL');db.pragma('foreign_keys = ON');db.pragma('busy_timeout = 5000');
      const stale=!!db.prepare('SELECT 1 FROM schema_migrations WHERE version=16').get();
      parentPort.postMessage({type:'ready',stale});
      parentPort.once('message',()=>{
        try{const applied=db.transaction(()=>{
          if(db.prepare('SELECT 1 FROM schema_migrations WHERE version=16').get())return false;
          db.exec(workerData.sql);return true;
        }).immediate();parentPort.postMessage({type:'done',applied});}
        catch(error){parentPort.postMessage({type:'error',message:error.message});}
        finally{db.close();}
      });`;
    const workers = [0, 1].map(() => new Worker(script, { eval: true, workerData: { path, sql: migration016 } }));
    try {
      const ready = await Promise.all(
        workers.map(
          (w) =>
            new Promise<{ type: string; stale: boolean }>((resolve, reject) => {
              w.once('message', resolve);
              w.once('error', reject);
            }),
        ),
      );
      expect(ready).toEqual([
        { type: 'ready', stale: false },
        { type: 'ready', stale: false },
      ]);
      const done = workers.map(
        (w) =>
          new Promise<{ type: string; applied?: boolean; message?: string }>((resolve, reject) => {
            w.once('message', resolve);
            w.once('error', reject);
          }),
      );
      workers.forEach((w) => w.postMessage('go'));
      const results = await Promise.all(done);
      expect(results.map((r) => r.type)).toEqual(['done', 'done']);
      expect(results.filter((r) => r.applied)).toHaveLength(1);
      const upgraded = open(path);
      try {
        expect(upgraded.pragma('foreign_key_check')).toEqual([]);
      } finally {
        upgraded.close();
      }
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
    }
  });
});

describe('Apple Notes folders', () => {
  // Value: protects=a held folder name stays when a later note names the folder but its name is not known;
  // fails_when=the upsert writes '' over the held name; why_new=second review pass 2026-12-07;
  // seam=appleNotesRepository.write
  it('keeps the held folder name and parent when a note gives no folder name', () => {
    const { db } = database();
    try {
      bindAppleNotesStore(db, { path: '/fixture/NoteStore.sqlite', device: '1', inode: '2' }, true);
      const epoch = (db.prepare('SELECT epoch FROM apple_notes_stores WHERE active=1').get() as { epoch: string })
        .epoch;
      const account = ensureSourceAccount(db, 'apple-notes', `${epoch}:fixture`).id;
      bindAppleNotesAccount(db, account, epoch, 'fixture');
      ensureProjectionTarget(db, 'fixture', 'v1');
      setSourceEnabled(db, account, true);
      beginSourceOperation(db, account, 'main');
      const ingest = new SourceIngestion(
        db,
        { 'apple-notes': appleNotesRepository },
        { limits: { records: 100, bytes: 1_000_000 } },
      );
      const note = (key: string, folderName: string | null, folderParentKey: string | null) => ({
        source: 'apple-notes' as const,
        nativeKey: key,
        storeEpoch: epoch,
        accountKey: 'fixture',
        folderKey: 'folder-1',
        folderName,
        folderParentKey,
        pinned: false,
        createdAt: 100,
        modifiedAt: 100,
        timestamp: 100,
        context: 'personal' as const,
        title: key,
        body: 'Body',
        bodyFormat: 'text' as const,
        bodyStatus: 'ok' as const,
      });
      const batch = (sequence: number, payload: ReturnType<typeof note>): SourceEnvelope => {
        const c = getSourceConnection(db, account);
        return {
          contractVersion: 1,
          source: 'apple-notes',
          accountId: account,
          streamId: 'main',
          ingestionOperationId: c.ingestion_operation_id!,
          generation: c.generation,
          batchId: `b-${sequence}`,
          sequence,
          checkpoint: { cursor: sequence },
          type: 'batch',
          terminal: false,
          mutations: [{ type: 'upsert', payload }],
        };
      };
      const folder = () =>
        db.prepare('SELECT name,parent_key FROM apple_notes_folders WHERE folder_key=?').get('folder-1');
      ingest.accept(batch(0, note('note-1', 'Projects', 'parent-1')), 'available');
      ingest.accept(batch(1, note('note-2', null, null)), 'available');
      expect(folder()).toEqual({ name: 'Projects', parent_key: 'parent-1' });
      // A known name still replaces the held one.
      ingest.accept(batch(2, note('note-3', 'Renamed', null)), 'available');
      expect(folder()).toEqual({ name: 'Renamed', parent_key: null });
    } finally {
      db.close();
    }
  });
});

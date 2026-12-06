import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Worker } from 'node:worker_threads';
import { open } from '../db';
import { appleNotesAccounts, appleNotesControlGeneration } from '../db/apple/appleNotes';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { getSourceRecord } from '../db/source/sourceRecords';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { runAppleNotesSource } from './appleNotesSourceDriver';
import { getSourceLifecycle } from '../db/source/sourceLifecycle';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** The shared NoteStore fixture plus `extra` notes in account-a's folder (Z_PK 101 onwards). */
function fixture(extra = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'brief-note-driver-'));
  dirs.push(dir);
  const path = join(dir, 'NoteStore.sqlite');
  const source = makeSourceNoteStore(path);
  const insert = source.prepare(`INSERT INTO ZICCLOUDSYNCINGOBJECT
    (Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE1,ZSNIPPET,ZACCOUNT7,ZFOLDER,ZCREATIONDATE1,ZMODIFICATIONDATE1,ZISPINNED,ZMARKEDFORDELETION)
    VALUES (?,12,?,?,'snippet',1,10,100,200,0,0)`);
  for (let i = 1; i <= extra; i++) insert.run(100 + i, `note-a-${100 + i}`, `Note ${100 + i}`);
  source.close();
  const dbPath = join(dir, 'brief.db');
  return { path, dbPath, db: open(dbPath) };
}

describe('Apple Notes source driver', () => {
  it('yields per account at committed page boundaries, resumes, and keeps siblings independent', async () => {
    // stop-unchanged-source-rewrites D3: the committed unit is one read page of up to 20 notes, not one note.
    // account-a holds 25 notes (a page of 20, then 5); account-b holds 1.
    const { path, db } = fixture(24);
    try {
      const opts = {
        path,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
        maxCommittedPages: 1,
      };
      const first = await runAppleNotesSource(db, { ...opts, activate: true });
      expect(first.yielded).toBe(true);
      expect(first.accountOutcomes?.map((item) => item.state)).toEqual(['yielded', 'yielded']);
      // One committed page per account: account-a's first 20 notes and account-b's single note.
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 21 });
      // The resumed run commits account-a's second page and yields again; account-b finishes on its own.
      const second = await runAppleNotesSource(db, { ...opts, activate: false });
      expect(second.yielded).toBe(true);
      expect(second.accountOutcomes?.map((item) => item.state)).toEqual(['yielded', 'completed']);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 26 });
      // account-a reads its empty last page and completes; account-b, already done, begins a fresh walk and yields
      // after its one page, independently of account-a.
      const third = await runAppleNotesSource(db, { ...opts, activate: false });
      expect(third.accountOutcomes?.map((item) => item.state)).toEqual(['completed', 'yielded']);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 26 });
      expect(db.prepare('SELECT max(revision) n FROM source_records').get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });

  it('a walk commits one record page per twenty notes', async () => {
    // account-a holds 45 notes: pages of 20, 20 and 5.
    const { path, db } = fixture(44);
    try {
      const committedPages = new Map<string, number>();
      await runAppleNotesSource(db, {
        path,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
        afterAccept: async (e, committed) => {
          if (committed && e.type === 'batch' && e.mutations.length > 0)
            committedPages.set(e.accountId, (committedPages.get(e.accountId) ?? 0) + 1);
        },
      });
      const a = appleNotesAccounts(db).find((account) => account.native_key === 'account-a')!;
      expect(committedPages.get(a.id)).toBe(3);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 46 });
    } finally {
      db.close();
    }
  });
  it('reports a healthy sibling separately when another account fails', async () => {
    const { path, db } = fixture();
    try {
      const opts = { path, controlGeneration: appleNotesControlGeneration(db), signal: new AbortController().signal };
      await runAppleNotesSource(db, { ...opts, activate: true });
      const accounts = appleNotesAccounts(db);
      const failure = await runAppleNotesSource(db, {
        ...opts,
        activate: false,
        beforeAccept: async (envelope) => {
          if (envelope.accountId === accounts[0]?.id) throw new Error('synthetic failure');
        },
      }).catch(
        (error: Error & { accountOutcomes?: Array<{ accountId: string; state: string; checkedAt?: number }> }) => error,
      );
      expect(failure.accountOutcomes).toMatchObject([
        { accountId: accounts[0]!.id, state: 'failed' },
        { accountId: accounts[1]!.id, state: 'completed' },
      ]);
      expect(failure.accountOutcomes?.[0]?.checkedAt).toBeUndefined();
      expect(failure.accountOutcomes?.[1]?.checkedAt).toEqual(expect.any(Number));
    } finally {
      db.close();
    }
  });
  it('requires activation, imports distinct accounts, and replays without duplicate records', async () => {
    const { path, db } = fixture();
    const opts = { path, controlGeneration: appleNotesControlGeneration(db), signal: new AbortController().signal };
    try {
      await expect(runAppleNotesSource(db, { ...opts, activate: false })).rejects.toThrow(
        'notestore-reimport-required',
      );
      await runAppleNotesSource(db, { ...opts, activate: true });
      const accounts = appleNotesAccounts(db);
      expect(accounts).toHaveLength(2);
      expect(accounts.map((a) => a.native_key)).toEqual(['account-a', 'account-b']);
      expect(accounts.every((a) => getSourceConnection(db, a.id).enabled === 1)).toBe(true);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 2 });
      expect(db.prepare('SELECT count(*) n FROM source_records WHERE kind=?').get('apple-notes')).toEqual({ n: 2 });
      await runAppleNotesSource(db, { ...opts, activate: false });
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 2 });
      expect(db.prepare('SELECT max(revision) n FROM source_records WHERE kind=?').get('apple-notes')).toEqual({
        n: 1,
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('keeps absent notes and marks only matching explicit flags Deleted at source', async () => {
    const { path, db } = fixture();
    try {
      const opts = { path, controlGeneration: appleNotesControlGeneration(db), signal: new AbortController().signal };
      await runAppleNotesSource(db, { ...opts, activate: true });
      const source = new Database(path);
      source.prepare('DELETE FROM ZICCLOUDSYNCINGOBJECT WHERE Z_PK=100').run();
      source.prepare('UPDATE ZICCLOUDSYNCINGOBJECT SET ZMARKEDFORDELETION=1 WHERE Z_PK=200').run();
      source.close();
      await runAppleNotesSource(db, { ...opts, activate: false });
      const rows = db
        .prepare(
          "SELECT n.native_key,r.state,a.native_key account FROM source_records r JOIN apple_notes_accounts a ON a.account_id=r.account_id LEFT JOIN apple_notes_notes n ON n.record_id=r.id WHERE r.kind='apple-notes' ORDER BY a.native_key",
        )
        .all() as Array<{ native_key: string | null; state: string; account: string }>;
      expect(rows).toEqual([
        { native_key: 'same-native-key', state: 'live', account: 'account-a' },
        // The flagged note keeps its retained content; only its lifecycle changes.
        { native_key: 'same-native-key', state: 'deleted', account: 'account-b' },
      ]);
      const deleted = db
        .prepare("SELECT r.id FROM source_records r WHERE r.kind='apple-notes' AND r.state='deleted'")
        .pluck()
        .get() as string;
      expect(getSourceLifecycle(db, deleted)?.state).toBe('deleted-at-source');
    } finally {
      db.close();
    }
  });

  it('keeps native identity across a folder move, edit and null dates', async () => {
    const { path, db } = fixture();
    try {
      const opts = { path, controlGeneration: appleNotesControlGeneration(db), signal: new AbortController().signal };
      await runAppleNotesSource(db, { ...opts, activate: true });
      const account = appleNotesAccounts(db)[0]!;
      const before = db.prepare('SELECT id FROM source_records WHERE account_id=?').get(account.id) as { id: string };
      const source = new Database(path);
      source
        .prepare(
          "INSERT INTO ZICCLOUDSYNCINGOBJECT(Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE2,ZACCOUNT8) VALUES(11,15,'moved','New folder',1)",
        )
        .run();
      source
        .prepare(
          "UPDATE ZICCLOUDSYNCINGOBJECT SET ZFOLDER=11,ZTITLE1='Edited',ZCREATIONDATE1=NULL,ZMODIFICATIONDATE1=NULL WHERE Z_PK=100",
        )
        .run();
      source.close();
      await runAppleNotesSource(db, { ...opts, activate: false });
      const after = getSourceRecord(db, before.id)!;
      expect(after.id).toBe(before.id);
      expect(after.revision).toBe(2);
      expect(
        db
          .prepare('SELECT folder_key,created_at,modified_at,title FROM apple_notes_notes WHERE record_id=?')
          .get(before.id),
      ).toEqual({ folder_key: 'moved', created_at: null, modified_at: null, title: 'Edited' });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('waits for a competing SQLite writer and commits one durable page', async () => {
    const { path, dbPath, db } = fixture();
    let worker: Worker | undefined;
    try {
      let acquired = false;
      await runAppleNotesSource(db, {
        path,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
        beforeAccept: async (e) => {
          if (acquired || e.type !== 'batch' || !e.mutations.length) return;
          acquired = true;
          worker = new Worker(
            `const {parentPort,workerData}=require('node:worker_threads');
            const Database=require('better-sqlite3');const db=new Database(workerData);
            db.pragma('busy_timeout=5000');db.exec('BEGIN IMMEDIATE');
            db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('writer','Other writer',1,1)").run();
            parentPort.postMessage('acquired');setTimeout(()=>{db.exec('COMMIT');db.close();parentPort.postMessage('released');},250);`,
            { eval: true, workerData: dbPath },
          );
          await new Promise<void>((resolve, reject) => {
            worker!.once('message', () => resolve());
            worker!.once('error', reject);
          });
        },
      });
      expect(acquired).toBe(true);
      expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual({ n: 2 });
      expect(db.prepare('SELECT id FROM chats WHERE id=?').get('writer')).toEqual({ id: 'writer' });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      await worker?.terminate();
      db.close();
    }
  });
});

// stop-unchanged-source-rewrites D3: a scheduled check skips the walk while the
// store files are unchanged since the last complete walk began.
describe('Apple Notes store stamp', () => {
  function opts(db: ReturnType<typeof open>, path: string) {
    return { path, controlGeneration: appleNotesControlGeneration(db), signal: new AbortController().signal };
  }
  function snapshot(db: ReturnType<typeof open>) {
    return {
      receipts: db.prepare('SELECT count(*) n FROM source_batch_receipts').get(),
      checkpoints: db.prepare('SELECT account_id,stream_id,checkpoint_json FROM source_checkpoints ORDER BY 1,2').all(),
      connections: db
        .prepare('SELECT account_id,ingestion_operation_id,last_sequence FROM source_connections ORDER BY 1')
        .all(),
    };
  }
  function touch(path: string) {
    const later = new Date(Date.now() + 60_000);
    utimesSync(path, later, later);
  }

  it('a scheduled check skips an unchanged store, reading and committing nothing', async () => {
    const { path, db } = fixture();
    try {
      await runAppleNotesSource(db, { ...opts(db, path), activate: true });
      db.prepare('UPDATE apple_notes_cutover_state SET last_success_at=1').run();
      const before = snapshot(db);
      const result = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(result.contentSeen).toBe(0);
      expect(result.batchesProcessed).toBe(0);
      expect(result.yielded).toBe(false);
      expect(result.accountOutcomes?.map((item) => item.state)).toEqual(['completed', 'completed']);
      expect(snapshot(db)).toEqual(before);
      // The skipped check still counts as a successful check in Content's coverage.
      const lastSuccess = db.prepare('SELECT last_success_at n FROM apple_notes_cutover_state').all() as Array<{
        n: number;
      }>;
      expect(lastSuccess).toHaveLength(2);
      expect(lastSuccess.every((row) => row.n > 1)).toBe(true);
    } finally {
      db.close();
    }
  });

  // Value: protects=a skipped check records every account's success in one transaction; fails_when=each account's cutover row commits on its own, so a failure part-way leaves some accounts marked checked; why_new=final review M3; seam=apple_notes_cutover_state rows
  it('a skipped check records every account in one transaction', async () => {
    const { path, db } = fixture();
    try {
      await runAppleNotesSource(db, { ...opts(db, path), activate: true });
      db.prepare('UPDATE apple_notes_cutover_state SET last_success_at=1').run();
      db.exec(`CREATE TEMP TABLE updates(n INTEGER); INSERT INTO updates VALUES(0);
        CREATE TEMP TRIGGER fail_second_cutover BEFORE UPDATE ON main.apple_notes_cutover_state BEGIN
          UPDATE updates SET n=n+1;
          SELECT RAISE(ABORT,'second-cutover-failed') WHERE (SELECT n FROM updates)=2;
        END;`);
      await expect(
        runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true }),
      ).rejects.toThrow('second-cutover-failed');
      expect(db.prepare('SELECT last_success_at n FROM apple_notes_cutover_state').all()).toEqual([{ n: 1 }, { n: 1 }]);
    } finally {
      db.close();
    }
  });

  it('a scheduled check walks when the store changed', async () => {
    const { path, db } = fixture();
    try {
      await runAppleNotesSource(db, { ...opts(db, path), activate: true });
      touch(path);
      const result = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(result.contentSeen).toBeGreaterThan(0);
      expect(result.accountOutcomes?.map((item) => item.state)).toEqual(['completed', 'completed']);
    } finally {
      db.close();
    }
  });

  it('a run without the flag always walks', async () => {
    const { path, db } = fixture();
    try {
      await runAppleNotesSource(db, { ...opts(db, path), activate: true });
      const result = await runAppleNotesSource(db, { ...opts(db, path), activate: false });
      expect(result.contentSeen).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it('an edit during a walk makes the next scheduled check walk', async () => {
    const { path, db } = fixture();
    try {
      const first = await runAppleNotesSource(db, { ...opts(db, path), activate: true, maxCommittedPages: 1 });
      expect(first.yielded).toBe(true);
      touch(path);
      const finish = await runAppleNotesSource(db, { ...opts(db, path), activate: false });
      expect(finish.yielded).toBe(false);
      // The stamp is the one recorded when the walk began, before the edit.
      const result = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(result.contentSeen).toBeGreaterThan(0);
      // That walk began after the edit, so the next scheduled check skips.
      const next = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(next.contentSeen).toBe(0);
    } finally {
      db.close();
    }
  });

  // Notes keeps its store in WAL mode with a writer open, so a commit lands in NoteStore.sqlite-wal and leaves the main
  // database file as it was until a checkpoint. These cover the stamp's WAL half (final review I2).
  function walWriter(path: string): InstanceType<typeof Database> {
    const writer = new Database(path);
    writer.pragma('journal_mode = WAL');
    // No checkpoint may copy frames into the main file: only the -wal file changes.
    writer.pragma('wal_autocheckpoint = 0');
    return writer;
  }
  const fileFacts = (p: string) => {
    const s = statSync(p);
    return { size: s.size, mtimeMs: s.mtimeMs, ino: s.ino };
  };
  /** How many stored notes carry this title (the fixture's account-a note is Z_PK 100). */
  const titled = (db: ReturnType<typeof open>, title: string) =>
    (db.prepare('SELECT count(*) n FROM apple_notes_notes WHERE title=?').get(title) as { n: number }).n;

  // Value: protects=an edit committed only to the store's WAL makes the next scheduled check walk and store it; fails_when=the stamp ignores the -wal file, or a 0-byte WAL taken at walk start compares equal to a grown one; why_new=final review I2; seam=driver run result + stored note
  it('a scheduled check walks after a commit lands only in the WAL of a store with an open writer', async () => {
    const { path, db } = fixture();
    const writer = walWriter(path);
    try {
      await runAppleNotesSource(db, { ...opts(db, path), activate: true });
      const skipped = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(skipped.contentSeen).toBe(0);
      const main = fileFacts(path);
      writer.prepare("UPDATE ZICCLOUDSYNCINGOBJECT SET ZTITLE1='Edited in WAL' WHERE Z_PK=100").run();
      expect(fileFacts(path)).toEqual(main);
      expect(fileFacts(`${path}-wal`).size).toBeGreaterThan(0);
      const result = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(result.contentSeen).toBeGreaterThan(0);
      expect(titled(db, 'Edited in WAL')).toBe(1);
    } finally {
      writer.close();
      db.close();
    }
  });

  // Value: protects=a further commit appended to an existing, non-empty WAL makes the next scheduled check walk; fails_when=the stamp compares only the WAL's presence or identity; why_new=final review I2; seam=driver run result + stored note
  it('a scheduled check walks after a commit is appended to a WAL that already held frames', async () => {
    const { path, db } = fixture();
    const writer = walWriter(path);
    try {
      writer.prepare("UPDATE ZICCLOUDSYNCINGOBJECT SET ZSNIPPET='before the walk' WHERE Z_PK=100").run();
      const held = fileFacts(`${path}-wal`);
      expect(held.size).toBeGreaterThan(0);
      await runAppleNotesSource(db, { ...opts(db, path), activate: true });
      const skipped = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(skipped.contentSeen).toBe(0);
      const main = fileFacts(path);
      writer.prepare("UPDATE ZICCLOUDSYNCINGOBJECT SET ZTITLE1='Appended' WHERE Z_PK=100").run();
      expect(fileFacts(path)).toEqual(main);
      expect(fileFacts(`${path}-wal`).ino).toBe(held.ino);
      const result = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(result.contentSeen).toBeGreaterThan(0);
      expect(titled(db, 'Appended')).toBe(1);
    } finally {
      writer.close();
      db.close();
    }
  });

  // Value: protects=a done checkpoint written before the stamp existed walks once under the flag, then records a stamp so later checks skip; fails_when=a missing stamp is treated as unchanged, or the upgrade walk records none; why_new=final review I2; seam=driver run result + checkpoint JSON
  it('a done checkpoint without a store stamp walks once under the flag, then records one', async () => {
    const { path, db } = fixture();
    try {
      await runAppleNotesSource(db, { ...opts(db, path), activate: true });
      db.prepare("UPDATE source_checkpoints SET checkpoint_json=json_remove(checkpoint_json,'$.storeStamp')").run();
      const stamps = () =>
        (
          db.prepare("SELECT json_type(checkpoint_json,'$.storeStamp') t FROM source_checkpoints").all() as Array<{
            t: string | null;
          }>
        ).map((row) => row.t);
      expect(stamps().every((t) => t === null)).toBe(true);
      const upgrade = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(upgrade.contentSeen).toBeGreaterThan(0);
      expect(stamps().every((t) => t === 'object')).toBe(true);
      const next = await runAppleNotesSource(db, { ...opts(db, path), activate: false, skipWhenUnchanged: true });
      expect(next.contentSeen).toBe(0);
    } finally {
      db.close();
    }
  });
});

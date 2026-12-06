import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { makeSourceNoteStore } from './source-fixtures';
import {
  listNativeAccounts,
  noteStoreBinding,
  probeSourceSchema,
  sourceHighWatermark,
  sourceNotePage,
} from './source-reader';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('bounded Apple Notes source reader', () => {
  it('uses the store entity map and keeps identical note keys separate by account', () => {
    const db = makeSourceNoteStore();
    try {
      expect(probeSourceSchema(db)).toEqual({ note: 12, account: 14, folder: 15 });
      const [a, b] = listNativeAccounts(db);
      expect(a).toEqual({ rowId: 1, key: 'account-a' });
      expect(b).toEqual({ rowId: 2, key: 'account-b' });
      const high = sourceHighWatermark(db);
      expect(sourceNotePage(db, a!, 0, high, 1)).toMatchObject([
        { noteKey: 'same-native-key', accountKey: 'account-a', folderKey: 'folder-a', pinned: true },
      ]);
      expect(sourceNotePage(db, b!, 0, high, 1)).toMatchObject([
        { noteKey: 'same-native-key', accountKey: 'account-b', folderKey: 'folder-b', pinned: false },
      ]);
    } finally {
      db.close();
    }
  });

  it('walks more than 100,000 equal-timestamp notes in bounded pages under a fixed watermark', () => {
    const db = makeSourceNoteStore();
    try {
      const insert = db.prepare(`INSERT INTO ZICCLOUDSYNCINGOBJECT
        (Z_PK,Z_ENT,ZIDENTIFIER,ZACCOUNT7,ZFOLDER,ZMODIFICATIONDATE1) VALUES(?,12,?,1,10,200)`);
      db.transaction(() => {
        for (let i = 0; i < 100_001; i++) insert.run(i + 1_000, `large-${i}`);
      })();
      const account = listNativeAccounts(db)[0]!;
      const high = sourceHighWatermark(db);
      insert.run(high + 1, 'after-watermark');
      let after = 0,
        count = 0;
      for (;;) {
        const page = sourceNotePage(db, account, after, high, 200);
        if (page.length === 0) break;
        expect(page.length).toBeLessThanOrEqual(200);
        count += page.length;
        after = page.at(-1)!.rowId;
      }
      expect(count).toBe(100_002);
      expect(after).toBe(high);
    } finally {
      db.close();
    }
  });

  it('preserves null dates and exposes only explicit deletion evidence', () => {
    const db = makeSourceNoteStore();
    try {
      db.prepare(
        `UPDATE ZICCLOUDSYNCINGOBJECT SET ZCREATIONDATE1=NULL,ZMODIFICATIONDATE1=NULL,
        ZMARKEDFORDELETION=1,ZFOLDER=NULL WHERE Z_PK=100`,
      ).run();
      const account = listNativeAccounts(db)[0]!;
      const row = sourceNotePage(db, account, 0, sourceHighWatermark(db), 200)[0]!;
      expect(row).toMatchObject({ createdAt: null, modifiedAt: null, deleted: true });
      db.prepare('DELETE FROM ZICCLOUDSYNCINGOBJECT WHERE Z_PK=100').run();
      expect(sourceNotePage(db, account, 0, sourceHighWatermark(db), 200)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('skips inert Core Data placeholders but rejects a content-bearing unfiled note', () => {
    const db = makeSourceNoteStore();
    try {
      db.prepare(
        "INSERT INTO ZICCLOUDSYNCINGOBJECT(Z_PK,Z_ENT,ZIDENTIFIER,ZACCOUNT7,ZNOTEDATA) VALUES(300,12,'placeholder',1,300)",
      ).run();
      db.prepare('INSERT INTO ZICNOTEDATA(Z_PK) VALUES(300)').run();
      const account = listNativeAccounts(db)[0]!;
      expect(sourceNotePage(db, account, 100, sourceHighWatermark(db), 200)).toEqual([]);
      db.prepare("UPDATE ZICCLOUDSYNCINGOBJECT SET ZSNIPPET='visible preview' WHERE Z_PK=300").run();
      expect(() => sourceNotePage(db, account, 100, sourceHighWatermark(db), 200)).toThrow('ambiguous-note-folder');
    } finally {
      db.close();
    }
  });

  it('fails closed on ambiguous joins and unsupported schemas', () => {
    const db = makeSourceNoteStore();
    try {
      const account = listNativeAccounts(db)[0]!;
      db.prepare('UPDATE ZICCLOUDSYNCINGOBJECT SET ZACCOUNT8=2 WHERE Z_PK=10').run();
      expect(() => sourceNotePage(db, account, 0, sourceHighWatermark(db), 200)).toThrow('ambiguous-note-folder');
      db.prepare('UPDATE ZICCLOUDSYNCINGOBJECT SET ZACCOUNT8=1,ZIDENTIFIER=NULL WHERE Z_PK=10').run();
      expect(() => sourceNotePage(db, account, 0, sourceHighWatermark(db), 200)).toThrow('ambiguous-note-folder');
      db.prepare('DELETE FROM Z_PRIMARYKEY WHERE Z_NAME=?').run('ICNote');
      expect(() => probeSourceSchema(db)).toThrow('unsupported-notestore-schema');
    } finally {
      db.close();
    }
  });

  it('binds canonical store identity and fails when the file disappears', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-notestore-binding-'));
    dirs.push(dir);
    const path = join(dir, 'NoteStore.sqlite');
    const db = makeSourceNoteStore(path);
    db.close();
    const binding = noteStoreBinding(path);
    expect(binding.path).toBe(realpathSync(path));
    expect(binding.device).toMatch(/^\d+$/);
    expect(binding.inode).toMatch(/^\d+$/);
    rmSync(path);
    expect(() => noteStoreBinding(path)).toThrow();
    expect(() => new Database(path, { readonly: true, fileMustExist: true })).toThrow();
  });
});

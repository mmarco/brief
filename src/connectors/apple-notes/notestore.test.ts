import { describe, expect, it } from 'vitest';
import Database, { type Database as DbType } from 'better-sqlite3';
import { latestModifiedAt, listFolders, listNotes } from './notestore.js';
import { coreDataToMs } from '../../shared/node/time.js';
import { buildNoteData } from './source-fixtures.js';

/**
 * Build an in-memory SQLite database that mimics the columns of Apple's
 * NoteStore.sqlite that this connector queries. The real schema has
 * dozens more columns; we only need the ones our SQL touches.
 *
 * Note bodies live in a SEPARATE table, ZICNOTEDATA, reached through
 * ZICCLOUDSYNCINGOBJECT.ZNOTEDATA -> ZICNOTEDATA.Z_PK. Column list verified
 * against a live macOS 26.x store.
 */
function makeFixture(): DbType {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE ZICCLOUDSYNCINGOBJECT (
      Z_PK                INTEGER PRIMARY KEY,
      ZIDENTIFIER         TEXT,
      ZTITLE1             TEXT,
      ZTITLE2             TEXT,
      ZSNIPPET            TEXT,
      ZFOLDER             INTEGER,
      ZNOTEDATA           INTEGER,
      ZPARENT             INTEGER,
      ZCREATIONDATE1      REAL,
      ZMODIFICATIONDATE1  REAL,
      ZISPINNED           INTEGER,
      ZMARKEDFORDELETION  INTEGER
    );
    CREATE TABLE ZICNOTEDATA (
      Z_PK                         INTEGER PRIMARY KEY,
      ZNOTE                        INTEGER,
      ZCRYPTOINITIALIZATIONVECTOR  BLOB,
      ZCRYPTOTAG                   BLOB,
      ZDATA                        BLOB
    );
  `);
  return db;
}

/** Insert a ZICNOTEDATA row and return its Z_PK for the note's FK. */
function insertNoteData(db: DbType, pk: number, data: Buffer | null, cryptoIv: Buffer | null = null): number {
  db.prepare(`INSERT INTO ZICNOTEDATA (Z_PK, ZDATA, ZCRYPTOINITIALIZATIONVECTOR) VALUES (?, ?, ?)`).run(
    pk,
    data,
    cryptoIv,
  );
  return pk;
}

function insertFolder(db: DbType, pk: number, identifier: string, name: string, parentPk: number | null = null): void {
  db.prepare(`INSERT INTO ZICCLOUDSYNCINGOBJECT (Z_PK, ZIDENTIFIER, ZTITLE2, ZPARENT) VALUES (?, ?, ?, ?)`).run(
    pk,
    identifier,
    name,
    parentPk,
  );
}

function insertNote(
  db: DbType,
  opts: {
    pk: number;
    identifier: string;
    title: string;
    snippet: string;
    folderPk: number | null;
    createdSec: number;
    modifiedSec: number;
    pinned?: boolean;
    deleted?: boolean;
    /** Z_PK of a ZICNOTEDATA row, or null for "no body data at all". */
    noteDataPk?: number | null;
  },
): void {
  db.prepare(
    `INSERT INTO ZICCLOUDSYNCINGOBJECT (
      Z_PK, ZIDENTIFIER, ZTITLE1, ZSNIPPET, ZFOLDER, ZNOTEDATA,
      ZCREATIONDATE1, ZMODIFICATIONDATE1, ZISPINNED, ZMARKEDFORDELETION
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    opts.pk,
    opts.identifier,
    opts.title,
    opts.snippet,
    opts.folderPk,
    opts.noteDataPk ?? null,
    opts.createdSec,
    opts.modifiedSec,
    opts.pinned ? 1 : 0,
    opts.deleted ? 1 : 0,
  );
}

describe('listNotes', () => {
  it('returns rows ordered by modification time, newest first', () => {
    const db = makeFixture();
    insertFolder(db, 1, 'folder-1', 'Inbox');
    insertNote(db, {
      pk: 10,
      identifier: 'n-old',
      title: 'Old',
      snippet: 'older note',
      folderPk: 1,
      createdSec: 100,
      modifiedSec: 100,
    });
    insertNote(db, {
      pk: 11,
      identifier: 'n-new',
      title: 'New',
      snippet: 'newer note',
      folderPk: 1,
      createdSec: 200,
      modifiedSec: 300,
    });
    const rows = listNotes(db);
    expect(rows.length).toBe(2);
    expect(rows[0]?.id).toBe('n-new');
    expect(rows[1]?.id).toBe('n-old');
  });

  it('skips trashed (ZMARKEDFORDELETION=1) rows', () => {
    const db = makeFixture();
    insertNote(db, {
      pk: 1,
      identifier: 'kept',
      title: 'Kept',
      snippet: '',
      folderPk: null,
      createdSec: 100,
      modifiedSec: 100,
    });
    insertNote(db, {
      pk: 2,
      identifier: 'trashed',
      title: 'Trashed',
      snippet: '',
      folderPk: null,
      createdSec: 100,
      modifiedSec: 100,
      deleted: true,
    });
    const rows = listNotes(db);
    expect(rows.map((r) => r.id)).toEqual(['kept']);
  });

  it('skips folder rows (ZTITLE1 IS NULL)', () => {
    const db = makeFixture();
    insertFolder(db, 1, 'folder-1', 'Inbox');
    expect(listNotes(db)).toEqual([]);
  });

  it('joins folder name through ZFOLDER → Z_PK', () => {
    const db = makeFixture();
    insertFolder(db, 7, 'fid', 'Recipes');
    insertNote(db, {
      pk: 1,
      identifier: 'note',
      title: 'Pasta',
      snippet: 'sauce',
      folderPk: 7,
      createdSec: 100,
      modifiedSec: 100,
    });
    expect(listNotes(db)[0]?.folderName).toBe('Recipes');
  });

  it('converts CFAbsoluteTime to unix-ms via coreDataToMs', () => {
    const db = makeFixture();
    insertNote(db, {
      pk: 1,
      identifier: 'n',
      title: 'x',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 100,
    });
    const r = listNotes(db)[0];
    expect(r?.createdAtMs).toBe(coreDataToMs(0));
    expect(r?.modifiedAtMs).toBe(coreDataToMs(100));
  });

  it('honors `since` filter (strictly greater than)', () => {
    const db = makeFixture();
    insertNote(db, {
      pk: 1,
      identifier: 'a',
      title: 'a',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 100,
    });
    insertNote(db, {
      pk: 2,
      identifier: 'b',
      title: 'b',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 200,
    });
    insertNote(db, {
      pk: 3,
      identifier: 'c',
      title: 'c',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 300,
    });
    const since = coreDataToMs(150);
    const rows = listNotes(db, { since });
    expect(rows.map((r) => r.id).sort()).toEqual(['b', 'c']);
  });

  it('honors `limit`', () => {
    const db = makeFixture();
    for (let i = 0; i < 5; i++) {
      insertNote(db, {
        pk: i,
        identifier: `n${i}`,
        title: 't',
        snippet: '',
        folderPk: null,
        createdSec: 0,
        modifiedSec: i,
      });
    }
    expect(listNotes(db, { limit: 2 }).length).toBe(2);
  });

  it('returns empty for an empty store', () => {
    expect(listNotes(makeFixture())).toEqual([]);
  });
});

describe('listNotes: ZICNOTEDATA join', () => {
  it('returns the ZDATA blob for the note it belongs to', () => {
    const db = makeFixture();
    const blobA = buildNoteData('note A body');
    const blobB = buildNoteData('note B body');
    insertNoteData(db, 500, blobA);
    insertNoteData(db, 501, blobB);
    insertNote(db, {
      pk: 1,
      identifier: 'a',
      title: 'A',
      snippet: 'a',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 200,
      noteDataPk: 500,
    });
    insertNote(db, {
      pk: 2,
      identifier: 'b',
      title: 'B',
      snippet: 'b',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 100,
      noteDataPk: 501,
    });
    const rows = listNotes(db);
    // Ordered newest first, so 'a' leads. Equality on the bytes is the point:
    // a join on the wrong key would still return A blob for both rows.
    expect(rows[0]?.id).toBe('a');
    expect(rows[0]?.noteData?.equals(blobA)).toBe(true);
    expect(rows[1]?.noteData?.equals(blobB)).toBe(true);
  });

  it('returns noteData null when ZDATA is NULL (iCloud has not downloaded it)', () => {
    const db = makeFixture();
    insertNoteData(db, 500, null);
    insertNote(db, {
      pk: 1,
      identifier: 'pending',
      title: 'Pending',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 100,
      noteDataPk: 500,
    });
    expect(listNotes(db)[0]?.noteData).toBeNull();
  });

  it('keeps the note when it has no ZICNOTEDATA row at all (LEFT join)', () => {
    const db = makeFixture();
    insertNote(db, {
      pk: 1,
      identifier: 'orphan',
      title: 'Orphan',
      snippet: 'x',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 100,
      noteDataPk: null,
    });
    const rows = listNotes(db);
    expect(rows.length).toBe(1);
    expect(rows[0]?.noteData).toBeNull();
    expect(rows[0]?.cryptoIv).toBeNull();
  });

  it('surfaces ZCRYPTOINITIALIZATIONVECTOR for password-protected notes', () => {
    const db = makeFixture();
    const iv = Buffer.from([9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6]);
    insertNoteData(db, 500, Buffer.from('ciphertext'), iv);
    insertNote(db, {
      pk: 1,
      identifier: 'locked',
      title: 'Locked',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 100,
      noteDataPk: 500,
    });
    expect(listNotes(db)[0]?.cryptoIv?.equals(iv)).toBe(true);
  });
});

describe('listFolders', () => {
  it('returns rows with id, name, and (nullable) parentId', () => {
    const db = makeFixture();
    insertFolder(db, 1, 'inbox', 'Inbox');
    insertFolder(db, 2, 'recipes', 'Recipes', 1);
    const folders = listFolders(db);
    const inbox = folders.find((f) => f.id === 'inbox');
    const recipes = folders.find((f) => f.id === 'recipes');
    expect(inbox?.parentId).toBeNull();
    expect(recipes?.parentId).toBe('inbox');
  });
});

describe('latestModifiedAt', () => {
  it('returns 0 for an empty store', () => {
    expect(latestModifiedAt(makeFixture())).toBe(0);
  });

  it('returns coreDataToMs(MAX(ZMODIFICATIONDATE1))', () => {
    const db = makeFixture();
    insertNote(db, {
      pk: 1,
      identifier: 'a',
      title: 'a',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 100,
    });
    insertNote(db, {
      pk: 2,
      identifier: 'b',
      title: 'b',
      snippet: '',
      folderPk: null,
      createdSec: 0,
      modifiedSec: 999,
    });
    expect(latestModifiedAt(db)).toBe(coreDataToMs(999));
  });
});

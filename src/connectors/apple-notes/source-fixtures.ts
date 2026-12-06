/**
 * Test-only NoteStore fixtures: the store schema subset, matching the macOS 26
 * store inspected through Brief-Dev, and the synthetic `ZICNOTEDATA.ZDATA`
 * encoder its body-state notes and the decoder tests are built with.
 *
 * Reached from tests and, for BRIEF_APPLE_NOTES_FIXTURE, from
 * src/main/devFixtures.ts only. The encoder lives here rather than in a
 * `testing/` or `test-fixtures` module because tests/architecture/rules.ts
 * (`no-fixtures-in-production`) lets only devFixtures.ts import a
 * fixture-named module, and this file is one.
 */
import Database, { type Database as Db } from 'better-sqlite3';
import { gzipSync } from 'node:zlib';

/*
 * Synthetic `ZICNOTEDATA.ZDATA` blobs — a protobuf ENCODER, the mirror image
 * of the decoder in notedata.ts.
 *
 * Fixtures are built here rather than checked in as bytes for two reasons.
 * Real ZDATA blobs are the user's actual notes, and none of those belong in
 * this repo. And a hand-written hex constant tests only that the decoder still
 * agrees with whatever produced the constant; generating the bytes from the
 * documented wire format means a test failure points at the decoder rather
 * than at a stale fixture.
 *
 *   buildNoteData('Groceries\nmilk')
 *       │
 *       ▼  root { 2: Document }
 *          Document { 2: version varint, 3: Note }      <- varint field 2 is a
 *          Note { 2: text, 5: AttributeRun }               deliberate decoy:
 *       │                                                  same field NUMBER
 *       ▼  gzipSync                                        as Document, wrong
 *   Buffer  (what ZICNOTEDATA.ZDATA holds)                 wire TYPE
 *
 * Used by notedata.test.ts, notestore.test.ts and `makeSourceNoteStore`'s
 * body-state notes. Not imported by any production path.
 */

const FIELD_DOCUMENT = 2;
const FIELD_DOCUMENT_VERSION = 2;
const FIELD_NOTE = 3;
const FIELD_NOTE_TEXT = 2;
const FIELD_ATTRIBUTE_RUN = 5;

/** Base-128 varint, low group first. */
export function encodeVarint(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`encodeVarint: ${value} is not a non-negative safe integer`);
  }
  const bytes: number[] = [];
  let rest = value;
  do {
    const septet = rest % 128;
    rest = Math.floor(rest / 128);
    bytes.push(rest > 0 ? septet | 0x80 : septet);
  } while (rest > 0);
  return Buffer.from(bytes);
}

/** `fieldNumber << 3 | wireType`, as a varint. */
function tag(fieldNumber: number, wireType: number): Buffer {
  return encodeVarint(fieldNumber * 8 + wireType);
}

/** One length-delimited (wire type 2) field: tag, length, payload. */
export function lengthDelimited(fieldNumber: number, payload: Buffer): Buffer {
  return Buffer.concat([tag(fieldNumber, 2), encodeVarint(payload.length), payload]);
}

/** One varint (wire type 0) field. */
export function varintField(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([tag(fieldNumber, 0), encodeVarint(value)]);
}

/** One fixed32 (wire type 5) field — only ever a decoy in these fixtures. */
export function fixed32Field(fieldNumber: number, value: number): Buffer {
  const payload = Buffer.alloc(4);
  payload.writeUInt32LE(value >>> 0);
  return Buffer.concat([tag(fieldNumber, 5), payload]);
}

/** One fixed64 (wire type 1) field — only ever a decoy in these fixtures. */
export function fixed64Field(fieldNumber: number, value: bigint): Buffer {
  const payload = Buffer.alloc(8);
  payload.writeBigUInt64LE(value);
  return Buffer.concat([tag(fieldNumber, 1), payload]);
}

export interface NoteProtobufOptions {
  /** Emit the Note submessage at all. False exercises the `failed` path. */
  includeNote?: boolean;
  /** Emit the note-text field. False is a structurally valid empty note. */
  includeText?: boolean;
  /** Extra fields to splice into the Note submessage (styling, decoys). */
  noteExtras?: Buffer;
}

/**
 * Build the uncompressed protobuf Apple stores for a note, shaped the way the
 * real thing is: a Document carrying a version varint next to the Note, and a
 * Note carrying an AttributeRun after its text.
 */
export function buildNoteProtobuf(text: string, opts: NoteProtobufOptions = {}): Buffer {
  const includeNote = opts.includeNote ?? true;
  const includeText = opts.includeText ?? true;

  // AttributeRun (Note field 5) is where styling and checklist state live. The
  // decoder skips it; the fixture includes it so "skips it" is actually tested.
  const attributeRun = Buffer.concat([
    varintField(1, Buffer.byteLength(text, 'utf8')),
    lengthDelimited(5, varintField(1, 1)),
  ]);

  const noteParts: Buffer[] = [];
  if (includeText) {
    noteParts.push(lengthDelimited(FIELD_NOTE_TEXT, Buffer.from(text, 'utf8')));
  }
  noteParts.push(lengthDelimited(FIELD_ATTRIBUTE_RUN, attributeRun));
  if (opts.noteExtras) noteParts.push(opts.noteExtras);

  const documentParts: Buffer[] = [varintField(FIELD_DOCUMENT_VERSION, 1)];
  if (includeNote) {
    documentParts.push(lengthDelimited(FIELD_NOTE, Buffer.concat(noteParts)));
  }

  return lengthDelimited(FIELD_DOCUMENT, Buffer.concat(documentParts));
}

/** `buildNoteProtobuf` + gzip — byte-for-byte the shape of a real ZDATA blob. */
export function buildNoteData(text: string, opts: NoteProtobufOptions = {}): Buffer {
  return gzipSync(buildNoteProtobuf(text, opts));
}

export interface SourceNoteStoreOptions {
  /**
   * Add account-a/folder-a notes that decode to each body state Brief shows
   * (`ok`, two `partial` kinds, `encrypted`, `source-empty`). The dev fixture
   * (BRIEF_APPLE_NOTES_FIXTURE) turns it on; the plain store keeps exactly the
   * two `same-native-key` notes the reader and connector tests count on.
   */
  bodyStates?: boolean;
  /**
   * Add FORMATTED_NOTE in account-a/folder-a (preserve-source-formatting 6.1).
   * Only e2e/reader-source-formatting.spec.ts turns it on: it builds the
   * fixture store with this option before Brief opens it.
   */
  formattedNote?: boolean;
}

/**
 * A plain-text note whose lines look like Markdown but are not
 * (preserve-source-formatting 6.1). The reader must show one line per stored line.
 */
export const FORMATTED_NOTE = {
  key: 'uat-formatted-note',
  title: 'Formatting note',
  text: ['Formatting note', '# 2 bags', '* passport', '1) charger', 'Call <front desk> at 9', '==soon=='].join('\n'),
} as const;

/** U+FFFC OBJECT REPLACEMENT CHARACTER: where an image or table sat in a note. */
const OBJECT_REPLACEMENT = String.fromCharCode(0xfffc);

/** Core Data seconds (since 2001-01-01 UTC) for the body-state notes' dates. */
const CREATED_2026_09_28 = 812_278_800;
const MODIFIED_2026_10_01 = 812_538_000;
const MODIFIED_2026_10_02 = 812_644_200;
const MODIFIED_2026_10_05 = 812_880_900;
const MODIFIED_2026_10_06 = 813_001_500;
const MODIFIED_2026_10_08 = 813_150_000;

interface BodyStateNote {
  rowId: number;
  key: string;
  title: string;
  snippet: string;
  modified: number;
  data: Buffer;
  cryptoIv: Buffer | null;
}

/**
 * The body-state notes. Each one's status comes from the real decoder
 * (notedata.ts) and mapper (source-mapper.ts), not from a stored label.
 *
 * Apple Notes keeps list bullets in paragraph styles and real tables as
 * attachments (U+FFFC in the text, cells in ZMERGEABLEDATA1, which Brief does
 * not decode), so the `ok` note's list and table are Markdown typed as text.
 */
function bodyStateNotes(): BodyStateNote[] {
  return [
    {
      rowId: 110,
      key: 'uat-ok-note',
      title: 'UAT ok note',
      snippet: 'Shopping list',
      modified: MODIFIED_2026_10_08,
      data: buildNoteData(
        [
          'UAT ok note',
          'Shopping list:',
          '- Milk',
          '- Eggs',
          '- Bread',
          '',
          '| Item | Qty |',
          '| --- | --- |',
          '| Milk | 2 |',
          '| Eggs | 12 |',
        ].join('\n'),
      ),
      cryptoIv: null,
    },
    {
      rowId: 111,
      key: 'uat-partial-note',
      title: 'UAT partial note',
      snippet: 'Before the photo',
      modified: MODIFIED_2026_10_06,
      data: buildNoteData(`UAT partial note\nBefore the photo\n${OBJECT_REPLACEMENT}\nAfter the photo`),
      cryptoIv: null,
    },
    {
      // A table-only note: no text field at all; Apple's preview still has the cells.
      rowId: 112,
      key: 'uat-table-note',
      title: 'UAT table note',
      snippet: 'Item Qty Milk 2 Eggs 12',
      modified: MODIFIED_2026_10_05,
      data: buildNoteData('', { includeText: false }),
      cryptoIv: null,
    },
    {
      // Password protected: the blob is ciphertext, and the IV marks it encrypted.
      rowId: 113,
      key: 'uat-locked-note',
      title: 'UAT locked note',
      snippet: '',
      modified: MODIFIED_2026_10_02,
      data: Buffer.from('not gzip: opaque ciphertext', 'utf8'),
      cryptoIv: Buffer.alloc(16, 7),
    },
    {
      rowId: 114,
      key: 'uat-empty-note',
      title: 'UAT empty note',
      snippet: '',
      modified: MODIFIED_2026_10_01,
      data: buildNoteData('', { includeText: false }),
      cryptoIv: null,
    },
  ];
}

/** FORMATTED_NOTE as a store row. Its status is `ok`. */
function formattedNote(): BodyStateNote {
  return {
    rowId: 120,
    key: FORMATTED_NOTE.key,
    title: FORMATTED_NOTE.title,
    snippet: '# 2 bags',
    modified: MODIFIED_2026_10_08,
    data: buildNoteData(FORMATTED_NOTE.text),
    cryptoIv: null,
  };
}

export function makeSourceNoteStore(path = ':memory:', options: SourceNoteStoreOptions = {}): Db {
  const db = new Database(path);
  db.exec(`
    CREATE TABLE Z_PRIMARYKEY (Z_NAME TEXT NOT NULL, Z_ENT INTEGER NOT NULL);
    INSERT INTO Z_PRIMARYKEY VALUES ('ICNote', 12), ('ICAccount', 14), ('ICFolder', 15);
    CREATE TABLE ZICCLOUDSYNCINGOBJECT (
      Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER NOT NULL, ZIDENTIFIER TEXT,
      ZTITLE1 TEXT, ZTITLE2 TEXT, ZSNIPPET TEXT,
      ZACCOUNT7 INTEGER, ZACCOUNT8 INTEGER, ZFOLDER INTEGER, ZPARENT INTEGER,
      ZNOTEDATA INTEGER, ZCREATIONDATE1 REAL, ZMODIFICATIONDATE1 REAL,
      ZISPINNED INTEGER, ZMARKEDFORDELETION INTEGER
    );
    CREATE TABLE ZICNOTEDATA (
      Z_PK INTEGER PRIMARY KEY, ZNOTE INTEGER,
      ZCRYPTOINITIALIZATIONVECTOR BLOB, ZDATA BLOB
    );
    INSERT INTO ZICCLOUDSYNCINGOBJECT (Z_PK,Z_ENT,ZIDENTIFIER) VALUES
      (1,14,'account-a'),(2,14,'account-b');
    INSERT INTO ZICCLOUDSYNCINGOBJECT (Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE2,ZACCOUNT8) VALUES
      (10,15,'folder-a','Inbox',1),(20,15,'folder-b','Inbox',2);
    INSERT INTO ZICCLOUDSYNCINGOBJECT
      (Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE1,ZSNIPPET,ZACCOUNT7,ZFOLDER,ZCREATIONDATE1,ZMODIFICATIONDATE1,ZISPINNED,ZMARKEDFORDELETION)
      VALUES (100,12,'same-native-key','Alpha','A',1,10,100,200,1,0),
             (200,12,'same-native-key','Beta','B',2,20,100,200,0,0);
  `);
  const notes = [...(options.bodyStates ? bodyStateNotes() : []), ...(options.formattedNote ? [formattedNote()] : [])];
  if (notes.length) {
    const note = db.prepare(`INSERT INTO ZICCLOUDSYNCINGOBJECT
      (Z_PK,Z_ENT,ZIDENTIFIER,ZTITLE1,ZSNIPPET,ZACCOUNT7,ZFOLDER,ZNOTEDATA,ZCREATIONDATE1,ZMODIFICATIONDATE1,ZISPINNED,ZMARKEDFORDELETION)
      VALUES (?,12,?,?,?,1,10,?,?,?,0,0)`);
    const data = db.prepare('INSERT INTO ZICNOTEDATA (Z_PK,ZNOTE,ZCRYPTOINITIALIZATIONVECTOR,ZDATA) VALUES (?,?,?,?)');
    db.transaction(() => {
      for (const n of notes) {
        data.run(n.rowId, n.rowId, n.cryptoIv, n.data);
        note.run(n.rowId, n.key, n.title, n.snippet, n.rowId, CREATED_2026_09_28, n.modified);
      }
    })();
  }
  return db;
}

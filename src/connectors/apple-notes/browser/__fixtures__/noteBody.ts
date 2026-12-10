/**
 * Test-only note bodies: a protobuf ENCODER, the mirror image of the decoder in notedata.ts. It builds the gzip of a
 * note's protobuf, the form of the `TextDataEncrypted` field of an iCloud Note record.
 *
 * Fixtures are built here rather than checked in as bytes for two reasons. Real bodies are the user's actual notes,
 * and none of those belong in this repo. And a hand-written hex constant tests only that the decoder still agrees with
 * whatever produced the constant; generating the bytes from the documented wire format means a test failure points at
 * the decoder rather than at a stale fixture.
 *
 *   buildNoteData('Groceries\nmilk')
 *       │
 *       ▼  root { 2: Document }
 *          Document { 2: version varint, 3: Note }      <- varint field 2 is a
 *          Note { 2: text, 5: AttributeRun }               deliberate decoy:
 *       │                                                  same field NUMBER
 *       ▼  gzipSync                                        as Document, wrong
 *   Buffer  (the note body)                                wire TYPE
 *
 * Used by notesWeb.ts (the fixture iCloud Notes service) and the decoder and client tests. Not imported by any
 * production path.
 */
import { gzipSync } from 'node:zlib';

const FIELD_DOCUMENT = 2;
const FIELD_DOCUMENT_VERSION = 2;
const FIELD_NOTE = 3;
const FIELD_NOTE_TEXT = 2;
const FIELD_ATTRIBUTE_RUN = 5;

/** Base-128 varint, low group first. */
function encodeVarint(value: number): Buffer {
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

interface NoteProtobufOptions {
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

/** `buildNoteProtobuf` + gzip — byte-for-byte the shape of a real note body. */
export function buildNoteData(text: string, opts: NoteProtobufOptions = {}): Buffer {
  return gzipSync(buildNoteProtobuf(text, opts));
}

/**
 * Decoder for Apple Notes note bodies — `ZICNOTEDATA.ZDATA`.
 *
 * Until this module landed, the connector shipped `ZICCLOUDSYNCINGOBJECT.ZSNIPPET`
 * as the body. That column is Apple's pre-rendered one-line preview, hard-capped
 * at 255 chars: measured against a live store, 488 notes averaged 33 chars of
 * "body" and not one contained a newline. The real text is in ZDATA.
 *
 *   ZICCLOUDSYNCINGOBJECT.ZNOTEDATA ──┐  (FK, 488/488 join on the live store)
 *                                     ▼
 *                            ZICNOTEDATA.ZDATA   BLOB
 *                                     │
 *                                     ▼  gunzipSync  (every blob is gzip,
 *                                     │               magic 1F 8B 08 00)
 *                            protobuf wire bytes
 *                                     │
 *                                     ▼  field 2 (length-delimited)
 *                            Document submessage
 *                                     │
 *                                     ▼  field 3 (length-delimited)
 *                            Note submessage
 *                                     │
 *                                     ▼  field 2 (length-delimited)
 *                            note text, UTF-8
 *                                     │
 *                                     ▼  sanitize (U+FFFC, C0 controls, EOL)
 *                            ConnectorContent.body
 *
 * WHY A HAND-ROLLED WIRE WALKER. Reaching the text needs exactly three
 * length-delimited field lookups. A protobuf runtime plus a generated
 * descriptor for a schema Apple does not publish (and revises with macOS
 * releases) is a dependency and a build step that buys nothing here: the wire
 * format is self-describing enough to walk. `readVarint` + `findLastSubMessage`
 * below are the whole decoder. If Apple ever moves the text, the fix is a
 * different field path in this file, not a regenerated .proto.
 *
 * KNOWN LIMITATIONS — each one surfaces as a `ContentBodyStatus`, never as a
 * silently empty body:
 *
 *   - Table cells are NOT in the note text field. They live in
 *     `ZICCLOUDSYNCINGOBJECT.ZMERGEABLEDATA1` as a separate blob
 *     (com.apple.notes.table attachments) that this module deliberately does
 *     not decode. A table-only note therefore decodes to near-nothing; the
 *     connector marks those `partial` (see connector.ts).
 *   - Rich-text styling (bold, headings) and checklist done/undone state live
 *     in the AttributeRun/ParagraphStyle submessages at Note field 5, which
 *     this walk skips. Checklist ITEM TEXT survives — it is part of the note
 *     text — only the checked/unchecked bit is lost. Accepted: Brief indexes
 *     and summarizes text, it does not re-render Notes.
 *   - Password-protected notes are encrypted into `ZENCRYPTEDDATA` with the IV
 *     in `ZCRYPTOINITIALIZATIONVECTOR`. Decrypting needs the user's password,
 *     which Brief never asks for; those rows are marked `encrypted`.
 *     (Unverified against real data — the probed store had 0 such rows.)
 */

import { gunzipSync } from 'node:zlib';
import type { ContentBodyStatus } from '../../shared/web/types.js';

export interface DecodedNoteBody {
  /** Decoded, sanitized plain text. Empty string for every non-`ok` status. */
  text: string;
  status: ContentBodyStatus;
}

/** Protobuf field numbers on the path from the root message to the note text. */
const FIELD_DOCUMENT = 2;
const FIELD_NOTE = 3;
const FIELD_NOTE_TEXT = 2;

/** Protobuf wire types. 3/4 (groups) are not emitted by Notes. */
const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH_DELIMITED = 2;
const WIRE_START_GROUP = 3;
const WIRE_END_GROUP = 4;
const WIRE_FIXED32 = 5;

/**
 * Ceiling on inflated size. The largest real note measured 133,959 chars; 32 MB
 * is ~250x that, so the cap only fires on a corrupt or hostile blob, where the
 * alternative is an OOM that takes the whole backfill down. Over the cap the
 * row reports `failed` like any other undecodable blob.
 */
const MAX_INFLATED_BYTES = 32 * 1024 * 1024;

/** U+FFFC OBJECT REPLACEMENT CHARACTER — where a table/image/drawing sat. */
const OBJECT_REPLACEMENT = '\uFFFC';

/**
 * Thrown by the wire walker on bytes that are not a well-formed protobuf
 * (truncated varint, length running past the end of the buffer, a group tag).
 * Never escapes this module — `decodeNoteBody` maps it to `status: 'failed'`.
 */
class WireFormatError extends Error {
  constructor(message: string) {
    super(`NoteStore protobuf: ${message}`);
    this.name = 'WireFormatError';
  }
}

/**
 * Decode one `ZICNOTEDATA` row into body text plus the reason the text is empty
 * when it is. This is the ONLY place a NoteStore row becomes a body, so it is
 * also the only place that decides a `ContentBodyStatus`.
 *
 *   cryptoIv present ────────────▶ encrypted
 *   data null/undefined ─────────▶ not-downloaded  (iCloud has not synced it)
 *   data zero-length ────────────▶ source-empty
 *   otherwise ───────────────────▶ decodeNoteBody(data)
 */
export function decodeNoteRow(row: {
  data: Buffer | Uint8Array | null | undefined;
  cryptoIv: Buffer | Uint8Array | null | undefined;
}): DecodedNoteBody {
  // Order matters: a password-protected note can carry a ZDATA blob that is
  // ciphertext, not gzip. Checking the IV first keeps us from reporting
  // `failed` (a bug someone should look at) for `encrypted` (working as
  // intended, and not fixable without the user's password).
  if (row.cryptoIv && row.cryptoIv.length > 0) {
    return { text: '', status: 'encrypted' };
  }
  return decodeNoteBody(row.data);
}

/**
 * gunzip + walk one `ZDATA` blob. Pure; never throws.
 *
 * `null`/`undefined` is the not-yet-downloaded iCloud case, not an error:
 * `ZICNOTEDATA` had 594 rows to 488 non-null blobs on the probed store, and a
 * body that has never been on this machine is a different thing from a body
 * that failed to decode.
 */
export function decodeNoteBody(zdata: Buffer | Uint8Array | null | undefined): DecodedNoteBody {
  if (zdata === null || zdata === undefined) {
    return { text: '', status: 'not-downloaded' };
  }
  const buf = Buffer.isBuffer(zdata) ? zdata : Buffer.from(zdata);
  if (buf.length === 0) return { text: '', status: 'source-empty' };

  let inflated: Buffer;
  try {
    // Fail fast (and legibly) on anything that is not gzip rather than letting
    // zlib report "incorrect header check" from inside the backfill loop.
    if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
      throw new WireFormatError('ZDATA is not gzip (bad magic)');
    }
    inflated = gunzipSync(buf, { maxOutputLength: MAX_INFLATED_BYTES });
  } catch {
    return { text: '', status: 'failed' };
  }

  let textBytes: Buffer | null;
  try {
    const document = findLastSubMessage(inflated, FIELD_DOCUMENT);
    if (document === null) return { text: '', status: 'failed' };
    const note = findLastSubMessage(document, FIELD_NOTE);
    if (note === null) return { text: '', status: 'failed' };
    textBytes = findLastSubMessage(note, FIELD_NOTE_TEXT);
  } catch {
    return { text: '', status: 'failed' };
  }

  // Structure intact, no text field: a genuinely empty note (title only).
  // Distinct from the `failed` branches above, where the Document/Note
  // submessages themselves were missing — that means the schema moved.
  if (textBytes === null) return { text: '', status: 'source-empty' };

  const { text, hadPlaceholders } = sanitizeNoteText(textBytes.toString('utf8'));
  if (hadPlaceholders) {
    // The note renders content this decoder did not produce (table, image,
    // drawing, scan). Surrounding text survived; the attachment did not.
    return { text, status: 'partial' };
  }
  if (text.length === 0) return { text: '', status: 'source-empty' };
  return { text, status: 'ok' };
}

/**
 * Strip what must never reach the DB, FTS, or an LLM prompt:
 *
 *   U+FFFC       attachment placeholders. A line that was ONLY placeholders
 *                (a bare image or table paragraph) disappears entirely rather
 *                than leaving a blank line behind.
 *   C0 controls  everything except \n and \t. U+0001/U+0002 specifically are
 *                the highlight markers `snippet()` emits in src/db/search.ts,
 *                which the results panel splits on to build <mark> elements —
 *                a body carrying them verbatim would forge highlights.
 *   \r\n, \r,    normalized to \n. Apple emits U+2028 for a soft line break;
 *   U+2028       downstream markdown and FTS both want a real newline.
 *
 * Exported for tests; the connector calls `decodeNoteRow`.
 */
export function sanitizeNoteText(raw: string): {
  text: string;
  hadPlaceholders: boolean;
} {
  const hadPlaceholders = raw.includes(OBJECT_REPLACEMENT);

  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u2028/g, '\n')
    // Control chars in this class are deliberate: C0 minus \n and \t.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');

  const lines: string[] = [];
  for (const line of normalized.split('\n')) {
    if (!line.includes(OBJECT_REPLACEMENT)) {
      lines.push(line.replace(/[ \t]+$/, ''));
      continue;
    }
    const stripped = line
      .split(OBJECT_REPLACEMENT)
      .join('')
      .replace(/[ \t]+$/, '');
    // Placeholder-only line: drop it. Keeping it would leave a blank line
    // where a table used to be, which reads as a paragraph break the note
    // does not actually have.
    if (stripped.trim().length === 0) continue;
    lines.push(stripped);
  }

  const text = lines
    .join('\n')
    // Collapse the blank-line runs that dropped placeholder lines leave behind.
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text, hadPlaceholders };
}

/**
 * Return the payload of the LAST length-delimited field numbered `fieldNumber`
 * at this nesting level, or null when the field is absent.
 *
 * Last-wins is the protobuf rule for a non-repeated field that appears more
 * than once; Apple emits exactly one of each field on this path anyway.
 *
 * Throws WireFormatError on malformed bytes — the caller turns that into
 * `status: 'failed'`.
 */
function findLastSubMessage(buf: Buffer, fieldNumber: number): Buffer | null {
  let pos = 0;
  let found: Buffer | null = null;

  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    // Integer division / modulo rather than >>> 3 and & 7: a tag varint can
    // exceed 32 bits, where JS bitwise operators wrap silently.
    const field = Math.floor(tag.value / 8);
    const wireType = tag.value % 8;

    switch (wireType) {
      case WIRE_VARINT: {
        pos = readVarint(buf, pos).next;
        break;
      }
      case WIRE_FIXED64: {
        pos = requireBytes(buf, pos, 8);
        break;
      }
      case WIRE_LENGTH_DELIMITED: {
        const len = readVarint(buf, pos);
        const start = len.next;
        const end = requireBytes(buf, start, len.value);
        if (field === fieldNumber) found = buf.subarray(start, end);
        pos = end;
        break;
      }
      case WIRE_FIXED32: {
        pos = requireBytes(buf, pos, 4);
        break;
      }
      case WIRE_START_GROUP:
      case WIRE_END_GROUP:
        throw new WireFormatError(`group wire type ${wireType} at offset ${pos}`);
      default:
        throw new WireFormatError(`unknown wire type ${wireType} at offset ${pos}`);
    }
  }
  return found;
}

/** Max bytes in a base-128 varint that still fits a 64-bit field. */
const MAX_VARINT_BYTES = 10;

/**
 * Read a base-128 varint at `pos`. Values are used as tags and lengths only,
 * so they accumulate in a JS number and are capped at Number.MAX_SAFE_INTEGER;
 * anything larger is malformed for our purposes regardless.
 */
function readVarint(buf: Buffer, pos: number): { value: number; next: number } {
  let value = 0;
  let scale = 1;
  for (let i = 0; i < MAX_VARINT_BYTES; i++) {
    const byte = buf[pos + i];
    if (byte === undefined) throw new WireFormatError(`truncated varint at ${pos}`);
    // Multiply instead of shifting: JS bitwise operators are 32-bit and would
    // wrap on the fifth byte.
    value += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) {
      if (!Number.isSafeInteger(value)) {
        throw new WireFormatError(`varint out of range at ${pos}`);
      }
      return { value, next: pos + i + 1 };
    }
    scale *= 128;
  }
  throw new WireFormatError(`varint longer than ${MAX_VARINT_BYTES} bytes at ${pos}`);
}

/** Bounds-check a fixed-size read and return the end offset. */
function requireBytes(buf: Buffer, pos: number, count: number): number {
  if (count < 0) throw new WireFormatError(`negative length at ${pos}`);
  const end = pos + count;
  if (end > buf.length) {
    throw new WireFormatError(`field runs ${end - buf.length} bytes past end`);
  }
  return end;
}

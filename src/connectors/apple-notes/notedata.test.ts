import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { decodeNoteBody, decodeNoteRow, sanitizeNoteText } from './notedata.js';
import {
  buildNoteData,
  buildNoteProtobuf,
  fixed32Field,
  fixed64Field,
  lengthDelimited,
  varintField,
} from './source-fixtures.js';

/**
 * U+FFFC OBJECT REPLACEMENT CHARACTER. Spelled with fromCharCode rather than
 * an escape so the character is unambiguous in the source and in diffs.
 */
const OBJ = String.fromCharCode(0xfffc);
/** The two control chars src/db/search.ts uses as snippet highlight markers. */
const MARK_START = String.fromCharCode(1);
const MARK_END = String.fromCharCode(2);
/** U+2028 LINE SEPARATOR — what Apple Notes emits for a soft line break. */
const LINE_SEPARATOR = String.fromCharCode(0x2028);

describe('decodeNoteBody: the happy path', () => {
  it('decodes a single-line note', () => {
    const result = decodeNoteBody(buildNoteData('Call the plumber'));
    expect(result).toEqual({ text: 'Call the plumber', status: 'ok' });
  });

  it('preserves multi-line structure, including the title line', () => {
    const text = 'Groceries\nmilk\neggs\n\nnot urgent';
    const result = decodeNoteBody(buildNoteData(text));
    expect(result.status).toBe('ok');
    expect(result.text).toBe(text);
    expect(result.text.split('\n').length).toBe(5);
  });

  it('round-trips non-ASCII text (UTF-8, emoji, combining marks)', () => {
    const text = 'Reunión mañana 09:00 — traer café ☕ и документы';
    expect(decodeNoteBody(buildNoteData(text)).text).toBe(text);
  });

  it('decodes a body larger than 100 KB without truncating it', () => {
    // 120k chars: bigger than the 133,959-char maximum measured on the live
    // store is not necessary, but crossing 100 KB exercises multi-byte varint
    // lengths (>16,384 needs three length bytes).
    const text = 'paragraph\n'.repeat(12_000);
    const result = decodeNoteBody(buildNoteData(text));
    expect(result.status).toBe('ok');
    // trim() drops the trailing newline of the last repeat.
    expect(result.text.length).toBe(text.length - 1);
    expect(result.text.startsWith('paragraph\nparagraph')).toBe(true);
  });

  it('skips fields it does not care about, whatever their wire type', () => {
    // Decoys sharing the note-text field NUMBER but not its wire type must not
    // be mistaken for the text.
    const noteExtras = Buffer.concat([
      varintField(2, 99),
      fixed32Field(2, 1234),
      fixed64Field(2, 5678n),
      lengthDelimited(9, Buffer.from('unrelated submessage')),
    ]);
    const result = decodeNoteBody(buildNoteData('real text', { noteExtras }));
    expect(result).toEqual({ text: 'real text', status: 'ok' });
  });
});

describe('decodeNoteBody: empty and missing bodies', () => {
  it('reports not-downloaded for a NULL ZDATA column', () => {
    expect(decodeNoteBody(null)).toEqual({ text: '', status: 'not-downloaded' });
    expect(decodeNoteBody(undefined)).toEqual({ text: '', status: 'not-downloaded' });
  });

  it('reports source-empty for a zero-length blob', () => {
    expect(decodeNoteBody(Buffer.alloc(0))).toEqual({ text: '', status: 'source-empty' });
  });

  it('reports source-empty when the Note carries no text field', () => {
    const data = buildNoteData('', { includeText: false });
    expect(decodeNoteBody(data)).toEqual({ text: '', status: 'source-empty' });
  });

  it('reports source-empty for a text field that is only whitespace', () => {
    expect(decodeNoteBody(buildNoteData('   \n\n  ')).status).toBe('source-empty');
  });

  it('reports failed — not source-empty — when the Note submessage is missing', () => {
    // Structure gone means the schema moved, which someone must look at. That
    // is a different signal from a note that is legitimately empty.
    const data = buildNoteData('ignored', { includeNote: false });
    expect(decodeNoteBody(data)).toEqual({ text: '', status: 'failed' });
  });

  it('reports failed when the Document submessage is missing', () => {
    const data = gzipSync(lengthDelimited(7, Buffer.from('wrong field')));
    expect(decodeNoteBody(data)).toEqual({ text: '', status: 'failed' });
  });
});

describe('decodeNoteBody: malformed input never throws', () => {
  it('reports failed for bytes that are not gzip', () => {
    expect(decodeNoteBody(Buffer.from('plain text, not a blob'))).toEqual({
      text: '',
      status: 'failed',
    });
  });

  it('reports failed for a truncated gzip stream', () => {
    const full = buildNoteData('a note that will be cut in half');
    const truncated = full.subarray(0, Math.floor(full.length / 2));
    expect(decodeNoteBody(truncated)).toEqual({ text: '', status: 'failed' });
  });

  it('reports failed for valid gzip wrapping truncated protobuf', () => {
    const wire = buildNoteProtobuf('the quick brown fox jumps over the lazy dog');
    // Cut inside the note-text payload: the length prefix now promises more
    // bytes than the buffer holds.
    const data = gzipSync(wire.subarray(0, wire.length - 12));
    expect(decodeNoteBody(data)).toEqual({ text: '', status: 'failed' });
  });

  it('reports failed for a truncated varint at the end of the buffer', () => {
    // 0xFF has the continuation bit set and nothing follows it.
    const data = gzipSync(Buffer.from([0xff]));
    expect(decodeNoteBody(data)).toEqual({ text: '', status: 'failed' });
  });

  it('reports failed for a group wire type (3/4), which Notes never emits', () => {
    const data = gzipSync(Buffer.from([(1 << 3) | 3]));
    expect(decodeNoteBody(data)).toEqual({ text: '', status: 'failed' });
  });

  it('reports failed for gzip wrapping random noise', () => {
    const noise = Buffer.alloc(256);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 37 + 11) % 256;
    const result = decodeNoteBody(gzipSync(noise));
    // Either the walk rejects the bytes or it finds no Document. Both are
    // `failed`; what matters is that nothing throws out of the decoder.
    expect(result.status).toBe('failed');
    expect(result.text).toBe('');
  });

  it('accepts a Uint8Array as well as a Buffer', () => {
    const data = buildNoteData('from a Uint8Array');
    const view = new Uint8Array(data);
    expect(decodeNoteBody(view)).toEqual({ text: 'from a Uint8Array', status: 'ok' });
  });
});

describe('decodeNoteBody: attachment placeholders', () => {
  it('strips U+FFFC and reports partial', () => {
    const result = decodeNoteBody(buildNoteData(`Before ${OBJ} after`));
    expect(result.status).toBe('partial');
    expect(result.text).toBe('Before  after');
    expect(result.text.includes(OBJ)).toBe(false);
  });

  it('drops a line that was nothing but placeholders', () => {
    const result = decodeNoteBody(buildNoteData(`Title\n${OBJ}${OBJ}\nAfter the table`));
    expect(result.status).toBe('partial');
    expect(result.text).toBe('Title\nAfter the table');
  });

  it('reports partial with empty text for a note that is only a table', () => {
    // The connector turns this one into a snippet-backed `partial` row; see
    // connector.test.ts. Here we only assert the decoder does not call it `ok`.
    const result = decodeNoteBody(buildNoteData(OBJ));
    expect(result).toEqual({ text: '', status: 'partial' });
  });
});

describe('sanitizeNoteText', () => {
  it('removes C0 control characters, including the FTS highlight markers', () => {
    // src/db/search.ts wraps matches in U+0001/U+0002 and the results panel
    // splits on them to build <mark> elements. A body carrying them verbatim
    // would forge highlights in the UI.
    const raw = `pay ${MARK_START}rent${MARK_END} today`;
    const { text } = sanitizeNoteText(raw);
    expect(text).toBe('pay rent today');
    expect(text.includes(MARK_START)).toBe(false);
    expect(text.includes(MARK_END)).toBe(false);
  });

  it('keeps tabs and newlines', () => {
    expect(sanitizeNoteText('a\tb\nc').text).toBe('a\tb\nc');
  });

  it('normalizes CRLF, CR and U+2028 to newlines', () => {
    expect(sanitizeNoteText('a\r\nb\rc' + LINE_SEPARATOR + 'd').text).toBe('a\nb\nc\nd');
  });

  it('trims trailing whitespace per line and collapses blank-line runs', () => {
    expect(sanitizeNoteText('a   \n\n\n\nb').text).toBe('a\n\nb');
  });

  it('reports hadPlaceholders only when a placeholder was present', () => {
    expect(sanitizeNoteText('clean').hadPlaceholders).toBe(false);
    expect(sanitizeNoteText(`dirty ${OBJ}`).hadPlaceholders).toBe(true);
  });
});

describe('decodeNoteRow', () => {
  it('reports encrypted when a crypto IV is present, without touching the data', () => {
    // Synthetic: the probed store had 0 password-protected notes, so this path
    // cannot be verified against real data. The IV column being non-null is
    // the documented marker, and the blob alongside it is ciphertext, not
    // gzip — so `failed` would be the wrong (and alarming) report.
    const result = decodeNoteRow({
      data: Buffer.from('not gzip, this is ciphertext'),
      cryptoIv: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
    });
    expect(result).toEqual({ text: '', status: 'encrypted' });
  });

  it('reports encrypted even when the data column is NULL', () => {
    const result = decodeNoteRow({ data: null, cryptoIv: Buffer.from([0xab]) });
    expect(result.status).toBe('encrypted');
  });

  it('ignores a zero-length IV (not a protected note)', () => {
    const result = decodeNoteRow({
      data: buildNoteData('unprotected'),
      cryptoIv: Buffer.alloc(0),
    });
    expect(result).toEqual({ text: 'unprotected', status: 'ok' });
  });

  it('delegates to decodeNoteBody when there is no IV', () => {
    expect(decodeNoteRow({ data: null, cryptoIv: null }).status).toBe('not-downloaded');
    expect(decodeNoteRow({ data: buildNoteData('hello'), cryptoIv: null })).toEqual({
      text: 'hello',
      status: 'ok',
    });
  });
});

/**
 * The inflate ceiling. `MAX_INFLATED_BYTES` (32 MB) exists so a corrupt or
 * hostile ZDATA blob cannot OOM the backfill worker — the largest real note
 * measured 133,959 chars, so the cap only ever fires on garbage. Untested
 * until now, which meant a regression (dropping `maxOutputLength`) would have
 * been invisible.
 */
describe('decodeNoteBody: the inflate ceiling', () => {
  it('reports failed for a blob that inflates past the cap instead of OOMing', () => {
    // 40 MB of zeros gzips to ~40 KB, so this is a compression bomb in the
    // shape a corrupt blob would take. Over the 32 MB ceiling → failed.
    const bomb = gzipSync(Buffer.alloc(40 * 1024 * 1024));
    expect(decodeNoteBody(bomb)).toEqual({ text: '', status: 'failed' });
  });

  it('still decodes a large but in-bounds note', () => {
    const big = 'x'.repeat(200_000);
    const result = decodeNoteBody(buildNoteData(big));
    expect(result.status).toBe('ok');
    expect(result.text).toHaveLength(200_000);
  });
});

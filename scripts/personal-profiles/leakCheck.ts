/**
 * The leak check of the personal test profiles (add-personal-test-profiles design D9). It runs after the rewrite and
 * the rebuild, before the freeze.
 *
 * 1. `collectLeakNeedles` reads the SOURCE through a database handle that the caller opened on a COPY of the source
 *    (the routine never opens a profile itself here). It collects every distinct text value of each `pseudonym`
 *    column, and a sample of distinct long words of the `text` columns.
 * 2. `searchFixture` searches the fixture directory for those values in two passes:
 *    - The raw pass reads the bytes of every file: the database file (so free pages and the bytes of deleted rows
 *      count), the data folders, `preferences.json` and `storage-maintenance.json`. It reads each file once, in chunks
 *      that overlap by the longest form, and finds all forms in one pass: each form is filed under one fixed-length
 *      window of its bytes, and a rolling hash of each window of the file is looked up in a bit filter, then in the
 *      table of windows.
 *    - The SQLite pass reads every value of every table of the fixture database through SQLite, which joins the parts
 *      of a long value. In the file, SQLite splits a long value over overflow pages, and each overflow page starts
 *      with a 4-byte pointer to the next one, so the raw pass can miss a value across a page boundary. Free pages are
 *      covered by the raw pass only. Virtual tables are not read; their shadow tables are, but not the index blobs of
 *      an FTS5 table (`<name>_data`, `<name>_idx`): a term there follows the shared prefix of the term before it, and
 *      the terms come from the fixture's own text columns, which the pass reads.
 *    The division of work between the two passes in the database file (pagePlaces gives the area of each find):
 *    - A raw find in a live b-tree page (a table or index page, leaf or interior, and every byte of a page of the
 *      schema table) is no evidence by itself: record headers and the fields of a record touch each other there, so
 *      its byte neighbours say nothing. It counts only when the SQLite pass finds the same value as a whole word in a
 *      value of that table (for an index page: of the indexed table; for the schema table: in the `name`,
 *      `tbl_name` or `sql` of sqlite_master, which the `schema` exclusion then judges). The same holds for a find in
 *      an overflow page that touches the page pointer at its start or the end of the page. The report counts the
 *      raw finds that the SQLite pass did not confirm as `unconfirmed`.
 *    - A raw find is evidence by itself in a free-list page, in the freed space of a page (between the cell pointers
 *      and the cells, and the free blocks: `deleted`), in the bytes of an overflow page that no value holds
 *      (`overflow`), after the last page, and in every other file (`-wal` and `-journal` files included). In freed
 *      bytes the word rule cannot know where a field starts: a letter or digit next to the find whose other side is
 *      no text is taken as a record header byte (wordTouches), and StaleCopies drops such a find only when the
 *      longer word that the letter would make is in a live value of the table of the page (a stale copy of a live
 *      row). A find that is a whole word by the strict rule is never dropped.
 *    Both passes compare without regard to the case of the letters A to Z (so `Name@Example.com` finds
 *    `name@example.com`; this also makes upper and lower hexadecimal digits equal).
 * 3. The report gives, for each find, where it is (a fixture table, `free pages`, or the top folder of a file), and the
 *    source table, column and class of the value. It never holds a value. A find in a page of an index counts for the
 *    table of the index (an index holds copies of its table's values).
 * 4. With `details`, the search also returns one LeakDetail per value and place: the value, the form that matched,
 *    the byte offset (raw pass) or the row and column (SQLite pass), and 48 bytes of context on each side. These hold
 *    source values: `writeLeakDetails` writes them with mode 0600 for the contributor only, and
 *    `formatLeakAggregate` gives the counts by place without a value.
 *
 * A value is no evidence when the fixture holds the same text for a reason that does not come from the source. Each
 * such value is searched for, but its finds do not count, and the report counts it by reason (`skipped`):
 * - `schema`: the value is in the text of the fixture's own schema (`sqlite_schema`: table, column and index names,
 *   trigger and view bodies), also in the bytes of a schema record (the root page number touches the SQL).
 * - `settings`: a word of a `text` column that is a key or a value of a setting of the fixture's `preferences.json`
 *   that the settings rule keeps (anonymize.ts fixturePreferences: known settings, values that are words of the app).
 * - `keep-value`: a word of a `text` column that is in a value of a `keep` column of the SOURCE (those values are kept
 *   on purpose and reviewed with `--list-keep`), or in a JSON code value that the JSON rule keeps (shapeText.ts
 *   keptJsonValue).
 * - `kept-vocabulary`: the value is in the markup and CSS words that the text rule keeps (shapeText.ts
 *   KEPT_MARKUP_WORDS, CSS_PROPERTIES, CSS_KEYWORDS) or in a link scheme that the link rule keeps (pseudonym.ts).
 * - `generated-file`: the value is in a file that the file rule generates (files.ts), made once per run from small
 *   samples of each file type (`generatedFileSamples`): the structure words of PDF, iCalendar, vCard and image files,
 *   and the filler word of an image (files.ts FILLER_WORD) with any letter of the next byte after it.
 *
 * Whole words: a form whose first (last) character is a letter, a digit or `_` matches only where no such character
 * touches it on that side (in the encoding of the form: UTF-8 with letters outside ASCII, or UTF-16). A word inside a
 * longer word (`importa` in `important`) is a different word. The exclusions compare in the same way. A base64 form is
 * cut from inside a longer run and has no edges. In the pages of the database a letter or digit next to a value can
 * be the last byte of a record header or of a page pointer: it counts as part of a word only when the character
 * beyond it is text too.
 *
 * The forms of each checked value (`needleForms`), each cut to MAX_NEEDLE_BYTES and with at least WINDOW bytes:
 * - the text as UTF-8, UTF-16LE and UTF-16BE; a value with a non-ASCII letter also as its NFC and NFD forms, in lower
 *   case and in upper case (Unicode case mapping);
 * - percent-encoding of the UTF-8 bytes of `@`, `+`, the space and the non-ASCII letters (a space as `%20` or `+`),
 *   and `encodeURIComponent`;
 * - HTML entities of `@` and of the non-ASCII letters: decimal (`&#64;`), hexadecimal (`&#x40;`) and named
 *   (`&commat;`, `&eacute;` for the Latin-1 letters). Each form encodes all of them, only `@`, or only the letters;
 * - JSON `\uXXXX` escapes of `@` and of the non-ASCII UTF-16 code units, with the same three choices;
 * - quoted-printable (`=C3=A9`) of the non-ASCII bytes and of `=`, also with `_` for a space (an encoded header word);
 * - base64 of the UTF-8 bytes (standard alphabet) at each of the three byte alignments. Only the characters that the
 *   value's bytes alone decide count (the middle part): at alignment 0, 1 and 2 the first 0, 2 and 3 characters of
 *   the encoding mix in the bytes before the value, and the last characters mix in the bytes after it. The form is a
 *   segment of BASE64_SEGMENT characters of that middle part, so a value needs about 10 bytes or more. A middle part
 *   long enough for 2 segments gives 2, so a MIME line break (every 76 characters) can split at most one of them.
 * Not covered: a value that is encoded twice, a mix of two encodings in one value, hexadecimal entities with leading
 * zeros, and a quoted-printable soft line break inside a value.
 *
 * Phone numbers (`addPhoneForms`): a value that the pseudonym rule of its column treats as a phone number (a phone
 * column or identity, a number in a name, handle, label or auto column, the number of a WhatsApp phone address) is
 * also checked as stored, without separators, as its national number and in its national format, when the form has at
 * least MIN_PHONE_DIGITS digits; a shorter form counts as `short-number`. These forms match only a whole run of digits
 * (no digit just before or after), because shorter digit strings occur by chance inside time stamps, hashes and ids.
 *
 * The rule for which values are checked (each skipped value is counted by reason):
 * - `short`: fewer than MIN_NEEDLE_CHARS characters. Such values occur by chance in any large file.
 * - `short-number`: only digits and separators with fewer than MIN_DIGITS digits (a provider's history id, a size).
 * - `repeat`: fewer than MIN_DISTINCT_CHARS distinct characters (`kkkkkkk`): no information, and generated images
 *   hold such runs.
 * - `id`: a random UUID. Brief and the providers make these at random; they say nothing about a person.
 * - `kept`: a value that the pseudonym rule itself keeps (a Brief id in an identity column, a system mail label), or
 *   one that the opaque rule keeps in any column (an id made only of structural parts, pseudonym.ts
 *   PROVIDER_CONSTANTS). Checking it would fail every build.
 * - `common`: one word that is in the common-word list: the lowercase entries of the system word list
 *   (`/usr/share/dict/words` when it exists), STRUCTURE_WORDS, and the words of the source's schema, of its `keep`
 *   columns and of the keys of its JSON columns. These words occur in the fixture by design.
 * - `fake-form`: a value whose letters the fake-text rule can make (pseudonym.ts syllableWord: consonants and vowels in
 *   turn) with fewer than FAKE_FORM_LETTERS letters. Fake text holds millions of such words, so a real name of this
 *   form (`Marina`) would match by chance.
 * - `limit`: the per-column and word limits of NeedleLimits; the report counts the columns that reached the limit.
 * Words of `text` columns: every row of each `text` column is read, and each distinct word with at least
 * MIN_WORD_LETTERS letters is a candidate, up to `wordsPerColumn` distinct words of one column. At most `words` words
 * are checked in all, in the order of the tables and columns; the rest count as `limit`. A JSON column that reaches
 * its limit is still read to its end for its keys (common words, because the JSON rule keeps them). A word of only the
 * letters a to f (a hexadecimal part of an id) is skipped as `short`.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import Database from 'better-sqlite3';
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import sharp from 'sharp';
import type { Db } from '../../src/db/index';
import { fixturePreferences } from './anonymize';
import { isDerivedTable, resolveColumn, schemaTables, type ColumnRule } from './columnClasses';
import { DATABASE_FILE } from './copy';
import { FILLER_WORD, generateFile } from './files';
import { KEPT_URL_SCHEMES, PROVIDER_CONSTANTS, Pseudonymizer, looksLikePhoneNumber } from './pseudonym';
import { CSS_KEYWORDS, CSS_PROPERTIES, KEPT_MARKUP_WORDS, keptJsonValue } from './shapeText';

export const MIN_NEEDLE_CHARS = 6;
export const MIN_DIGITS = 10;
/**
 * The fewest digits of a phone form (addPhoneForms); such a form matches only a whole run of digits. A shorter digit
 * run (a local number, a provider's history id) occurs by chance in every hash and id of a large file.
 */
export const MIN_PHONE_DIGITS = 10;
export const MIN_WORD_LETTERS = 7;
export const FAKE_FORM_LETTERS = 10;
/** A value with fewer distinct characters (`kkkkkkk`, `aaaaaa`) says nothing and occurs in generated images. */
export const MIN_DISTINCT_CHARS = 3;
/** The longest needle in bytes: a longer value is searched by its first bytes. */
export const MAX_NEEDLE_BYTES = 128;
/** The window that files a needle; every needle form has at least this many bytes. */
const WINDOW = 6;
/** The characters of one base64 segment: 12 characters hold 72 bits of the value. */
export const BASE64_SEGMENT = 12;
const BASE64_SEGMENTS = 2;
const FILTER_BITS = 28;
const DEFAULT_CHUNK_BYTES = 8 * 1024 * 1024;
const SYSTEM_WORDS = '/usr/share/dict/words';

/** The distinct values read from one `keep` column for the `keep-value` rule. */
const KEEP_VALUES_PER_COLUMN = 50_000;
/** The JSON code values kept for the `keep-value` rule. */
const MAX_JSON_KEPT = 200_000;
/** The bytes of context on each side of a find in the details. */
const CONTEXT_BYTES = 48;
/** The file of the details in the owned root. */
export const LEAK_DETAILS_FILE = 'leak-details.jsonl';

/** Words of markup and file types that a fixture holds by design (the fonts come from shapeText.ts KEPT_FONTS). */
const STRUCTURE_WORDS = [
  'blockquote',
  'nbsp',
  'charset',
  'utf-8',
  'octet-stream',
  'multipart',
  'application',
  'attachment',
  'attachments',
  'unsubscribe',
  'noreply',
  'no-reply',
  'mailto',
];

export interface NeedleLimits {
  /** Distinct values read from one pseudonym column. */
  valuesPerColumn: number;
  /** Distinct candidate words read from one text column (all its rows are read until then). */
  wordsPerColumn: number;
  /** Checked words in all. */
  words: number;
}
const DEFAULT_LIMITS: NeedleLimits = { valuesPerColumn: 200_000, wordsPerColumn: 100_000, words: 400_000 };

/** The reasons for which a value that was searched for is no evidence (see the module comment). */
export const EXCLUSION_REASONS = ['schema', 'keep-value', 'kept-vocabulary', 'generated-file', 'settings'] as const;
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];
export const SKIP_REASONS = [
  'short',
  'short-number',
  'repeat',
  'id',
  'kept',
  'common',
  'fake-form',
  'limit',
  ...EXCLUSION_REASONS,
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];
const noSkips = (): Record<SkipReason, number> =>
  Object.fromEntries(SKIP_REASONS.map((reason) => [reason, 0])) as Record<SkipReason, number>;

/** The form of a value that matched: the text, or one of its encodings, or a phone form (a whole digit run). */
export const FORM_KINDS = [
  'plain',
  'utf16le',
  'utf16be',
  'url',
  'entity',
  'json',
  'quoted-printable',
  'base64',
  'phone',
  'phone-utf16le',
  'phone-utf16be',
] as const;
export type FormKind = (typeof FORM_KINDS)[number];
const FORM = Object.fromEntries(FORM_KINDS.map((kind, i) => [kind, i])) as Record<FormKind, number>;

export interface NeedleOptions {
  /** The fixture key (design D5): the `kept` rule asks the pseudonym rule with it. */
  key: Buffer;
  /** The phone region of the pseudonym rule; default US. */
  region?: string;
  /** The common words (lowercase). Default: the system word list when it exists. Tests give a fixed list. */
  dictionary?: ReadonlySet<string>;
  limits?: Partial<NeedleLimits>;
  say?: (line: string) => void;
}

export interface NeedleOrigin {
  table: string;
  column: string;
  class: 'pseudonym' | 'text';
}

export interface LeakFind extends NeedleOrigin {
  /** `database: <table>`, `database: free pages`, or the top folder or file name under the fixture. */
  location: string;
  /** Distinct values of this origin found there. */
  values: number;
}

export interface LeakReport {
  passed: boolean;
  checked: number;
  skipped: Record<SkipReason, number>;
  /** Columns whose values reached the per-column limit. */
  columnsAtLimit: number;
  searched: { files: number; bytes: number };
  /**
   * Raw finds in the live records of the database that the SQLite pass did not find in that table: bytes of two
   * fields, a record header or a page pointer next to each other. They do not count (see the module comment).
   */
  unconfirmed: number;
  finds: LeakFind[];
  /** With the `details` option: one entry per value and place. These hold source values. */
  details?: LeakDetail[];
}

/** One value at one place (see the module comment). For the contributor's eyes only: it holds the value. */
export interface LeakDetail {
  value: string;
  /** `table.column` of the source value. */
  origin: string;
  /** The table and column of the source value. */
  originTable: string;
  originColumn: string;
  class: 'pseudonym' | 'text';
  form: FormKind;
  /** The place as the report names it: `database: <table>`, `database: free pages`, or a top folder or file. */
  place: string;
  /** The pass that found it; `both`: the raw pass, and the SQLite pass gave the row, column and context. */
  pass: 'raw' | 'sqlite' | 'both';
  /** Raw pass: the file below the fixture and the byte offset of the find in it. */
  file?: string;
  offset?: number;
  /**
   * Raw pass in the database: `free` (a free page), `deleted` (the free space of a live page: bytes of deleted rows)
   * or `live` (a live record, which the SQLite pass confirmed).
   */
  area?: PageArea;
  /** The fixture table of a find in the database (the table of the page, or of the row of the SQLite pass). */
  table?: string;
  /** SQLite pass: the rowid (null for a table without rowid) and the column of the value that holds the find. */
  rowid?: number | string | null;
  column?: string;
  before: string;
  match: string;
  after: string;
  /** Set when the value is no evidence: the finds of the value do not count. */
  excluded?: ExclusionReason;
}

export interface SearchOptions {
  chunkBytes?: number;
  say?: (line: string) => void;
  /** Collect the LeakDetail entries (they hold source values). */
  details?: boolean;
  /** The generated file samples (`generatedFileSamples`): text that the file rule makes, for `generated-file`. */
  generated?: readonly Buffer[];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS_ONLY_RE = /^[\d\s()+.\-/]+$/;
const LETTER_RUN_RE = /\p{L}[\p{L}\p{M}]*/gu;
const FAKE_CONSONANTS = 'bcdfghjklmnprstvz';
const FAKE_VOWELS = 'aeiou';

/** True when the letters of `run` alternate between the fake-text consonants and vowels (pseudonym.ts). */
function fakeRun(run: string): boolean {
  const lower = run.toLowerCase();
  if (!/^[a-z]+$/.test(lower)) return false;
  let vowel = FAKE_VOWELS.includes(lower[0]!);
  for (const char of lower) {
    if (!(vowel ? FAKE_VOWELS : FAKE_CONSONANTS).includes(char)) return false;
    vowel = !vowel;
  }
  return true;
}

/** True when the fake-text rule can make every letter run of `value` and the value has few letters. */
function fakeForm(value: string): boolean {
  if (/[\d@]/.test(value)) return false;
  const runs = value.match(LETTER_RUN_RE) ?? [];
  const letters = runs.reduce((sum, run) => sum + run.length, 0);
  return runs.length > 0 && letters < FAKE_FORM_LETTERS && runs.every(fakeRun);
}

const FOLD = new Uint8Array(256).map((_, byte) => (byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte));
function fold(bytes: Buffer): Buffer {
  for (let i = 0; i < bytes.length; i++) bytes[i] = FOLD[bytes[i]!]!;
  return bytes;
}

/** The text encoding of a form, for the digit-run check: bytes, UTF-16LE or UTF-16BE. */
const ENCODING_BYTES = 0;
const ENCODING_LE = 1;
const ENCODING_BE = 2;
/** A form that matches only a whole run of digits. */
const BOUNDED = 4;
/** A form whose first (last) character is a letter, a digit or `_`: no such character may touch it on that side. */
const LEFT_EDGE = 1 << 8;
const RIGHT_EDGE = 1 << 9;
/** The bytes that the edge check of a form reads beyond the form: one UTF-8 character. */
const EDGE_BYTES = 4;

const WORD_CHAR_RE = /^[\p{L}\p{N}\p{M}_]$/u;
const isAsciiWord = (byte: number): boolean =>
  (byte >= 0x30 && byte <= 0x39) || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x41 && byte <= 0x5a) || byte === 0x5f;

/** The code point of the UTF-8 character that starts at `at`, or -1 when the bytes there are no whole character. */
function utf8At(buffer: Buffer, at: number, end: number): number {
  const lead = buffer[at]!;
  const length = lead >= 0xf0 && lead <= 0xf7 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 0;
  if (length === 0 || lead > 0xf7 || at + length > end) return -1;
  let code = lead & (0xff >> (length + 1));
  for (let i = 1; i < length; i++) {
    const next = buffer[at + i]!;
    if ((next & 0xc0) !== 0x80) return -1;
    code = (code << 6) | (next & 0x3f);
  }
  return code;
}

/**
 * The length in bytes of the character of `encoding` that starts at `at` (`after`) or ends at `at` (before) when it is
 * a letter, a digit or `_`; else 0. Bytes that are no whole character (binary data, a page pointer) are no word
 * character.
 */
function wordCharLength(buffer: Buffer, at: number, end: number, encoding: number, after: boolean): number {
  if (encoding !== ENCODING_BYTES) {
    const from = after ? at : at - 2;
    if (from < 0 || from + 2 > end) return 0;
    const unit = encoding === ENCODING_LE ? buffer.readUInt16LE(from) : buffer.readUInt16BE(from);
    if (unit < 0x80) return isAsciiWord(unit) ? 2 : 0;
    // Only the Latin, Greek and Cyrillic letters: any two bytes of binary data read as a UTF-16 unit, and a third of
    // all units are letters of other scripts, so a wider test would miss forms next to binary data.
    return unit < 0x530 && WORD_CHAR_RE.test(String.fromCharCode(unit)) ? 2 : 0;
  }
  if (after) {
    if (at >= end) return 0;
    if (buffer[at]! < 0x80) return isAsciiWord(buffer[at]!) ? 1 : 0;
    const code = utf8At(buffer, at, end);
    return code >= 0 && WORD_CHAR_RE.test(String.fromCodePoint(code))
      ? Buffer.byteLength(String.fromCodePoint(code))
      : 0;
  }
  if (at <= 0) return 0;
  if (buffer[at - 1]! < 0x80) return isAsciiWord(buffer[at - 1]!) ? 1 : 0;
  for (let start = at - 2; start >= Math.max(0, at - 4); start--)
    if ((buffer[start]! & 0xc0) === 0xc0) {
      const code = utf8At(buffer, start, at);
      return code >= 0 &&
        start + Buffer.byteLength(String.fromCodePoint(code)) === at &&
        WORD_CHAR_RE.test(String.fromCodePoint(code))
        ? at - start
        : 0;
    }
  return 0;
}

/** True when a letter, a digit or `_` touches a form at `at`, on its left side or (`after`) on its right side. */
function wordTouches(
  buffer: Buffer,
  at: number,
  end: number,
  encoding: number,
  after: boolean,
  binary = false,
): boolean {
  const length = wordCharLength(buffer, at, end, encoding, after);
  if (length === 0) return false;
  // In the pages of the database a letter or digit next to a value can be the last byte of a record header (a serial
  // type) or of a page pointer. When the character beyond it is no text, the raw pass takes the find, and
  // searchFixture judges it again with the strict rule (ambiguousFind).
  if (!binary || encoding !== ENCODING_BYTES) return true;
  return textCharAt(buffer, after ? at + length : at - length, end, after);
}

/** True when the UTF-8 character that starts at `at` (`after`) or ends at `at` is text: printable, or a whole letter. */
function textCharAt(buffer: Buffer, at: number, end: number, after: boolean): boolean {
  const printable = (byte: number): boolean =>
    byte === 9 || byte === 10 || byte === 13 || (byte >= 0x20 && byte < 0x7f);
  if (after) {
    if (at >= end) return true;
    return buffer[at]! < 0x80 ? printable(buffer[at]!) : utf8At(buffer, at, end) >= 0;
  }
  if (at <= 0) return true;
  if (buffer[at - 1]! < 0x80) return printable(buffer[at - 1]!);
  for (let start = at - 2; start >= Math.max(0, at - 4); start--)
    if ((buffer[start]! & 0xc0) === 0xc0) {
      const code = utf8At(buffer, start, at);
      return code >= 0 && start + Buffer.byteLength(String.fromCodePoint(code)) === at;
    }
  return false;
}

/** The named HTML entities of the Latin-1 letters, by lower-case letter (the search ignores the case of A to Z). */
const LATIN1_ENTITIES: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ['à', 'agrave'],
    ['á', 'aacute'],
    ['â', 'acirc'],
    ['ã', 'atilde'],
    ['ä', 'auml'],
    ['å', 'aring'],
    ['æ', 'aelig'],
    ['ç', 'ccedil'],
    ['è', 'egrave'],
    ['é', 'eacute'],
    ['ê', 'ecirc'],
    ['ë', 'euml'],
    ['ì', 'igrave'],
    ['í', 'iacute'],
    ['î', 'icirc'],
    ['ï', 'iuml'],
    ['ð', 'eth'],
    ['ñ', 'ntilde'],
    ['ò', 'ograve'],
    ['ó', 'oacute'],
    ['ô', 'ocirc'],
    ['õ', 'otilde'],
    ['ö', 'ouml'],
    ['ø', 'oslash'],
    ['ù', 'ugrave'],
    ['ú', 'uacute'],
    ['û', 'ucirc'],
    ['ü', 'uuml'],
    ['ý', 'yacute'],
    ['þ', 'thorn'],
    ['ß', 'szlig'],
    ['ÿ', 'yuml'],
  ].map(([letter, name]) => [letter, `&${name};`]),
);

const isNonAscii = (char: string): boolean => char.codePointAt(0)! > 0x7f;
const hex = (byte: number): string => byte.toString(16).padStart(2, '0');
const utf8Escape = (char: string, mark: string): string =>
  [...Buffer.from(char, 'utf8')].map((byte) => `${mark}${hex(byte)}`).join('');

/** `value` with each character that `pick` chooses replaced by `encode(char)`. */
function encodeSome(value: string, pick: (char: string) => boolean, encode: (char: string) => string): string {
  let out = '';
  for (const char of value) out += pick(char) ? encode(char) : char;
  return out;
}

/** The three choices of an escape form: `@` and the non-ASCII letters, only `@`, only the non-ASCII letters. */
const ESCAPE_CHOICES: ReadonlyArray<(char: string) => boolean> = [
  (char) => char === '@' || isNonAscii(char),
  (char) => char === '@',
  isNonAscii,
];

/** The base64 segments of `bytes` at the three byte alignments (see the module comment). */
function base64Segments(bytes: Buffer): string[] {
  const out: string[] = [];
  for (let align = 0; align < 3; align++) {
    const encoded = Buffer.concat([Buffer.alloc(align), bytes]).toString('base64');
    const first = Math.ceil((align * 8) / 6);
    const end = Math.floor(((align + bytes.length) * 8) / 6);
    for (let s = 0; s < BASE64_SEGMENTS; s++) {
      const from = first + s * BASE64_SEGMENT;
      if (from + BASE64_SEGMENT > end) break;
      out.push(encoded.slice(from, from + BASE64_SEGMENT));
    }
  }
  return out;
}

/**
 * The search forms of a value (see the module comment), folded and cut to MAX_NEEDLE_BYTES. The first form is the
 * UTF-8 form of the value as it is. `encoded` false gives only the text forms (the phone forms).
 */
function needleForms(
  value: string,
  encoded: boolean,
): Array<{ bytes: Buffer; encoding: number; kind: number; cut: boolean }> {
  const out = new Map<string, { bytes: Buffer; encoding: number; kind: number; cut: boolean }>();
  let kind: number = FORM.plain;
  const push = (bytes: Buffer, encoding: number): void => {
    const form = fold(bytes.subarray(0, MAX_NEEDLE_BYTES));
    const key = form.toString('latin1');
    const formKind = encoding === ENCODING_LE ? FORM.utf16le : encoding === ENCODING_BE ? FORM.utf16be : kind;
    const cut = bytes.length > MAX_NEEDLE_BYTES;
    if (form.length >= WINDOW && !out.has(key)) out.set(key, { bytes: form, encoding, kind: formKind, cut });
  };
  const text = (variant: string): void => {
    push(Buffer.from(variant, 'utf8'), ENCODING_BYTES);
    const le = Buffer.from(variant, 'utf16le');
    push(Buffer.from(le), ENCODING_LE);
    push(le.swap16(), ENCODING_BE);
  };
  const nonAscii = /[^\x00-\x7f]/.test(value);
  const variants = [value];
  if (nonAscii)
    for (const cased of [value, value.toLowerCase(), value.toUpperCase()])
      for (const variant of [cased, cased.normalize('NFC'), cased.normalize('NFD')])
        if (!variants.includes(variant)) variants.push(variant);
  for (const variant of variants) text(variant);
  if (!encoded) return [...out.values()];

  const ascii = (form: string): void => push(Buffer.from(form, 'latin1'), ENCODING_BYTES);
  // Percent-encoding.
  kind = FORM.url;
  const urlChar = (char: string): boolean => char === '@' || char === '+' || char === ' ' || isNonAscii(char);
  ascii(encodeSome(value, urlChar, (char) => utf8Escape(char, '%')));
  ascii(encodeSome(value, urlChar, (char) => (char === ' ' ? '+' : utf8Escape(char, '%'))));
  ascii(encodeURIComponent(value));
  // HTML entities and JSON escapes.
  if (value.includes('@') || nonAscii)
    for (const pick of ESCAPE_CHOICES) {
      kind = FORM.entity;
      push(
        Buffer.from(
          encodeSome(value, pick, (char) => `&#${char.codePointAt(0)};`),
          'utf8',
        ),
        ENCODING_BYTES,
      );
      const hexEntity = (char: string): string => `&#x${char.codePointAt(0)!.toString(16)};`;
      push(Buffer.from(encodeSome(value, pick, hexEntity), 'utf8'), ENCODING_BYTES);
      const named = (char: string): string =>
        char === '@' ? '&commat;' : (LATIN1_ENTITIES[char.toLowerCase()] ?? `&#${char.codePointAt(0)};`);
      push(Buffer.from(encodeSome(value, pick, named), 'utf8'), ENCODING_BYTES);
      const json = (char: string): string =>
        [...char].map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
      kind = FORM.json;
      push(Buffer.from(encodeSome(value, pick, json), 'utf8'), ENCODING_BYTES);
    }
  // Quoted-printable, also as an encoded header word (`_` for a space).
  if (nonAscii) {
    kind = FORM['quoted-printable'];
    const qp = (char: string): boolean => char === '=' || isNonAscii(char);
    ascii(encodeSome(value, qp, (char) => utf8Escape(char, '=')));
    ascii(
      encodeSome(
        value,
        (char) => qp(char) || char === ' ',
        (char) => (char === ' ' ? '_' : utf8Escape(char, '=')),
      ),
    );
  }
  kind = FORM.base64;
  for (const segment of base64Segments(Buffer.from(value, 'utf8'))) ascii(segment);
  return [...out.values()];
}

const HASH_BASE = 0x01000193;
let windowFactor = 1;
for (let i = 1; i < WINDOW; i++) windowFactor = Math.imul(windowFactor, HASH_BASE);

function windowHash(bytes: Buffer, at: number): number {
  let h = 0;
  for (let i = 0; i < WINDOW; i++) h = (Math.imul(h, HASH_BASE) + bytes[at + i]!) | 0;
  return h;
}

/** An open-addressing table of window hashes and the number of forms filed under each. Typed arrays only. */
class WindowTable {
  bits = 16;
  keys = new Int32Array(1 << 16);
  counts = new Int32Array(1 << 16);
  used = new Uint8Array(1 << 16);
  size = 0;

  slot(key: number): number {
    const mask = (1 << this.bits) - 1;
    let i = Math.imul(key, 0x9e3779b1) >>> (32 - this.bits);
    while (this.used[i] === 1 && this.keys[i] !== key) i = (i + 1) & mask;
    return i;
  }
  count(key: number): number {
    const i = this.slot(key);
    return this.used[i] === 1 ? this.counts[i]! : 0;
  }
  increment(key: number): void {
    if ((this.size + 1) * 2 > 1 << this.bits) this.grow();
    const i = this.slot(key);
    if (this.used[i] === 0) {
      this.used[i] = 1;
      this.keys[i] = key;
      this.size++;
    }
    this.counts[i]!++;
  }
  private grow(): void {
    const { keys, counts, used } = this;
    this.bits++;
    this.keys = new Int32Array(1 << this.bits);
    this.counts = new Int32Array(1 << this.bits);
    this.used = new Uint8Array(1 << this.bits);
    for (let i = 0; i < used.length; i++)
      if (used[i] === 1) {
        const j = this.slot(keys[i]!);
        this.used[j] = 1;
        this.keys[j] = keys[i]!;
        this.counts[j] = counts[i]!;
      }
  }
}

function grown<T extends Int32Array | Uint16Array | Uint8Array>(array: T, size: number): T {
  if (size <= array.length) return array;
  const next = new (array.constructor as new (length: number) => T)(Math.max(size, array.length * 2));
  next.set(array);
  return next;
}

/** True when the unit of `encoding` at `at` is an ASCII digit. */
function digitAt(buffer: Buffer, at: number, end: number, encoding: number): boolean {
  if (at < 0) return false;
  if (encoding === ENCODING_BYTES) return at < end && buffer[at]! >= 0x30 && buffer[at]! <= 0x39;
  if (at + 1 >= end) return false;
  const [digit, zero] = encoding === ENCODING_LE ? [buffer[at]!, buffer[at + 1]!] : [buffer[at + 1]!, buffer[at]!];
  return zero === 0 && digit >= 0x30 && digit <= 0x39;
}

/** A find: the byte offset and the form that matched. */
interface Find {
  offset: number;
  form: number;
}
/** Finds of one file or table: needle number -> finds (a few per needle are enough to place them). */
type FileFinds = Map<number, Find[]>;
/** The form kind is in the flags of a form, above the encoding and BOUNDED bits and below the edge bits. */
const KIND_SHIFT = 3;
const KIND_MASK = 0x1f;

/**
 * The checked values: each one's forms, filed for the one-pass search, with its origin. The forms are packed in typed
 * arrays (an arena of bytes and one entry per form), so millions of forms fit in little memory.
 */
export class LeakNeedles {
  readonly skipped: Record<SkipReason, number> = noSkips();
  columnsAtLimit = 0;
  readonly origins: NeedleOrigin[] = [];
  /** Folded UTF-8 form -> needle number, for the dedupe and for `has`. */
  private readonly byKey = new Map<string, number>();
  readonly needleOrigin: number[] = [];
  /** The value of each needle as the source holds it (for the details only). */
  readonly values: string[] = [];
  /** The needles that the collection found to be no evidence (see the module comment), by reason. */
  readonly excluded = new Map<number, ExclusionReason>();
  /** The common words of the collection (the `common` rule); the tracked-file check (scan.ts) uses them too. */
  vocabulary?: ReadonlySet<string>;
  formCount = 0;
  private arena = Buffer.alloc(1 << 20);
  private arenaUsed = 0;
  private formStart = new Int32Array(1 << 12);
  private formLength = new Uint8Array(1 << 12);
  private formNeedle = new Int32Array(1 << 12);
  private formFlags = new Uint16Array(1 << 12);
  private formHash = new Int32Array(1 << 12);
  private formOffset = new Uint8Array(1 << 12);
  private readonly windows = new WindowTable();
  /** The forms by window: for slot s of `windows`, entries[starts[s]] to entries[starts[s + 1] - 1]. */
  private index: { starts: Int32Array; entries: Int32Array } | null = null;
  readonly filter = new Uint32Array(1 << (FILTER_BITS - 5));
  maxLength = 0;

  /** The values that count as evidence: all values but the excluded ones. */
  get checked(): number {
    return this.needleOrigin.length - this.excluded.size;
  }

  has(value: string): boolean {
    return this.byKey.has(fold(Buffer.from(value.trim(), 'utf8')).toString('latin1'));
  }

  /** Marks a needle as no evidence, once, and counts it by reason. */
  exclude(needle: number, reason: ExclusionReason): void {
    if (this.excluded.has(needle)) return;
    this.excluded.set(needle, reason);
    this.skipped[reason]++;
  }

  /** Adds a value with all its forms. `bounded`: only the text forms, and each matches only a whole digit run. */
  add(value: string, origin: number, options: { bounded?: boolean } = {}): void {
    const key = fold(Buffer.from(value, 'utf8')).toString('latin1');
    if (this.byKey.has(key)) return;
    const needle = this.needleOrigin.length;
    this.byKey.set(key, needle);
    this.needleOrigin.push(origin);
    this.values.push(value);
    for (const { bytes, encoding, kind, cut } of needleForms(value, !options.bounded)) {
      const formKind = options.bounded
        ? encoding === ENCODING_LE
          ? FORM['phone-utf16le']
          : encoding === ENCODING_BE
            ? FORM['phone-utf16be']
            : FORM.phone
        : kind;
      // A base64 segment is cut from inside a longer run of base64: it has no edges. A phone form has its own rule.
      let edges = 0;
      if (!options.bounded && kind !== FORM.base64) {
        if (wordCharLength(bytes, 0, bytes.length, encoding, true) > 0) edges |= LEFT_EDGE;
        if (!cut && wordCharLength(bytes, bytes.length, bytes.length, encoding, false) > 0) edges |= RIGHT_EDGE;
      }
      this.addForm(bytes, needle, encoding | (options.bounded ? BOUNDED : 0) | edges | (formKind << KIND_SHIFT));
    }
  }

  /** The needle, kind and length of a form. */
  formInfo(form: number): { needle: number; kind: FormKind; length: number } {
    return {
      needle: this.formNeedle[form]!,
      kind: FORM_KINDS[(this.formFlags[form]! >> KIND_SHIFT) & KIND_MASK]!,
      length: this.formLength[form]!,
    };
  }

  /**
   * True when a find of `form` at `start` of `bytes` (the original bytes of the file) is a whole word by the strict
   * rule: no letter, digit or `_` touches an edge of the form that is one.
   */
  strictWhole(form: number, bytes: Buffer, start: number): boolean {
    const flags = this.formFlags[form]!;
    const encoding = flags & 3;
    const end = start + this.formLength[form]!;
    if ((flags & LEFT_EDGE) !== 0 && wordTouches(bytes, start, bytes.length, encoding, false)) return false;
    return !((flags & RIGHT_EDGE) !== 0 && wordTouches(bytes, end, bytes.length, encoding, true));
  }

  /** The needles whose forms occur in `text` (case of A to Z ignored). */
  needlesIn(text: string | Buffer): Set<number> {
    const bytes = fold(Buffer.from(typeof text === 'string' ? Buffer.from(text, 'utf8') : text));
    const finds: FileFinds = new Map();
    this.scan(bytes, bytes.length, 0, finds);
    return new Set(finds.keys());
  }

  /**
   * Adds the phone forms of a phone value (see the module comment): as stored, without separators, the national
   * number and the national format, each with at least MIN_PHONE_DIGITS digits.
   */
  addPhoneForms(value: string, origin: number, region = 'US'): void {
    const jid = /^(\d{7,15})@(?:s\.whatsapp\.net|c\.us)$/.exec(value.trim());
    const text = jid ? `+${jid[1]}` : value.trim();
    if (!/^\+?[\d() .\-/]+$/.test(text)) return;
    const forms = new Set([text, text.replace(/\D/g, '')]);
    const parsed = parsePhoneNumberFromString(text, region as CountryCode);
    if (parsed?.isPossible())
      for (const form of [parsed.nationalNumber, parsed.formatNational(), parsed.number]) forms.add(form);
    let short = false;
    for (const form of forms)
      if ((form.match(/\d/g)?.length ?? 0) >= MIN_PHONE_DIGITS) this.add(form, origin, { bounded: true });
      else short = true;
    if (short) this.skipped['short-number']++;
  }

  private addForm(bytes: Buffer, needle: number, flags: number): void {
    const form = this.formCount++;
    for (const name of ['formStart', 'formLength', 'formNeedle', 'formFlags', 'formHash', 'formOffset'] as const)
      (this as unknown as Record<string, Int32Array | Uint16Array | Uint8Array>)[name] = grown(
        this[name],
        this.formCount,
      );
    if (this.arenaUsed + bytes.length > this.arena.length) {
      const next = Buffer.alloc(Math.max(this.arena.length * 2, this.arenaUsed + bytes.length));
      this.arena.copy(next, 0, 0, this.arenaUsed);
      this.arena = next;
    }
    bytes.copy(this.arena, this.arenaUsed);
    this.formStart[form] = this.arenaUsed;
    this.formLength[form] = bytes.length;
    this.formNeedle[form] = needle;
    this.formFlags[form] = flags;
    this.arenaUsed += bytes.length;
    this.maxLength = Math.max(this.maxLength, bytes.length);
    // File the form under the window whose bucket is smallest, so common prefixes (`https://`) spread out.
    let best = 0;
    let bestHash = 0;
    let bestSize = Number.POSITIVE_INFINITY;
    for (let offset = 0; offset <= Math.min(bytes.length - WINDOW, 255); offset++) {
      const h = windowHash(bytes, offset);
      const size = this.windows.count(h);
      if (size < bestSize) [best, bestHash, bestSize] = [offset, h, size];
      if (size === 0) break;
    }
    this.windows.increment(bestHash);
    this.formHash[form] = bestHash;
    this.formOffset[form] = best;
    const bit = bestHash >>> (32 - FILTER_BITS);
    this.filter[bit >>> 5]! |= 1 << (bit & 31);
    this.index = null;
  }

  private seal(): { starts: Int32Array; entries: Int32Array } {
    const slots = 1 << this.windows.bits;
    const starts = new Int32Array(slots + 1);
    for (let s = 0; s < slots; s++)
      starts[s + 1] = starts[s]! + (this.windows.used[s] === 1 ? this.windows.counts[s]! : 0);
    const fill = starts.slice(0, slots);
    const entries = new Int32Array(this.formCount);
    for (let form = 0; form < this.formCount; form++) entries[fill[this.windows.slot(this.formHash[form]!)]!++] = form;
    return (this.index = { starts, entries });
  }

  /** The first form of each value that is not a phone form: its UTF-8 form, folded and cut (for scan.ts). */
  *firstForms(): Generator<{ bytes: Buffer; needle: number }> {
    for (let form = 0; form < this.formCount; form++) {
      const needle = this.formNeedle[form]!;
      if ((form > 0 && this.formNeedle[form - 1] === needle) || (this.formFlags[form]! & BOUNDED) !== 0) continue;
      if (this.excluded.has(needle)) continue;
      const start = this.formStart[form]!;
      yield { bytes: this.arena.subarray(start, start + this.formLength[form]!), needle };
    }
  }

  /**
   * Finds the forms in `buffer[0..end)`, which the caller folded. `base` is the offset of buffer[0] in its file; the
   * finds get the offsets. `last` false: more bytes follow `end` (a chunk of a file), so a find whose edge check needs
   * bytes after `end` waits for the next chunk, which starts with those bytes again. `binary`: the bytes are pages of
   * the database (see wordTouches).
   */
  scan(buffer: Buffer, end: number, base: number, finds: FileFinds, last = true, binary = false): void {
    if (end < WINDOW) return;
    const { starts, entries } = this.index ?? this.seal();
    const { filter, windows, arena, formStart, formLength, formNeedle, formFlags, formOffset } = this;
    const shift = 32 - FILTER_BITS;
    let h = windowHash(buffer, 0);
    for (let i = 0; ; i++) {
      const bit = h >>> shift;
      if ((filter[bit >>> 5]! & (1 << (bit & 31))) !== 0) {
        const slot = windows.slot(h);
        if (windows.used[slot] === 1)
          for (let e = starts[slot]!; e < starts[slot + 1]!; e++) {
            const form = entries[e]!;
            const start = i - formOffset[form]!;
            const length = formLength[form]!;
            if (start < 0 || start + length > end) continue;
            const from = formStart[form]!;
            if (arena.compare(buffer, start, start + length, from, from + length) !== 0) continue;
            const flags = formFlags[form]!;
            const encoding = flags & 3;
            if ((flags & BOUNDED) !== 0) {
              const unit = encoding === ENCODING_BYTES ? 1 : 2;
              const digitAtEdge = (at: number): boolean => digitAt(buffer, at, end, encoding);
              if (digitAtEdge(start) && digitAtEdge(start - unit)) continue;
              if (digitAtEdge(start + length - unit) && digitAtEdge(start + length)) continue;
            }
            if (!last && start + length + EDGE_BYTES > end) continue;
            if ((flags & LEFT_EDGE) !== 0 && wordTouches(buffer, start, end, encoding, false, binary)) continue;
            if ((flags & RIGHT_EDGE) !== 0 && wordTouches(buffer, start + length, end, encoding, true, binary))
              continue;
            const needle = formNeedle[form]!;
            const list = finds.get(needle) ?? [];
            if (list.length < 4 && !list.some((find) => find.offset === base + start))
              list.push({ offset: base + start, form });
            finds.set(needle, list);
          }
      }
      if (i + WINDOW >= end) break;
      h = (Math.imul((h - Math.imul(buffer[i]!, windowFactor)) | 0, HASH_BASE) + buffer[i + WINDOW]!) | 0;
    }
  }

  origin(origin: NeedleOrigin): number {
    const at = this.origins.findIndex(
      (o) => o.table === origin.table && o.column === origin.column && o.class === origin.class,
    );
    if (at >= 0) return at;
    this.origins.push(origin);
    return this.origins.length - 1;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Collection.

const q = (name: string): string => `"${name.replace(/"/g, '""')}"`;

function systemWords(): Set<string> {
  const out = new Set<string>();
  if (!existsSync(SYSTEM_WORDS)) return out;
  for (const word of readFileSync(SYSTEM_WORDS, 'utf8').split('\n')) if (/^[a-z]/.test(word)) out.add(word.trim());
  return out;
}

/**
 * The common words of the `common` rule without the words of the source: `dictionary` (default: the system word list)
 * and STRUCTURE_WORDS.
 */
export function commonWords(dictionary?: ReadonlySet<string>): Set<string> {
  return new Set<string>([...(dictionary ?? systemWords()), ...STRUCTURE_WORDS]);
}

/** The `common` rule: the value is one word, and that word in lower case is in `vocabulary`. */
export function isCommonWord(value: string, vocabulary: ReadonlySet<string>): boolean {
  return !/\s/.test(value) && vocabulary.has(value.toLowerCase());
}

function addWords(into: Set<string>, text: string): void {
  for (const word of text.match(LETTER_RUN_RE) ?? []) into.add(word.toLowerCase());
}

/**
 * The prose of a text value, by format: no markup, no link targets, no JSON keys (those go to `keys`). The JSON code
 * values that the JSON rule keeps go to `kept`.
 */
function prose(value: string, format: string | null, keys: Set<string>, kept: Set<string>): string {
  const noLinks = (text: string): string =>
    text.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ').replace(/[^\s@<>()"']+@[^\s@<>()"']+/g, ' ');
  const noMarkup = (text: string): string =>
    text
      .replace(/<(style|script)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&[#a-z0-9]+;/gi, ' ');
  switch (format) {
    case 'html':
      return noLinks(noMarkup(value));
    case 'markdown':
      return noLinks(noMarkup(value.replace(/\]\([^)]*\)/g, '] ')));
    case 'json': {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        return noLinks(value);
      }
      const parts: string[] = [];
      const walk = (item: unknown, key: string | null): void => {
        if (typeof item === 'string') {
          if (key !== null && kept.size < MAX_JSON_KEPT && keptJsonValue(key, item)) kept.add(item);
          if (/\s/.test(item.trim())) parts.push(noLinks(noMarkup(item)));
        } else if (Array.isArray(item)) for (const inner of item) walk(inner, key);
        else if (item && typeof item === 'object')
          for (const [name, inner] of Object.entries(item)) {
            addWords(keys, name);
            walk(inner, name);
          }
      };
      walk(parsed, null);
      return parts.join(' ');
    }
    default:
      return noLinks(value);
  }
}

interface Candidate {
  value: string;
  /** The identity kind of a `pseudonym:identity@<column>` value, from its row. */
  kind?: string | null;
  origin: number;
  word: boolean;
}

/**
 * Collects the values to search for from the source database `source` (a read-only handle on a COPY of the source,
 * opened by the caller). Applies the rule of the module comment.
 */
export function collectLeakNeedles(source: Db, options: NeedleOptions): LeakNeedles {
  const limits: NeedleLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const say = options.say ?? (() => {});
  const needles = new LeakNeedles();
  const pseudonyms = new Pseudonymizer(options.key, { region: options.region ?? 'US' });
  const vocabulary = commonWords(options.dictionary);
  needles.vocabulary = vocabulary;
  const types = new Map(
    (
      source.prepare("SELECT name, type FROM pragma_table_list WHERE schema='main'").all() as Array<{
        name: string;
        type: string;
      }>
    ).map((row) => [row.name, row.type]),
  );
  for (const { sql } of source.prepare('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL').all() as Array<{
    sql: string;
  }>)
    addWords(vocabulary, sql);

  const candidates: Candidate[] = [];
  const words = new Set<string>();
  const keepColumns: Array<[string, string]> = [];
  const keptJson = new Set<string>();
  for (const table of schemaTables(source)) {
    if (isDerivedTable(table) || types.get(table) !== 'table') continue;
    const columns = (source.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(
      (row) => row.name,
    );
    for (const column of columns) {
      const rule = resolveColumn(table, column);
      if (!rule) continue;
      if (rule.class === 'keep') {
        keepColumns.push([table, column]);
        for (const [value] of source
          .prepare(`SELECT DISTINCT ${q(column)} FROM ${q(table)} WHERE typeof(${q(column)})='text' LIMIT 2000`)
          .raw()
          .iterate() as Iterable<[string]>)
          addWords(vocabulary, value);
      } else if (rule.class === 'pseudonym') collectValues(source, table, column, rule, needles, candidates, limits);
      else if (rule.class === 'text')
        collectWords(source, table, column, rule, needles, candidates, words, limits, vocabulary, keptJson);
    }
  }

  let checkedWords = 0;
  for (const candidate of candidates) {
    const value = candidate.value.trim();
    const origin = needles.origins[candidate.origin]!;
    let reason = skipReason(value, candidate, vocabulary, pseudonyms, origin);
    if (!reason && candidate.word && checkedWords++ >= limits.words) reason = 'limit';
    if (reason) needles.skipped[reason]++;
    else needles.add(value, candidate.origin);
    if (
      !candidate.word &&
      (reason === null || reason === 'short' || reason === 'short-number') &&
      isPhoneValue(value, candidate, origin)
    )
      needles.addPhoneForms(value, candidate.origin, options.region ?? 'US');
  }
  excludeKeptValues(source, needles, keepColumns, keptJson);
  for (const needle of needles.needlesIn(keptVocabulary())) needles.exclude(needle, 'kept-vocabulary');
  say(`Leak check: ${needles.checked} source values to search for.`);
  return needles;
}

/**
 * The `keep-value` rule: a word of a `text` column that is in a value of a `keep` column of the source, or in a JSON
 * code value that the JSON rule keeps, is in the fixture for that reason. Values of `pseudonym` columns stay checked.
 */
function excludeKeptValues(
  source: Db,
  needles: LeakNeedles,
  keepColumns: ReadonlyArray<[string, string]>,
  keptJson: ReadonlySet<string>,
): void {
  const excludeIn = (value: string): void => {
    for (const needle of needles.needlesIn(value))
      if (needles.origins[needles.needleOrigin[needle]!]!.class === 'text') needles.exclude(needle, 'keep-value');
  };
  // A value with no run of MIN_NEEDLE_CHARS letters holds no word of a text column. One scan per table reads all its
  // keep columns.
  const letters = new RegExp(`[A-Za-z]{${MIN_NEEDLE_CHARS}}`);
  const byTable = new Map<string, string[]>();
  for (const [table, column] of keepColumns) byTable.set(table, [...(byTable.get(table) ?? []), column]);
  for (const [table, columns] of byTable) {
    const seen = columns.map(() => new Set<string>());
    for (const row of source
      .prepare(`SELECT ${columns.map(q).join(', ')} FROM ${q(table)}`)
      .raw()
      .iterate() as Iterable<unknown[]>) {
      let open = false;
      for (let i = 0; i < row.length; i++) {
        const set = seen[i]!;
        const value = row[i];
        if (set.size >= KEEP_VALUES_PER_COLUMN) continue;
        open = true;
        if (typeof value === 'string' && !set.has(value) && letters.test(value)) {
          set.add(value);
          excludeIn(value);
        }
      }
      // The iterator closes when the loop ends.
      if (!open) break;
    }
  }
  for (const value of keptJson) excludeIn(value);
}

let keptVocabularyText: string | null = null;
/** The `kept-vocabulary` text: the markup, CSS and link scheme words that the rules keep, one per line. */
function keptVocabulary(): string {
  keptVocabularyText ??= [...KEPT_MARKUP_WORDS, ...CSS_PROPERTIES, ...CSS_KEYWORDS, ...KEPT_URL_SCHEMES].join('\n');
  return keptVocabularyText;
}

function collectValues(
  source: Db,
  table: string,
  column: string,
  rule: ColumnRule,
  needles: LeakNeedles,
  candidates: Candidate[],
  limits: NeedleLimits,
): void {
  const origin = needles.origin({ table, column, class: 'pseudonym' });
  const ref = rule.refColumn ? `, ${q(rule.refColumn)}` : '';
  let count = 0;
  for (const [value, kind] of source
    .prepare(`SELECT DISTINCT ${q(column)}${ref} FROM ${q(table)} WHERE typeof(${q(column)})='text'`)
    .raw()
    .iterate() as Iterable<[string, unknown]>) {
    if (count >= limits.valuesPerColumn) {
      needles.columnsAtLimit++;
      needles.skipped.limit++;
      break;
    }
    count++;
    candidates.push({ value, kind: typeof kind === 'string' ? kind : null, origin, word: false });
  }
}

/** The pseudonym kinds whose rule gives a value that looks like a number the phone pseudonym (pseudonym.ts). */
const PHONE_LIKE_KINDS: ReadonlySet<string> = new Set(['name', 'nameKey', 'handle', 'label', 'auto']);
/** The identity kinds whose rule never gives a value the phone pseudonym (pseudonym.ts identity). */
const NOT_PHONE_IDENTITIES: ReadonlySet<string> = new Set(['card', 'local', 'record', 'email', 'native', 'url']);

/**
 * True for a value that the pseudonym rule of its column treats as a phone number: a value of a phone column or an
 * identity of kind phone, a value that looks like a number in a column whose rule gives such a value the phone
 * pseudonym, and a WhatsApp phone address. A number in an opaque column (a provider's history id) is no phone number.
 */
function isPhoneValue(value: string, candidate: Candidate, origin: NeedleOrigin): boolean {
  const rule = resolveColumn(origin.table, origin.column);
  if (/^\d{7,15}@(?:s\.whatsapp\.net|c\.us)$/.test(value)) return true;
  if (rule?.kind === 'phone' || (!rule?.kind && candidate.kind === 'phone')) return true;
  const phoneLike = rule?.kind ? PHONE_LIKE_KINDS.has(rule.kind) : !NOT_PHONE_IDENTITIES.has(candidate.kind ?? '');
  return phoneLike && looksLikePhoneNumber(value);
}

function collectWords(
  source: Db,
  table: string,
  column: string,
  rule: ColumnRule,
  needles: LeakNeedles,
  candidates: Candidate[],
  words: Set<string>,
  limits: NeedleLimits,
  vocabulary: Set<string>,
  keptJson: Set<string>,
): void {
  const origin = needles.origin({ table, column, class: 'text' });
  const ref = rule.refColumn ? `, ${q(rule.refColumn)}` : '';
  const rows = source
    .prepare(`SELECT ${q(column)}${ref} FROM ${q(table)} WHERE typeof(${q(column)})='text' AND length(${q(column)})>0`)
    .raw()
    .iterate() as Iterable<[string, unknown]>;
  // A memory bound for the distinct words of all columns; only `limits.words` of them are checked.
  const maxDistinct = 4 * limits.words;
  let count = 0;
  let full = false;
  for (const [value, format] of rows) {
    // After the limit, a JSON column is still read for its keys: the JSON rule keeps them, so they are common words.
    if (full) {
      jsonKeys(value, vocabulary);
      continue;
    }
    const text = prose(
      value,
      rule.format ?? (format === 'html' || format === 'markdown' ? format : null),
      vocabulary,
      keptJson,
    );
    for (const word of text.match(LETTER_RUN_RE) ?? []) {
      if (word.length < MIN_WORD_LETTERS || words.has(word)) continue;
      if (count >= limits.wordsPerColumn || words.size >= maxDistinct) {
        needles.columnsAtLimit++;
        needles.skipped.limit++;
        // The iterator closes when the loop ends.
        if (rule.format !== 'json') return;
        full = true;
        break;
      }
      count++;
      words.add(word);
      candidates.push({ value: word, origin, word: true });
    }
  }
}

/** Adds the words of the keys of a JSON text to `into` (text that is no JSON adds nothing). */
function jsonKeys(text: string, into: Set<string>): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }
  const walk = (item: unknown): void => {
    if (Array.isArray(item)) item.forEach(walk);
    else if (item && typeof item === 'object')
      for (const [key, inner] of Object.entries(item)) {
        addWords(into, key);
        walk(inner);
      }
  };
  walk(parsed);
}

const PROVIDER_CONSTANT_KEYS: ReadonlySet<string> = new Set(PROVIDER_CONSTANTS.map((value) => value.toLowerCase()));

function skipReason(
  value: string,
  candidate: Candidate,
  vocabulary: ReadonlySet<string>,
  pseudonyms: Pseudonymizer,
  origin: NeedleOrigin,
): SkipReason | null {
  if (value.length < MIN_NEEDLE_CHARS) return 'short';
  if (DIGITS_ONLY_RE.test(value) && (value.match(/\d/g)?.length ?? 0) < MIN_DIGITS) return 'short-number';
  if (new Set(value.toLowerCase().replace(/\s/g, '')).size < MIN_DISTINCT_CHARS) return 'repeat';
  if (candidate.word && /^[a-f]+$/i.test(value)) return 'short';
  if (UUID_RE.test(value)) return 'id';
  // A whole provider constant, in any letter case (a lower-case search key holds `uslackbot`): the opaque rule keeps it.
  if (PROVIDER_CONSTANT_KEYS.has(value.toLowerCase())) return 'kept';
  if (isCommonWord(value, vocabulary)) return 'common';
  if (fakeForm(value)) return 'fake-form';
  if (!candidate.word) {
    const rule = resolveColumn(origin.table, origin.column)!;
    const output = rule.kind ? pseudonyms.value(rule.kind, value) : pseudonyms.identity(candidate.kind ?? null, value);
    if (output === value) return 'kept';
    // The opaque rule keeps a value made only of structure parts and the provider constants (pseudonym.ts) in every
    // column, so such a value is in the fixture by that rule (`0@s.whatsapp.net` as a chat name and as a chat id).
    if (!/\s/.test(value) && pseudonyms.value('opaque', value) === value) return 'kept';
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Search.

function filesUnder(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(path);
    }
  };
  walk(root);
  return out.sort();
}

function searchFile(
  path: string,
  needles: LeakNeedles,
  chunkBytes: number,
  binary = false,
): { finds: FileFinds; bytes: number } {
  const finds: FileFinds = new Map();
  const fd = openSync(path, 'r');
  // The carried bytes hold a whole form and the bytes of its edge check on both sides.
  const carry = Math.max(needles.maxLength + 2 * EDGE_BYTES, WINDOW);
  const buffer = Buffer.alloc(chunkBytes + carry);
  const size = fstatSync(fd).size;
  let kept = 0; // bytes carried from the previous chunk at the start of `buffer`
  let base = 0; // file offset of buffer[0]
  let total = 0;
  try {
    for (;;) {
      const read = readSync(fd, buffer, kept, chunkBytes, null);
      if (read === 0) break;
      total += read;
      const end = kept + read;
      for (let i = kept; i < end; i++) buffer[i] = FOLD[buffer[i]!]!;
      needles.scan(buffer, end, base, finds, base + end >= size, binary);
      // Keep the last bytes, so that a value across the chunk border is found in the next pass.
      const keep = Math.min(carry, end);
      buffer.copy(buffer, 0, end - keep, end);
      base += end - keep;
      kept = keep;
    }
  } finally {
    closeSync(fd);
  }
  return { finds, bytes: total };
}

/** Opens the fixture database read-only for `read`; a read-only open of a WAL database leaves no side files. */
function readDatabase<T>(dbPath: string, read: (db: Database.Database) => T): T {
  const sidecars = ['-wal', '-shm'].filter((suffix) => !existsSync(`${dbPath}${suffix}`));
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return read(db);
  } finally {
    db.close();
    for (const suffix of sidecars) rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

/** Bytes as text for the details: printable ASCII as it is, any other byte as `\xNN`, a backslash as `\\`. */
export function escapeBytes(bytes: Buffer): string {
  let out = '';
  for (const byte of bytes)
    out += byte === 0x5c ? '\\\\' : byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : `\\x${hex(byte)}`;
  return out;
}

/** The context of a find in `bytes` (the original, not folded): CONTEXT_BYTES on each side. */
function context(bytes: Buffer, at: number, length: number): { before: string; match: string; after: string } {
  return {
    before: escapeBytes(bytes.subarray(Math.max(0, at - CONTEXT_BYTES), at)),
    match: escapeBytes(bytes.subarray(at, at + length)),
    after: escapeBytes(bytes.subarray(at + length, at + length + CONTEXT_BYTES)),
  };
}

/** The context of a find at `offset` of a file, read again from the file. */
function fileContext(path: string, offset: number, length: number): { before: string; match: string; after: string } {
  const from = Math.max(0, offset - CONTEXT_BYTES);
  const buffer = Buffer.alloc(offset - from + length + CONTEXT_BYTES);
  const fd = openSync(path, 'r');
  try {
    const read = readSync(fd, buffer, 0, buffer.length, from);
    return context(buffer.subarray(0, read), offset - from, length);
  } finally {
    closeSync(fd);
  }
}

/** Collects the finds of one search by place, and the details when asked. */
class FindLog {
  /** Place -> the needles found there: a value found twice in one place counts once. */
  readonly found = new Map<string, Set<number>>();
  readonly details: LeakDetail[] = [];
  /** `<needle>\0<place>` -> the detail of that value and place. */
  private readonly detailOf = new Map<string, LeakDetail>();
  /** `<needle>\0<place>` of each find of the SQLite pass, excluded values included. */
  private readonly sqliteFinds = new Set<string>();

  constructor(
    private readonly needles: LeakNeedles,
    private readonly excluded: ReadonlyMap<number, ExclusionReason>,
    readonly withDetails: boolean,
  ) {}

  /**
   * Records a find. Returns true when the details want the entry of this find: the first find of the value at this
   * place, or the first SQLite find of a value that the raw pass found at this place (the row and column join it).
   */
  record(place: string, needle: number, pass: 'raw' | 'sqlite'): boolean {
    if (pass === 'sqlite') this.sqliteFinds.add(`${needle}\u0000${place}`);
    if (!this.excluded.has(needle)) {
      const set = this.found.get(place) ?? new Set<number>();
      set.add(needle);
      this.found.set(place, set);
    }
    if (!this.withDetails) return false;
    const known = this.detailOf.get(`${needle}\u0000${place}`);
    return known === undefined || (pass === 'sqlite' && known.pass === 'raw');
  }

  /** True when the SQLite pass found the value at this place. */
  sqliteFound(place: string, needle: number): boolean {
    return this.sqliteFinds.has(`${needle}\u0000${place}`);
  }

  /** A raw find in a live record that the SQLite pass confirmed: its file and offset join the SQLite entry. */
  confirm(place: string, needle: number, file: string, offset: number): void {
    const known = this.detailOf.get(`${needle}\u0000${place}`);
    if (known && known.pass === 'sqlite') Object.assign(known, { pass: 'both', file, offset, area: 'live' });
  }

  /** The entry of a find that `record` asked for. A SQLite find adds its row, column and context to a raw entry. */
  detail(place: string, find: Find, entry: DetailEntry): void {
    const { needle, kind } = this.needles.formInfo(find.form);
    const key = `${needle}\u0000${place}`;
    const known = this.detailOf.get(key);
    if (known) {
      Object.assign(known, entry, { pass: 'both', offset: known.offset, file: known.file, area: known.area });
      return;
    }
    const origin = this.needles.origins[this.needles.needleOrigin[needle]!]!;
    const excluded = this.excluded.get(needle);
    const detail: LeakDetail = {
      value: this.needles.values[needle]!,
      origin: `${origin.table}.${origin.column}`,
      originTable: origin.table,
      originColumn: origin.column,
      class: origin.class,
      form: kind,
      place,
      ...entry,
      ...(excluded ? { excluded } : {}),
    };
    this.detailOf.set(key, detail);
    this.details.push(detail);
  }
}
type DetailEntry = Pick<
  LeakDetail,
  'pass' | 'file' | 'offset' | 'area' | 'table' | 'rowid' | 'column' | 'before' | 'match' | 'after'
>;

/**
 * The shadow tables of the FTS5 tables whose blobs hold the index: each term there is stored after the shared prefix
 * of the term before it, so a part of a term is no word. The terms come from the fixture's own text columns, which
 * the search reads.
 */
function ftsIndexTables(db: Database.Database): Set<string> {
  const out = new Set<string>();
  for (const name of db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%USING fts5%'")
    .pluck()
    .all() as string[])
    for (const suffix of ['_data', '_idx']) out.add(`${name}${suffix}`);
  return out;
}

/**
 * The SQLite pass: every value of every table that is not virtual, read through SQLite, so a long value is whole. The
 * finds go to `log` under `database: <table>`.
 */
function searchDatabaseValues(dbPath: string, needles: LeakNeedles, log: FindLog): void {
  readDatabase(dbPath, (db) => {
    const tables = db
      .prepare(
        "SELECT name, wr FROM pragma_table_list WHERE schema='main' AND type IN ('table','shadow') " +
          "AND name NOT IN ('sqlite_schema','sqlite_temp_schema') ORDER BY name",
      )
      .all() as Array<{ name: string; wr: number }>;
    const virtual = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%'")
        .pluck()
        .all() as string[],
    );
    const ftsIndex = ftsIndexTables(db);
    const cellFinds: FileFinds = new Map();
    // The schema table: its name, table name and SQL text, under the place of its pages.
    tables.unshift({ name: 'sqlite_schema', wr: 0 });
    for (const { name: table, wr } of tables) {
      if (virtual.has(table) || ftsIndex.has(table)) continue;
      const place = `database: ${table}`;
      const rowid = wr === 0 && log.withDetails;
      const statement = db
        .prepare(
          table === 'sqlite_schema'
            ? `SELECT ${rowid ? 'rowid, ' : ''}name, tbl_name, sql FROM sqlite_master`
            : `SELECT ${rowid ? '_rowid_, ' : ''}* FROM ${q(table)}`,
        )
        .raw();
      const columns = statement.columns().map((column) => column.name);
      for (const row of statement.iterate() as Iterable<unknown[]>)
        for (let i = rowid ? 1 : 0; i < row.length; i++) {
          const cell = row[i];
          let raw: Buffer;
          if (typeof cell === 'string' && cell.length >= WINDOW / 3) raw = Buffer.from(cell, 'utf8');
          else if (Buffer.isBuffer(cell) && cell.length >= WINDOW) raw = cell;
          else continue;
          // The details need the original bytes for the context; else the fold can work in place.
          const bytes = log.withDetails ? fold(Buffer.from(raw)) : fold(raw);
          needles.scan(bytes, bytes.length, 0, cellFinds);
          if (cellFinds.size === 0) continue;
          for (const [needle, finds] of cellFinds)
            if (log.record(place, needle, 'sqlite'))
              log.detail(place, finds[0]!, {
                pass: 'sqlite',
                table,
                rowid: rowid ? (row[0] as number) : null,
                column: columns[i]!,
                ...context(raw, finds[0]!.offset, needles.formInfo(finds[0]!.form).length),
              });
          cellFinds.clear();
        }
    }
  });
}

/** The area of a page of the database that holds a byte (see the module comment). */
export type PageArea = 'free' | 'deleted' | 'live' | 'overflow';

/** The names that `dbstat` gives the pages of the schema table. */
const SCHEMA_TABLES: ReadonlySet<string> = new Set(['sqlite_schema', 'sqlite_master']);

/**
 * The place of a find in the fixture database: the table of its page from SQLite's `dbstat` (the table of an index
 * for a page of an index, which holds copies of its table's values; `sqlite_schema`; `free pages` for a free-list page
 * or a byte after the last page), and its area (see the module comment). In a b-tree page the area between the cell
 * pointers and the cells and the free blocks are `deleted`, and the rest is `live`. Every byte of a page of the schema
 * table is `live`: the page holds rows of sqlite_master only, now or before a change of the schema. In an overflow
 * page a find that touches the 4-byte pointer at the start or the end of the page is `live` (the SQLite pass reads the
 * value across pages); any other find there is `overflow`.
 */
function pagePlaces(dbPath: string): (offset: number, length: number) => { table: string; area: PageArea } {
  const { pages, size } = readDatabase(dbPath, (db) => {
    const owner = new Map(
      (
        db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='index'").all() as Array<{
          name: string;
          tbl_name: string;
        }>
      ).map((row) => [row.name, row.tbl_name]),
    );
    const out = new Map<number, { table: string; overflow: boolean }>();
    for (const [name, page, type] of db
      .prepare('SELECT name, pageno, pagetype FROM dbstat')
      .raw()
      .iterate() as Iterable<[string, number, string]>)
      out.set(page, { table: owner.get(name) ?? name, overflow: type === 'overflow' });
    return { pages: out, size: db.pragma('page_size', { simple: true }) as number };
  });
  const header = Buffer.alloc(12);
  const freeRanges = new Map<number, Array<[number, number]>>();
  /** The ranges of a b-tree page, from its start, that hold no live record. */
  const ranges = (page: number): Array<[number, number]> => {
    const known = freeRanges.get(page);
    if (known) return known;
    const out: Array<[number, number]> = [];
    const fd = openSync(dbPath, 'r');
    try {
      const at = page === 1 ? 100 : 0;
      readSync(fd, header, 0, 12, (page - 1) * size + at);
      const type = header[0]!;
      if ([2, 5, 10, 13].includes(type)) {
        const cells = header.readUInt16BE(3);
        const content = header.readUInt16BE(5) || 65536;
        const pointers = at + (type === 10 || type === 13 ? 8 : 12) + 2 * cells;
        if (content > pointers) out.push([pointers, content]);
        const block = Buffer.alloc(4);
        for (let next = header.readUInt16BE(1), guard = 0; next !== 0 && guard < size; guard++) {
          readSync(fd, block, 0, 4, (page - 1) * size + next);
          out.push([next, next + block.readUInt16BE(2)]);
          next = block.readUInt16BE(0);
        }
      }
    } finally {
      closeSync(fd);
    }
    freeRanges.set(page, out);
    return out;
  };
  return (offset: number, length: number) => {
    const page = Math.floor(offset / size) + 1;
    const known = pages.get(page);
    if (!known) return { table: page === 1 ? 'sqlite_schema' : 'free pages', area: page === 1 ? 'live' : 'free' };
    const inPage = offset - (page - 1) * size;
    if (SCHEMA_TABLES.has(known.table)) return { table: 'sqlite_schema', area: 'live' };
    if (known.overflow) return { table: known.table, area: inPage > 4 && inPage + length < size ? 'overflow' : 'live' };
    const deleted = ranges(page).some(([from, to]) => inPage >= from && inPage < to);
    return { table: known.table, area: deleted ? 'deleted' : 'live' };
  };
}

/** The bytes of an integer as a SQLite record stores it (big-endian, in the fewest of 1, 2, 3, 4, 6 or 8 bytes). */
function recordInteger(value: number): Buffer {
  if (value === 0 || value === 1) return Buffer.alloc(0);
  for (const bytes of [1, 2, 3, 4, 6]) {
    const limit = 2 ** (8 * bytes - 1);
    if (value >= -limit && value < limit) {
      const out = Buffer.alloc(bytes);
      out.writeIntBE(value, 0, bytes);
      return out;
    }
  }
  const out = Buffer.alloc(8);
  out.writeBigInt64BE(BigInt(value));
  return out;
}

/**
 * The text of the fixture's own schema: the names and the SQL of every table, index, trigger and view, also as the
 * bytes of each schema record (the type, the names, the root page number and the SQL in a row, as the database file
 * holds them, so the root page number touches the SQL).
 */
function schemaText(dbPath: string): Buffer {
  return readDatabase(dbPath, (db) => {
    const rows = db.prepare('SELECT type, name, tbl_name, rootpage, sql FROM sqlite_master').raw().all() as Array<
      [string, string, string, number | null, string | null]
    >;
    const parts: Buffer[] = [];
    for (const [type, name, table, root, sql] of rows) {
      parts.push(Buffer.from(`${name}\n${table}\n${sql ?? ''}\n`, 'utf8'));
      parts.push(Buffer.from(`${type}${name}${table}`, 'utf8'), recordInteger(root ?? 0));
      parts.push(Buffer.from(`${sql ?? ''}\n`, 'utf8'));
    }
    return Buffer.concat(parts);
  });
}

/**
 * The text of the settings of the fixture's `preferences.json` that the settings rule keeps (anonymize.ts
 * fixturePreferences): their keys and string values, one per line. A key that the rule does not know stays out, so a
 * value under it stays evidence.
 */
function settingsText(fixtureDir: string): string {
  const path = join(fixtureDir, 'preferences.json');
  if (!existsSync(path)) return '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return '';
  }
  const out: string[] = [];
  const walk = (item: unknown): void => {
    if (typeof item === 'string') out.push(item);
    else if (Array.isArray(item)) item.forEach(walk);
    else if (item && typeof item === 'object')
      for (const [key, value] of Object.entries(item)) {
        out.push(key);
        walk(value);
      }
  };
  walk(fixturePreferences(parsed, new Pseudonymizer(Buffer.alloc(32))));
  return out.join('\n');
}

/**
 * The judge of a raw find in the freed bytes of the database that is a whole word only by the binary rule of
 * wordTouches: a letter or digit touches it, and the byte beyond that character is no text. The character is either
 * the last byte of a record header (the find is a whole value: evidence) or the first letter of a longer word. It is
 * a longer word when the run of letters and digits around the find is in a live text value of the table of the page:
 * then the bytes are a stale copy of a live row (a page split or a move leaves one when secure_delete is off), and the
 * SQLite pass judged that row. A find in a free-list page has no table: it stays evidence.
 */
class StaleCopies {
  private readonly known = new Map<string, boolean>();

  constructor(
    private readonly dbPath: string,
    private readonly needles: LeakNeedles,
  ) {}

  staleCopy(find: Find, table: string | null): boolean {
    const length = this.needles.formInfo(find.form).length;
    const from = Math.max(0, find.offset - 64);
    const bytes = Buffer.alloc(find.offset - from + length + 64);
    const fd = openSync(this.dbPath, 'r');
    let read: number;
    try {
      read = readSync(fd, bytes, 0, bytes.length, from);
    } finally {
      closeSync(fd);
    }
    const around = bytes.subarray(0, read);
    const start = find.offset - from;
    if (this.needles.strictWhole(find.form, around, start)) return false;
    if (table === null) return false;
    let left = start;
    while (left > 0 && wordCharLength(around, left, around.length, ENCODING_BYTES, false) > 0)
      left -= wordCharLength(around, left, around.length, ENCODING_BYTES, false);
    let right = start + length;
    while (right < around.length && wordCharLength(around, right, around.length, ENCODING_BYTES, true) > 0)
      right += wordCharLength(around, right, around.length, ENCODING_BYTES, true);
    const run = fold(Buffer.from(around.subarray(left, right))).toString('utf8');
    const key = `${table}\u0000${run}`;
    let copy = this.known.get(key);
    if (copy === undefined) {
      copy = readDatabase(this.dbPath, (db) => {
        const columns = (db.prepare('SELECT name FROM pragma_table_info(?)').all(table) as Array<{ name: string }>).map(
          (row) => row.name,
        );
        if (columns.length === 0) return false;
        const test = columns.map((column) => `instr(lower(CAST(${q(column)} AS TEXT)), ?) > 0`).join(' OR ');
        return (
          db.prepare(`SELECT 1 FROM ${q(table)} WHERE ${test} LIMIT 1`).get(...columns.map(() => run)) !== undefined
        );
      });
      this.known.set(key, copy);
    }
    return copy;
  }
}

/**
 * Searches every file of `fixtureDir` for the needles. The report holds counts and names of tables, columns, classes
 * and folders, never a value; the details (option `details`) hold the values.
 */
export function searchFixture(needles: LeakNeedles, fixtureDir: string, options: SearchOptions = {}): LeakReport {
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const files = filesUnder(fixtureDir).filter((path) => !lstatSync(path).isSymbolicLink());
  const dbPath = join(fixtureDir, DATABASE_FILE);
  const hasDatabase = files.includes(dbPath);

  // The exclusions of this fixture: its schema, its kept settings and the generated file samples. The needles stay
  // as they are, so one collection can search more than one fixture.
  const excluded = new Map(needles.excluded);
  const skipped = { ...needles.skipped };
  const exclude = (needle: number, reason: ExclusionReason): void => {
    if (excluded.has(needle)) return;
    excluded.set(needle, reason);
    skipped[reason]++;
  };
  if (hasDatabase) for (const needle of needles.needlesIn(schemaText(dbPath))) exclude(needle, 'schema');
  for (const needle of needles.needlesIn(settingsText(fixtureDir)))
    if (needles.origins[needles.needleOrigin[needle]!]!.class === 'text') exclude(needle, 'settings');
  for (const sample of options.generated ?? [])
    for (const needle of needles.needlesIn(sample)) exclude(needle, 'generated-file');

  const log = new FindLog(needles, excluded, options.details === true);
  // Raw finds in live records wait for the SQLite pass, which reads each live value whole.
  const copies = new StaleCopies(dbPath, needles);
  let unconfirmed = 0;
  const pending: Array<{
    place: string;
    needle: number;
    file: string;
    offset: number;
    find: Find;
    area: PageArea;
  }> = [];
  let bytes = 0;
  for (const path of files) {
    const file = searchFile(path, needles, chunkBytes, path === dbPath);
    bytes += file.bytes;
    if (file.finds.size === 0) continue;
    const rel = relative(fixtureDir, path).split(sep);
    const place = path === dbPath ? pagePlaces(dbPath) : null;
    for (const [needle, finds] of file.finds) {
      const seen = new Set<string>();
      for (const find of finds) {
        const page = place?.(find.offset, needles.formInfo(find.form).length);
        const location = page ? `database: ${page.table}` : rel[0]!;
        if (page?.area === 'live' || page?.area === 'overflow') {
          pending.push({ place: location, needle, file: rel.join('/'), offset: find.offset, find, area: page.area });
          continue;
        }
        if (page && copies.staleCopy(find, page.area === 'free' ? null : page.table)) {
          unconfirmed++;
          continue;
        }
        if (seen.has(location)) continue;
        seen.add(location);
        if (log.record(location, needle, 'raw'))
          log.detail(location, find, {
            pass: 'raw',
            file: rel.join('/'),
            offset: find.offset,
            ...(page ? { area: page.area, ...(page.area === 'free' ? {} : { table: page.table }) } : {}),
            ...fileContext(path, find.offset, needles.formInfo(find.form).length),
          });
      }
    }
  }
  if (hasDatabase) searchDatabaseValues(dbPath, needles, log);
  for (const { place, needle, file, offset, find, area } of pending)
    if (log.sqliteFound(place, needle)) log.confirm(place, needle, file, offset);
    // A value that is no evidence keeps its detail, so the contributor sees why it does not count. Bytes of an
    // overflow page that no value holds are evidence on their own.
    else if (
      excluded.has(needle) ||
      (area === 'overflow' && !copies.staleCopy(find, place.slice('database: '.length)))
    ) {
      if (log.record(place, needle, 'raw'))
        log.detail(place, find, {
          pass: 'raw',
          file,
          offset,
          area,
          table: place.slice('database: '.length),
          ...fileContext(dbPath, offset, needles.formInfo(find.form).length),
        });
    } else if (area === 'overflow' && copies.staleCopy(find, place.slice('database: '.length))) unconfirmed++;
    else unconfirmed++;

  const counts = new Map<string, number>();
  for (const [location, locationNeedles] of log.found)
    for (const needle of locationNeedles) {
      const key = `${location}\u0000${needles.needleOrigin[needle]}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  const finds: LeakFind[] = [...counts.entries()]
    .map(([key, values]) => {
      const [location, origin] = key.split('\u0000') as [string, string];
      return { location, ...needles.origins[Number(origin)]!, values };
    })
    .sort((a, b) => b.values - a.values || a.location.localeCompare(b.location));
  options.say?.(`Leak check: searched ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB.`);
  return {
    passed: finds.length === 0,
    checked: needles.needleOrigin.length - excluded.size,
    skipped,
    columnsAtLimit: needles.columnsAtLimit,
    searched: { files: files.length, bytes },
    unconfirmed,
    finds,
    ...(log.withDetails ? { details: log.details } : {}),
  };
}

/** Collects the needles from `source` and searches the fixture. The caller opens and closes `source`. */
export function leakCheck(options: NeedleOptions & SearchOptions & { source: Db; fixtureDir: string }): LeakReport {
  return searchFixture(collectLeakNeedles(options.source, options), options.fixtureDir, options);
}

/** The report as lines for the terminal: counts and names only. */
export function formatLeakReport(report: LeakReport): string[] {
  const skipped = Object.entries(report.skipped)
    .map(([reason, n]) => `${reason} ${n}`)
    .join(', ');
  const lines = [
    `Leak check: ${report.passed ? 'passed' : 'FAILED'}. ${report.checked} source values checked; skipped: ${skipped}; ` +
      `${report.columnsAtLimit} columns at the value limit. Searched ${report.searched.files} files; ` +
      `${report.unconfirmed} raw finds in live records that the SQLite pass did not confirm.`,
  ];
  for (const find of report.finds)
    lines.push(
      `  ${find.values} values of ${find.table}.${find.column} (class ${find.class}) found in ${find.location}`,
    );
  return lines;
}

// ---------------------------------------------------------------------------------------------------------------
// Details.

/** A rough shape of a value, for the aggregate (no value). */
export function valueShape(value: string): string {
  if (value.includes('@')) return 'has-@';
  if (/^[0-9a-f]{8,}$/i.test(value) || (/^[A-Za-z0-9+/=_-]{16,}$/.test(value) && /\d/.test(value)))
    return 'hex-or-base64';
  if (/\d/.test(value)) return 'has-digits';
  if (/^\p{Ll}+$/u.test(value)) return 'lowercase';
  if (/^\p{Lu}\p{Ll}+$/u.test(value)) return 'capitalized';
  if (/^\p{Lu}+$/u.test(value)) return 'uppercase';
  if (/^\p{L}+$/u.test(value)) return 'mixed-case';
  return 'has-punctuation';
}

function lengthBucket(length: number): string {
  for (const [low, high] of [
    [1, 7],
    [8, 9],
    [10, 14],
    [15, 24],
    [25, 64],
  ] as const)
    if (length >= low && length <= high) return `${low}-${high}`;
  return '65+';
}

/**
 * The details as counts by place, without a value: for each place the counts by source column, by form, by length of
 * the value and by its shape (valueShape). Values that are no evidence are left out.
 */
export function formatLeakAggregate(details: readonly LeakDetail[]): string[] {
  const byPlace = new Map<string, LeakDetail[]>();
  for (const detail of details)
    if (!detail.excluded) byPlace.set(detail.place, [...(byPlace.get(detail.place) ?? []), detail]);
  const counts = (entries: LeakDetail[], key: (detail: LeakDetail) => string): string => {
    const out = new Map<string, number>();
    for (const entry of entries) out.set(key(entry), (out.get(key(entry)) ?? 0) + 1);
    return [...out.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name, n]) => `${name} ${n}`)
      .join(', ');
  };
  const lines = ['Leak details by place (counts only, no values):'];
  for (const [place, entries] of [...byPlace.entries()].sort((a, b) => b[1].length - a[1].length)) {
    lines.push(`  ${place}: ${entries.length} values`);
    lines.push(`    by column: ${counts(entries, (entry) => `${entry.origin} (${entry.class})`)}`);
    lines.push(`    by form: ${counts(entries, (entry) => entry.form)}`);
    lines.push(`    by length: ${counts(entries, (entry) => lengthBucket([...entry.value].length))}`);
    lines.push(`    by shape: ${counts(entries, (entry) => valueShape(entry.value))}`);
  }
  if (byPlace.size === 0) lines.push('  no find counts as evidence.');
  return lines;
}

/**
 * Writes the details as JSON lines into `root` (the owned root) with mode 0600, and returns the path. The file holds
 * source values: it is for the contributor's eyes only.
 */
export function writeLeakDetails(root: string, details: readonly LeakDetail[]): string {
  const path = join(root, LEAK_DETAILS_FILE);
  writeFileSync(path, details.map((detail) => JSON.stringify(detail)).join('\n') + (details.length ? '\n' : ''), {
    mode: 0o600,
  });
  chmodSync(path, 0o600);
  return path;
}

// ---------------------------------------------------------------------------------------------------------------
// Generated file samples.

/**
 * Small samples of every file type that the file rule generates (files.ts generateFile), made with a fixed key: the
 * structure text of PDF, iCalendar, vCard, HTML, SVG and image files is the same for every key. The `generated-file`
 * rule excludes a value that is in one of them.
 */
export async function generatedFileSamples(): Promise<Buffer[]> {
  const pseudonyms = new Pseudonymizer(Buffer.alloc(32, 7));
  const image = (format: 'png' | 'jpeg' | 'gif'): Promise<Buffer> =>
    sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 1, g: 2, b: 3 } } })
      [format]()
      .toBuffer();
  const text = Buffer.alloc(4096, 0x61);
  const sources: Array<[string, Buffer]> = [
    ['sample.png', await image('png')],
    ['sample.jpg', await image('jpeg')],
    ['sample.gif', await image('gif')],
    ['sample.pdf', Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n${'%'.repeat(4000)}\n%%EOF\n`)],
    ...['txt', 'md', 'csv', 'json', 'html', 'svg', 'ics', 'vcf'].map((ext): [string, Buffer] => [
      `sample.${ext}`,
      text,
    ]),
  ];
  const out: Buffer[] = [];
  for (const [name, source] of sources) out.push((await generateFile(source, name, pseudonyms)).bytes);
  // The filler text of an image ends at any byte: the checksum of a PNG chunk or the next JPEG or GIF segment.
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789';
  out.push(Buffer.from([...letters].map((letter) => `${FILLER_WORD} ${FILLER_WORD}${letter}`).join('\n'), 'latin1'));
  return out;
}

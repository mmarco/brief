/**
 * `.emlx` body decoder for Apple Mail.
 *
 * WHY THIS EXISTS
 * ---------------
 * The Envelope Index's `summaries` table is a LAZY RENDER CACHE macOS fills
 * in as you scroll the message list — not storage. Measured on a real store:
 * 38 summary rows for 920 messages (4%). Reading `summaries` for `body` means
 * 96% of mail arrives with `body = ''`, and that is absence, not truncation.
 * The real message lives on disk as an `.emlx` file, one per message.
 *
 * THE .emlx CONTAINER
 * -------------------
 * Apple wraps the RFC822 bytes in a length-prefixed frame with a plist
 * trailer. The length field is SPACE-PADDED so Mail.app can rewrite it in
 * place without shifting the file (verified on the real store: the first
 * line is literally `"20060     "`, not `"20060"`).
 *
 *   ┌──────────────────────────────────────────────┐  file bytes
 *   │ "20060     \n"          <- decimal + padding │
 *   ├──────────────────────────────────────────────┤
 *   │ Return-path: <...>                           │
 *   │ Content-Type: multipart/alternative; b="X"   │  exactly 20060 bytes
 *   │                                              │  of RFC822 message
 *   │ --X ... --X-- ...                            │
 *   ├──────────────────────────────────────────────┤
 *   │ <?xml ...><plist>...</plist>   <- discard    │
 *   └──────────────────────────────────────────────┘
 *
 * THE PARSE PIPELINE
 * ------------------
 *   file bytes
 *       │
 *       ├─(1) unframe: read "<digits><spaces>\n", take that many bytes.
 *       │      declared > available ............ truncated  -> 'partial'/'failed'
 *       │      declared < available, tail is not a plist ... count is lying,
 *       │        recover by scanning back to the plist marker -> 'ok'
 *       │
 *       ▼ RFC822 message
 *       │
 *       ├─(2) split at first blank line -> headers | body
 *       │      unfold continuation lines, parse Content-Type +
 *       │      Content-Transfer-Encoding + Content-Disposition
 *       │
 *       ▼
 *       ├─(3) walk the MIME tree, depth-capped:
 *       │      multipart/*     -> split on "--boundary" at line starts, recurse
 *       │      message/rfc822  -> recurse into the embedded message
 *       │      text/html       -> candidate
 *       │      text/plain      -> candidate
 *       │      anything else   -> skip
 *       │      Content-Disposition: attachment -> skip (an attached .html
 *       │      file is not the message body)
 *       │
 *       ▼ candidates, in document order
 *       │
 *       ├─(4) select: first text/html, else first text/plain
 *       │
 *       ├─(5) decode Content-Transfer-Encoding on BYTES
 *       │      quoted-printable | base64 | 7bit/8bit/binary
 *       │
 *       ▼
 *       └─(6) decode charset via TextDecoder (utf-8, us-ascii, iso-8859-1,
 *              windows-1252 all occur in the real store) -> string
 *
 * The returned string is RAW: HTML stays HTML. Markdown is derived centrally
 * downstream from `body`; this module never sets `bodyMd`.
 *
 * THE ROWID -> PATH INDEX
 * -----------------------
 * An `.emlx` filename is the `messages.ROWID`, but 22 of 920 on the real
 * store are `<ROWID>.partial.emlx` rather than `<ROWID>.emlx`, so both
 * spellings have to be accepted.
 *
 * The index is built ONCE per backfill, and — this is the load-bearing part —
 * it is SCOPED TO THE MAILBOXES THAT ACTUALLY HOLD IN-WINDOW MESSAGES. The
 * naive version (recursively walk the whole store, open each file, read its
 * Message-ID header) costs a full walk plus one open per message before the
 * first batch can be yielded; on a 100k-message store that is minutes of I/O.
 *
 * We never need it, because the mailbox URL in the Envelope Index encodes the
 * on-disk path arithmetically:
 *
 *   imap://F5D19122-…-28333F624C3B/Deleted%20Messages
 *          └─ account UUID ──────┘ └─ folder segments ┘
 *              │                       │
 *              ▼                       ▼
 *   <mailRoot>/F5D19122-…-28333F624C3B/Deleted Messages.mbox
 *                                      └─ one ".mbox" per segment, nested ─┘
 *
 * So: SELECT DISTINCT mailbox for the in-window rows (a handful of folders),
 * map each URL to its directory, and readdir only those. No file is opened
 * to build the index — the ROWID is in the filename, and readdir alone
 * yields it.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ContentBodyStatus } from '../../shared/web/types.js';

/** Guard against a pathological `Data/1/2/3/…` shard chain or a symlink loop. */
const MAX_MBOX_DESCENT_DEPTH = 8;
/** Guard against `message/rfc822` nested into itself forever. */
const MAX_MIME_DEPTH = 12;

// ---------------------------------------------------------------------------
// §1  Store layout: mailbox URL -> on-disk directory
// ---------------------------------------------------------------------------

/**
 * `<home>/Library/Mail/V10/MailData/Envelope Index` -> `<home>/Library/Mail/V10`.
 * The version root is the directory that holds the per-account UUID folders.
 */
export function mailVersionRootFromIndexPath(indexPath: string): string {
  return dirname(dirname(indexPath));
}

/**
 * Map an Envelope Index `mailboxes.url` to its `.mbox` directory.
 *
 *   imap://<accountUUID>/INBOX          -> <root>/<accountUUID>/INBOX.mbox
 *   imap://<accountUUID>/INBOX/Sub      -> <root>/<accountUUID>/INBOX.mbox/Sub.mbox
 *   local://<accountUUID>/Outbox        -> <root>/<accountUUID>/Outbox.mbox
 *
 * Segments are percent-decoded (`Deleted%20Messages` -> `Deleted Messages`).
 * Returns null for a URL we can't interpret, or one whose decoded segments
 * contain path separators / `..` — a malformed row in the index must never
 * be able to walk us out of the mail root.
 */
export function resolveMailboxDir(mailRoot: string, mailboxUrl: string): string | null {
  const scheme = mailboxUrl.indexOf('://');
  if (scheme < 0) return null;
  const rest = mailboxUrl.slice(scheme + 3);
  const rawSegments = rest.split('/').filter((s) => s.length > 0);
  if (rawSegments.length < 2) return null;

  const decoded: string[] = [];
  for (const raw of rawSegments) {
    let seg: string;
    try {
      seg = decodeURIComponent(raw);
    } catch {
      // A stray `%` that isn't a valid escape. Use the raw segment.
      seg = raw;
    }
    if (seg.length === 0) return null;
    if (seg === '.' || seg === '..') return null;
    if (seg.includes('/') || seg.includes('\\') || seg.includes('\0')) return null;
    decoded.push(seg);
  }

  const account = decoded[0];
  if (account === undefined) return null;
  let dir = join(mailRoot, account);
  for (let i = 1; i < decoded.length; i++) {
    const seg = decoded[i];
    if (seg === undefined) return null;
    dir = join(dir, `${seg}.mbox`);
  }
  return dir;
}

/**
 * Collect every `Messages` directory beneath one `.mbox`, depth-capped.
 *
 * A small mailbox is `<mbox>/<storeUUID>/Data/Messages`. A large one shards
 * into `<mbox>/<storeUUID>/Data/3/7/Messages`, so the depth isn't fixed.
 *
 * Nested `*.mbox` children are NOT descended into: they are separate
 * mailboxes with their own `mailboxes.url` row, and they show up in this
 * index only if they themselves hold in-window messages. Descending would
 * silently re-import the whole subtree we just worked to exclude.
 */
export function findMessagesDirs(mboxDir: string, strictPermissions = false): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_MBOX_DESCENT_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (strictPermissions && ['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      // Missing, or unreadable without FDA. Either way there is nothing
      // here to index; the per-message lookup reports 'not-downloaded'.
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (e.name.endsWith('.mbox')) continue;
      if (e.name === 'Attachments') continue;
      const child = join(dir, e.name);
      if (e.name === 'Messages') {
        found.push(child);
        continue;
      }
      walk(child, depth + 1);
    }
  };
  walk(mboxDir, 0);
  return found;
}

// ---------------------------------------------------------------------------
// §2  The ROWID -> path index
// ---------------------------------------------------------------------------

export interface EmlxLocation {
  /** Absolute path to the `.emlx` file. */
  path: string;
  /** True when the filename was `<rowid>.partial.emlx`. */
  partial: boolean;
}

/** `12345.emlx` or `12345.partial.emlx`. The number is `messages.ROWID`. */
const EMLX_FILENAME = /^(\d+)(\.partial)?\.emlx$/;

/**
 * Built once per backfill/watch tick. Lookup is a Map hit; no I/O.
 */
export class EmlxIndex {
  private readonly byRowid: Map<number, EmlxLocation>;
  /** `Messages` directories actually scanned. Surfaced for logging/tests. */
  readonly scannedDirs: readonly string[];

  constructor(byRowid: Map<number, EmlxLocation>, scannedDirs: readonly string[]) {
    this.byRowid = byRowid;
    this.scannedDirs = scannedDirs;
  }

  lookup(rowid: number): EmlxLocation | undefined {
    return this.byRowid.get(rowid);
  }

  get size(): number {
    return this.byRowid.size;
  }

  /** An index that knows about nothing. Every lookup misses. */
  static empty(): EmlxIndex {
    return new EmlxIndex(new Map(), []);
  }
}

/**
 * Build the ROWID -> path index for exactly the supplied mailbox URLs.
 *
 * Cost is one readdir per `Messages` directory of those mailboxes and
 * nothing else — no file is opened, no header is parsed. Callers pass the
 * DISTINCT mailbox URLs of the rows they are about to map, which is how the
 * walk stays bounded on a large store.
 */
export function buildEmlxIndex(opts: {
  mailRoot: string;
  mailboxUrls: Iterable<string>;
  strictPermissions?: boolean;
}): EmlxIndex {
  const byRowid = new Map<number, EmlxLocation>();
  const scanned: string[] = [];
  const seenDirs = new Set<string>();

  for (const url of opts.mailboxUrls) {
    const mboxDir = resolveMailboxDir(opts.mailRoot, url);
    if (mboxDir === null) continue;
    for (const messagesDir of findMessagesDirs(mboxDir, opts.strictPermissions)) {
      if (seenDirs.has(messagesDir)) continue;
      seenDirs.add(messagesDir);
      scanned.push(messagesDir);
      indexMessagesDir(messagesDir, byRowid, opts.strictPermissions);
    }
  }
  return new EmlxIndex(byRowid, scanned);
}

function indexMessagesDir(messagesDir: string, byRowid: Map<number, EmlxLocation>, strictPermissions = false): void {
  let names: string[];
  try {
    names = readdirSync(messagesDir);
  } catch (error) {
    if (strictPermissions && ['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    return;
  }
  for (const name of names) {
    const m = EMLX_FILENAME.exec(name);
    if (m === null) continue;
    const digits = m[1];
    if (digits === undefined) continue;
    const rowid = Number.parseInt(digits, 10);
    if (!Number.isSafeInteger(rowid)) continue;
    const partial = m[2] !== undefined;
    const existing = byRowid.get(rowid);
    // A complete file always beats a `.partial` one for the same ROWID.
    // Mail.app normally replaces rather than keeping both, but the order
    // readdir hands them to us must not decide which body we ingest.
    if (existing !== undefined && (!existing.partial || partial)) continue;
    byRowid.set(rowid, { path: join(messagesDir, name), partial });
  }
}

// ---------------------------------------------------------------------------
// §3  Unframing: file bytes -> RFC822 bytes
// ---------------------------------------------------------------------------

export interface UnframeResult {
  rfc822: Buffer;
  /**
   * The declared byte count exceeded what the file actually holds, so the
   * message is cut short. Whatever we recover is incomplete by definition.
   */
  truncated: boolean;
}

/** Thrown when a file is not an `.emlx` frame at all. Surfaces as 'failed'. */
export class EmlxFormatError extends Error {
  constructor(reason: string) {
    super(`Not a valid .emlx frame: ${reason}`);
    this.name = 'EmlxFormatError';
  }
}

/**
 * Strip the length prefix and the plist trailer.
 *
 * The declared count is trusted when the bytes immediately after it look like
 * the plist trailer. When they don't, the count is stale (Mail.app rewrote
 * the message without updating the padding-limited field) and we recover by
 * scanning back to the LAST plist marker — `lastIndexOf`, because an XHTML
 * body can legitimately contain `<?xml`.
 */
export function unframeEmlx(buf: Buffer): UnframeResult {
  const nl = buf.indexOf(0x0a);
  if (nl < 0) throw new EmlxFormatError('no newline after the length prefix');

  const firstLine = buf.subarray(0, nl).toString('latin1');
  // "<digits>" optionally followed by Apple's space padding, then the LF.
  const countMatch = /^(\d+)[ \t]*\r?$/.exec(firstLine);
  if (countMatch === null) {
    throw new EmlxFormatError(`first line is not a byte count (${JSON.stringify(firstLine.slice(0, 32))})`);
  }
  const digits = countMatch[1];
  if (digits === undefined) throw new EmlxFormatError('empty byte count');
  const declared = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(declared)) {
    throw new EmlxFormatError('byte count is not a safe integer');
  }

  const start = nl + 1;
  const available = buf.length - start;

  if (declared > available) {
    // File is shorter than it claims: truncated mid-write, or damaged.
    return { rfc822: buf.subarray(start), truncated: true };
  }

  const tail = buf.subarray(start + declared);
  if (tail.length === 0 || looksLikePlist(tail)) {
    return { rfc822: buf.subarray(start, start + declared), truncated: false };
  }

  // The count disagrees with the file. Recover using the plist marker.
  const marker = lastIndexOfPlistMarker(buf, start);
  if (marker > start) {
    return { rfc822: buf.subarray(start, marker), truncated: false };
  }
  // No trailer at all — take everything after the prefix.
  return { rfc822: buf.subarray(start), truncated: false };
}

function looksLikePlist(tail: Buffer): boolean {
  let i = 0;
  while (i < tail.length) {
    const c = tail[i];
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) {
      i++;
      continue;
    }
    break;
  }
  const head = tail.subarray(i, i + 16).toString('latin1');
  return head.startsWith('<?xml') || head.startsWith('<plist') || head.startsWith('bplist00');
}

function lastIndexOfPlistMarker(buf: Buffer, from: number): number {
  for (const marker of ['<?xml', '<plist', 'bplist00']) {
    const idx = buf.lastIndexOf(Buffer.from(marker, 'latin1'));
    if (idx >= from) return idx;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// §4  MIME: headers, tree walk, part selection
// ---------------------------------------------------------------------------

interface MimeHeaders {
  /** Lowercased type, e.g. `text/html`. Empty when no Content-Type header. */
  type: string;
  /** Lowercased parameters from Content-Type. */
  params: Map<string, string>;
  /** Lowercased Content-Transfer-Encoding, or '' when absent. */
  encoding: string;
  /** Lowercased Content-Disposition type (`inline` / `attachment`), or ''. */
  disposition: string;
}

interface TextCandidate {
  mimeType: 'text/html' | 'text/plain';
  text: string;
}

/**
 * Split an entity into headers and body at the first blank line, and unfold
 * header continuation lines (RFC 5322 §2.2.3: a line beginning with SP/HTAB
 * continues the previous one).
 */
function splitEntity(entity: Buffer): { headers: MimeHeaders; body: Buffer } {
  let headerEnd = -1;
  let bodyStart = entity.length;
  for (let i = 0; i + 1 < entity.length; i++) {
    if (entity[i] === 0x0a && entity[i + 1] === 0x0a) {
      headerEnd = i;
      bodyStart = i + 2;
      break;
    }
    if (entity[i] === 0x0a && entity[i + 1] === 0x0d && entity[i + 2] === 0x0a) {
      headerEnd = i;
      bodyStart = i + 3;
      break;
    }
  }
  if (headerEnd < 0) {
    // No blank line: the whole entity is headers (a truncated message), or
    // it is a bare body with no headers at all. Treating it as headers is
    // the safe read — a header block never becomes a body by accident.
    headerEnd = entity.length;
    bodyStart = entity.length;
  }
  const raw = entity.subarray(0, headerEnd).toString('latin1');
  return { headers: parseHeaders(raw), body: entity.subarray(bodyStart) };
}

function parseHeaders(raw: string): MimeHeaders {
  const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ');
  let type = '';
  let encoding = '';
  let disposition = '';
  let params = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === 'content-type' && type === '') {
      const semi = value.indexOf(';');
      type = (semi < 0 ? value : value.slice(0, semi)).trim().toLowerCase();
      params = parseParams(semi < 0 ? '' : value.slice(semi + 1));
    } else if (name === 'content-transfer-encoding' && encoding === '') {
      encoding = value.split(';')[0]?.trim().toLowerCase() ?? '';
    } else if (name === 'content-disposition' && disposition === '') {
      disposition = value.split(';')[0]?.trim().toLowerCase() ?? '';
    }
  }
  return { type, params, encoding, disposition };
}

/** Longest MIME parameter string parseParams will scan. See the clamp. */
const MAX_PARAM_CHARS = 4096;

/**
 * Parse `; boundary="----=_Part_1"; charset=utf-8` into a map.
 *
 * Handles quoted and bare values, and the RFC 2231 spellings that appear in
 * the wild: `charset*=utf-8''...` (strip the charset'lang' prefix) and
 * `boundary*0=`/`*1=` continuations (concatenate in index order).
 */
export function parseParams(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  const continuations = new Map<string, Map<number, string>>();

  // CLAMP FIRST. This regex scans globally, so a string with no `=` in it
  // costs one key-match attempt per start position — quadratic at best. A
  // sender controls this text completely: `parseHeaders` unfolds RFC 5322
  // continuation lines into one value and hands the whole thing over, once
  // per MIME entity. RFC 5322 caps a line at 998 octets and no real
  // filename or boundary approaches 4 KB even spelled with RFC 2231
  // continuations, so anything past this is an attack or a corrupt file, and
  // truncating it loses nothing a reader wanted.
  const s = raw.length > MAX_PARAM_CHARS ? raw.slice(0, MAX_PARAM_CHARS) : raw;

  // key = value | "value"  — a quoted value may contain ';' so it must be
  // matched before splitting on separators.
  //
  // The key span is wrapped as `(?=(X))\1`, which is how JavaScript spells an
  // atomic group: the lookahead captures the longest key, and the
  // backreference re-consumes exactly that text, so the engine cannot
  // backtrack INTO the key when the `=` fails to appear. The previous
  // spelling put `*` and digits inside a greedy class and then followed it
  // with `\*?\d*\*?`, giving three overlapping ways to divide the same
  // characters. Measured on a run of token characters with no `=`:
  // 300 chars 227ms, 900 chars 862ms, 1200 chars 2,097ms — cubic, which at
  // header scale is hours. Atomic + clamp: 8ms at the 4 KB ceiling.
  const re = /(?=([A-Za-z0-9!#$%&'+.^_`|~-]+(?:\*\d*)?\*?))\1\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const rawKey = m[1];
    if (rawKey === undefined) continue;
    const quoted = m[2];
    const bare = m[3];
    let value = quoted !== undefined ? quoted.replace(/\\(.)/g, '$1') : (bare ?? '').trim();
    // STRIP the RFC 2231 suffix off the key. The key character class above
    // includes `*` and digits (both are legal RFC 2045 token characters), and
    // it is greedy, so `boundary*0=` puts the whole of `boundary*0` in group 1
    // and `charset*=` puts `charset*` there. Keying the map on that spelling
    // meant `params.get('boundary')` and `params.get('charset')` always
    // missed: a multipart part whose boundary is spelled with continuations
    // then split into ZERO parts, so the entire message body was lost and
    // reported as `source-empty` — rendered to the user as "The message
    // really is empty."
    const key = rawKey.toLowerCase().replace(/\*\d*\*?$/, '');
    // Detect the RFC 2231 forms from the KEY ALONE, never from `m[0]`.
    //
    // `m[0]` is key AND value, so a sender who puts `*=` inside a quoted
    // value hijacks the extended-parameter branch below, which then splits on
    // `'` and percent-decodes — mangling the value. Measured:
    //
    //   boundary="x*=y'z'%41"           parsed as  "A"
    //   boundary="--=_Part_0*=1_%2E%2E" parsed as  "--=_Part_0*=1_.."
    //
    // A mangled boundary matches nothing in splitMultipart, so the part list
    // comes back empty, no body candidate is found, and the row is stored
    // `source-empty` — which the Content screen states as fact: "The message
    // really is empty." That is exactly the silent, total body loss the
    // RFC 2231 handling was added to FIX, just moved to a different trigger.
    //
    // The key class is greedy and already includes `*` and digits, so the
    // suffix is fully inside `rawKey`: `charset*`, `boundary*0`,
    // `boundary*0*`. Anchoring to its end is unambiguous, and verified to
    // agree with the old test on every legitimate form.
    const isExtended = /\*$/.test(rawKey);
    const contIdx = /\*(\d+)\*?$/.exec(rawKey);
    if (isExtended && contIdx === null) {
      // charset'lang'percent-encoded-value
      const parts = value.split("'");
      if (parts.length >= 3) value = parts.slice(2).join("'");
      try {
        value = decodeURIComponent(value);
      } catch {
        /* leave as-is when the escapes are malformed */
      }
    }
    if (contIdx !== null) {
      const nStr = contIdx[1];
      const n = nStr === undefined ? 0 : Number.parseInt(nStr, 10);
      // `name*0*=` — a continuation segment that is ALSO percent-encoded.
      // Only the first segment carries the `charset'lang'` prefix.
      if (isExtended) {
        if (n === 0) {
          const parts = value.split("'");
          if (parts.length >= 3) value = parts.slice(2).join("'");
        }
        try {
          value = decodeURIComponent(value);
        } catch {
          /* leave as-is when the escapes are malformed */
        }
      }
      let bucket = continuations.get(key);
      if (bucket === undefined) {
        bucket = new Map<number, string>();
        continuations.set(key, bucket);
      }
      bucket.set(n, value);
      continue;
    }
    if (!out.has(key)) out.set(key, value);
  }
  for (const [key, bucket] of continuations) {
    if (out.has(key)) continue;
    const joined = [...bucket.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v)
      .join('');
    out.set(key, joined);
  }
  return out;
}

/**
 * Walk one MIME entity, appending every usable text leaf to `into` in
 * document order. Never throws on structure it doesn't recognise — an
 * unknown type is simply not a candidate.
 */
function collectTextParts(entity: Buffer, into: TextCandidate[], depth: number): void {
  if (depth > MAX_MIME_DEPTH) return;
  const { headers, body } = splitEntity(entity);
  const type = headers.type === '' ? 'text/plain' : headers.type;

  if (type.startsWith('multipart/')) {
    const boundary = headers.params.get('boundary');
    if (boundary === undefined || boundary.length === 0) return;
    for (const part of splitMultipart(body, boundary)) {
      collectTextParts(part, into, depth + 1);
    }
    return;
  }

  // An attached part is not the message body — and neither is anything
  // INSIDE it. This check must precede the message/rfc822 recursion below:
  // with the order reversed, a forwarded .eml attachment was descended into
  // and its text/html collected, where it outranks the real message's
  // text/plain at selection time. Sender-controlled, and silent.
  if (headers.disposition === 'attachment') return;

  if (type === 'message/rfc822') {
    collectTextParts(decodeTransferEncoding(body, headers.encoding), into, depth + 1);
    return;
  }

  if (type !== 'text/html' && type !== 'text/plain') return;

  const bytes = decodeTransferEncoding(body, headers.encoding);
  const text = decodeCharset(bytes, headers.params.get('charset'));
  if (text.trim().length === 0) return;
  into.push({ mimeType: type, text });
}

/**
 * Split a multipart body on its boundary delimiter.
 *
 * A delimiter only counts at the start of a line (RFC 2046 §5.1.1), so the
 * boundary string appearing inside a base64 blob can't shred the message.
 * The preamble before the first delimiter and the epilogue after the closing
 * `--boundary--` are dropped.
 */
export function splitMultipart(body: Buffer, boundary: string): Buffer[] {
  const delim = Buffer.from(`--${boundary}`, 'latin1');
  const starts: number[] = [];
  let idx = body.indexOf(delim, 0);
  while (idx >= 0) {
    if (idx === 0 || body[idx - 1] === 0x0a) starts.push(idx);
    idx = body.indexOf(delim, idx + 1);
  }
  if (starts.length === 0) return [];

  const parts: Buffer[] = [];
  for (let k = 0; k < starts.length; k++) {
    const at = starts[k];
    if (at === undefined) continue;
    const afterDelim = at + delim.length;
    // `--boundary--` closes the multipart; nothing after it is a part.
    if (body[afterDelim] === 0x2d && body[afterDelim + 1] === 0x2d) break;
    const lineEnd = body.indexOf(0x0a, afterDelim);
    if (lineEnd < 0) break;
    const partStart = lineEnd + 1;
    const next = starts[k + 1];
    let partEnd = next === undefined ? body.length : next;
    // The CRLF immediately before a delimiter belongs to the delimiter.
    if (partEnd > partStart && body[partEnd - 1] === 0x0a) partEnd--;
    if (partEnd > partStart && body[partEnd - 1] === 0x0d) partEnd--;
    if (partEnd > partStart) parts.push(body.subarray(partStart, partEnd));
    if (next === undefined) break;
  }
  return parts;
}

// ---------------------------------------------------------------------------
// §5  Transfer-encoding and charset decoding
// ---------------------------------------------------------------------------

export function decodeTransferEncoding(body: Buffer, encoding: string): Buffer {
  switch (encoding) {
    case 'quoted-printable':
      return decodeQuotedPrintable(body);
    case 'base64':
      // Buffer's base64 decoder skips whitespace and stops at the first
      // character outside the alphabet, which is the tolerant behaviour we
      // want for mail produced by a long tail of clients.
      return Buffer.from(body.toString('latin1'), 'base64');
    default:
      // 7bit / 8bit / binary / absent / anything unrecognised: raw bytes.
      return body;
  }
}

function decodeQuotedPrintable(input: Buffer): Buffer {
  const out = Buffer.allocUnsafe(input.length);
  let o = 0;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === undefined) break;
    if (c !== 0x3d /* '=' */) {
      out[o++] = c;
      continue;
    }
    const a = input[i + 1];
    const b = input[i + 2];
    if (a === 0x0a) {
      i += 1; // soft line break "=\n"
      continue;
    }
    if (a === 0x0d && b === 0x0a) {
      i += 2; // soft line break "=\r\n"
      continue;
    }
    const hi = hexVal(a);
    const lo = hexVal(b);
    if (hi >= 0 && lo >= 0) {
      out[o++] = hi * 16 + lo;
      i += 2;
      continue;
    }
    // A bare '=' that isn't an escape. Real mail contains these; pass through.
    out[o++] = c;
  }
  return out.subarray(0, o);
}

function hexVal(byte: number | undefined): number {
  if (byte === undefined) return -1;
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30; // 0-9
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10; // A-F
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10; // a-f
  return -1;
}

/**
 * Bytes -> string via the WHATWG decoder, which already knows every label
 * that shows up in the real store (utf-8, us-ascii, iso-8859-1,
 * windows-1252) plus the legacy CJK sets. Non-fatal: undecodable bytes
 * become U+FFFD rather than throwing away the whole message.
 */
export function decodeCharset(bytes: Buffer, charset: string | undefined): string {
  const label = (charset ?? '').trim().replace(/^["']|["']$/g, '');
  if (label.length > 0) {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      /* unknown label -> fall through to utf-8 */
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

// ---------------------------------------------------------------------------
// §6  Entry points
// ---------------------------------------------------------------------------

export interface EmlxBody {
  /** Raw selected MIME part as text. HTML stays HTML. */
  body: string;
  status: ContentBodyStatus;
  /** Which part won, when one did. */
  mimeType?: 'text/html' | 'text/plain';
}

/** A body result for a ROWID with no `.emlx` file on disk. */
export const NOT_DOWNLOADED: EmlxBody = { body: '', status: 'not-downloaded' };

/**
 * Decode `.emlx` bytes already in memory. Pure — no I/O, so it is the unit
 * under test for every framing and MIME case.
 *
 * `partialFile` comes from the FILENAME (`<rowid>.partial.emlx`), not from
 * the content: such a file may hold only headers, and an empty result there
 * is absence, never a legitimately empty message.
 */
export function parseEmlxBuffer(buf: Buffer, partialFile: boolean): EmlxBody {
  let unframed: UnframeResult;
  try {
    unframed = unframeEmlx(buf);
  } catch {
    return { body: '', status: 'failed' };
  }

  const candidates: TextCandidate[] = [];
  try {
    collectTextParts(unframed.rfc822, candidates, 0);
  } catch {
    return { body: '', status: 'failed' };
  }

  const chosen =
    candidates.find((c) => c.mimeType === 'text/html') ?? candidates.find((c) => c.mimeType === 'text/plain');

  if (chosen === undefined) {
    // Nothing decodable came out. WHY it is empty is the whole point of
    // bodyStatus, so the incomplete cases must not report 'source-empty'.
    if (unframed.truncated) return { body: '', status: 'failed' };
    if (partialFile) return { body: '', status: 'partial' };
    return { body: '', status: 'source-empty' };
  }

  // A body did come out, but the frame says the file is cut short, or the
  // filename says Mail never finished downloading it: incomplete, not ok.
  const status: ContentBodyStatus = unframed.truncated || partialFile ? 'partial' : 'ok';
  return { body: chosen.text, status, mimeType: chosen.mimeType };
}

/**
 * Read and decode one `.emlx` file. Never throws: a message that can't be
 * read is a `failed` body, not a failed backfill.
 */
export function readEmlxBody(location: EmlxLocation): EmlxBody {
  let buf: Buffer;
  try {
    buf = readFileSync(location.path);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // The index said the file was there; it isn't any more (Mail moved the
    // message mid-backfill). That is absence, not corruption.
    if (code === 'ENOENT') return NOT_DOWNLOADED;
    return { body: '', status: 'failed' };
  }
  return parseEmlxBuffer(buf, location.partial);
}

/**
 * Resolve a body for one `messages.ROWID` against a prebuilt index.
 * A miss means Mail has an envelope but no message file on this machine.
 */
export function resolveBody(index: EmlxIndex, rowid: number): EmlxBody {
  const loc = index.lookup(rowid);
  if (loc === undefined) return NOT_DOWNLOADED;
  return readEmlxBody(loc);
}

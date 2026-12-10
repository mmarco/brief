/**
 * MIME parameter, multipart and decoding helpers. They were the MIME layer of the removed `.emlx` reader of this Mac
 * (add-browser-session-sources task 17.10). The iCloud Mail stored message (browser/storedMessage.ts), the Gmail raw
 * message and MIME reader, and the stored-body hydration (src/main/sourceBodies.ts) use them.
 */

// ---------------------------------------------------------------------------
// §1  MIME parameters and multipart bodies
// ---------------------------------------------------------------------------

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
  // sender controls this text completely: a header reader unfolds RFC 5322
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
// §2  Transfer-encoding and charset decoding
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

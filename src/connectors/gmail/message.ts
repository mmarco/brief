/**
 * The Gmail message resource as the gog helper hands it over
 * (`users.messages.get?format=full`), and the header helpers the source
 * mapper uses: address lists, header lookup, snippet decoding.
 */
import type { Context } from '../../index/classify-context.js';
import type { GmailPart } from './mime.js';

export interface GmailHeader {
  name: string;
  value: string;
}
export interface GmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  sizeEstimate?: number;
  payload?: GmailPart;
}

export interface MapGmailOptions {
  /** Authenticated account address (users.getProfile). Excluded from counterparts. */
  selfEmail: string | null;
  workDomains: readonly string[];
  /** Every Google account address Brief holds (src/db/contacts/ownAddresses.ts), read by the driver once per run. Never counterparts. */
  ownAddresses?: readonly string[];
  /** Apple Mail accounts' own addresses (src/db/contacts/ownAddresses.ts): never counterparts, never a work domain. */
  personalAddresses?: readonly string[];
  /** Test/dev escape hatch — forces the context tag. */
  contextOverride?: Context | undefined;
}

export interface ParsedAddress {
  name: string;
  email: string;
}

/**
 * Parse an RFC 5322 address-list header value: `"Anna L" <a@x>, b@y, Bob <bob@z>`.
 * Commas inside quoted display names are respected. Invalid entries are dropped.
 */
export function parseAddressList(value: string | undefined): ParsedAddress[] {
  if (!value) return [];
  const out: ParsedAddress[] = [];
  let cur = '';
  let inQuote = false;
  let depth = 0;
  const flush = (): void => {
    const p = parseOne(cur.trim());
    if (p) out.push(p);
    cur = '';
  };
  let escaped = false;
  for (const ch of value) {
    // RFC 5322 quoted-pair: a backslash inside quotes escapes the next char
    // (`"Smith \"Bob\", Jr" <bob@x>`); it must not toggle the quote state.
    if (escaped) {
      escaped = false;
      cur += ch;
      continue;
    }
    if (inQuote && ch === '\\') {
      escaped = true;
      cur += ch;
      continue;
    }
    if (ch === '"') inQuote = !inQuote;
    else if (!inQuote && ch === '<') depth += 1;
    else if (!inQuote && ch === '>') depth = Math.max(0, depth - 1);
    if (ch === ',' && !inQuote && depth === 0) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

function parseOne(s: string): ParsedAddress | null {
  if (s.length === 0) return null;
  const angle = /^(.*?)<([^<>]+)>\s*$/.exec(s);
  let name = '';
  let email = '';
  if (angle) {
    name = (angle[1] ?? '').trim();
    email = (angle[2] ?? '').trim();
  } else {
    email = s.trim();
  }
  name = name
    .replace(/^"(.*)"$/, '$1')
    .replace(/\\"/g, '"')
    .trim();
  email = email.toLowerCase();
  if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) return null;
  return { name, email };
}

export function headerValue(msg: GmailMessage, name: string): string | undefined {
  const lower = name.toLowerCase();
  // A malformed header entry (no `name`) must skip one header, not abort the page.
  return msg.payload?.headers?.find((h) => typeof h?.name === 'string' && h.name.toLowerCase() === lower)?.value;
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** `String.fromCodePoint` throws above 0x10FFFF; a hostile snippet must not abort a backfill. */
function codePointOr(n: number, fallback: string): string {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : fallback;
}

/** Gmail snippets are HTML-escaped (`&#39;`, `&amp;`). Decode the common forms. */
export function decodeSnippet(s: string | undefined): string {
  if (!s) return '';
  return s
    .replace(/&#(\d+);/g, (m, d: string) => codePointOr(Number(d), m))
    .replace(/&#x([0-9a-f]+);/gi, (m, h: string) => codePointOr(parseInt(h, 16), m))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITY[n.toLowerCase()] ?? m)
    .replace(/[\u200B\u200C\u200D\uFEFF]+/g, '')
    .trim();
}

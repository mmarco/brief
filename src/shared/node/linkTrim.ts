/**
 * Tracking-link trimming for the sanitized retrieval read (retrieval-link-trimming).
 *
 * Measured on the reference profile: 232.8 MB of indexed document text, of
 * which 164.2 MB sits inside URLs. A single realtor.com message is 50,388
 * characters with 41,403 of them in 59 per-recipient tracking links. That noise
 * is chunked, embedded, returned in snippets and sent to a model, and nobody
 * will ever read or click it.
 *
 * Two ordered rules, applied to BODY text only, inside `readRetrievalSource`:
 *
 *   1. Unwrap  a wrapper that carries its real destination inside itself
 *              (Safe Links, Mimecast, Google /url?q=, urldefense v3) becomes
 *              that destination.
 *   2. Collapse a URL still longer than MAX_URL_CHARS becomes its link text
 *              plus its host.
 *
 * A link's TEXT always survives both rules, so no readable word is lost, and a
 * collapsed link still names its host so "it pointed at realtor.com" survives.
 *
 * This module is pure: no I/O, no network, no Electron, no DB. Unwrapping is
 * string parsing — a destination is never opened, resolved or validated
 * against a remote service, so a read behaves identically offline.
 *
 * It is deliberately NOT part of markdown.ts: that module's output is STORED
 * (`normalizeContent` writes it into the source tables), and trimming must
 * never be stored. The stored record keeps the provider's real links, which is
 * what Content renders and what a deep link opens. markdown.ts holds the
 * precedent for the mechanism, though — it degrades `[label](javascript:…)` to
 * its label the same way.
 *
 * Every regex here is bounded on purpose. The unbounded forms in markdown.ts
 * were once a sender-triggered stall (48 s on 256 KB); this module scans the
 * same attacker-influenced text.
 */
import { isUnsafeUrl } from './markdown';

/**
 * Past this many characters a URL is carrying a token, not an address a person
 * would retype. Measured: median URL 199, p90 737, so 200 sits at the knee, and
 * the links people ask about are far shorter (a Zoom join ~90, a Docs link ~120).
 * A constant, not a setting: gstack-shortcut(dec-79858038).
 */
export const MAX_URL_CHARS = 200;

/** A wrapper inside a wrapper is real; a cycle is not. */
export const MAX_UNWRAP_HOPS = 3;

/** Query parameters that conventionally carry the real destination. */
const TARGET_PARAMS = ['url', 'u', 'q', 'target', 'redirect', 'destination'] as const;

/**
 * `[label](url)` — every quantifier is bounded, and the bounds are set from
 * real data, not taste: the reference corpus holds a 4,696-character tracking
 * URL, and an autolinked one appears as its own label, so a 500-character
 * label bound silently skipped exactly the links worth trimming.
 */
const MAX_MATCH = 20_000;
// The label may hold single newlines — a linked street address arrives as two
// lines — but never a blank line, so a match cannot span two paragraphs and
// swallow unrelated brackets. The alternatives are disjoint, so this stays
// linear. Without the newline case the real-profile run left 1,019 long URLs.
const LABEL = String.raw`(?:[^\][\n]|\n(?!\n)){0,2000}`;
const MARKDOWN_LINK = new RegExp(
  String.raw`\[(${LABEL})\]\(\s*<?([^()\s<>]{1,${MAX_MATCH}})>?\s*(?:"[^"\n]{0,200}")?\s*\)`,
  'g',
);

/**
 * `[![alt](image)](url)` — a banner image wrapped in a tracking link, the shape
 * marketing mail uses most. It needs its own pattern because a label holding
 * image syntax carries `[` and `]`, which MARKDOWN_LINK's label class excludes:
 * the real-profile run found 2,604 long URLs surviving in exactly this form.
 */
const LINKED_IMAGE = new RegExp(
  String.raw`\[\s*!\[([^\][\n]{0,2000})\]\([^()\s<>]{1,${MAX_MATCH}}\)\s*\]\(\s*<?([^()\s<>]{1,${MAX_MATCH}})>?\s*(?:"[^"\n]{0,200}")?\s*\)`,
  'g',
);

/** `![alt](url)` on its own: an over-long image address is noise the alt text replaces. */
const IMAGE = new RegExp(
  String.raw`!\[([^\][\n]{0,2000})\]\(\s*<?([^()\s<>]{1,${MAX_MATCH}})>?\s*(?:"[^"\n]{0,200}")?\s*\)`,
  'g',
);

/** `<https://…>` — turndown's angle autolink. */
const ANGLE_LINK = new RegExp(String.raw`<(https?://[^\s<>]{1,${MAX_MATCH}})>`, 'gi');

/**
 * Every remaining URL, wherever it sits. The patterns above handle well-formed
 * links and images; this is the safety net for everything else, because a
 * label can hold arbitrary inline Markdown (an image with a title, an image
 * followed by text) and enumerating those shapes is endless. Over the limit a
 * URL becomes its host here even inside `](…)`, which leaves a harmless
 * `[label](host)`: the words stay, the tracking target goes.
 */
const ANY_URL = new RegExp(String.raw`\bhttps?://[^\s<>)\]]{1,${MAX_MATCH}}`, 'gi');

/** Proofpoint urldefense v3 keeps its target in the path: `/v3/__<target>__;<token>`. */
const URLDEFENSE_V3 = new RegExp(String.raw`/v3/__(https?://[^\s]{1,${MAX_MATCH}}?)__;`, 'i');

const isHttp = (value: string): boolean => /^https?:\/\//i.test(value);

/** A destination we are willing to substitute for its wrapper. */
function usableTarget(candidate: string | null | undefined): string | null {
  if (candidate === undefined || candidate === null) return null;
  const value = candidate.trim();
  // Only http(s). Ingest already stripped unsafe schemes; unwrapping must not
  // resurrect one by pulling `?url=javascript:…` back out of a wrapper.
  if (!isHttp(value) || isUnsafeUrl(value)) return null;
  try {
    new URL(value);
  } catch {
    return null;
  }
  return value;
}

/** One hop: the destination this URL carries, or null when it carries none. */
function unwrapOnce(url: URL): string | null {
  // Proofpoint v3 first: its target is in the path, not a parameter. Other
  // urldefense versions (v1, v2) encode the target with a custom escaping
  // scheme; decoding it wrong would invent a destination the sender never
  // wrote, so they are left wrapped for the collapse rule to shorten:
  // gstack-shortcut(dec-7e8e6756), with shorteners, in TODOS.md.
  if (/(^|\.)urldefense\.(com|proofpoint\.com)$/i.test(url.hostname)) {
    const match = URLDEFENSE_V3.exec(url.pathname + url.search);
    return match === null ? null : usableTarget(decodeURIComponent(match[1]!));
  }
  for (const name of TARGET_PARAMS) {
    const target = usableTarget(url.searchParams.get(name));
    if (target !== null) return target;
  }
  // An unconventional parameter name still counts when its value is plainly a URL.
  for (const [, value] of url.searchParams) {
    const target = usableTarget(value);
    if (target !== null) return target;
  }
  return null;
}

/**
 * The real destination behind a wrapper, or the URL unchanged.
 *
 * Bounded at MAX_UNWRAP_HOPS, and a hop that fails to shorten the URL ends the
 * walk, so a self-referential wrapper terminates.
 */
export function unwrapUrl(raw: string): string {
  let current = raw;
  for (let hop = 0; hop < MAX_UNWRAP_HOPS; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return current;
    }
    const target = unwrapOnce(parsed);
    if (target === null || target.length >= current.length) return current;
    current = target;
  }
  return current;
}

/** The host a collapsed link keeps, without its `www.` noise. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./i, '') || null;
  } catch {
    return null;
  }
}

/**
 * What an over-long link becomes: its own words plus where it pointed. A link
 * whose text is the URL itself (an autolink) has no words to keep, so it
 * becomes the host alone.
 */
function collapsed(label: string, url: string): string {
  const host = hostOf(url);
  const text = label.trim();
  if (host === null) return text;
  if (!text || isHttp(text)) return host;
  return `${text} (${host})`;
}

/**
 * Unwrap every link's destination, then collapse the ones still over the
 * limit. Idempotent: a collapsed link holds no URL, and a link at or under the
 * limit is returned byte-identical.
 */
export function trimLinks(markdown: string): string {
  if (!markdown) return markdown;
  const trimmed = markdown
    // A linked banner image first: its own link would otherwise hide the
    // tracking URL from every pattern below.
    .replace(LINKED_IMAGE, (whole, alt: string, rawUrl: string) => {
      if (!isHttp(rawUrl)) return whole;
      const url = unwrapUrl(rawUrl);
      if (url.length > MAX_URL_CHARS) return collapsed(alt, url);
      return `[${alt}](${url})`;
    })
    .replace(IMAGE, (whole, alt: string, rawUrl: string) => {
      if (!isHttp(rawUrl)) return whole;
      const url = unwrapUrl(rawUrl);
      // An image address is never something a person asks for; past the limit
      // its alt text carries everything readable.
      if (url.length > MAX_URL_CHARS) return alt.trim();
      return url === rawUrl ? whole : `![${alt}](${url})`;
    })
    .replace(MARKDOWN_LINK, (whole, rawLabel: string, rawUrl: string) => {
      if (!isHttp(rawUrl)) return whole;
      const url = unwrapUrl(rawUrl);
      if (url.length > MAX_URL_CHARS) return collapsed(rawLabel, url);
      return url === rawUrl ? whole : `[${rawLabel}](${url})`;
    })
    .replace(ANGLE_LINK, (whole, rawUrl: string) => {
      const url = unwrapUrl(rawUrl);
      if (url.length > MAX_URL_CHARS) return hostOf(url) ?? '';
      return url === rawUrl ? whole : `<${url}>`;
    });
  return trimmed.replace(ANY_URL, (match) => {
    const url = unwrapUrl(match);
    if (url.length > MAX_URL_CHARS) return hostOf(url) ?? '';
    return url;
  });
}

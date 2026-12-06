/**
 * The lexical query, ported from sqlite-rag-mcp `search.py` (`_normalize` and
 * the token loop of `lexical_search`). See UPSTREAM.md.
 */

/** Lowercase, strip diacritics, collapse whitespace (mirrors the FTS tokenizer). upstream: search.py:21-26 */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Each word stripped to `[a-z0-9]` and made a prefix, so punctuation such as
 * `-` or `"` is never parsed as an FTS5 operator (upstream: search.py:36-43).
 *
 * Deviation (match-identifiers-in-search, UPSTREAM.md): a word whose
 * letters and digits are split by punctuation (`ana@work.com`, `INV-2041`)
 * is ALSO matched as the exact sequence of its pieces, last piece a prefix
 * (`"ana work com"*`), because that is how the tokenizer stored the text. The
 * joined form stays beside it, so `e-mails` still finds `emails`. The pieces
 * are `[a-z0-9]` only, so the quotes can hold nothing but plain tokens.
 */
export function queryTokens(query: string): string[] {
  const tokens: string[] = [];
  for (const raw of normalize(query).split(' ')) {
    const pieces = raw.match(/[a-z0-9]+/g) ?? [];
    if (!pieces.length) continue;
    if (pieces.length > 1) tokens.push(`"${pieces.join(' ')}"*`);
    tokens.push(pieces.join('') + '*');
  }
  return tokens;
}

/** Straight and typographic double quotes; any of them opens or closes a phrase. */
const QUOTE = /["“”]/u;

/**
 * Deviation (complete-uat-ws05-search-drive, REV-29, UPSTREAM.md 11): the
 * text between a balanced pair of double quotes is a phrase, its words reduced
 * to `[a-z0-9]` like every other word, matched whole and in order. Quotes pair
 * left to right; an odd last quote is punctuation, so a phrase still being
 * typed searches broadly. A phrase with no usable word is dropped. `words` are
 * the normalized whitespace words outside every phrase, quotes removed.
 */
export function parseQuery(query: string): { phrases: string[][]; words: string[] } {
  const parts = query.split(QUOTE);
  // An even number of parts means an odd number of quotes: the last one is unpaired.
  const unpaired = parts.length % 2 === 0;
  const phrases: string[][] = [],
    outside: string[] = [];
  parts.forEach((part, i) => {
    const quoted = i % 2 === 1 && !(unpaired && i === parts.length - 1);
    if (!quoted) {
      outside.push(part);
      return;
    }
    const pieces = normalize(part).match(/[a-z0-9]+/g) ?? [];
    if (pieces.length) phrases.push(pieces);
  });
  const words = normalize(outside.join(' '))
    .split(' ')
    .filter((word) => /[a-z0-9]/.test(word));
  return { phrases, words };
}

/** One FTS5 phrase (its pieces are `[a-z0-9]` only, so nothing can act as syntax). */
export const phraseExpr = (words: readonly string[]): string => `"${words.join(' ')}"`;

/**
 * A chunk holding at least one of the phrases, as one FTS5 expression, or null when there is none. Every phrase is
 * required per RECORD, which a chunk cannot express (a long record's phrases can sit in different chunks): callers add
 * `phraseRecordSql` (search.ts) when there are several.
 */
export function phraseAnyExpr(phrases: readonly (readonly string[])[]): string | null {
  if (!phrases.length) return null;
  return phrases.length === 1 ? phraseExpr(phrases[0]!) : `(${phrases.map(phraseExpr).join(' OR ')})`;
}

/**
 * The FTS5 MATCH expression, or null when no word survives. Explicit OR:
 * FTS5 defaults to AND, and with OR BM25 still ranks multi-term matches
 * higher while partial matches stay reachable (upstream: search.py:46-49).
 * With quoted phrases a chunk must hold a phrase and the broad words only rank: `P1 AND (P1 OR w1* …)` always
 * matches where P1 does, but BM25 counts the words. Several phrases are each required per record
 * (`phraseRecordSql`, search.ts).
 */
export function normalizeQuery(query: string): string | null {
  const { phrases, words } = parseQuery(query);
  const tokens = queryTokens(words.join(' '));
  const required = phraseAnyExpr(phrases);
  if (!required) return tokens.length ? tokens.join(' OR ') : null;
  return tokens.length ? `${required} AND (${[...phrases.map(phraseExpr), ...tokens].join(' OR ')})` : required;
}

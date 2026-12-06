/**
 * Plain text as display Markdown (preserve-source-formatting D5). The text is
 * escaped, not parsed: every character shows as typed, and a bare http(s)
 * URL stays a link. Each function reads its input once, so a body of
 * 4,000,000 characters converts in linear time (the rule of
 * src/shared/node/markdown.ts). No regex runs over the body.
 */

/**
 * Punctuation that can open an inline construct anywhere on a line: escapes,
 * code, emphasis, strikethrough, links and wikilinks, autolinks and HTML,
 * entities, table cells, highlights, setext rules and GFM email autolinks
 * (`@`). It is always escaped.
 */
const ALWAYS = new Set('\\`*_~[]<>&|=@');
/**
 * Punctuation that Markdown reads only in some places: a block marker at the
 * start of a line (`#`, `-`, `+`, `1.`, `1)`), `![` (also `!` at the end of
 * the text), `](`, and the `www.`
 * and `scheme:` that start a GFM autolink. Elsewhere it stays as typed: each
 * escape is a parser token, and many escapes in one long paragraph made the
 * parser several times slower (final review, finding 1).
 */
const AT_LINE_START = new Set('#-+.():!');
const AUTOLINK_SCHEMES = ['http', 'https', 'mailto', 'xmpp'];
/** Punctuation that ends a sentence, not a URL: a URL never ends with it. */
const URL_TAIL = new Set('.,:;!?\'"*_~');
const NBSP = ' ';

const isLineEnd = (char: string | undefined): boolean => char === '\n' || char === '\r';
const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t';
const isAsciiWord = (char: string | undefined): boolean => char !== undefined && /[A-Za-z0-9]/.test(char);
/** A character a URL can hold: no space, control character or angle bracket. */
const isUrlChar = (char: string): boolean => {
  const code = char.charCodeAt(0);
  return code > 0x20 && code !== 0x7f && char !== '<' && char !== '>' && !/\s/.test(char);
};

/**
 * The end of the bare http(s) URL that starts at `start` and ends before
 * `end`, or `start` when no URL starts there. `escapeInline` writes this
 * range as an autolink. 1.3 and 1.5 use it to keep their marks out of a URL.
 */
export function urlEnd(text: string, start: number, end: number): number {
  if (text[start] !== 'h' || isAsciiWord(text[start - 1])) return start;
  const scheme = text.startsWith('https://', start) ? 8 : text.startsWith('http://', start) ? 7 : 0;
  if (scheme === 0) return start;
  let stop = start + scheme;
  let parens = 0;
  let brackets = 0;
  while (stop < end && isUrlChar(text[stop]!)) {
    const char = text[stop];
    if (char === '(') parens++;
    else if (char === ')') parens--;
    else if (char === '[') brackets++;
    else if (char === ']') brackets--;
    stop++;
  }
  // Drop a sentence's closing punctuation and an unmatched closing bracket.
  for (;;) {
    const last = text[stop - 1]!;
    if (last === ')' && parens < 0) parens++;
    else if (last === ']' && brackets < 0) brackets++;
    else if (!URL_TAIL.has(last)) break;
    stop--;
  }
  return stop > start + scheme ? stop : start;
}

/** Whether `text` holds `word` (ASCII, any case) just before `at`. */
const wordBefore = (text: string, at: number, word: string): boolean =>
  at >= word.length && text.slice(at - word.length, at).toLowerCase() === word;

/** The position of the `.` or `)` of an ordered list marker (`12.`, `3)`) at `start`, or -1. */
function listDelimiter(text: string, start: number, end: number): number {
  let i = start;
  while (i < end && text[i]! >= '0' && text[i]! <= '9') i++;
  return i > start && (text[i] === '.' || text[i] === ')') ? i : -1;
}

/** Whether the punctuation at `i` can start a construct where it stands (see AT_LINE_START). */
function escapesHere(text: string, i: number, start: number, delimiter: number): boolean {
  const char = text[i]!;
  if (ALWAYS.has(char)) return true;
  if (i === start) return AT_LINE_START.has(char);
  switch (char) {
    case '.':
      return i === delimiter || wordBefore(text, i, 'www');
    case ')':
      return i === delimiter;
    case '(':
      return text[i - 1] === ']';
    case '!':
      // At the end of the text, a caller can write a link's `[` next.
      return i + 1 >= text.length || text[i + 1] === '[';
    case ':':
      return AUTOLINK_SCHEMES.some((scheme) => wordBefore(text, i, scheme));
    default:
      return false;
  }
}

/**
 * Append `text[start, end)` with each syntax character escaped and each URL
 * as an autolink. `start` counts as the start of a line, which is safe for a
 * run that starts mid-line too.
 */
function escapeRange(text: string, start: number, end: number, out: string[]): void {
  const delimiter = listDelimiter(text, start, end);
  let copied = start;
  for (let i = start; i < end; i++) {
    const char = text[i]!;
    if (char === 'h') {
      const stop = urlEnd(text, i, end);
      if (stop > i) {
        // An autolink reads its content as typed: no escape, no entity, no mark.
        out.push(text.slice(copied, i), '<', text.slice(i, stop), '>');
        copied = stop;
        i = stop - 1;
      }
    } else if (escapesHere(text, i, start, delimiter)) {
      out.push(text.slice(copied, i), '\\', char);
      copied = i + 1;
    }
  }
  out.push(text.slice(copied, end));
}

/** Append a run of spaces and tabs as no-break spaces, which Markdown never strips or reads as indentation. */
function pushHardBlanks(text: string, start: number, end: number, out: string[]): void {
  for (let i = start; i < end; i++) out.push(text[i] === '\t' ? NBSP.repeat(4) : NBSP);
}

/** A run of spaces and tabs as no-break spaces: the form a line's leading or trailing blanks take. */
export function hardBlanks(run: string): string {
  const out: string[] = [];
  pushHardBlanks(run, 0, run.length, out);
  return out.join('');
}

/** The same escaping for one run of inline text with no newline. */
export function escapeInline(text: string): string {
  const out: string[] = [];
  escapeRange(text, 0, text.length, out);
  return out.join('');
}

/**
 * Display Markdown that renders `text` as typed. Newlines are kept. Spaces
 * and tabs at the start or end of a line become no-break spaces, so
 * indentation shows, never starts a code block and is never trimmed.
 */
export function literalToMarkdown(text: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    // One line: blanks before, content, blanks after, then its line ending.
    let start = i;
    while (start < text.length && isBlank(text[start])) start++;
    pushHardBlanks(text, i, start, out);
    let end = start;
    while (end < text.length && !isLineEnd(text[end])) end++;
    let content = end;
    while (content > start && isBlank(text[content - 1])) content--;
    escapeRange(text, start, content, out);
    pushHardBlanks(text, content, end, out);
    i = end;
    while (i < text.length && isLineEnd(text[i])) i++;
    out.push(text.slice(end, i));
  }
  return out.join('');
}

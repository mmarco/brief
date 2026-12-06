/**
 * A Slack body as display Markdown (preserve-source-formatting D6). The input
 * is the stored text: the output of `slackText`
 * (src/connectors/slack/source-mapper.ts). It already holds `**bold**`,
 * `~~strike~~` and `[label](url)` as Markdown, and Slack's `_italic_` and
 * code as typed.
 * - Line starts: a `•`, `◦` or `▪` bullet nests one level for each 4 spaces
 *   before it, a `N. ` numbered item keeps its number, and a `> ` quote ends
 *   at the end of its line. A blank line separates each run of them from the
 *   next line, so Markdown does not pull that line in.
 * - A fence that shares a line with code moves to its own line. Text inside
 *   a fence does not change.
 * - Outside code, the Markdown that `slackText` wrote is kept, a known emoji
 *   code becomes the emoji, and all other text is escaped as plain text
 *   (literal.ts).
 * Every step reads the input a fixed number of times, so a body of
 * 4,000,000 characters converts in linear time.
 */
import { escapeInline, hardBlanks, urlEnd } from './literal';
import { replaceSlackEmoji } from './slackEmoji';

type Kind = 'blank' | 'text' | 'bullet' | 'number' | 'quote' | 'code';

const FENCE = '```';
const BULLETS = new Set(['•', '◦', '▪']);
/** The longest link address that `slackText` writes. */
const MAX_URL = 2000;
/** Every ASCII punctuation character. A backslash before any of them is a valid Markdown escape. */
const ASCII_PUNCTUATION = /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/g;

/** A letter or digit in any script. ASCII is checked first because it is most text. */
const isWord = (char: string | undefined): boolean => {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  if (code < 0x80) return (code >= 48 && code <= 57) || ((code | 0x20) >= 97 && (code | 0x20) <= 122);
  return /[\p{L}\p{N}]/u.test(char);
};
const isSpace = (char: string | undefined): boolean => char !== undefined && /\s/.test(char);
const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t';

/** How CommonMark classes a character next to a mark: whitespace (or a line edge), punctuation or symbol, or other. */
const flankClass = (char: string | undefined): 'space' | 'punct' | 'other' =>
  char === undefined || /\s/.test(char) ? 'space' : /[\p{P}\p{S}]/u.test(char) ? 'punct' : 'other';
/** CommonMark's left-flanking rule: a mark between `before` and `after` can open. */
const leftFlanking = (before: string | undefined, after: string | undefined): boolean => {
  const next = flankClass(after);
  return next !== 'space' && (next !== 'punct' || flankClass(before) !== 'other');
};
/** CommonMark's right-flanking rule: a mark between `before` and `after` can close. */
const rightFlanking = (before: string | undefined, after: string | undefined): boolean => {
  const previous = flankClass(before);
  return previous !== 'space' && (previous !== 'punct' || flankClass(after) !== 'other');
};

/** Text in a link label: every punctuation character escaped, and no autolink, because a link cannot hold a link. */
const escapeLabel = (text: string): string => text.replace(ASCII_PUNCTUATION, '\\$&');
/** A link address inside `<…>`: a backslash or `&` is escaped, so it is not read as an escape or an entity. */
const escapeAddress = (url: string): string => url.replace(/[\\&]/g, '\\$&');

/** Append the Markdown of `line[start, end)`, which holds no newline. */
function pushInline(line: string, start: number, end: number, out: string[]): void {
  // One pass finds every backtick run (by length) and the `]` that closes
  // each `[` when a `(` follows it.
  const runs = new Map<number, number[]>();
  const runRead = new Map<number, number>();
  const linkClose = new Map<number, number>();
  const openers: number[] = [];
  for (let p = start; p < end;) {
    const char = line[p];
    if (char === '`') {
      let q = p;
      while (q < end && line[q] === '`') q++;
      const list = runs.get(q - p);
      if (list) list.push(p);
      else runs.set(q - p, [p]);
      p = q;
      continue;
    }
    if (char === '[') openers.push(p);
    else if (char === ']') {
      const opener = openers.pop();
      if (opener !== undefined && line[p + 1] === '(') linkClose.set(opener, p);
    }
    p++;
  }

  // Code spans are found in order, so each list is read once from the front.
  const runCloser = (length: number, from: number, to: number): number => {
    const list = runs.get(length);
    if (!list) return -1;
    let read = runRead.get(length) ?? 0;
    while (read < list.length && list[read]! < from) read++;
    runRead.set(length, read);
    const at = list[read];
    return at !== undefined && at + length <= to ? at : -1;
  };

  // The `)` that ends the link address at `from`, or -1. The scan stops at
  // the next `](`, so two scans never read the same characters.
  const addressEnd = (from: number, to: number): number => {
    const head = line.slice(from, from + 8).toLowerCase();
    if (!head.startsWith('https://') && !head.startsWith('http://') && !head.startsWith('mailto:')) return -1;
    const limit = Math.min(to, from + MAX_URL + 1);
    let depth = 0;
    for (let p = from; p < limit; p++) {
      const char = line[p]!;
      if (char === ')') {
        if (depth === 0) return p;
        depth--;
      } else if (char === '(') depth++;
      else if ((char === ']' && line[p + 1] === '(') || char === '<' || char === '>' || /[\s\x00-\x1f\x7f]/.test(char))
        return -1;
    }
    return -1;
  };

  const convert = (from: number, to: number, inLink: boolean): void => {
    let copied = from;
    const flush = (until: number) => {
      if (until <= copied) return;
      const text = replaceSlackEmoji(line.slice(copied, until));
      out.push(inLink ? escapeLabel(text) : escapeInline(text));
    };
    const wrap = (at: number, open: number, close: number, mark: string, after: number) => {
      flush(at);
      out.push(mark);
      convert(open, close, inLink);
      out.push(mark);
      copied = after;
    };
    // The next `char` at or after `start`, or `to`. A bare URL is skipped whole.
    const findMark = (char: string, start: number, to: number): number => {
      let j = start;
      while (j < to && line[j] !== char) {
        const stop = line[j] === 'h' ? urlEnd(line, j, to) : j;
        j = stop > j ? stop : j + 1;
      }
      return j;
    };
    let i = from;
    while (i < to) {
      const char = line[i];
      // A bare URL holds no mark.
      if (char === 'h') {
        const stop = urlEnd(line, i, to);
        if (stop > i) {
          i = stop;
          continue;
        }
      }
      if (char === '`') {
        let q = i;
        while (q < to && line[q] === '`') q++;
        const close = runCloser(q - i, q, to);
        if (close >= 0) {
          // A code span shows its text as typed, so it is kept whole.
          flush(i);
          out.push(line.slice(i, close + q - i));
          i = copied = close + q - i;
          continue;
        }
        i = q;
        continue;
      }
      // `**bold**` and `~~strike~~` from slackText: the text inside holds no `*` (or `~`).
      if ((char === '*' || char === '~') && line[i + 1] === char) {
        const j = findMark(char, i + 2, to);
        if (j > i + 2 && j + 1 < to && line[j + 1] === char) {
          if (isSpace(line[i + 2]) || isSpace(line[j - 1])) {
            // A message stored before slackText checked for a space inside
            // the marks: show the single mark that was typed.
            flush(i);
            out.push(`\\${char}`);
            convert(i + 2, j, inLink);
            out.push(`\\${char}`);
            copied = j + 2;
          } else {
            // An autolink starts with `<`, which is punctuation to the flanking rule.
            const first = urlEnd(line, i + 2, j) > i + 2 ? '<' : line[i + 2];
            if (leftFlanking(line[i - 1], first) && rightFlanking(line[j - 1], line[j + 2])) {
              wrap(i, i + 2, j, char + char, j + 2);
            } else {
              // Markdown cannot open or close the mark here (a bold mention
              // after a letter, say), so the text shows without it.
              flush(i);
              convert(i + 2, j, inLink);
              copied = j + 2;
            }
          }
          i = j + 2;
          continue;
        }
        i += 2;
        continue;
      }
      // Slack's `_italic_`: no letter or digit just outside it, no space just
      // inside it, and a place where Markdown can open and close it.
      if (
        char === '_' &&
        !isWord(line[i - 1]) &&
        i + 1 < to &&
        !isSpace(line[i + 1]) &&
        leftFlanking(line[i - 1], line[i + 1]) &&
        (!rightFlanking(line[i - 1], line[i + 1]) || flankClass(line[i - 1]) === 'punct')
      ) {
        const j = findMark('_', i + 1, to);
        if (
          j < to &&
          j > i + 1 &&
          !isSpace(line[j - 1]) &&
          !isWord(line[j + 1]) &&
          rightFlanking(line[j - 1], line[j + 1]) &&
          (!leftFlanking(line[j - 1], line[j + 1]) || flankClass(line[j + 1]) === 'punct')
        ) {
          wrap(i, i + 1, j, '_', j + 1);
          i = j + 1;
          continue;
        }
      }
      if (char === '[' && !inLink) {
        const close = linkClose.get(i);
        const stop = close === undefined || close >= to ? -1 : addressEnd(close + 2, to);
        if (close !== undefined && stop >= 0) {
          flush(i);
          out.push('[');
          convert(i + 1, close, true);
          out.push('](<', escapeAddress(line.slice(close + 2, stop)), '>)');
          i = copied = stop + 1;
          continue;
        }
      }
      i++;
    }
    flush(to);
  };
  convert(start, end, false);
}

/** Append `line[start..]` as one line of inline text: blanks at either end become no-break spaces. */
function pushLine(line: string, start: number, out: string[]): void {
  let first = start;
  while (first < line.length && isBlank(line[first])) first++;
  let last = line.length;
  while (last > first && isBlank(line[last - 1])) last--;
  out.push(hardBlanks(line.slice(start, first)));
  pushInline(line, first, last, out);
  out.push(hardBlanks(line.slice(last)));
}

/** Text after a line-start marker that ends at `length`, when the line has any. */
const hasText = (line: string, length: number): boolean => line.slice(length).trim() !== '';

/** True when `line[from, to)` holds only spaces and tabs. */
function onlyBlanks(line: string, from: number, to = line.length): boolean {
  let p = from;
  while (p < to && isBlank(line[p])) p++;
  return p === to;
}

/** The number of a `N. ` line (1 to 9 digits), or -1. */
function itemNumber(line: string): number {
  let digits = 0;
  while (digits < line.length && digits <= 9 && line[digits]! >= '0' && line[digits]! <= '9') digits++;
  if (digits === 0 || digits > 9 || line[digits] !== '.' || line[digits + 1] !== ' ') return -1;
  // Markdown drops a leading zero, so `01. ` stays text and shows as typed.
  if (digits > 1 && line[0] === '0') return -1;
  return hasText(line, digits + 2) ? Number(line.slice(0, digits)) : -1;
}

/** Display Markdown for a Slack body. */
export function slackBodyToMarkdown(text: string): string {
  const out: string[] = [];
  let previous: Kind = 'blank';
  let first = true;
  let level = 0;
  let previousNumber = 0;
  // Markdown starts a new list when the delimiter changes, so an item whose
  // number does not follow the one before keeps its own number.
  let delimiter = '.';
  let inFence = false;

  const startLine = (kind: Kind) => {
    if (!first) out.push('\n');
    first = false;
    if (previous !== 'blank' && kind !== 'blank' && kind !== previous) out.push('\n');
    previous = kind;
  };

  const pushTextLine = (line: string) => {
    let spaces = 0;
    while (line[spaces] === ' ') spaces++;
    const isBullet = BULLETS.has(line[spaces] ?? '') && line[spaces + 1] === ' ' && hasText(line, spaces + 2);
    const number = isBullet ? -1 : itemNumber(line);
    const kind: Kind =
      line === ''
        ? 'blank'
        : isBullet
          ? 'bullet'
          : number >= 0
            ? 'number'
            : line.startsWith('> ') && hasText(line, 2)
              ? 'quote'
              : 'text';
    // A bullet goes at most one level deeper than the bullet before it, so
    // its indentation never starts a code block.
    const before = previous;
    const parent = before === 'bullet' ? level : 0;
    startLine(kind);
    if (kind === 'bullet') {
      level = Math.min(Math.floor(spaces / 4) + 1, parent + 1);
      out.push('  '.repeat(level - 1), '- ');
      pushLine(line, spaces + 2, out);
    } else if (kind === 'number') {
      if (before === 'number' && number !== previousNumber + 1) delimiter = delimiter === '.' ? ')' : '.';
      previousNumber = number;
      out.push(`${number}${delimiter} `);
      pushLine(line, line.indexOf(' ') + 1, out);
    } else if (kind === 'quote') {
      out.push('> ');
      pushLine(line, 2, out);
    } else if (kind === 'text') {
      pushLine(line, 0, out);
    }
  };

  const pushCode = (code: string) => {
    startLine('code');
    out.push(code);
  };

  // A fence after text with code after it opens a block only when a later
  // line holds a fence to close it. One search finds the last fence.
  const lastFence = text.lastIndexOf(FENCE);
  let nextLine = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    nextLine += raw.length + 1;
    // A line can close a fence, open one, or both. `at` moves past each fence.
    let at = 0;
    for (;;) {
      if (inFence) {
        const close = line.indexOf(FENCE, at);
        if (close < 0) {
          pushCode(line.slice(at));
          break;
        }
        if (close > at) pushCode(line.slice(at, close));
        pushCode(FENCE);
        inFence = false;
        at = close + FENCE.length;
        if (onlyBlanks(line, at)) break;
        continue;
      }
      const open = line.indexOf(FENCE, at);
      // A fence opens at the start of the line, or after text when nothing
      // follows it on the line. A fence after text with code after it opens
      // only when it is the last fence on its line and a later line holds a
      // fence. Any other fence in a sentence is text.
      const opensAfterText =
        onlyBlanks(line, open + FENCE.length) ||
        (line.indexOf(FENCE, open + FENCE.length) < 0 && lastFence >= nextLine);
      if (open < 0 || (open > at && !opensAfterText)) {
        pushTextLine(line.slice(at));
        break;
      }
      if (!onlyBlanks(line, at, open)) pushTextLine(line.slice(at, open));
      pushCode(FENCE);
      inFence = true;
      at = open + FENCE.length;
      if (onlyBlanks(line, at)) break;
    }
  }
  return out.join('');
}

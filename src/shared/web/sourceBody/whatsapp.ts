/**
 * A WhatsApp body as display Markdown (preserve-source-formatting D6), by
 * WhatsApp's help page "How to format your messages":
 * - Marks on one line: `*bold*`, `_italic_`, `~strike~`, `` `code` `` and
 *   triple-backtick monospace. A mark applies only with no space just inside
 *   it and no letter or digit just outside it, so `2 * 3 * 4` and
 *   `snake_case_name` stay text.
 * - Line starts: `- ` and `* ` bullets, `N. ` numbered items that keep their
 *   number, and `> ` quotes. A blank line separates each run of them from
 *   the next line, so Markdown does not pull that line in.
 * - All other text is escaped as plain text (literal.ts).
 * Every step reads the input a fixed number of times, so a body of
 * 4,000,000 characters converts in linear time.
 */
import { escapeInline, hardBlanks, urlEnd } from './literal';

type Mark = '*' | '_' | '~';
type Closer = Mark | 'tick' | 'ticks';
type Kind = 'blank' | 'text' | 'bullet' | 'number' | 'quote';

const MARKDOWN: Record<Mark, string> = { '*': '**', _: '_', '~': '~~' };
const isMark = (char: string | undefined): char is Mark => char === '*' || char === '_' || char === '~';
/** A letter or digit in any script. ASCII is checked first because it is most text. */
const isWord = (char: string | undefined): boolean => {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  if (code < 0x80) return (code >= 48 && code <= 57) || ((code | 0x20) >= 97 && (code | 0x20) <= 122);
  return /[\p{L}\p{N}]/u.test(char);
};
const isSpace = (char: string | undefined): boolean => {
  if (char === undefined) return false;
  const code = char.charCodeAt(0);
  if (code < 0x80) return code === 32 || (code >= 9 && code <= 13);
  return /\s/.test(char);
};
const isBlank = (char: string | undefined): boolean => char === ' ' || char === '\t';

/** Inline code that shows `content` as typed: its fence is longer than any backtick run inside it. */
function codeSpan(content: string): string {
  let longest = 0;
  let run = 0;
  for (const char of content) {
    run = char === '`' ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  const fence = '`'.repeat(longest + 1);
  const pad = content.startsWith('`') || content.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${content}${pad}${fence}`;
}

/** Append the marks of `line[start, end)` as Markdown, with all other text escaped. */
function pushInline(line: string, start: number, end: number, out: string[]): void {
  // Every position that can close a mark, in order. A URL holds none.
  const closers: Record<Closer, number[]> = { '*': [], _: [], '~': [], tick: [], ticks: [] };
  for (let p = start; p < end;) {
    const char = line[p];
    if (char === 'h') {
      const stop = urlEnd(line, p, end);
      if (stop > p) {
        p = stop;
        continue;
      }
    }
    if (char === '`') {
      let q = p;
      while (q < end && line[q] === '`') q++;
      if ((q - p === 1 || q - p === 3) && !isSpace(line[p - 1]) && !isWord(line[q]))
        closers[q - p === 1 ? 'tick' : 'ticks'].push(p);
      p = q;
      continue;
    }
    if (isMark(char) && p > start && !isSpace(line[p - 1]) && !isWord(line[p + 1])) closers[char].push(p);
    p++;
  }
  // Openers are tried in order, so each list is read once from the front.
  const read: Record<Closer, number> = { '*': 0, _: 0, '~': 0, tick: 0, ticks: 0 };
  const closerIn = (kind: Closer, from: number, to: number): number => {
    const list = closers[kind];
    while (read[kind] < list.length && list[read[kind]]! < from) read[kind]++;
    const at = list[read[kind]];
    return at !== undefined && at < to ? at : -1;
  };
  const opens = (at: number, length: number, to: number): boolean =>
    !isWord(line[at - 1]) && at + length < to && !isSpace(line[at + length]);

  const convert = (from: number, to: number, inside: ReadonlySet<Mark>): void => {
    let copied = from;
    const flush = (until: number) => {
      if (until > copied) out.push(escapeInline(line.slice(copied, until)));
    };
    let i = from;
    while (i < to) {
      const char = line[i];
      if (char === 'h') {
        const stop = urlEnd(line, i, to);
        if (stop > i) {
          i = stop;
          continue;
        }
      }
      if (isMark(char) && !inside.has(char) && opens(i, 1, to)) {
        const close = closerIn(char, i + 2, to);
        if (close >= 0) {
          flush(i);
          out.push(MARKDOWN[char]);
          convert(i + 1, close, new Set([...inside, char]));
          out.push(MARKDOWN[char]);
          i = copied = close + 1;
          continue;
        }
      }
      if (char === '`') {
        let q = i;
        while (q < to && line[q] === '`') q++;
        const length = q - i;
        if ((length === 1 || length === 3) && opens(i, length, to)) {
          const close = closerIn(length === 1 ? 'tick' : 'ticks', q + 1, to);
          if (close >= 0) {
            flush(i);
            out.push(codeSpan(line.slice(q, close)));
            i = copied = close + length;
            continue;
          }
        }
        i = q;
        continue;
      }
      i++;
    }
    flush(to);
  };
  convert(start, end, new Set());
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

/** Text after a line-start marker of `length` characters, when the line has any. */
const hasText = (line: string, length: number): boolean => line.slice(length).trim() !== '';

/** The number of a `N. ` line (1 to 9 digits), or -1. */
function itemNumber(line: string): number {
  let digits = 0;
  while (digits < line.length && digits <= 9 && line[digits]! >= '0' && line[digits]! <= '9') digits++;
  if (digits === 0 || digits > 9 || line[digits] !== '.' || line[digits + 1] !== ' ') return -1;
  // Markdown drops a leading zero, so `01. ` stays text and shows as typed.
  if (digits > 1 && line[0] === '0') return -1;
  return hasText(line, digits + 2) ? Number(line.slice(0, digits)) : -1;
}

/** Display Markdown for a WhatsApp body. */
export function whatsappToMarkdown(text: string): string {
  const out: string[] = [];
  let previous: Kind = 'blank';
  let previousNumber = 0;
  // Markdown starts a new list when the delimiter changes, so an item whose
  // number does not follow the one before keeps its own number.
  let delimiter = '.';
  let first = true;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const number = itemNumber(line);
    const kind: Kind =
      line === ''
        ? 'blank'
        : (line.startsWith('- ') || line.startsWith('* ')) && hasText(line, 2)
          ? 'bullet'
          : number >= 0
            ? 'number'
            : line.startsWith('> ') && hasText(line, 2)
              ? 'quote'
              : 'text';
    if (!first) out.push('\n');
    first = false;
    if (previous !== 'blank' && kind !== 'blank' && kind !== previous) out.push('\n');
    if (kind === 'bullet') {
      out.push('- ');
      pushLine(line, 2, out);
    } else if (kind === 'number') {
      if (previous === 'number' && number !== previousNumber + 1) delimiter = delimiter === '.' ? ')' : '.';
      previousNumber = number;
      const marker = `${number}${delimiter} `;
      out.push(marker);
      pushLine(line, line.indexOf(' ') + 1, out);
    } else if (kind === 'quote') {
      out.push('> ');
      pushLine(line, 2, out);
    } else if (kind === 'text') {
      pushLine(line, 0, out);
    }
    previous = kind;
  }
  return out.join('');
}

import { composerLinkAddress } from '../compose/linkAddress';
import type { MarkerDialect } from '../../../../shared/web/composerMarkers';

export type RichMark = 'bold' | 'italic' | 'strike' | 'code' | 'block' | 'quote' | 'link' | null;
export type RichRun = { text: string; mark: RichMark; rawStart: number; rawEnd: number; href?: string };
export type RichChatProjection = {
  raw: string;
  visible: string;
  runs: RichRun[];
  rawOffset: (visibleOffset: number, bias?: 'start' | 'end') => number;
};

type Token = { mark: RichMark; contentStart: number; close: number; after: number; href?: string };
const marks: Partial<Record<string, RichMark>> = { '*': 'bold', _: 'italic', '~': 'strike', '```': 'block' };

function markAt(raw: string, dialect: MarkerDialect, at: number, end: number): Token | null {
  const delimiter = raw.startsWith('```', at) ? '```' : raw[at]!;
  const mark = delimiter === '`' && dialect === 'slack' ? 'code' : marks[delimiter];
  if (!mark) return null;
  const contentStart = at + delimiter.length;
  if (mark === 'block') {
    const close = raw.indexOf(delimiter, contentStart);
    if (close > end) return { mark, contentStart, close, after: close + delimiter.length };
  }
  if (contentStart >= end || /\s/.test(raw[contentStart]!)) return null;
  const close = raw.indexOf(delimiter, contentStart + 1);
  if (close < 0 || close >= end || /\s/.test(raw[close - 1]!)) return null;
  return { mark, contentStart, close, after: close + delimiter.length };
}

function tokenAt(raw: string, dialect: MarkerDialect, at: number, end: number): Token | null {
  if (dialect === 'slack' && raw[at] === '[') {
    const match = /^\[([^\]\n\x60]{1,2000})\]\((https?:\/\/[^\s<>|)\x60]{1,2000})\)/.exec(raw.slice(at, end));

    if (match && composerLinkAddress(match[2]!)) {
      return {
        mark: 'link',
        contentStart: at + 1,
        close: at + 1 + match[1]!.length,
        after: at + match[0].length,
        href: match[2]!,
      };
    }
  }
  if (raw[at] === 'h') {
    const url = /^https?:\/\/[^\s<>()]+/.exec(raw.slice(at, end));
    if (url) {
      const close = at + url[0].length;
      return { mark: 'link', contentStart: at, close, after: close };
    }
  }
  return markAt(raw, dialect, at, end);
}

/** Preserve offsets in the original string, even when a fenced block spans lines. */
function* tokens(raw: string, dialect: MarkerDialect): Generator<Token> {
  let at = 0;
  while (at < raw.length) {
    const newline = raw.indexOf('\n', at);
    const end = newline < 0 ? raw.length : newline;
    if (dialect === 'slack' && raw.startsWith('> ', at) && end > at + 2) {
      yield { mark: 'quote', contentStart: at + 2, close: end, after: end };
      at = end;
    }
    let plain = at;
    while (at < end) {
      const token = tokenAt(raw, dialect, at, end);
      if (!token) {
        at++;
        continue;
      }
      if (plain < at) yield { mark: null, contentStart: plain, close: at, after: at };
      yield token;
      at = plain = token.after;
    }
    if (at > end) continue;
    if (plain < end) yield { mark: null, contentStart: plain, close: end, after: end };
    if (newline >= 0) yield { mark: null, contentStart: end, close: end + 1, after: end + 1 };
    at = end + 1;
  }
}

export function projectRichChat(raw: string, dialect: MarkerDialect): RichChatProjection {
  const runs: RichRun[] = [];
  const offsets: number[] = [];
  const endOffsets: number[] = [];
  let visible = '';
  const push = (text: string, mark: RichMark, rawStart: number, rawEnd: number, href?: string): void => {
    if (!text) return;
    runs.push({ text, mark, rawStart, rawEnd, ...(href ? { href } : {}) });
    for (let i = 0; i < text.length; i++) {
      offsets[visible.length + i] = rawStart + i;
      endOffsets[visible.length + i + 1] = rawStart + i + 1;
    }
    visible += text;
    offsets[visible.length] = rawEnd;
  };

  for (const token of tokens(raw, dialect)) {
    const { contentStart, close, mark, href } = token;
    push(raw.slice(contentStart, close), mark, contentStart, close, href);
    if (href) offsets[visible.length] = token.after;
  }
  return {
    raw,
    visible,
    runs,
    rawOffset: (offset, bias = 'start') => {
      const at = Math.max(0, Math.min(offset, visible.length));
      return (bias === 'end' ? endOffsets[at] : offsets[at]) ?? raw.length;
    },
  };
}

function closingWidth(mark: RichMark): number {
  if (mark === 'block') return 3;
  return mark === 'quote' || mark === 'link' ? 0 : 1;
}
function insertionOffset(draft: RichChatProjection, start: number, text: string) {
  let offset = draft.rawOffset(start);
  let position = 0;
  for (const run of draft.runs) {
    if (run.href && position === start) return run.rawStart - 1;
    position += run.text.length;
    if (position > start) break;
    if (position === start && run.mark && run.mark !== 'link') {
      // Typing after a styled word extends it. A space exits the style.
      offset = run.rawEnd + (/^\s/.test(text) ? closingWidth(run.mark) : 0);
    }
  }
  return offset;
}

function wholeRun(run: RichRun) {
  if (run.href) return { from: run.rawStart - 1, to: run.rawEnd + run.href.length + 3 };
  const width = closingWidth(run.mark);
  return { from: run.rawStart - (run.mark === 'quote' ? 2 : width), to: run.rawEnd + width };
}

function selectionRange(draft: RichChatProjection, start: number, end: number, deleting: boolean) {
  let position = 0;
  let touched: RichRun | undefined;
  for (const run of draft.runs) {
    const previous = position;
    position += run.text.length;
    if (previous >= end) break;
    if (position <= start) continue;
    // Separate markers and link destinations cannot be spliced together safely.
    if (touched && (run.mark || touched.mark)) return null;
    touched = run;
    if (deleting && run.mark && previous === start && position === end) return wholeRun(run);
  }
  return { from: draft.rawOffset(start), to: draft.rawOffset(end, 'end') };
}

/** Map one visible edit back to the native draft. A selection crossing styles needs the source editor. */
export function replaceRichText(draft: RichChatProjection, start: number, end: number, text: string) {
  const range = start === end ? null : selectionRange(draft, start, end, !text);
  if (start !== end && !range) return null;
  const from = range?.from ?? insertionOffset(draft, start, text);
  const to = range?.to ?? from;
  return { value: draft.raw.slice(0, from) + text + draft.raw.slice(to), caret: from + text.length };
}

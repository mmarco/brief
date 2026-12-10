import type { ContactMention } from '../../../shared/web/contactMention.js';

export interface DraftContact {
  contactId: string;
  label: string;
  offset: number;
}

export function contactQueryAt(text: string, caret: number): { start: number; end: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(?:^|[\s([{])@([\p{L}\p{M}\p{N} '’_-]{0,100})$/u.exec(before);
  if (match?.[1] === undefined) return null;
  return { start: caret - match[1].length - 1, end: caret, query: match[1].trim() };
}

export function questionWithMention(
  question: string,
  selection?: DraftContact,
): { question: string; mention?: ContactMention } {
  if (!selection) return { question: question.trim() };
  const before = question.slice(0, selection.offset).trim();
  const after = question.slice(selection.offset).trim();
  const prefix = before ? `${before} ` : '';
  const label = `@${selection.label}`;
  return {
    question: `${prefix}${label}${after ? ` ${after}` : ''}`,
    mention: { contactId: selection.contactId, start: prefix.length, end: prefix.length + label.length },
  };
}

export function moveDraftContact(oldText: string, newText: string, selection?: DraftContact): DraftContact | undefined {
  if (!selection || oldText === newText) return selection;
  let prefix = 0;
  while (prefix < oldText.length && prefix < newText.length && oldText[prefix] === newText[prefix]) prefix++;
  if (prefix >= selection.offset) return selection;
  let removed = oldText.length;
  let inserted = newText.length;
  while (removed > prefix && inserted > prefix && oldText[removed - 1] === newText[inserted - 1]) {
    removed--;
    inserted--;
  }
  return { ...selection, offset: removed <= selection.offset ? selection.offset + inserted - removed : inserted };
}

/** A text range in a mention field's displayed value: [start, end). */
export interface MentionRange {
  start: number;
  end: number;
}

const MENTION_LABEL_LIMIT = 24;
/**
 * Figure spaces (non-breaking) that give the inline chip room for its remove control. 4 is the
 * starting count; the field then fits the count to the measured chip (fitMentionPad).
 */
export const MENTION_PAD = 4;

/**
 * The text a native field holds under an inline Contact chip (inline-contact-mention-pill D1):
 * `@` and the label with no-break spaces, so a textarea never wraps inside the chip, then
 * figure spaces for the remove control. None of these characters can reopen the picker.
 */
export function mentionToken(label: string, pad = MENTION_PAD): string {
  const short = label.length > MENTION_LABEL_LIMIT ? `${label.slice(0, MENTION_LABEL_LIMIT - 1)}…` : label;
  return `@${short.replace(/ /g, '\u00a0')}${'\u2007'.repeat(Math.max(1, pad))}`;
}

/**
 * The figure-space count that makes the token as wide as the chip it sits under, to within
 * 1 figure space. The field's text and the chip's smaller bold label differ in width: digits
 * most, so a fixed count left a phone number's chip with spare space before its ×.
 */
export function fitMentionPad({
  pad,
  tokenWidth,
  neededWidth,
  figureWidth,
}: {
  pad: number;
  tokenWidth: number;
  neededWidth: number;
  figureWidth: number;
}): number {
  if (figureWidth <= 0 || tokenWidth <= 0 || neededWidth <= 0) return pad;
  const spare = tokenWidth - neededWidth;
  if (spare < 0) return pad + Math.ceil(-spare / figureWidth);
  // The chip reports integer client widths. Leave one CSS pixel before shrinking so rounding
  // at a fractional display scale cannot make the next layout grow the token again.
  const removable = Math.floor(Math.max(0, spare - 1) / figureWidth);
  return Math.max(1, pad - removable);
}

/** The field's displayed value: the text with the selected Contact's token at its offset. */
export function mentionLayout(
  value: string,
  contact: DraftContact | null | undefined,
  pad = MENTION_PAD,
): { display: string; token: MentionRange | null } {
  if (!contact) return { display: value, token: null };
  const offset = Math.min(Math.max(0, contact.offset), value.length);
  const token = mentionToken(contact.label, pad);
  return {
    display: value.slice(0, offset) + token + value.slice(offset),
    token: { start: offset, end: offset + token.length },
  };
}

/**
 * Turns a native edit of a displayed value back into the text without the token (D2).
 * `offset` is the token's new place, or null when the edit touched the token: then the
 * token's remaining characters go, the typed or pasted text stays where it was, and
 * `caret` is the place after that text. `before` is the selection the edit replaced: it
 * keeps text that starts with `@`, typed right before the chip, out of the token.
 */
export function reconcileMentionEdit(
  previousDisplay: string,
  nextDisplay: string,
  token: MentionRange,
  before?: MentionRange,
): { value: string; offset: number | null; caret?: number } {
  const limit = Math.min(previousDisplay.length, nextDisplay.length);
  const commonEnd = (max: number): number => {
    let n = 0;
    while (n < max && previousDisplay[previousDisplay.length - 1 - n] === nextDisplay[nextDisplay.length - 1 - n]) n++;
    return n;
  };
  let common = 0;
  while (common < limit && previousDisplay[common] === nextDisplay[common]) common++;
  // Use the earlier selection only when the edit could have replaced it; a stale one is ignored.
  const fits =
    before !== undefined && before.start <= common && previousDisplay.length - before.end <= commonEnd(limit);
  let prefix = fits ? Math.min(common, before.start) : common;
  const suffixLimit = fits ? Math.min(limit - prefix, previousDisplay.length - before.end) : limit - prefix;
  prefix = Math.min(prefix, limit);
  let suffix = 0;
  while (
    suffix < suffixLimit &&
    previousDisplay[previousDisplay.length - 1 - suffix] === nextDisplay[nextDisplay.length - 1 - suffix]
  ) {
    suffix++;
  }
  const changedEnd = previousDisplay.length - suffix;
  const shift = nextDisplay.length - previousDisplay.length;
  const touched =
    changedEnd > prefix ? prefix < token.end && changedEnd > token.start : prefix > token.start && prefix < token.end;
  if (!touched) {
    const start = changedEnd <= token.start ? token.start + shift : token.start;
    const end = start + token.end - token.start;
    return { value: nextDisplay.slice(0, start) + nextDisplay.slice(end), offset: start };
  }
  const leftEnd = Math.min(token.end, prefix);
  const rightStart = Math.max(token.start, changedEnd);
  let value = nextDisplay;
  if (rightStart < token.end) value = value.slice(0, rightStart + shift) + value.slice(token.end + shift);
  const leftRemoved = Math.max(0, leftEnd - token.start);
  if (leftRemoved) value = value.slice(0, token.start) + value.slice(leftEnd);
  const inserted = nextDisplay.length - suffix - prefix;
  return { value, offset: null, caret: prefix - leftRemoved + inserted };
}

/**
 * Plain text for a stray token: one restored by undo or pasted from a field, with no
 * Contact behind it. Figure spaces only come from tokens, so text without them is kept.
 */
export function cleanMentionText(text: string): string {
  if (!text.includes('\u2007')) return text;
  return text.replace(/\u2007/g, '').replace(/\u00a0/g, ' ');
}

/** Keeps a caret or selection from stopping inside the token: the chip moves as one unit (D4). */
export function snapMentionSelection(
  start: number,
  end: number,
  token: MentionRange,
  direction: 'backward' | 'forward',
): MentionRange {
  const inside = (index: number): boolean => index > token.start && index < token.end;
  if (start === end) {
    if (!inside(start)) return { start, end };
    const edge = direction === 'forward' ? token.end : token.start;
    return { start: edge, end: edge };
  }
  return { start: inside(start) ? token.start : start, end: inside(end) ? token.end : end };
}

import { describe, expect, it } from 'vitest';
import {
  contactQueryAt,
  mentionLayout,
  mentionToken,
  cleanMentionText,
  fitMentionPad,
  questionWithMention,
  reconcileMentionEdit,
  snapMentionSelection,
} from './contactMention';

describe('Contact selection', () => {
  it('matches a name with spaces at the caret and keeps the remaining text', () => {
    expect(contactQueryAt('Ask @dan so about Q4', 11)).toEqual({ start: 4, end: 11, query: 'dan so' });
    expect(contactQueryAt('dan@example.com', 15)).toBeNull();
    expect(contactQueryAt('@', 1)).toEqual({ start: 0, end: 1, query: '' });
  });

  it('sends the selected Contact with an exact span in the question', () => {
    expect(questionWithMention('What did say?', { contactId: 'contact', label: 'Dan Sopel', offset: 9 })).toEqual({
      question: 'What did @Dan Sopel say?',
      mention: { contactId: 'contact', start: 9, end: 19 },
    });
  });
});

describe('Inline mention token', () => {
  const eduardo = { contactId: 'c1', label: 'Eduardo Milagre', offset: 19 };
  const token = mentionToken('Eduardo Milagre');
  const value = 'what did I talk to  about?';
  const display = value.slice(0, 19) + token + value.slice(19);

  it('builds a non-breaking token with room for the remove control', () => {
    expect(token).toBe('@Eduardo\u00a0Milagre\u2007\u2007\u2007\u2007');
    expect(mentionToken('Maria Fernanda Albuquerque de Sousa')).toBe(
      '@Maria\u00a0Fernanda\u00a0Albuquer…\u2007\u2007\u2007\u2007',
    );
  });

  it('places the token at the offset and clamps a stale offset', () => {
    expect(mentionLayout(value, eduardo)).toEqual({ display, token: { start: 19, end: 19 + token.length } });
    expect(mentionLayout('abc', { ...eduardo, offset: 40 })).toEqual({
      display: `abc${token}`,
      token: { start: 3, end: 3 + token.length },
    });
    expect(mentionLayout(value, null)).toEqual({ display: value, token: null });
  });

  it('moves the offset for edits before the token and keeps it for edits after', () => {
    const range = { start: 19, end: 19 + token.length };
    expect(reconcileMentionEdit(display, display.slice(5), range)).toEqual({
      value: value.slice(5),
      offset: 14,
    });
    expect(reconcileMentionEdit(display, `${display} now`, range)).toEqual({ value: `${value} now`, offset: 19 });
  });

  it('drops the Contact when an edit touches the token and keeps the typed text in place', () => {
    const range = { start: 19, end: 19 + token.length };
    expect(reconcileMentionEdit(display, value, range)).toEqual({ value, offset: null, caret: 19 });
    const pasted = display.slice(0, range.end - 4) + 'Ana' + display.slice(range.end + 1);
    expect(reconcileMentionEdit(display, pasted, range)).toEqual({
      value: `${value.slice(0, 19)}Ana${value.slice(20)}`,
      offset: null,
      caret: 22,
    });
  });

  it('puts the caret where the chip was after a word delete takes part of the token', () => {
    const range = { start: 19, end: 19 + token.length };
    const wordDeleted = display.slice(0, range.end - 1) + display.slice(range.end);
    expect(reconcileMentionEdit(display, wordDeleted, range, { start: range.end, end: range.end })).toEqual({
      value,
      offset: null,
      caret: 19,
    });
  });

  it('reads text that starts with @ before the chip as text before the chip', () => {
    const range = { start: 19, end: 19 + token.length };
    const before = { start: 19, end: 19 };
    const at = display.slice(0, 19) + '@' + display.slice(19);
    expect(reconcileMentionEdit(display, at, range, before)).toEqual({
      value: 'what did I talk to @ about?',
      offset: 20,
    });
    const pasted = display.slice(0, 19) + '@foo ' + display.slice(19);
    expect(reconcileMentionEdit(display, pasted, range, before)).toEqual({
      value: 'what did I talk to @foo  about?',
      offset: 24,
    });
  });

  it('ignores an earlier selection that the edit could not have replaced', () => {
    const range = { start: 19, end: 19 + token.length };
    expect(reconcileMentionEdit(display, display.slice(5), range, { start: 40, end: 40 })).toEqual({
      value: value.slice(5),
      offset: 14,
    });
  });

  it('sizes the token pad to the chip, with at least 1 figure space', () => {
    expect(mentionToken('Dan', 2)).toBe('@Dan\u2007\u2007');
    expect(mentionToken('Dan', 0)).toBe('@Dan\u2007');
    expect(mentionLayout('ab', { contactId: 'c', label: 'Dan', offset: 1 }, 2)).toEqual({
      display: 'a@Dan\u2007\u2007b',
      token: { start: 1, end: 7 },
    });
  });

  it('keeps the extra space when rounded chip measurements could reverse the fit', () => {
    expect(fitMentionPad({ pad: 3, tokenWidth: 139.9, neededWidth: 140, figureWidth: 8.5 })).toBe(4);
    expect(fitMentionPad({ pad: 4, tokenWidth: 148.4, neededWidth: 139.8, figureWidth: 8.5 })).toBe(4);
  });

  it('picks the fewest figure spaces that leave room for the chip', () => {
    // A phone label in 15px digits is wider than its 13.33px bold chip label: drop the spare spaces.
    expect(fitMentionPad({ pad: 4, tokenWidth: 160, neededWidth: 128, figureWidth: 8.5 })).toBe(1);
    // A 1-word name needs more room than 4 spaces give.
    expect(fitMentionPad({ pad: 4, tokenWidth: 70, neededWidth: 80, figureWidth: 8.5 })).toBe(6);
    // Already within 1 figure space: keep it, so the token does not change back and forth.
    expect(fitMentionPad({ pad: 4, tokenWidth: 100, neededWidth: 94, figureWidth: 8.5 })).toBe(4);
    expect(fitMentionPad({ pad: 4, tokenWidth: 0, neededWidth: 94, figureWidth: 0 })).toBe(4);
  });

  it('turns a stray token back into plain text', () => {
    expect(cleanMentionText(`what did I talk to ${token} about?`)).toBe('what did I talk to @Eduardo Milagre about?');
    expect(cleanMentionText('a\u00a0b')).toBe('a\u00a0b');
  });

  it('never reopens the picker from the token', () => {
    expect(contactQueryAt(display, 19 + token.length)).toBeNull();
  });

  it('snaps a caret or range that falls inside the token', () => {
    const range = { start: 19, end: 19 + token.length };
    expect(snapMentionSelection(21, 21, range, 'forward')).toEqual({ start: range.end, end: range.end });
    expect(snapMentionSelection(21, 21, range, 'backward')).toEqual({ start: 19, end: 19 });
    expect(snapMentionSelection(16, 20, range, 'forward')).toEqual({ start: 16, end: range.end });
    expect(snapMentionSelection(3, 3, range, 'forward')).toEqual({ start: 3, end: 3 });
    expect(snapMentionSelection(19, range.end, range, 'forward')).toEqual(range);
  });
});

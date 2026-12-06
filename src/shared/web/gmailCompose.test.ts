import { describe, expect, it } from 'vitest';
import {
  COMPOSE_SAVE_DEBOUNCE_MS,
  MAX_ATTACHMENT_BYTES,
  SAVE_RETRY_DELAYS_MS,
  UNDO_SEND_MS,
  enableSendingNotice,
  parseAddressList,
} from './gmailCompose';

describe('compose constants', () => {
  it('holds the values the spec names', () => {
    expect(COMPOSE_SAVE_DEBOUNCE_MS).toBe(2_000);
    expect(UNDO_SEND_MS).toBe(5_000);
    expect(SAVE_RETRY_DELAYS_MS).toEqual([2_000, 4_000, 8_000]);
    expect(MAX_ATTACHMENT_BYTES).toBe(25 * 1024 * 1024);
  });
});

describe('parseAddressList', () => {
  it('accepts named and bare addresses across commas and semicolons and reports the rest', () => {
    expect(parseAddressList('Ana <ana@x.com>, ben@y.org; ana@')).toEqual({
      valid: ['ana@x.com', 'ben@y.org'],
      invalid: ['ana@'],
    });
  });

  it('returns nothing for empty or blank text', () => {
    expect(parseAddressList('')).toEqual({ valid: [], invalid: [] });
    expect(parseAddressList('  ,; \n ')).toEqual({ valid: [], invalid: [] });
  });

  it('splits on newlines and trims each entry', () => {
    expect(parseAddressList('  a@b.co \n\n c@d.example ')).toEqual({ valid: ['a@b.co', 'c@d.example'], invalid: [] });
  });

  it('keeps a quoted display name with a comma in one entry', () => {
    expect(parseAddressList('"Doe, Jane" <jane@x.com>, "Roe; Rick" <rick@y.org>')).toEqual({
      valid: ['jane@x.com', 'rick@y.org'],
      invalid: [],
    });
  });

  it('refuses entries that are not one address', () => {
    expect(
      parseAddressList('plain words, a@b, @b.com, a b@c.com, a@b.com>, Ana <ana@x.com> extra, a@@b.com').invalid,
    ).toEqual(['plain words', 'a@b', '@b.com', 'a b@c.com', 'a@b.com>', 'Ana <ana@x.com> extra', 'a@@b.com']);
  });

  it('accepts an address in angle brackets with no name', () => {
    expect(parseAddressList('<ana@x.com>')).toEqual({ valid: ['ana@x.com'], invalid: [] });
  });
});

// Value: protects=R64, Enable sending's answer reads the same in the compose-grant dialog and on the Settings entry,
// from one copy of the words; fails_when=the busy or withheld lines change in one place only; why_new=final fix wave
// D5; seam=none
describe('enableSendingNotice', () => {
  it("words Enable sending's answer: nothing after a grant, the busy line, else not allowed", () => {
    expect(enableSendingNotice({ allowed: true }, 'me@gmail.com')).toBeNull();
    expect(enableSendingNotice({ allowed: false }, 'me@gmail.com')).toBe('Sending is not allowed for me@gmail.com.');
    expect(enableSendingNotice({ allowed: false, busy: true }, 'me@gmail.com')).toBe(
      'Another Google sign-in is in progress. Try again when it finishes.',
    );
    expect(enableSendingNotice(null, 'me@gmail.com')).toBe('Sending is not allowed for me@gmail.com.');
  });
});

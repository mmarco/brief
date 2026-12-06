import { describe, expect, it } from 'vitest';
import { replaceSlackEmoji, slackEmoji, slackNameOf } from './slackEmoji';

describe('slackEmoji', () => {
  it('returns the emoji for a known Slack name', () => {
    expect(slackEmoji('+1')).toBe('👍');
    expect(slackEmoji('thumbsup')).toBe('👍');
    expect(slackEmoji('tada')).toBe('🎉');
  });

  it('returns null for an unknown or custom name', () => {
    expect(slackEmoji('party-parrot')).toBeNull();
    expect(slackEmoji('')).toBeNull();
  });

  it('returns null for names that exist on every object', () => {
    expect(slackEmoji('constructor')).toBeNull();
    expect(slackEmoji('__proto__')).toBeNull();
    expect(slackEmoji('toString')).toBeNull();
  });
});

describe('replaceSlackEmoji', () => {
  it('replaces a known code with a skin tone and keeps a custom code as typed', () => {
    expect(replaceSlackEmoji(':+1::skin-tone-3: ok :party-parrot:')).toBe('👍🏼 ok :party-parrot:');
  });

  it('leaves times and codes inside a link unchanged', () => {
    const input = 'at 10:30:45 see https://x.io/a:smile:b';
    expect(replaceSlackEmoji(input)).toBe(input);
  });

  it('replaces a code only with a non-word character or a line edge on both sides', () => {
    expect(replaceSlackEmoji(':tada:')).toBe('🎉');
    expect(replaceSlackEmoji('(:tada:)')).toBe('(🎉)');
    expect(replaceSlackEmoji('one\n:tada:\ntwo')).toBe('one\n🎉\ntwo');
    expect(replaceSlackEmoji(':tada::tada:')).toBe('🎉🎉');
    expect(replaceSlackEmoji('a:tada:')).toBe('a:tada:');
    expect(replaceSlackEmoji(':tada:b')).toBe(':tada:b');
    expect(replaceSlackEmoji('é:tada:')).toBe('é:tada:');
  });

  it('leaves a code inside an http link and keeps the text after the link', () => {
    expect(replaceSlackEmoji('http://x.io/:tada: and :tada:')).toBe('http://x.io/:tada: and 🎉');
  });

  it('puts a skin tone on the whole emoji, not after it', () => {
    // U+261D U+FE0F with medium skin tone is U+261D U+1F3FD (no variation selector).
    expect(replaceSlackEmoji(':point_up::skin-tone-4:')).toBe('☝\u{1F3FD}');
    // A pair with one Slack tone has the same tone on both people.
    expect(replaceSlackEmoji(':handshake::skin-tone-2:')).toBe('🤝🏻');
  });

  it('shows a lone skin tone code as its swatch and an emoji without skins as itself', () => {
    expect(replaceSlackEmoji(':skin-tone-6:')).toBe('\u{1F3FF}');
    expect(replaceSlackEmoji(':tada::skin-tone-3:')).toBe('🎉\u{1F3FC}');
  });

  it('keeps an unknown code with a skin tone as typed', () => {
    expect(replaceSlackEmoji(':party-parrot::skin-tone-3:')).toBe(':party-parrot::skin-tone-3:');
  });

  it('keeps names that exist on every object as typed', () => {
    expect(replaceSlackEmoji(':constructor: :__proto__:')).toBe(':constructor: :__proto__:');
  });

  it('finishes a 4,000,000-character body of punctuation within 2 s', () => {
    const input = ':<*`a:+'.repeat(4_000_000 / 7);
    const started = performance.now();
    expect(replaceSlackEmoji(input)).toBe(input);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('finishes a 4,000,000-character body of colons and name characters within 2 s', () => {
    const input = ':' + 'a'.repeat(3_999_999);
    const started = performance.now();
    expect(replaceSlackEmoji(input)).toBe(input);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('slackNameOf', () => {
  it('returns the Slack name of a standard emoji character', () => {
    expect(slackNameOf('👍')).toBe('+1');
    expect(slackNameOf('🎉')).toBe('tada');
  });

  it('returns null for a character that Slack has no name for', () => {
    expect(slackNameOf('a')).toBeNull();
    expect(slackNameOf('🇦')).toBeNull();
    expect(slackNameOf('')).toBeNull();
  });
});

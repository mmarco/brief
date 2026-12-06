import { describe, expect, it } from 'vitest';
import { SLACK_CUSTOM_NAME, slackCustomCodes, splitSlackCustomCodes } from './slackEmoji';

describe('slackCustomCodes', () => {
  it('returns the distinct custom names, without standard emoji and without codes inside a link', () => {
    expect(slackCustomCodes('a :chef-kiss: :+1: https://x.test/:no: :ありがとう: :chef-kiss:')).toEqual([
      'chef-kiss',
      'ありがとう',
    ]);
  });

  it('does not read a time, a word boundary or an upper-case name as a code', () => {
    expect(slackCustomCodes('at 10:30:45 x:y:z :Shout: a:b: :ok_1:')).toEqual(['ok_1']);
  });

  it('reads codes that touch each other', () => {
    expect(slackCustomCodes(':blob-a::blob-b:')).toEqual(['blob-a', 'blob-b']);
  });

  it('bounds a name at 100 characters', () => {
    expect(SLACK_CUSTOM_NAME.test('a'.repeat(100))).toBe(true);
    expect(SLACK_CUSTOM_NAME.test('a'.repeat(101))).toBe(false);
    expect(SLACK_CUSTOM_NAME.test("it's-ok+1")).toBe(true);
    expect(SLACK_CUSTOM_NAME.test('a b')).toBe(false);
  });
});

describe('names in other scripts (review finding 1)', () => {
  // Katakana with the long-vowel mark, an iteration mark, Thai and Devanagari vowel signs: modifier letters and marks.
  it.each(['サンキュー', 'コーヒー', '人々', 'ขอบคุณ', 'धन्यवाद', 'ありがとう', 'café'])(
    'reads :%s: as a custom code',
    (name) => {
      expect(SLACK_CUSTOM_NAME.test(name)).toBe(true);
      expect(slackCustomCodes(`ok :${name}: end`)).toEqual([name]);
      expect(splitSlackCustomCodes(`a :${name}: b`, () => true)).toEqual(['a ', { name }, ' b']);
    },
  );
});

describe('splitSlackCustomCodes', () => {
  it('splits text at each code that the caller knows, and keeps every other character', () => {
    expect(splitSlackCustomCodes('Nice :chef-kiss: and :other: :ありがとう:!', (n) => n !== 'other')).toEqual([
      'Nice ',
      { name: 'chef-kiss' },
      ' and :other: ',
      { name: 'ありがとう' },
      '!',
    ]);
  });

  it('returns the text whole when it holds no known code', () => {
    expect(splitSlackCustomCodes('10:30:45 https://a.test/:chef-kiss:', () => true)).toEqual([
      '10:30:45 https://a.test/:chef-kiss:',
    ]);
  });
});

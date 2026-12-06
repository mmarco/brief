import { describe, expect, it } from 'vitest';
import { MIN_QUERY_CODE_POINTS, SEARCH_DEBOUNCE_MS, isSearchable, searchQueryOf } from './searchTyping.js';

describe('the typing constants', () => {
  it('waits 150 ms and needs two code points (R3)', () => {
    expect(SEARCH_DEBOUNCE_MS).toBe(150);
    expect(MIN_QUERY_CODE_POINTS).toBe(2);
  });
});

describe('isSearchable', () => {
  it('needs two code points once trimmed', () => {
    expect(isSearchable('')).toBe(false);
    expect(isSearchable('a')).toBe(false);
    expect(isSearchable('  a  ')).toBe(false);
    expect(isSearchable('ab')).toBe(true);
    expect(isSearchable(' q3 ')).toBe(true);
  });

  it('counts an emoji or a CJK character once', () => {
    // An emoji is two UTF-16 units but one code point.
    expect(isSearchable('🎉')).toBe(false);
    expect(isSearchable('东')).toBe(false);
    expect(isSearchable('東京')).toBe(true);
  });
});

describe('searchQueryOf', () => {
  it('drops leading whitespace and keeps a trailing space, which marks a finished last word', () => {
    expect(searchQueryOf('  anna ')).toBe('anna ');
    expect(searchQueryOf('anna')).toBe('anna');
  });
});

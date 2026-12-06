import { describe, expect, test } from 'vitest';
import { buildLikePattern, buildMultiLikePattern, escapeLike } from './escapeSearch.js';

describe('escapeLike', () => {
  test('passes plain alphanumeric through unchanged', () => {
    expect(escapeLike('foo')).toBe('foo');
  });
  test('escapes percent and underscore', () => {
    expect(escapeLike('a%b_c')).toBe('a\\%b\\_c');
  });
  test('escapes backslash', () => {
    expect(escapeLike('a\\b')).toBe('a\\\\b');
  });
  test('handles empty', () => {
    expect(escapeLike('')).toBe('');
  });
});

describe('buildLikePattern', () => {
  test('wraps with %', () => {
    expect(buildLikePattern('foo')).toBe('%foo%');
  });
  test('escapes inner wildcards', () => {
    expect(buildLikePattern('100%')).toBe('%100\\%%');
  });
});

describe('buildMultiLikePattern', () => {
  test('empty input returns no patterns and empty fragment', () => {
    const r = buildMultiLikePattern('', 'name');
    expect(r.patterns).toEqual([]);
    expect(r.whereFragment).toBe('');
  });
  test('single token produces one LIKE clause', () => {
    const r = buildMultiLikePattern('foo', 'name');
    expect(r.patterns).toEqual(['%foo%']);
    expect(r.whereFragment).toBe(`name LIKE ? ESCAPE '\\' COLLATE NOCASE`);
  });
  test('multi token AND-joins LIKE clauses', () => {
    const r = buildMultiLikePattern('foo bar', 'col');
    expect(r.patterns).toEqual(['%foo%', '%bar%']);
    expect(r.whereFragment).toBe(`col LIKE ? ESCAPE '\\' COLLATE NOCASE AND col LIKE ? ESCAPE '\\' COLLATE NOCASE`);
  });
});

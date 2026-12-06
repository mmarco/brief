import { describe, expect, it } from 'vitest';
import { normalize, normalizeQuery, parseQuery, phraseAnyExpr, queryTokens } from './query';

describe('lexical query (upstream search.py parity)', () => {
  it('turns the upstream malformed queries into safe prefix words or nothing', () => {
    expect(normalizeQuery('"unbalanced AND (')).toBe('unbalanced* OR and*');
    expect(normalizeQuery('---')).toBeNull();
    expect(normalizeQuery('e-mails*')).toBe('"e mails"* OR emails*');
    expect(normalizeQuery('   ')).toBeNull();
    expect(normalizeQuery('NOT OR')).toBe('not* OR or*');
  });

  it('folds diacritics like the FTS tokenizer', () => {
    expect(normalize('São  Paulo')).toBe('sao paulo');
    expect(normalizeQuery('São')).toBe('sao*');
  });

  it('drops all-CJK queries (accepted limit of the ported tokenizer)', () => {
    expect(queryTokens('王小明')).toEqual([]);
    expect(normalizeQuery('王小明')).toBeNull();
  });

  it('matches a punctuated word as the phrase of its pieces as well as joined (UPSTREAM.md deviation)', () => {
    expect(queryTokens('anna.silva@example.com')).toEqual(['"anna silva example com"*', 'annasilvaexamplecom*']);
    expect(queryTokens('anna silva@example.com')).toEqual(['anna*', '"silva example com"*', 'silvaexamplecom*']);
    expect(queryTokens('INV-2041')).toEqual(['"inv 2041"*', 'inv2041*']);
    expect(queryTokens('(415) 555-1234')).toEqual(['415*', '"555 1234"*', '5551234*']);
    // Quotes and operators typed by the user never reach the expression.
    expect(queryTokens('"a"b"')).toEqual(['"a b"*', 'ab*']);
    expect(normalizeQuery('x AND" OR (y')).toBe('x* OR and* OR or* OR y*');
  });

  it('joins words with OR so any word matches', () => {
    expect(normalizeQuery('budget review')).toBe('budget* OR review*');
  });
});

// Quoted phrases (REV-29, complete-uat-ws05-search-drive D1, UPSTREAM.md deviation 11).
describe('quoted phrases', () => {
  it('parses a phrase beside a broad word', () => {
    expect(parseQuery('"budget review" q3')).toEqual({ phrases: [['budget', 'review']], words: ['q3'] });
  });

  it('parses typographic quotes', () => {
    expect(parseQuery('“São Paulo” office')).toEqual({ phrases: [['sao', 'paulo']], words: ['office'] });
  });

  it('treats an unbalanced quote as punctuation', () => {
    expect(parseQuery('"budget rev')).toEqual({ phrases: [], words: ['budget', 'rev'] });
    expect(normalizeQuery('"budget rev')).toBe('budget* OR rev*');
    // The pre-existing malformed inputs keep their broad expressions.
    expect(normalizeQuery('"unbalanced AND (')).toBe('unbalanced* OR and*');
    expect(normalizeQuery('x AND" OR (y')).toBe('x* OR and* OR or* OR y*');
  });

  it('splits a punctuated identifier into the phrase of its pieces', () => {
    expect(parseQuery('"INV-2041"')).toEqual({ phrases: [['inv', '2041']], words: [] });
    expect(normalizeQuery('"INV-2041"')).toBe('"inv 2041"');
  });

  it('drops a phrase with no usable word', () => {
    expect(parseQuery('"日本"')).toEqual({ phrases: [], words: [] });
    expect(normalizeQuery('"日本"')).toBeNull();
    expect(normalizeQuery('"" budget')).toBe('budget*');
  });

  it('requires every phrase and lets broad words only rank', () => {
    expect(normalizeQuery('"budget review" q3')).toBe('"budget review" AND ("budget review" OR q3*)');
    expect(normalizeQuery('"budget review"')).toBe('"budget review"');
    // Several phrases: a chunk holds at least one; the record must hold all (phraseRecordSql, search.ts).
    expect(normalizeQuery('"a b" "c d"')).toBe('("a b" OR "c d")');
    expect(normalizeQuery('"a b" x "c d"')).toBe('("a b" OR "c d") AND ("a b" OR "c d" OR x*)');
  });

  it('keeps an unquoted query exactly as before', () => {
    expect(parseQuery('budget review')).toEqual({ phrases: [], words: ['budget', 'review'] });
    expect(normalizeQuery('anna.silva@example.com')).toBe('"anna silva example com"* OR annasilvaexamplecom*');
  });

  it('builds the any-phrase expression', () => {
    expect(phraseAnyExpr([['budget', 'review']])).toBe('"budget review"');
    expect(phraseAnyExpr([['a'], ['c', 'd']])).toBe('("a" OR "c d")');
    expect(phraseAnyExpr([])).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { split } from './chunker';

// Ported from sqlite-rag-mcp tests/test_chunker.py, plus Brief's checks.
describe('chunker (upstream parity)', () => {
  it('keeps short text as a single chunk', () => {
    expect(split('hello world')).toEqual(['hello world']);
  });

  it('yields no chunks for empty text', () => {
    expect(split('')).toEqual([]);
    expect(split('\n\n\n')).toEqual([]);
  });

  it('splits long text with overlap', () => {
    const paragraphs = Array.from({ length: 20 }, (_, i) => `Paragraph ${i}. ` + 'word '.repeat(60).trim());
    const chunks = split(paragraphs.join('\n\n'), 200, 25);
    expect(chunks.length).toBeGreaterThan(1);
    const maxChars = 200 * 4 + 25 * 4 + 200;
    expect(chunks.every((c) => c.length <= maxChars)).toBe(true);
    // The tail of chunk N reappears at the head of chunk N+1.
    expect(chunks[1]).toContain(chunks[0]!.slice(-40));
  });

  it('respects paragraph boundaries', () => {
    expect(split('First paragraph.\n\nSecond paragraph.', 800)).toEqual(['First paragraph.\n\nSecond paragraph.']);
  });

  it('ends chunks at paragraph boundaries and starts each later chunk with the previous tail', () => {
    const para = (i: number) => `P${i} ` + 'x'.repeat(996);
    const text = Array.from({ length: 8 }, (_, i) => para(i)).join('\n\n');
    const chunks = split(text);
    // 3,004 chars fill chunk 1; each later chunk carries 400 chars of overlap.
    expect(chunks.length).toBe(4);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i]!.startsWith(chunks[i - 1]!.slice(-400))).toBe(true);
    expect(chunks[0]!.endsWith('x')).toBe(true);
  });

  it('keeps one oversize paragraph as one chunk', () => {
    const big = 'y'.repeat(10_000);
    expect(split(big)).toEqual([big]);
  });

  it('counts code points like Python, not UTF-16 units', () => {
    const emoji = '😀'.repeat(3000);
    const chunks = split(`${emoji}\n\n${'z'.repeat(150)}`);
    expect(chunks.length).toBe(1);
  });

  it('is deterministic', () => {
    const text = Array.from({ length: 30 }, (_, i) => `line ${i} ` + 'a b c '.repeat(50)).join('\n\n');
    expect(split(text)).toEqual(split(text));
  });
});

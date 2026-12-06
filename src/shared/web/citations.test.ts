import { describe, expect, it } from 'vitest';
import { CITE_RX, extractCitationIds, splitCitations } from './citations.js';

describe('extractCitationIds', () => {
  it('returns every id in order, duplicates included', () => {
    expect(extractCitationIds('a {{cite:content:gmail:1}} b {{cite:content:gmail:1}} c {{cite:contact:7}}')).toEqual([
      'content:gmail:1',
      'content:gmail:1',
      'contact:7',
    ]);
  });

  it('handles the punctuation real content ids carry', () => {
    const id = 'content:apple-mail:<91BC65C6-1F2A@icloud.com>';
    expect(extractCitationIds(`x {{cite:${id}}} y`)).toEqual([id]);
  });

  it('returns nothing for text without placeholders', () => {
    expect(extractCitationIds('no citations here {{cite:}} {{notacite:1}}')).toEqual([]);
  });

  it('is not affected by a leftover lastIndex on the shared regex', () => {
    CITE_RX.lastIndex = 12;
    expect(extractCitationIds('{{cite:a}}')).toEqual(['a']);
  });
});

describe('splitCitations', () => {
  it('splits text and citations in order', () => {
    expect(splitCitations('A {{cite:x}} B')).toEqual([
      { kind: 'text', text: 'A ' },
      { kind: 'cite', id: 'x' },
      { kind: 'text', text: ' B' },
    ]);
  });

  it('handles back-to-back citations and a leading citation', () => {
    expect(splitCitations('{{cite:x}}{{cite:y}}')).toEqual([
      { kind: 'cite', id: 'x' },
      { kind: 'cite', id: 'y' },
    ]);
  });

  it('keeps an unclosed placeholder visible when the message is finished', () => {
    expect(splitCitations('done {{cite:par')).toEqual([{ kind: 'text', text: 'done {{cite:par' }]);
  });

  it('holds back an unclosed placeholder while streaming', () => {
    expect(splitCitations('A {{cite:x}} then {{cite:par', { streaming: true })).toEqual([
      { kind: 'text', text: 'A ' },
      { kind: 'cite', id: 'x' },
      { kind: 'text', text: ' then ' },
      { kind: 'pending', text: '{{cite:par' },
    ]);
  });

  it('holds back a lone trailing brace, which the next chunk can complete', () => {
    expect(splitCitations('hello {', { streaming: true })).toEqual([
      { kind: 'text', text: 'hello ' },
      { kind: 'pending', text: '{' },
    ]);
  });

  it('shows a citation that closed across two chunks once the text arrives', () => {
    const half = splitCitations('see {{cite:content:gmail:1', { streaming: true });
    expect(half.at(-1)).toEqual({ kind: 'pending', text: '{{cite:content:gmail:1' });
    expect(splitCitations('see {{cite:content:gmail:1}}', { streaming: true })).toEqual([
      { kind: 'text', text: 'see ' },
      { kind: 'cite', id: 'content:gmail:1' },
    ]);
  });

  it('leaves braces that are not a placeholder alone', () => {
    expect(splitCitations('a {b} c', { streaming: true })).toEqual([{ kind: 'text', text: 'a {b} c' }]);
  });

  it('returns nothing for an empty string', () => {
    expect(splitCitations('')).toEqual([]);
    expect(splitCitations('', { streaming: true })).toEqual([]);
  });
});

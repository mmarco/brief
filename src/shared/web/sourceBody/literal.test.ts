// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { escapeInline, literalToMarkdown } from './literal';
import { FORMATTING_ELEMENTS, comparableText, renderBody } from './testing';

const TICKS = '```';

/** Text that Markdown, GFM or the Obsidian grammar would read as syntax. */
const LOOKS_LIKE_SYNTAX = [
  '# 1 pick',
  'Thanks,\nAna\n--\nAna Costa',
  'Title\n===',
  '1) Sushi',
  '1. one',
  '- item',
  '+ item',
  '> quoted',
  '    indented',
  `${TICKS}code`,
  'a*b*c',
  'snake_case_name',
  '~x~',
  '`tick`',
  '[label](https://x.io)',
  'a | b',
  '==soon==',
  '[[Note]]',
  '![[img.png]]',
  'Put <your name> on it',
  '<script>alert(1)</script>',
  'C:\\new\\table',
  '&copy; &lt;b&gt;',
  '\\*kept\\*',
];

/** A small seeded generator, so a failure names an input that reproduces. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('literalToMarkdown', () => {
  for (const input of LOOKS_LIKE_SYNTAX) {
    it(`shows ${JSON.stringify(input)} as typed`, () => {
      const body = renderBody(literalToMarkdown(input));
      expect(comparableText(body.textContent)).toBe(comparableText(input));
      for (const tag of FORMATTING_ELEMENTS) expect(body.querySelector(tag), tag).toBeNull();
    });
  }

  it('keeps a bare URL as one link whose text is the URL', () => {
    const body = renderBody(literalToMarkdown('see https://example.com/a_b_c now'));
    const links = [...body.querySelectorAll('a')];
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe('https://example.com/a_b_c');
    expect(comparableText(body.textContent)).toBe('see https://example.com/a_b_c now');
  });

  it('keeps punctuation that ends a sentence out of the link', () => {
    const body = renderBody(literalToMarkdown('(see https://example.com/a_b).'));
    expect([...body.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['https://example.com/a_b']);
    expect(comparableText(body.textContent)).toBe('(see https://example.com/a_b).');
  });

  it('shows random punctuation as typed', () => {
    // Single characters, plus the words that start an autolink or a list, so
    // the escapes that depend on their context are covered.
    const tokens = [
      ...'ab \n#*_~`[]()<>&|=:.-+!\\@019',
      'www.',
      'WWW.',
      'http',
      'https:',
      'mailto:',
      'xmpp:',
      'x.io',
      '1.',
      '2)',
    ];
    const random = seeded(20261117);
    for (let n = 0; n < 400; n++) {
      const length = 1 + Math.floor(random() * 40);
      let input = '';
      for (let i = 0; i < length; i++) input += tokens[Math.floor(random() * tokens.length)];
      const body = renderBody(literalToMarkdown(input));
      expect(comparableText(body.textContent), JSON.stringify(input)).toBe(comparableText(input));
      for (const tag of FORMATTING_ELEMENTS)
        expect(body.querySelector(tag), `${tag} in ${JSON.stringify(input)}`).toBeNull();
    }
  });

  it('shows block markers after a line start as typed, and leaves mid-line prose unescaped', () => {
    const prose = 'Line 1: see the report, at 10:30 (room B) - thanks!\nLine 2: done';
    expect(literalToMarkdown(prose)).toBe(prose);
    for (const input of ['# a\n- b\n+ c\n12. d\n3) e\n---\n===', 'a\n-\nb\n***', 'www.x.io/a*b*', 'mailto:a@b.co_x_']) {
      const body = renderBody(literalToMarkdown(input));
      expect(comparableText(body.textContent), JSON.stringify(input)).toBe(comparableText(input));
      for (const tag of FORMATTING_ELEMENTS) expect(body.querySelector(tag), tag).toBeNull();
    }
  });

  it('converts a 4,000,000-character body of punctuation within 2 s', () => {
    const started = performance.now();
    literalToMarkdown('<*`:'.repeat(1_000_000));
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('escapeInline', () => {
  it('keeps a run that ends in `!` from making an image of a link written after it', () => {
    const body = renderBody(`${escapeInline('wow!')}[label](https://x.io)`);
    expect(comparableText(body.textContent)).toBe('wow!label');
    expect(body.querySelector('a')?.textContent).toBe('label');
  });

  it('escapes one run of inline text the same way', () => {
    const body = renderBody(escapeInline('a*b*c [x](y) <b> ==hi== https://x.io/a_b'));
    expect(comparableText(body.textContent)).toBe('a*b*c [x](y) <b> ==hi== https://x.io/a_b');
    expect(body.querySelector('em')).toBeNull();
    expect(body.querySelector('a')?.textContent).toBe('https://x.io/a_b');
  });
});

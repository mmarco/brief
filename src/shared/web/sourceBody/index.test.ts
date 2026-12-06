import { describe, expect, it } from 'vitest';
import { bodyDialect, slackEmoji, sourceBodyMarkdown, type BodyDialect, type BodyFormat } from './index';
import { literalToMarkdown } from './literal';
import { slackBodyToMarkdown } from './slack';
import { whatsappToMarkdown } from './whatsapp';

const INPUT = '# Plan\n* one :+1: *bold* ~gone~\n• two\n> quote';

describe('sourceBodyMarkdown', () => {
  for (const dialect of ['markdown', 'obsidian'] as const) {
    it(`returns ${dialect} text unchanged`, () => {
      expect(sourceBodyMarkdown(INPUT, dialect)).toBe(INPUT);
    });
  }

  it('converts each source dialect with its own function', () => {
    expect(sourceBodyMarkdown(INPUT, 'literal')).toBe(literalToMarkdown(INPUT));
    expect(sourceBodyMarkdown(INPUT, 'whatsapp')).toBe(whatsappToMarkdown(INPUT));
    expect(sourceBodyMarkdown(INPUT, 'slack')).toBe(slackBodyToMarkdown(INPUT));
  });

  it('re-exports the dialect rule and the emoji lookup', () => {
    const format: BodyFormat = 'text';
    const dialect: BodyDialect = bodyDialect('imessage', format);
    expect(dialect).toBe('literal');
    expect(slackEmoji('+1')).toBe('👍');
  });
});

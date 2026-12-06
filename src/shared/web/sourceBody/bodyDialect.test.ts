import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ContentSource } from '../types/content';
import { bodyDialect, type BodyDialect, type BodyFormat } from './bodyDialect';

type Expected = Record<BodyFormat | 'none', BodyDialect>;

const own = (dialect: BodyDialect): Expected => ({ html: dialect, text: dialect, markdown: dialect, none: dialect });
/** Mail and calendars: one source holds HTML and plain bodies. */
const mixed: Expected = { html: 'markdown', text: 'literal', markdown: 'markdown', none: 'markdown' };
/** Sources that store plain text only: a body with no format is plain text. A stored format still wins. */
const plain: Expected = { html: 'markdown', text: 'literal', markdown: 'markdown', none: 'literal' };
/** Every other source: only an explicit `text` body is literal. */
const other: Expected = { html: 'markdown', text: 'literal', markdown: 'markdown', none: 'markdown' };

/** One case per member of ContentSource. tsc refuses a missing member; the test below refuses it at run time. */
const CASES: Record<ContentSource, Expected> = {
  obsidian: own('obsidian'),
  slack: own('slack'),
  whatsapp: own('whatsapp'),
  gmail: mixed,
  'apple-mail': mixed,
  'outlook-mail': mixed,
  'google-calendar': mixed,
  'apple-calendar': mixed,
  imessage: plain,
  'apple-notes': plain,
  'google-drive': plain,
  'apple-contacts': plain,
  'google-contacts': plain,
  outlook: other,
  teams: other,
  notion: other,
  confluence: other,
  dropbox: other,
  onedrive: other,
  'outlook-calendar': other,
  'meeting-transcript': other,
};

/** The members of `ContentSource` as written in its declaration. */
function declaredSources(): string[] {
  const text = readFileSync(join(__dirname, '..', 'types', 'content.ts'), 'utf8');
  const start = text.indexOf('export type ContentSource =');
  const end = text.indexOf(';', start);
  return [...text.slice(start, end).matchAll(/\|\s*'([^']+)'/g)].map((match) => match[1]!);
}

describe('bodyDialect', () => {
  it('has one case for every member of ContentSource', () => {
    const declared = declaredSources();
    expect(declared.length).toBeGreaterThan(0);
    expect(Object.keys(CASES).sort()).toEqual([...declared].sort());
  });

  for (const [source, expected] of Object.entries(CASES) as [ContentSource, Expected][]) {
    it(`names the dialect of ${source}`, () => {
      expect(bodyDialect(source, 'html')).toBe(expected.html);
      expect(bodyDialect(source, 'text')).toBe(expected.text);
      expect(bodyDialect(source, 'markdown')).toBe(expected.markdown);
      expect(bodyDialect(source, undefined)).toBe(expected.none);
    });
  }
});

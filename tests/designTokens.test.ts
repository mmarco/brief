/** Type guard (tighten-manuscript-design): see tests/designTokens/scan.ts. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cssFindings, inlineFindings, ROOT } from './designTokens/scan';

describe('design tokens', () => {
  it('sets type only through the six roles at the four sizes', () => {
    expect(cssFindings().map((f) => `${f.file}:${f.line} ${f.text}`)).toEqual([]);
  });

  it('sets no inline font size, weight or tracking in a component', () => {
    expect(inlineFindings().map((f) => `${f.file}:${f.line} ${f.text}`)).toEqual([]);
  });

  it('loads only the font files the roles use', () => {
    const fonts = readFileSync(join(ROOT, 'styles', 'fonts.css'), 'utf8');
    const faces = [...fonts.matchAll(/font-family: '?([\w ]+?)'?;\s+font-style: (\w+);\s+font-weight: (\d+)/g)].map(
      (m) => `${m[1]} ${m[3]} ${m[2]}`,
    );
    expect(faces.sort()).toEqual([
      'IBM Plex Mono 400 normal',
      'Lato 400 italic',
      'Lato 400 normal',
      'Lato 700 normal',
      'Material Symbols Outlined 400 normal',
      'Newsreader 400 italic',
      'Newsreader 400 normal',
    ]);
  });
});

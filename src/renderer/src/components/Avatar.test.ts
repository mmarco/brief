/** Avatar: monograms from real names only; square except in the conversation. */
import { describe, expect, test } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Avatar, monogramFor } from './Avatar.js';

describe('monogramFor', () => {
  test('takes the first letters of the first two words of a name', () => {
    expect(monogramFor('Anna Lopez')).toBe('AL');
    expect(monogramFor('Anna María Lopez')).toBe('AM');
    expect(monogramFor('Priya')).toBe('P');
  });
  test('never takes a character of an identifier', () => {
    expect(monogramFor('(415) 555-1234')).toBeNull();
    expect(monogramFor('+1 415 555 1234')).toBeNull();
    expect(monogramFor('alice@example.com')).toBeNull();
    expect(monogramFor('')).toBeNull();
  });
  test('a name Brief only fell back to is not a name', () => {
    expect(monogramFor('Long Example', false)).toBeNull();
  });
});

describe('Avatar', () => {
  test('a number-only Contact shows the person glyph, not "(5"', () => {
    const html = renderToStaticMarkup(
      React.createElement(Avatar, { name: '(415) 555-1234', uri: null, nameKnown: false, size: 'md' }),
    );
    expect(html).toContain('avatar--glyph');
    expect(html).toContain('>person<');
    expect(html).not.toContain('(5');
  });
  test('a named Contact shows its initials, square unless round is asked for', () => {
    const square = renderToStaticMarkup(React.createElement(Avatar, { name: 'Anna Lopez', uri: null }));
    expect(square).toContain('>AL<');
    expect(square).not.toContain('avatar--round');
    expect(renderToStaticMarkup(React.createElement(Avatar, { name: 'Anna Lopez', uri: null, round: true }))).toContain(
      'avatar--round',
    );
  });
  test('a photo wins and keeps the size', () => {
    const html = renderToStaticMarkup(
      React.createElement(Avatar, { name: 'Anna Lopez', uri: 'brief-media://x', size: 'xl' }),
    );
    expect(html).toMatch(/<img[^>]*width="64"/);
  });
});

describe('Avatar xxl', () => {
  test('the Contact header size is 96px with display-size initials', () => {
    expect(
      renderToStaticMarkup(React.createElement(Avatar, { name: 'Anna Lopez', uri: 'brief-media://x', size: 'xxl' })),
    ).toMatch(/<img[^>]*width="96"/);
    const named = renderToStaticMarkup(
      React.createElement(Avatar, { name: 'Anna Lopez', uri: null, size: 'xxl', round: true }),
    );
    expect(named).toContain('avatar--xxl');
    expect(named).toContain('>AL<');
  });
});

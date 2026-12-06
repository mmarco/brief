/** StatusMark: an 8px square and words; never a pill. */
import { describe, expect, test } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusMark, type StatusMarkKind } from './StatusMark.js';

describe('StatusMark', () => {
  test.each<[StatusMarkKind, string]>([
    ['on', 'Connected · checked 2 min ago'],
    ['busy', 'Importing · 1,240 of 5,000'],
    ['off', 'Not connected'],
    ['err', 'Native binding unavailable'],
    ['need', 'Needs Full Disk Access'],
  ])('%s renders its square and its words', (kind, words) => {
    const html = renderToStaticMarkup(React.createElement(StatusMark, { kind, children: words }));
    expect(html).toContain(`brief-status-mark--${kind}`);
    expect(html).toContain('brief-status-mark__square');
    expect(html).toContain(words);
    expect(html).not.toMatch(/pill|badge/);
  });
});

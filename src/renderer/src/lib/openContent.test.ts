/**
 * `contentHref` — the /content/:id route encoding, round-tripped for real ids.
 *
 * Every list surface in the app (Today, Contact, Topic, Group, search results,
 * Brief citation chips) navigates through this one function, and the id it is
 * handed is NOT a tidy slug. Real ids carry the characters that break a URL
 * path segment:
 *
 *   gmail:CAH7x...@mail.gmail.com          colon, at-sign, dots
 *   apple-calendar:<extId>:1757548800000   two colons
 *   apple-mail:<BYAPR12MB2694@outlook.com> angle brackets
 *   apple-mail:<100%off@x.example>         a literal percent
 *
 * That last one is the reason these tests exist rather than a single
 * `encodeURIComponent` assertion. `%` is legal in an RFC 2822 Message-ID, so
 * an unencoded id produces a path segment react-router cannot decode, and a
 * DOUBLE decode on the other side raises URIError mid-render. ContentPage has
 * no ErrorBoundary above it, so either mistake blanks the entire window rather
 * than showing a "not found" screen.
 *
 * So the assertions are written as a ROUND TRIP through the real router
 * (`contentHref` in, `useParams` out) rather than against the literal encoded
 * string: that is the invariant the page depends on, and it stays true no
 * matter how react-router spells its internals.
 */

import React from 'react';
import { describe, expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { contentHref } from './openContent.js';
import { setBriefForTests } from './brief.js';

/** Renders whatever `useParams().id` resolves to at the /content/:id route. */
function Echo(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  return React.createElement('span', { id: 'seen' }, id ?? '(undefined)');
}

/**
 * Undo the escaping `renderToStaticMarkup` applies to a text child.
 *
 * React escapes `<`, `>` and `&` on the way out — which is the behavior the
 * ContentPage tests rely on for safety, but here it is pure noise: real
 * Message-ID ids are full of angle brackets and we are asserting on the
 * router's output, not React's. Without this the test fails on its own
 * harness and reads exactly like an encoding bug in `contentHref`.
 */
function unescapeHtml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Drive `href` through the real router and return the id the page receives. */
function roundTrip(href: string): string {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      { initialEntries: [href] },
      React.createElement(
        Routes,
        null,
        React.createElement(Route, {
          path: '/content/:id',
          element: React.createElement(Echo),
        }),
      ),
    ),
  );
  const match = /<span id="seen">([\s\S]*?)<\/span>/.exec(html);
  return match?.[1] === undefined ? '(no match)' : unescapeHtml(match[1]);
}

const REAL_IDS = [
  'gmail:18f3a9c2b1',
  'gmail:CAH7xQmT_9k+abc@mail.gmail.com',
  'apple-calendar:04A3F1C2-1B2C-4D5E-9F00-112233445566:1757548800000',
  'apple-mail:<BYAPR12MB2694ABCDEF@BYAPR12MB2694.namprd12.prod.outlook.com>',
  'apple-mail:rowid:88421',
  'apple-notes:x-coredata://ACF1/ICNote/p1234',
  'imessage:iMessage;-;+15551234567:1757548800000',
];

describe('contentHref', () => {
  test('produces a /content/ path', () => {
    expect(contentHref('gmail:m1')).toBe('/content/gmail%3Am1');
  });

  test('percent-encodes the id into a single path segment', () => {
    // A colon or slash left raw would split the segment and the route would
    // either miss or hand the page a truncated id.
    const href = contentHref('apple-notes:x-coredata://ACF1/ICNote/p1234');
    expect(href.slice('/content/'.length)).not.toContain('/');
    expect(href.split('/')).toHaveLength(3); // '', 'content', '<encoded>'
  });

  test.each(REAL_IDS)('round-trips a real id unchanged: %s', (id) => {
    expect(roundTrip(contentHref(id))).toBe(id);
  });

  test('a literal percent in a Message-ID survives the round trip', () => {
    // The URIError case. `%of` is not a valid escape sequence, so an
    // unencoded id makes decoding throw and — with no ErrorBoundary above
    // ContentPage — takes the whole window blank instead of rendering
    // "Content not found".
    const id = 'apple-mail:<100%off@promo.example.com>';
    expect(contentHref(id)).toContain('%25');
    expect(roundTrip(contentHref(id))).toBe(id);
  });

  test('a lone percent sign, the minimal form of the same bug', () => {
    expect(roundTrip(contentHref('apple-mail:<%@x.example>'))).toBe('apple-mail:<%@x.example>');
  });

  test('a hash in an id does not truncate the route (HashRouter runs this app)', () => {
    const id = 'apple-mail:<a#b@x.example>';
    expect(contentHref(id)).not.toContain('#');
    expect(roundTrip(contentHref(id))).toBe(id);
  });

  test('a question mark is encoded rather than starting a query string', () => {
    const id = 'gmail:what?now@mail.gmail.com';
    expect(contentHref(id)).not.toContain('?');
    expect(roundTrip(contentHref(id))).toBe(id);
  });

  test('non-ASCII and emoji ids survive', () => {
    const id = 'apple-notes:notiz-über-café-🎉';
    expect(roundTrip(contentHref(id))).toBe(id);
  });

  test('the empty id produces a path that simply does not match the route', () => {
    // ContentPage treats a missing id as "not found" rather than throwing;
    // this asserts the href side cannot smuggle in an empty segment that
    // matches and then renders a blank detail screen.
    expect(contentHref('')).toBe('/content/');
    expect(roundTrip('/content/')).toBe('(no match)');
  });

  test('is deterministic — the same id always yields the same href', () => {
    for (const id of REAL_IDS) {
      expect(contentHref(id)).toBe(contentHref(id));
    }
  });
});

test('a Slack profile card is told by its kind, and only a card opens its Contact', async () => {
  const { isSlackCard, contactOfSlackCard, sourceCardHref } = await import('./openContent');
  expect(isSlackCard({ source: 'slack', kind: 'card' })).toBe(true);
  expect(isSlackCard({ source: 'slack', kind: 'content' })).toBe(false);
  expect(isSlackCard({ source: 'google-contacts', kind: 'card' })).toBe(false);
  expect(sourceCardHref('google-contacts', 'r', 'acc')).toBe('/content?tab=google-cards&record=r&account=acc');
  expect(sourceCardHref('apple-contacts', 'r')).toBe('/content?tab=apple-cards&record=r');
  setBriefForTests({ getContactForSourceCard: async (id: string) => (id === 'profile' ? 'c/1' : null) });
  expect(await contactOfSlackCard('profile')).toBe('/contact/c%2F1');
  expect(await contactOfSlackCard('message')).toBeNull();
});

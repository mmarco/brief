/** ContentBody: every body_status state is visible and honest, and body text renders inertly. */
import React from 'react';
import { describe, expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import type { ReactElement } from 'react';
import { ContentBody } from './ContentBody.js';
import type { ContentBodyStatus } from '../../../../shared/web/types.js';

function render(element: ReactElement): string {
  return renderToStaticMarkup(React.createElement(MemoryRouter, null, element));
}

function renderBody(status: ContentBodyStatus, bodyMd: string | null): string {
  return render(React.createElement(ContentBody, { status, bodyMd }));
}

describe('<ContentBody> body_status states', () => {
  test('ok with text renders the markdown and no notice', () => {
    const html = renderBody('ok', '# Heading\n\n- one\n- two');
    expect(html).toContain('data-testid="content-body-md"');
    expect(html).toContain('<h1>Heading</h1>');
    expect(html).toContain('<li>one</li>');
    expect(html).not.toContain('content-detail__notice');
  });

  test('ok with an empty body says so instead of rendering a blank panel', () => {
    for (const empty of [null, '', '   \n  ']) {
      const html = renderBody('ok', empty);
      expect(html).toContain('data-testid="content-body-empty-ok"');
      expect(html).toContain('No body text was stored');
      expect(html).not.toContain('data-testid="content-body-md"');
    }
  });

  test('source-empty says the message really is empty', () => {
    const html = renderBody('source-empty', null);
    expect(html).toContain('data-testid="content-body-notice-source-empty"');
    expect(html).toContain('really is empty');
    expect(html).not.toContain('data-testid="content-body-md"');
  });

  test('not-downloaded blames the sync, not the message', () => {
    const html = renderBody('not-downloaded', null);
    expect(html).toContain('data-testid="content-body-notice-not-downloaded"');
    expect(html).toContain('not been downloaded');
  });

  test('partial shows BOTH the warning and the incomplete text it has', () => {
    const html = renderBody('partial', 'first half of the messag');
    expect(html).toContain('data-testid="content-body-notice-partial"');
    expect(html).toContain('incomplete');
    expect(html).toContain('first half of the messag');
    expect(html).toContain('content-detail__notice--warn');
  });

  test('partial with no text at all still explains itself', () => {
    const html = renderBody('partial', null);
    expect(html).toContain('data-testid="content-body-notice-partial"');
    expect(html).not.toContain('data-testid="content-body-md"');
  });

  test('encrypted says password-protected and shows nothing', () => {
    const html = renderBody('encrypted', 'leftover ciphertext');
    expect(html).toContain('data-testid="content-body-notice-encrypted"');
    expect(html).toContain('password-protected');
    // Even if a body somehow survived on the row, an encrypted item does
    // not render it — that text is not the user's message.
    expect(html).not.toContain('leftover ciphertext');
  });

  test('failed points at the decoder', () => {
    const html = renderBody('failed', null);
    expect(html).toContain('data-testid="content-body-notice-failed"');
    expect(html).toContain('could not decode');
  });

  test('every status produces a visible state — none renders an empty panel', () => {
    const all: ContentBodyStatus[] = ['ok', 'source-empty', 'not-downloaded', 'partial', 'encrypted', 'failed'];
    for (const status of all) {
      const html = renderBody(status, null);
      expect(html, `${status} rendered nothing`).toMatch(/>[^<]*[A-Za-z]/);
      expect(html).toContain(`data-body-status="${status}"`);
    }
  });
});

// ─── Rendering safety + size ─────────────────────────────────────────────

describe('<ContentBody> rendering safety', () => {
  test('raw HTML in body_md is omitted', () => {
    const html = renderBody('ok', '<script>alert(1)</script><img src=x onerror=alert(2)>');
    expect(html).not.toContain('alert(1)');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
  });

  test('unsafe Markdown links and images cannot navigate or fetch', () => {
    const html = renderBody('ok', '[click](javascript:alert(1)) ![x](data:text/html;base64,PHNjcmlwdD4=)');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('<img ');
    expect(html).toContain('click');
    expect(html).not.toContain('javascript:');
  });

  test('a very long body renders in full without per-word wrapper elements', () => {
    // 117,565 is the measured max Gmail markdown body on the real corpus.
    const long = 'lorem ipsum '.repeat(9_797); // 117,564 chars
    const html = renderBody('ok', long);
    expect(html).toContain('data-testid="content-body-md"');
    expect(html.length).toBeGreaterThan(117_000);
    expect(html).toContain(long.trimEnd());
    // One paragraph, not 9,797 wrapper elements.
    expect(html.match(/<p>/g)).toHaveLength(1);
  });

  test('control characters and entities in the body survive as literal text', () => {
    const html = renderBody('ok', 'a & b < c > d "e" \u0001marker\u0002');
    expect(html).toContain('a &amp; b &lt; c &gt; d');
    expect(html).toContain('\u0001marker\u0002');
  });
});

test('partial Markdown uses the shared GFM grammar and does not interpret Ask citations', () => {
  const html = renderBody(
    'partial',
    '## Incomplete source\n\n| Name | State |\n| --- | --- |\n| **Anna** | ~~old~~ |\n\n- [x] Reported\n\n{{cite:content:gmail:1}}\n\n*unfinished',
  );
  expect(html).toContain('content-body-notice-partial');
  expect(html).toContain('<h2>Incomplete source</h2>');
  expect(html).toContain('<table>');
  expect(html).toContain('<strong>Anna</strong>');
  expect(html).toContain('<del>old</del>');
  expect(html).toContain('disabled=""');
  expect(html).toContain('{{cite:content:gmail:1}}');
  expect(html).not.toContain('citation-chip');
  expect(html).toContain('*unfinished');
});

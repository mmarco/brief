// @vitest-environment jsdom
/** A Prioritized section's compact band: the label at the start, one count at the end, the full summary in its name. */
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InboxBucketHeader } from './InboxBucketHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function show(props: Partial<Parameters<typeof InboxBucketHeader>[0]> = {}): HTMLButtonElement {
  act(() =>
    root.render(
      React.createElement(InboxBucketHeader, {
        title: 'Needs your attention',
        count: '147 conversations',
        summary: '147 waiting for you · 309 messages',
        open: true,
        onToggle: () => undefined,
        ...props,
      }),
    ),
  );
  return container.querySelector<HTMLButtonElement>('button')!;
}

// Value: protects=the compact band (compact-inbox-density-and-controls D10): the label at the start, one count at the
// end, the disclosure state and the existing summary in the accessible name; fails_when=the count leaves the end, the
// band loses aria-expanded, or the "waiting for you" wording leaves the name; why_new=compact-inbox-density 4.4
it('shows the label at the start and one count at the end, and keeps the summary in its name', () => {
  const onToggle = vi.fn();
  const button = show({ onToggle });
  const shown = [...button.querySelectorAll('span')].filter(
    (span) => !span.classList.contains('brief-icon') && !span.classList.contains('brief-visually-hidden'),
  );
  expect(shown.map((span) => span.textContent)).toEqual(['Needs your attention', '147 conversations']);
  expect(shown[0]!.className).toBe('brief-inbox__bucket-title');
  expect(shown[1]!.className).toBe('brief-inbox__bucket-count');
  expect(button.getAttribute('aria-expanded')).toBe('true');
  // The accessible name keeps the existing summary.
  expect(button.textContent).toContain('147 waiting for you · 309 messages');
  expect(button.querySelector('.brief-visually-hidden')?.textContent).toContain('147 waiting for you · 309 messages');
  act(() => button.click());
  expect(onToggle).toHaveBeenCalledTimes(1);
  show({
    title: 'For your information',
    count: '2 conversations',
    summary: '2 conversations · 5 messages',
    open: false,
  });
  expect(container.querySelector('.brief-inbox__bucket-count')?.textContent).toBe('2 conversations');
  expect(container.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
});

it('is a 36 px band', () => {
  const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8');
  const at = css.indexOf('.brief-inbox__bucket-toggle {');
  const rule = css.slice(at, css.indexOf('}', at));
  expect(rule).toContain('min-height: 36px;');
  expect(css.slice(css.indexOf('.brief-inbox__bucket-count {'))).toMatch(/^[^}]*margin-left: auto;/);
});

it('keeps the trailing page controls independent of the disclosure', () => {
  const onToggle = vi.fn();
  const next = vi.fn();
  const button = show({
    onToggle,
    pager: React.createElement('button', { type: 'button', onClick: next }, 'Next page'),
  });
  const nextPage = [...container.querySelectorAll('button')].find((control) => control.textContent === 'Next page');
  expect(nextPage?.closest('.brief-inbox__bucket-head')).toBe(button.closest('.brief-inbox__bucket-head'));
  expect(button.contains(nextPage ?? null)).toBe(false);
  act(() => nextPage?.click());
  expect(next).toHaveBeenCalledOnce();
  expect(onToggle).not.toHaveBeenCalled();
});

// Value: protects=the reference bands (compact-inbox-density-and-controls 8.2): an open section points its chevron
// down and a closed one points it at the label, as the reader's history disclosure does; fails_when=an open band shows
// an upward chevron or a closed one a downward chevron; why_new=8.2 reference scoring
it('points the chevron down when open and to the label when closed', () => {
  expect(show({ open: true }).querySelector('.brief-inbox__bucket-chevron')!.textContent).toBe('expand_more');
  expect(show({ open: false }).querySelector('.brief-inbox__bucket-chevron')!.textContent).toBe('chevron_right');
});

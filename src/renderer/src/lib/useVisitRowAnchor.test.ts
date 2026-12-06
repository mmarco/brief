// @vitest-environment jsdom
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createNavigationVisitState } from './navigationVisitState.js';
import { useVisitRowAnchor } from './useVisitRowAnchor.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const visits = createNavigationVisitState();
vi.mock('./navigationHistoryContext.js', () => ({ useNavigationVisitStore: () => visits }));
const scrollBy = vi.fn();
window.scrollBy = scrollBy;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let top = 100;
const rect = HTMLElement.prototype.getBoundingClientRect;
HTMLElement.prototype.getBoundingClientRect = function () {
  if (this.hasAttribute('data-row-id'))
    return { top, bottom: top + 50, left: 0, right: 100, width: 100, height: 50, x: 0, y: top, toJSON: () => ({}) };
  return rect.call(this);
};
function Probe({ visit, row }: { visit: string; row: string }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  useVisitRowAnchor(list, visit, 'people:list', true);
  return React.createElement(
    'div',
    { ref: list },
    row
      ? React.createElement('div', { 'data-row-id': row }, React.createElement('button', { type: 'button' }, 'Open'))
      : null,
  );
}
const mount = async (visit: string, row = 'person-1') => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Probe, { visit, row })));
};
const leave = async () => {
  if (!root) return;
  await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  host = undefined;
};
afterEach(async () => {
  await leave();
  visits.retain(new Set());
  scrollBy.mockClear();
  top = 100;
});

it('restores the authorized row and viewport offset for the same visit only', async () => {
  visits.retain(new Set(['old', 'new']));
  await mount('old');
  const item = document.querySelector<HTMLElement>('[data-row-id="person-1"]')!;
  await act(async () => item.querySelector('button')!.click());
  expect(visits.get('old', 'anchor:people:list')).toEqual({
    itemId: 'person-1',
    viewportOffset: 100,
    focusId: 'person-1',
  });
  await leave();

  await mount('new');
  expect(scrollBy).not.toHaveBeenCalled();
  await leave();

  top = 300;
  const back = document.createElement('button');
  back.className = 'navigation-history__button';
  document.body.append(back);
  back.focus();
  await mount('old');
  expect(scrollBy).toHaveBeenCalledWith(0, 200);
  expect(document.activeElement?.textContent).toBe('Open');
  back.remove();
});

it.each(['person-2', ''])('falls back inside the returned view when its saved row disappears (%s)', async (row) => {
  visits.retain(new Set(['old']));
  visits.set('old', 'anchor:people:list', { itemId: 'gone', viewportOffset: 100, focusId: 'gone' });
  const back = document.createElement('button');
  back.className = 'navigation-history__button';
  document.body.append(back);
  back.focus();
  try {
    await mount('old', row);
    expect(document.activeElement).toBe(row ? host!.querySelector('button') : host!.firstElementChild);
    expect(visits.get('old', 'anchor:people:list')).toBeUndefined();
    expect(scrollBy).not.toHaveBeenCalled();
  } finally {
    back.remove();
  }
});

it('does not steal a newer interaction when a saved row disappears', async () => {
  visits.retain(new Set(['old', 'new']));
  visits.set('old', 'anchor:people:list', { itemId: 'gone', viewportOffset: 100, focusId: 'gone' });
  const current = document.createElement('button');
  document.body.append(current);
  current.focus();
  try {
    await mount('old', 'person-2');
    expect(document.activeElement).toBe(current);
    await act(async () => root!.render(React.createElement(Probe, { visit: 'new', row: 'person-3' })));
    expect(document.activeElement).toBe(current);
  } finally {
    current.remove();
  }
});

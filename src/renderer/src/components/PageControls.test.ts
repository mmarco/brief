// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { PageControls, pageLabel, type PageControlsProps } from './PageControls.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
});

const label = (index: number, rowCount: number, total: number | null, hasNext: boolean) =>
  pageLabel({ index, pageSize: 50, rowCount, total, hasNext });

test('the count gives M and the range', () => {
  expect(label(0, 50, 3424, true)).toEqual({ page: 'Page 1 of 69', range: '1–50 of 3,424' });
  expect(label(68, 24, 3424, false)).toEqual({ page: 'Page 69 of 69', range: '3,401–3,424 of 3,424' });
});

test('a next page means at least one more page, whatever the count says', () => {
  expect(label(2, 50, 100, true).page).toBe('Page 3 of 4');
});

test('no next page is the last page, whatever the count says', () => {
  expect(label(6, 12, 900, false).page).toBe('Page 7 of 7');
});

test('a list without a count shows the page and range only', () => {
  expect(label(1, 50, null, true)).toEqual({ page: 'Page 2', range: '51–100' });
});

test('a single page', () => {
  expect(label(0, 7, 7, false)).toEqual({ page: 'Page 1 of 1', range: '1–7 of 7' });
});

function render(overrides: Partial<PageControlsProps>): HTMLDivElement {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const props: PageControlsProps = {
    index: 1,
    pageSize: 50,
    rowCount: 50,
    total: 200,
    hasNext: true,
    hasPrevious: true,
    loading: false,
    onPrevious: vi.fn(),
    onNext: vi.fn(),
    label: 'Gmail messages',
    ...overrides,
  };
  act(() => root!.render(React.createElement(PageControls, props)));
  return host;
}
const button = (id: string): HTMLButtonElement => host!.querySelector(`[data-testid="${id}"]`)!;

test('the controls call back and announce the page', () => {
  const onNext = vi.fn(),
    onPrevious = vi.fn();
  render({ onNext, onPrevious, noun: 'items' });
  act(() => button('page-next').click());
  act(() => button('page-previous').click());
  expect([onNext.mock.calls.length, onPrevious.mock.calls.length]).toEqual([1, 1]);
  const text = host!.querySelector('[data-testid="page-label"]')!;
  expect(text.textContent).toBe('Page 2 of 4 · 51–100 of 200 items');
  expect(text.getAttribute('aria-live')).toBe('polite');
});

test('both controls wait while a page loads, and each is unavailable at its end', () => {
  render({ loading: true });
  expect([button('page-previous').disabled, button('page-next').disabled]).toEqual([true, true]);
  act(() => root!.unmount());
  root = undefined;
  host!.remove();
  render({ index: 1, hasPrevious: true, hasNext: false, rowCount: 20, total: 70 });
  expect([button('page-previous').disabled, button('page-next').disabled]).toEqual([false, true]);
  expect(host!.querySelector('[data-testid="page-label"]')!.textContent).toBe('Page 2 of 2 · 51–70 of 70');
});

// Value: protects=a list on one page shows its label without two dead controls (paged-lists, polish-manuscript-red-screens); fails_when=Previous and Next come back at Page 1 of 1, or vanish when a next page exists; why_new=the old test pinned both disabled; seam=none
test('a list that fits on one page shows its label alone, and the controls return once it grows', () => {
  render({ index: 0, hasPrevious: false, hasNext: false, rowCount: 46, total: 46, noun: 'records' });
  expect(host!.querySelector('[data-testid="page-previous"]')).toBeNull();
  expect(host!.querySelector('[data-testid="page-next"]')).toBeNull();
  expect(host!.querySelector('[data-testid="page-label"]')!.textContent).toBe('Page 1 of 1 · 1–46 of 46 records');
  act(() => root!.unmount());
  root = undefined;
  host!.remove();
  render({ index: 0, hasPrevious: false, hasNext: true, rowCount: 50, total: 51 });
  expect([button('page-previous').disabled, button('page-next').disabled]).toEqual([true, false]);
});

test('an empty list shows no controls, an emptied later page still offers Previous', () => {
  render({ index: 0, rowCount: 0, hasPrevious: false, hasNext: false, total: 0 });
  expect(host!.querySelector('[data-testid="page-controls"]')).toBeNull();
  act(() => root!.unmount());
  root = undefined;
  host!.remove();
  render({ index: 3, rowCount: 0, hasPrevious: true, hasNext: false, total: 120 });
  expect(button('page-previous').disabled).toBe(false);
});

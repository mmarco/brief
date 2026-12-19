// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FileSearchForm } from './FileSearch';
import { setBriefForTests } from '../../lib/brief';
import type { FileIndexStatus } from '../../../../shared/web/fileIndex';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const policy = { vendor: 'openai', model: 'vision', excluded: [], paused: false, allowance: 1000 };
const coverage: FileIndexStatus['coverage'] = [
  {
    source: 'gmail',
    files: 4,
    complete: 2,
    oldest: 123456789,
    newestGap: 223456789,
    local: 3,
    provider: 2,
    oldestLocal: 123456789,
    oldestProvider: 123456789,
  },
];
const status: FileIndexStatus = {
  files: 4,
  completed: 8,
  pages: 11,
  used: 240,
  policy,
  coverage,
  failed: 0,
  vision: true,
  semantic: true,
  available: true,
  downloading: false,
  vendor: 'openai',
  suggested: 'vision',
  message: '',
};
const el = document.body.appendChild(document.createElement('div'));
let root: Root | undefined;
const button = (s: string) => Array.from(el.querySelectorAll('button')).find((b) => b.textContent === s)!;
function show(over: Partial<FileIndexStatus> = {}) {
  root ??= createRoot(el);
  act(() =>
    root?.render(React.createElement(FileSearchForm, { status: { ...status, ...over }, onRefresh: async () => {} })),
  );
}
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});
it('summarizes complete files, keeps per-source data collapsed and distinguishes unknown and empty', () => {
  show();
  expect(el.textContent).toContain('2 of 4 files indexed');
  expect(el.querySelector('progress')?.value).toBe(2);
  expect(el.querySelector('details')?.open).toBe(false);
  expect(el.textContent).toContain('760 requests left');
  show({ coverage: [] });
  expect(el.querySelector('progress')).toBeNull();
  show({ coverage: [], files: 0 });
  expect(el.textContent).toContain('No eligible files');
});
it('preserves pending limit edits across polls and submits only a changed limit', async () => {
  const configureFileIndex = vi.fn(async () => {});
  setBriefForTests({ configureFileIndex });
  show();
  expect(el.querySelector('input')).toBeNull();
  act(() => button('Edit limit').click());
  expect(button('Save limit').disabled).toBe(true);
  act(() => el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  show({ used: 241 });
  expect(el.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked).toBe(true);
  act(() => button('Cancel').click());
  expect(configureFileIndex).not.toHaveBeenCalled();
  act(() => button('Edit limit').click());
  act(() => el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await act(async () => button('Save limit').click());
  expect(configureFileIndex).toHaveBeenCalledWith({ change: 'search', allowance: null });
});
it('keeps recovery and local mode visible', () => {
  show({ policy: { ...policy, paused: true, vendor: null }, failed: 1 });
  expect(el.textContent).toContain('Local only');
  expect(button('Resume indexing')).toBeTruthy();
  expect(el.textContent).toMatch(/Retrying may/);
  show({ used: 1000 });
  expect(el.textContent).toContain('Monthly limit reached');
});

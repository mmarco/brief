// @vitest-environment jsdom
// Value: protects=the Priorities page's data (add-inbox-priorities task 4.5, spec "The user writes priorities as free
// text"): it reads on mount and again on each Inbox change of kind `priorities`, each action sends its request and
// returns its result, and a failed write keeps the last saved state and sets an error; fails_when=a change of another
// kind re-reads, an action sends another shape, or a failed write changes the view or hides the error
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../../lib/brief.js';
import { usePriorities } from './usePriorities';
import type { InboxLocalChange } from '../../../../shared/web/inboxConversations';
import type { Priority, PrioritiesView } from '../../../../shared/web/types/priorities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const priority = (id: string, text: string): Priority => ({
  id,
  quadrant: 1,
  rank: 0,
  text,
  textUpdatedAt: 1,
  todayMarkedAt: null,
  groupPosition: null,
});
const VIEW: PrioritiesView = { priorities: [priority('p1', 'Ship the release')], dayPrompt: false };

let host: HTMLDivElement, root: Root;
let api: Record<string, ReturnType<typeof vi.fn>>;
let inboxChanged: ((change: InboxLocalChange) => void) | undefined;
let off: ReturnType<typeof vi.fn>;
let seen: ReturnType<typeof usePriorities>;

const change = (kind: InboxLocalChange['kind'], sequence = 1): InboxLocalChange => ({ sequence, kind, accountIds: [] });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => {});
};

beforeEach(() => {
  inboxChanged = undefined;
  off = vi.fn();
  api = {
    listPriorities: vi.fn(async () => VIEW),
    addPriority: vi.fn(async () => ({ ok: true, priority: priority('p2', 'Hire a designer') })),
    editPriorityText: vi.fn(async () => ({ ok: true, priority: priority('p1', 'Ship it') })),
    removePriority: vi.fn(async () => ({ ok: true })),
    movePriority: vi.fn(async () => ({ ok: true })),
    setPriorityToday: vi.fn(async () => ({ ok: true })),
    clearPriorityTodayMarks: vi.fn(async () => ({ ok: true })),
    answerPriorityDayPrompt: vi.fn(async () => ({ ok: true })),
  };
  setBriefForTests({
    ...api,
    onInboxLocalChanged: (cb: (change: InboxLocalChange) => void) => ((inboxChanged = cb), off),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

function Probe(): null {
  seen = usePriorities();
  return null;
}
/** Runs one action inside act and answers its result once React has rendered. */
async function run<T>(action: () => Promise<T>): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await action();
  });
  return result;
}
const mount = async () => {
  await act(async () => root.render(React.createElement(Probe)));
  await flush();
};

it('reads on mount, and again only on an Inbox change of kind priorities', async () => {
  await mount();
  expect(api.listPriorities).toHaveBeenCalledTimes(1);
  expect(seen.view).toEqual(VIEW);
  expect(seen.error).toBeNull();
  await act(async () => inboxChanged?.(change('stars')));
  await act(async () => inboxChanged?.(change('attention-done', 2)));
  expect(api.listPriorities).toHaveBeenCalledTimes(1);
  const next: PrioritiesView = { priorities: [], dayPrompt: true };
  api.listPriorities!.mockResolvedValueOnce(next);
  await act(async () => inboxChanged?.(change('priorities', 3)));
  await flush();
  expect(api.listPriorities).toHaveBeenCalledTimes(2);
  expect(seen.view).toEqual(next);
  act(() => root.unmount());
  expect(off).toHaveBeenCalledTimes(1);
  root = createRoot(host);
});

it('sends each action as its request and returns its result', async () => {
  await mount();
  expect(await run(() => seen.add(2, 'Hire a designer'))).toEqual({
    ok: true,
    priority: priority('p2', 'Hire a designer'),
  });
  expect(api.addPriority).toHaveBeenCalledWith({ quadrant: 2, text: 'Hire a designer' });
  await run(() => seen.editText('p1', 'Ship it'));
  expect(api.editPriorityText).toHaveBeenCalledWith({ id: 'p1', text: 'Ship it' });
  await run(() => seen.remove('p1'));
  expect(api.removePriority).toHaveBeenCalledWith({ id: 'p1' });
  await run(() => seen.move('p1', { quadrant: 3, index: 1 }));
  expect(api.movePriority).toHaveBeenCalledWith({ id: 'p1', to: { quadrant: 3, index: 1 } });
  await run(() => seen.setToday('p1', true));
  expect(api.setPriorityToday).toHaveBeenCalledWith({ id: 'p1', marked: true });
  expect(await run(() => seen.clearToday())).toEqual({ ok: true });
  expect(api.clearPriorityTodayMarks).toHaveBeenCalledWith();
  await run(() => seen.answerDayPrompt('reset'));
  expect(api.answerPriorityDayPrompt).toHaveBeenCalledWith({ choice: 'reset' });
  expect(seen.error).toBeNull();
});

it('keeps the last saved view and sets an error when a write is refused or fails, and clears it on the next save', async () => {
  await mount();
  api.addPriority!.mockResolvedValueOnce({ ok: false, reason: 'limit' });
  expect(await run(() => seen.add(1, 'The 21st'))).toEqual({ ok: false, reason: 'limit' });
  expect(seen.view).toEqual(VIEW);
  expect(seen.error).toBe('limit');
  api.editPriorityText!.mockRejectedValueOnce(new Error('reader-unavailable'));
  expect(await run(() => seen.editText('p1', 'New text'))).toBeNull();
  expect(seen.view).toEqual(VIEW);
  expect(seen.error).toBe('reader-unavailable');
  await run(() => seen.setToday('p1', false));
  expect(seen.error).toBeNull();
});

it('sets an error and keeps no view when the read fails', async () => {
  api.listPriorities!.mockRejectedValueOnce(new Error('reader-unavailable'));
  await mount();
  expect(seen.view).toBeNull();
  expect(seen.error).toBe('reader-unavailable');
});

// Value: protects=a read that succeeds after a failed read removes the stale error (review of task 4.5); fails_when=the
// error of the first read stays on the page after the next read shows the priorities
it('clears the error when a later read succeeds', async () => {
  api.listPriorities!.mockRejectedValueOnce(new Error('reader-unavailable'));
  await mount();
  expect(seen.error).toBe('reader-unavailable');
  await act(async () => inboxChanged?.(change('priorities')));
  await flush();
  expect(seen.view).toEqual(VIEW);
  expect(seen.error).toBeNull();
});

// Value: protects=review B-M4: retry reads again after a failed read, so the page's Retry recovers; fails_when=retry
// sends no read or keeps the error; why_new=final review
it('reads again on retry and clears the error when that read succeeds', async () => {
  api.listPriorities!.mockRejectedValueOnce(new Error('reader-unavailable'));
  await mount();
  expect(seen.error).toBe('reader-unavailable');
  await act(async () => seen.retry());
  await flush();
  expect(api.listPriorities).toHaveBeenCalledTimes(2);
  expect(seen.view).toEqual(VIEW);
  expect(seen.error).toBeNull();
});

// Value: protects=the actions keep one identity across renders, so a component can list them as effect or memo
// dependencies (review of task 4.5); fails_when=a render creates new action functions
it('keeps each action the same function across renders', async () => {
  await mount();
  const first = seen;
  api.listPriorities!.mockResolvedValueOnce({ priorities: [], dayPrompt: true });
  await act(async () => inboxChanged?.(change('priorities')));
  await flush();
  expect(seen.view).toEqual({ priorities: [], dayPrompt: true });
  for (const name of [
    'add',
    'editText',
    'remove',
    'move',
    'setToday',
    'clearToday',
    'answerDayPrompt',
    'retry',
  ] as const) {
    expect(seen[name], name).toBe(first[name]);
  }
});

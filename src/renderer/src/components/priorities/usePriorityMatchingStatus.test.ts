// @vitest-environment jsdom
// Value: protects=the Priorities page's status line (add-inbox-priorities D3, D10): the status comes from the read on
// mount and then from each event, and an older read never replaces a newer event; fails_when=the hook ignores the
// event, keeps listening after unmount, or a late read overwrites an event
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../../lib/brief.js';
import { usePriorityMatchingStatus } from './usePriorityMatchingStatus';
import type { PriorityMatchingStatus } from '../../../../shared/web/types/priorities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
let read: ReturnType<typeof vi.fn>;
let report: ((status: PriorityMatchingStatus) => void) | undefined;
let off: ReturnType<typeof vi.fn>;
let seen: PriorityMatchingStatus | null;

beforeEach(() => {
  report = undefined;
  off = vi.fn();
  read = vi.fn(async (): Promise<PriorityMatchingStatus> => ({ state: 'idle' }));
  setBriefForTests({
    getPriorityMatchingStatus: read,
    onPriorityMatchingStatus: (cb: (status: PriorityMatchingStatus) => void) => ((report = cb), off),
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
  seen = usePriorityMatchingStatus();
  return null;
}
const mount = () => act(async () => root.render(React.createElement(Probe)));

it('starts with no status, takes the read, then each event, and stops listening on unmount', async () => {
  let answer!: (status: PriorityMatchingStatus) => void;
  read.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  await mount();
  expect(seen).toBeNull();
  await act(async () => answer({ state: 'no-key' }));
  expect(seen).toEqual({ state: 'no-key' });
  await act(async () => report?.({ state: 'matching', done: 2, total: 9 }));
  expect(seen).toEqual({ state: 'matching', done: 2, total: 9 });
  act(() => root.unmount());
  expect(off).toHaveBeenCalledTimes(1);
  root = createRoot(host);
});

it('keeps an event that arrives before the read answers', async () => {
  let answer!: (status: PriorityMatchingStatus) => void;
  read.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  await mount();
  await act(async () => report?.({ state: 'paused' }));
  await act(async () => answer({ state: 'idle' }));
  expect(seen).toEqual({ state: 'paused' });
});

it('stays without a status when the read fails', async () => {
  read.mockRejectedValueOnce(new Error('reader-unavailable'));
  await mount();
  expect(seen).toBeNull();
});

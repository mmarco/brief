// @vitest-environment jsdom
/**
 * The sign-in progress of 1 provider in the renderer (clarify-source-connection-settings D1): main owns it, the hook
 * reads it on mount and on focus, and follows the event.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useBrowserSignInProgress, useBrowserSignInProgressList } from './useBrowserSignInProgress';
import { setBriefForTests } from './brief.js';
import type { BrowserProvider, BrowserSignInProgress } from '../../../shared/web/browserSession';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  host.remove();
  setBriefForTests(null);
});

const progress = (provider: BrowserProvider, phase: BrowserSignInProgress['phase']): BrowserSignInProgress => ({
  provider,
  source: provider === 'google' ? 'gmail' : 'outlook-mail',
  mode: 'connect',
  accountKey: null,
  phase,
  results: null,
});

let view: BrowserSignInProgress | null | undefined;
function Probe({ provider }: { provider: BrowserProvider }): null {
  view = useBrowserSignInProgress(provider);
  return null;
}

// Value: protects=the connect block shows the phase that main reports, also in a window that opened during a sign-in
// and after a lost event; fails_when=the hook ignores the read, the focus read or the event, mixes 2 providers, or
// keeps its subscription after unmount; why_new=task 3.1 (D1 risk "A phase event is lost"); seam=brief() test bridge
it('reads the progress on mount and on focus, follows the event, and keeps only its provider', async () => {
  let current: BrowserSignInProgress[] = [progress('microsoft', 'open')];
  let emit: ((list: readonly BrowserSignInProgress[]) => void) | undefined;
  const unsubscribe = vi.fn();
  const read = vi.fn(async () => current);
  setBriefForTests({
    browserSignInProgress: read,
    onBrowserSignInProgress: (cb: (list: readonly BrowserSignInProgress[]) => void) => {
      emit = cb;
      return unsubscribe;
    },
  });
  await act(async () => root.render(React.createElement(Probe, { provider: 'google' })));
  expect(read).toHaveBeenCalledTimes(1);
  expect(view).toBeNull();

  await act(async () => emit?.([progress('microsoft', 'checking'), progress('google', 'opening')]));
  expect(view).toEqual(progress('google', 'opening'));

  // An event was lost: the focus read gives the current value.
  current = [progress('google', 'checking')];
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(read).toHaveBeenCalledTimes(2);
  expect(view).toEqual(progress('google', 'checking'));

  await act(async () => emit?.([]));
  expect(view).toBeNull();

  act(() => root.unmount());
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(read).toHaveBeenCalledTimes(2);
});

it('lets an event win over a read that started before it', async () => {
  let resolve: ((list: BrowserSignInProgress[]) => void) | undefined;
  let emit: ((list: readonly BrowserSignInProgress[]) => void) | undefined;
  setBriefForTests({
    browserSignInProgress: () => new Promise<BrowserSignInProgress[]>((done) => (resolve = done)),
    onBrowserSignInProgress: (cb: (list: readonly BrowserSignInProgress[]) => void) => ((emit = cb), () => undefined),
  });
  await act(async () => root.render(React.createElement(Probe, { provider: 'google' })));
  await act(async () => emit?.([progress('google', 'open')]));
  await act(async () => resolve?.([progress('google', 'opening')]));
  expect(view).toEqual(progress('google', 'open'));
  act(() => root.unmount());
});

it('shows no progress when the read fails or the preload has no event', async () => {
  setBriefForTests({ browserSignInProgress: async () => Promise.reject(new Error('no main')) });
  await act(async () => root.render(React.createElement(Probe, { provider: 'apple' })));
  expect(view).toBeNull();
  act(() => root.unmount());
});

let fresh: readonly BrowserSignInProgress[] = [];
function FreshProbe(): null {
  fresh = useBrowserSignInProgressList({ sinceMount: true });
  return null;
}
const done = (provider: BrowserProvider): BrowserSignInProgress => ({
  ...progress(provider, 'done'),
  results: [{ accountKey: null, label: null, outcome: 'nobody-signed-in' }],
});

// Value: protects=the result of a sign-in stays until the user leaves the page, and an old result does not show on a
// later visit (review F2); fails_when=a result from before the mount shows, or a result of a sign-in that started or
// ran after the mount is hidden, also when its phases arrive in 1 batch; why_new=CSCS review F2; seam=brief() bridge
it('shows a result only for a sign-in that ran while the surface was mounted, and every running phase', async () => {
  let current: BrowserSignInProgress[] = [done('google'), progress('microsoft', 'open')];
  let emit: ((list: readonly BrowserSignInProgress[]) => void) | undefined;
  setBriefForTests({
    browserSignInProgress: async () => current,
    onBrowserSignInProgress: (cb: (list: readonly BrowserSignInProgress[]) => void) => ((emit = cb), () => undefined),
  });
  await act(async () => root.render(React.createElement(FreshProbe)));
  // The Google result is from before the mount; the Microsoft sign-in that runs shows.
  expect(fresh).toEqual([progress('microsoft', 'open')]);
  // The Microsoft sign-in that ran at the mount ends: its result shows.
  await act(async () => emit?.([done('google'), done('microsoft')]));
  expect(fresh).toEqual([done('microsoft')]);
  // A new Google sign-in starts and ends in 1 batch: its result shows.
  await act(async () => {
    emit?.([progress('google', 'opening'), done('microsoft')]);
    emit?.([done('google'), done('microsoft')]);
  });
  expect(fresh).toEqual([done('google'), done('microsoft')]);
  // The user leaves the page and comes back: the old results do not show.
  act(() => root.unmount());
  root = createRoot(host);
  current = [done('google'), done('microsoft')];
  await act(async () => root.render(React.createElement(FreshProbe)));
  expect(fresh).toEqual([]);
  act(() => root.unmount());
});

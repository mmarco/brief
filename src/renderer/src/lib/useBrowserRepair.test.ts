// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useBrowserRepair, type BrowserRepairView } from './useBrowserRepair';
import { setBriefForTests } from './brief.js';
import type { BrowserRepairCandidate, BrowserRepairProgress } from '../../../shared/web/browserSession';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const ada: BrowserRepairCandidate = {
  account: { provider: 'google', accountKey: 'ada@example.com' },
  label: 'ada@example.com',
  state: 'sign-in-needed',
};

it('reads the candidates, follows their changes and the progress, and starts a repair only on request', async () => {
  let candidates: BrowserRepairCandidate[] = [];
  let changed: (() => void) | undefined;
  let progressed: ((progress: BrowserRepairProgress) => void) | undefined;
  const start = vi.fn(async () => ({
    kind: 'closed' as const,
    progress: [{ account: ada.account, state: 'repaired' as const }],
  }));
  setBriefForTests({
    browserRepairCandidates: async () => ({ count: candidates.length, candidates }),
    browserRepairStart: start,
    onBrowserRepairCandidatesChanged: (cb: () => void) => ((changed = cb), () => undefined),
    onBrowserRepairProgress: (cb: (p: BrowserRepairProgress) => void) => ((progressed = cb), () => undefined),
  });
  let view: BrowserRepairView | undefined;
  function Probe(): null {
    view = useBrowserRepair();
    return null;
  }
  await act(async () => root.render(React.createElement(Probe)));
  expect(view?.candidates).toEqual([]);
  expect(start).not.toHaveBeenCalled();

  candidates = [ada];
  await act(async () => changed?.());
  expect(view?.candidates).toEqual([ada]);

  await act(async () => progressed?.([{ account: ada.account, state: 'still-needed' }]));
  expect(view?.progress).toEqual([{ account: ada.account, state: 'still-needed' }]);

  await act(async () => void (await view?.start()));
  expect(start).toHaveBeenCalledOnce();
  expect(view?.progress).toEqual([{ account: ada.account, state: 'repaired' }]);
  expect(view?.unavailable).toBe(false);
});

it('says that Chrome is necessary when the repair cannot open the browser', async () => {
  setBriefForTests({
    browserRepairCandidates: async () => ({ count: 1, candidates: [ada] }),
    browserRepairStart: async () => ({ kind: 'unavailable' as const, reason: 'not-installed' }),
  });
  let view: BrowserRepairView | undefined;
  function Probe(): null {
    view = useBrowserRepair();
    return null;
  }
  await act(async () => root.render(React.createElement(Probe)));
  await act(async () => void (await view?.start()));
  expect(view?.unavailable).toBe(true);
});

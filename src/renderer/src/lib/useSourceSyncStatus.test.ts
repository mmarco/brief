// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
import { SourceFreshness } from '../components/SourceFreshness';
import { useSourceSyncStatus } from './useSourceSyncStatus';
import { setBriefForTests } from './brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const row: SourceSyncSnapshot = {
  accountId: 'a',
  source: 'gmail',
  label: 'Mail',
  enabled: true,
  status: 'checking',
  lastAttemptAt: null,
  lastSuccessAt: null,
  nextEligibleAt: null,
  errorCode: null,
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
};
function Probe(): JSX.Element | null {
  const { rows, stale } = useSourceSyncStatus();
  return React.createElement(SourceFreshness, { rows, stale });
}

it('updates on window focus before the next poll', async () => {
  const list = vi.fn(async () => [row]);
  setBriefForTests({ listSourceSyncStatus: list });
  await act(async () => {
    root.render(React.createElement(Probe));
  });
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(110);
  });
  expect(list).toHaveBeenCalledTimes(2);
});

it('reads at once, polls every five seconds, marks a failed poll stale and recovers', async () => {
  const list = vi
    .fn<() => Promise<SourceSyncSnapshot[]>>()
    .mockResolvedValueOnce([row])
    .mockRejectedValueOnce(new Error('ipc'))
    .mockResolvedValue([{ ...row, status: 'idle', lastSuccessAt: Date.now() }]);
  setBriefForTests({ listSourceSyncStatus: list });
  await act(async () => {
    root.render(React.createElement(Probe));
  });
  expect(list).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Checking now');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Status unavailable');
  expect(host.textContent).not.toContain('Checking now');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(host.textContent).toContain('Checked just now');
  expect(host.textContent).not.toContain('Status unavailable');
});
it('stops polling after unmount', async () => {
  const list = vi.fn(async () => [row]);
  setBriefForTests({ listSourceSyncStatus: list });
  await act(async () => {
    root.render(React.createElement(Probe));
  });
  act(() => root.render(React.createElement('div')));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(list).toHaveBeenCalledTimes(1);
});
it('does not overlap a slow poll and schedules the next interval after settlement', async () => {
  let finish!: (rows: SourceSyncSnapshot[]) => void;
  const list = vi
    .fn<() => Promise<SourceSyncSnapshot[]>>()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValue([{ ...row, status: 'idle' }]);
  setBriefForTests({ listSourceSyncStatus: list });
  await act(async () => {
    root.render(React.createElement(Probe));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(list).toHaveBeenCalledOnce();
  await act(async () => {
    finish([row]);
    await Promise.resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4999);
  });
  expect(list).toHaveBeenCalledOnce();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(list).toHaveBeenCalledTimes(2);
});

it('refreshes the status reader when the view becomes visible again', async () => {
  const list = vi
    .fn<() => Promise<SourceSyncSnapshot[]>>()
    .mockResolvedValueOnce([row])
    .mockResolvedValue([{ ...row, status: 'idle', lastSuccessAt: Date.now() }]);
  setBriefForTests({ listSourceSyncStatus: list });
  await act(async () => root.render(React.createElement(Probe)));
  expect(host.textContent).toContain('Checking now');
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Checked just now');
});

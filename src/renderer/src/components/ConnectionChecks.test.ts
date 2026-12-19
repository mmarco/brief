// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import { AccountRetry, ConnectionChecks } from './ConnectionChecks';
import { setBriefForTests } from '../lib/brief';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const row: SourceSyncSnapshot = {
  source: 'gmail',
  enabled: true,
  accountId: 'a',
  label: null,
  status: 'idle',
  lastAttemptAt: null,
  lastSuccessAt: null,
  nextEligibleAt: null,
  errorCode: null,
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
  connection: {
    groupId: 'a',
    generation: '1',
    phase: 'waiting',
    waitReason: 'busy',
    access: 'pending',
    verifiedAt: null,
    retryAt: Date.now() + 15000,
  },
};
it('distinguishes an empty list and a busy browser, and starts only a verification', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const checkConnections = vi.fn(async () => {});
  setBriefForTests({ checkConnections });
  try {
    act(() => root.render(React.createElement(ConnectionChecks, { rows: [], stale: false })));
    expect(host.textContent).toContain('No enabled connections');
    expect(host.querySelector('button')?.disabled).toBe(true);
    act(() => root.render(React.createElement(ConnectionChecks, { rows: [row], stale: false })));
    expect(host.textContent).toContain('Waiting for browser');
    expect(host.textContent).not.toContain('15 seconds');
    const refresh = host.querySelector('button')!;
    expect(refresh.getAttribute('aria-label')).toBe('Check all connections');
    expect(refresh.textContent).not.toContain('Check all connections');
    expect(refresh.querySelector('[aria-hidden="true"]')?.textContent).toBe('refresh');
    await act(async () => host.querySelector('button')?.click());
    expect(checkConnections).toHaveBeenCalledWith({});
    act(() => root.render(React.createElement(ConnectionChecks, { rows: [row], stale: true })));
    expect(host.textContent).toContain('Status unavailable');
  } finally {
    act(() => root.unmount());
    setBriefForTests(null);
  }
});

it('derives the retry countdown from its deadline after Settings returns', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
  const host = document.createElement('div');
  const root = createRoot(host);
  const checkConnections = vi.fn(async () => {});
  setBriefForTests({ checkConnections });
  const waiting = { ...row, connection: { ...row.connection!, retryAt: Date.now() + 15000 } };
  try {
    await act(async () => root.render(React.createElement(AccountRetry, { row: waiting })));
    expect(host.textContent).toContain('Retrying in 15 seconds');
    await act(async () => root.render(React.createElement('div')));
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    await act(async () => root.render(React.createElement(AccountRetry, { row: waiting })));
    expect(host.textContent).toContain('Waiting to check');
    expect(host.textContent).not.toContain('Retrying in 15 seconds');
    expect(checkConnections).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    setBriefForTests(null);
    vi.useRealTimers();
  }
});

// @vitest-environment jsdom
import { it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { InspectionSummary, InspectionPage, InspectionItem } from '../../../shared/web/sourceInspection';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
import { setBriefForTests } from '../lib/brief.js';

const { ContentBrowserPage } = await import('./ContentBrowserPage');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});
const summary = {
  source: 'imessage',
  accountId: 'acct',
  label: 'Messages',
  count: 1,
  enabled: true,
  phase: 'complete',
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
  storedAttachments: 0,
  unavailableAttachments: 0,
  lastSuccess: null,
  lowerBound: null,
  cleanupError: null,
} as InspectionSummary;
const item = (id: string, title: string): InspectionItem =>
  ({
    id,
    source: 'imessage',
    accountId: 'acct',
    title,
    preview: '',
    timestamp: 1,
    context: 'personal',
    label: null,
    direction: 'incoming',
  }) as InspectionItem;

it('refreshes the viewed account in the background, keeping rows visible until the new page arrives', async () => {
  let emit: ((event: { accountId: string; sequence: number }) => void) | undefined,
    release: ((page: InspectionPage) => void) | undefined,
    hold = false;
  const list = vi.fn(() =>
    hold
      ? new Promise<InspectionPage>((resolve) => {
          release = resolve;
        })
      : Promise.resolve({ rows: [item('r1', 'First row')], nextCursor: null }),
  );
  setBriefForTests({
    inspectionSummaries: async () => [summary],
    listInspectedContent: list,
    listSourceSyncStatus: async () => [],
    onSourceDataChanged: (callback: typeof emit) => {
      emit = callback;
      return () => {
        emit = undefined;
      };
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=imessage'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  await act(async () => {});
  expect(container.textContent).toContain('First row');
  hold = true;
  await act(async () => emit?.({ accountId: 'acct', sequence: 1 }));
  expect(release).toBeDefined();
  expect(container.textContent).toContain('First row');
  expect(container.textContent).not.toContain('Loading content');
  await act(async () => release!({ rows: [item('r0', 'Newer row'), item('r1', 'First row')], nextCursor: null }));
  expect(container.textContent).toContain('Newer row');
  expect(container.textContent).toContain('First row');
  expect(container.textContent).not.toContain('Loading content');
});
it('marks the check status stale when a status poll fails instead of repeating it', async () => {
  vi.useFakeTimers();
  try {
    const row: SourceSyncSnapshot = {
      accountId: 'acct',
      source: 'imessage',
      label: 'Messages',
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
    const status = vi
      .fn<() => Promise<SourceSyncSnapshot[]>>()
      .mockResolvedValueOnce([row])
      .mockRejectedValue(new Error('ipc'));
    setBriefForTests({
      inspectionSummaries: async () => [summary],
      listInspectedContent: async () => ({ rows: [], nextCursor: null }),
      listSourceSyncStatus: status,
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root!.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/content?source=imessage'] },
          React.createElement(ContentBrowserPage),
        ),
      ),
    );
    await act(async () => {});
    expect(container.textContent).toContain('Checking now');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(container.textContent).toContain('Status unavailable');
    expect(container.textContent).not.toContain('Checking now');
  } finally {
    vi.useRealTimers();
  }
});

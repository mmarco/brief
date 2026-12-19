// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ContentBrowserPage } from './ContentBrowserPage';
import type { InspectionSummary } from '../../../shared/web/sourceInspection';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

it('shows a bounded account issue list and its selected safe detail', async () => {
  const readAccountContent = vi.fn(async ({ issueCursor }: { issueCursor?: string }) => ({
    state: 'available' as const,
    accounts: [{ key: 'key:fixture', label: 'Fixture' }],
    members: [{ source: 'gmail' as const, accountId: 'a' }],
    sources: ['gmail' as const],
    cards: [],
    summaries: [
      {
        source: 'gmail' as const,
        accountId: 'a',
        label: 'Fixture',
        count: 2,
        enabled: true,
        phase: 'complete',
        lastSuccess: null,
        errorCode: null,
      },
    ],
    total: 2,
    page: { rows: [], nextCursor: null },
    issues: {
      rows: [
        {
          recordId: issueCursor ? 'second' : 'first',
          source: 'gmail' as const,
          bodyStatus: 'failed' as const,
          mediaUnavailableCount: 0,
          lastAttempt: null,
          title: 'Fixture subject',
          preview: null,
          timestamp: 1_700_000_000_000,
        },
      ],
      total: 2,
      nextCursor: issueCursor ? null : 'next',
    },
  }));
  setBriefForTests({ readAccountContent });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?scopeBrand=google&scopeAccount=key%3Afixture'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Account content views"] [role="tab"][aria-selected="false"]')
      ?.click(),
  );
  expect(container.querySelector('[aria-label="Import issues"]')?.textContent).toContain('Body incomplete');
  expect(container.querySelector('[aria-label="Import issues"]')?.textContent).toContain('Cause unknown');
  await act(async () =>
    container.querySelector<HTMLButtonElement>('.content-scope__issue-list button:last-child')?.click(),
  );
  expect(readAccountContent).toHaveBeenCalledWith(expect.objectContaining({ issueCursor: 'next' }));
  expect(container.querySelector('[aria-label="Import issues"]')?.textContent).toContain('Body incomplete');
});

it('shows an account issue without inventing a missing record or retrying', async () => {
  const summary: InspectionSummary = {
    source: 'gmail',
    accountId: 'account-1',
    label: 'Fixture account',
    count: 4,
    enabled: false,
    phase: 'interrupted',
    lastSuccess: null,
    lowerBound: null,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
  };
  const listInspectedContent = vi.fn(async () => ({ rows: [], nextCursor: null }));
  const connectConnector = vi.fn(async () => ({ id: 'gmail', status: 'connected' }));
  setBriefForTests({
    inspectionSummaries: async () => [summary],
    listSourceSyncStatus: async () => [],
    listInspectedContent,
    connectConnector,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=gmail'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  const issue = container.querySelector('[data-testid="import-issues"]');
  expect(issue?.textContent).toContain('Count unknown');
  expect(issue?.textContent).toContain('Check this message in Gmail');
  expect(issue?.textContent).not.toContain('missing message');
  expect(connectConnector).not.toHaveBeenCalled();
});

it.each([false, true])(
  'selects populated accounts by default while preserving an explicit empty account (explicit=%s)',
  async (explicit) => {
    const suffix = explicit ? 'explicit' : 'default';
    const empty = `empty-${suffix}`,
      populated = `populated-${suffix}`;
    const summaries: InspectionSummary[] = [empty, populated].map((accountId) => ({
      source: 'apple-mail',
      accountId,
      label: accountId,
      count: accountId === empty ? 0 : 7,
      enabled: true,
      phase: 'complete',
      lastSuccess: null,
      lowerBound: null,
      pendingBodies: 0,
      pendingAttachments: 0,
      failedAttachments: 0,
    }));
    const listInspectedContent = vi.fn(async () => ({ rows: [], nextCursor: null }));
    setBriefForTests({
      inspectionSummaries: async () => summaries,
      listSourceSyncStatus: async () => [],
      listInspectedContent,
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const route = `/content?source=apple-mail${explicit ? `&account=${empty}` : ''}`;
    await act(async () =>
      root!.render(
        React.createElement(MemoryRouter, { initialEntries: [route] }, React.createElement(ContentBrowserPage)),
      ),
    );
    expect(container.querySelector('select')?.value).toBe(explicit ? empty : populated);
    expect(listInspectedContent).toHaveBeenLastCalledWith({
      source: 'apple-mail',
      accountId: explicit ? empty : populated,
      limit: 50,
    });
    expect(Array.from(container.querySelectorAll('option')).map((option) => option.textContent)).toEqual([
      `${empty} · 0 items`,
      `${populated} · 7 items`,
    ]);
  },
);

it('cancels the active Apple Mail reimport after switching the Content source to Gmail', async () => {
  let finish!: (value: { id: string; status: string }) => void;
  const connectConnector = vi.fn(
    () =>
      new Promise<{ id: string; status: string }>((resolve) => {
        finish = resolve;
      }),
  );
  const cancelConnect = vi.fn(async () => ({ id: 'apple-mail', status: 'not-connected' }));
  const summaries: InspectionSummary[] = ['apple-mail', 'gmail'].map((source) => ({
    source: source as 'apple-mail' | 'gmail',
    accountId: `${source}-import-test`,
    label: source,
    count: 0,
    enabled: true,
    phase: 'complete',
    lastSuccess: null,
    lowerBound: null,
    excludedUnknownDateCount: source === 'apple-mail' ? 2 : 0,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
  }));
  setBriefForTests({
    connectConnector,
    cancelConnect,
    inspectionSummaries: async () => summaries,
    listSourceSyncStatus: async () => [],
    listInspectedContent: async () => ({ rows: [], nextCursor: null }),
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?source=apple-mail'] },
        React.createElement(ContentBrowserPage),
      ),
    ),
  );
  const button = (text: string) =>
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent === text)!;
  expect(container.textContent).toContain('2 messages excluded because their received date is missing.');
  act(() => button('Reimport Apple Mail').click());
  expect(connectConnector).toHaveBeenCalledTimes(1);
  expect(connectConnector).toHaveBeenCalledWith('apple-mail');
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[role="tablist"][aria-label="Content sources"] [role="tab"]')!.click(),
  );
  expect(
    container.querySelector('[aria-label="Content sources"] [role="tab"][aria-selected="true"]')?.textContent,
  ).toContain('Gmail');
  const cancel = button('Cancel import');
  expect(cancel).toBeDefined();
  await act(async () => cancel.click());
  expect(cancelConnect).toHaveBeenCalledTimes(1);
  expect(cancelConnect).toHaveBeenCalledWith('apple-mail');
  expect(connectConnector).toHaveBeenCalledTimes(1);
  await act(async () => finish({ id: 'apple-mail', status: 'connected' }));
  expect(button('Cancel import')).toBeUndefined();
});

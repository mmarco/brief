// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useNavigate, type NavigateFunction } from 'react-router-dom';
import { InspectedContentPage } from './InspectedContentPage';
import type { AppleMailDetail, InspectionDetail } from '../../../shared/web/sourceInspection';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
let navigate: NavigateFunction;
function Probe(): null {
  navigate = useNavigate();
  return null;
}
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.useRealTimers();
});

it('keeps attachment polling single-flight while inspection is slow and retries after rejection', async () => {
  vi.useFakeTimers();
  const detail: AppleMailDetail = {
    id: 'slow',
    source: 'apple-mail',
    accountId: 'a',
    accountLabel: 'Mail',
    title: 'Slow attachment',
    preview: '',
    timestamp: null,
    context: 'personal',
    bodyMd: '',
    bodyStatus: 'not-downloaded',
    bodyFormat: 'html',
    deepLinkUri: null,
    participants: [],
    mailbox: 'INBOX',
    read: false,
    flagged: false,
    fields: [],
    enabled: true,
    attachments: [
      {
        id: 'file',
        filename: 'large.pdf',
        mimeType: 'application/pdf',
        size: null,
        bytes: null,
        state: 'downloading',
        error: null,
      },
    ],
  };
  const replies: Array<{ resolve: (value: InspectionDetail) => void; reject: (reason: Error) => void }> = [];
  const inspectContent = vi
    .fn()
    .mockResolvedValueOnce(detail)
    .mockImplementation(() => new Promise<InspectionDetail>((resolve, reject) => replies.push({ resolve, reject })));
  setBriefForTests({ inspectContent, composeAccounts: async () => [] });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content/slow'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/content/:id', element: React.createElement(InspectedContentPage) }),
        ),
      ),
    ),
  );
  expect(inspectContent).toHaveBeenCalledTimes(1);
  await act(async () => {
    vi.advanceTimersByTime(6000);
  });
  expect(inspectContent).toHaveBeenCalledTimes(2);
  await act(async () => replies[0]!.reject(new Error('Temporary inspection failure')));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Temporary inspection failure');
  expect(container.textContent).toContain('Slow attachment');
  await act(async () => {
    vi.advanceTimersByTime(1500);
  });
  expect(inspectContent).toHaveBeenCalledTimes(3);
  const ready: AppleMailDetail = {
    ...detail,
    attachments: [{ ...detail.attachments[0]!, state: 'downloaded', bytes: 123 }],
  };
  await act(async () => replies[1]!.resolve(ready));
  // A ready mail file is a chip whose menu holds Reveal (unify-inbox-reader-headers D4).
  expect(container.querySelector('[aria-label="File actions"]')).not.toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => {
    vi.advanceTimersByTime(6000);
  });
  expect(inspectContent).toHaveBeenCalledTimes(3);
});

it('discards an old poll after selection changes and stops polling on unmount', async () => {
  vi.useFakeTimers();
  const first: AppleMailDetail = {
    id: 'first',
    source: 'apple-mail',
    accountId: 'a',
    accountLabel: 'Mail',
    title: 'First',
    preview: '',
    timestamp: null,
    context: 'personal',
    bodyMd: '',
    bodyStatus: 'not-downloaded',
    bodyFormat: 'html',
    deepLinkUri: null,
    participants: [],
    mailbox: 'INBOX',
    read: false,
    flagged: false,
    fields: [],
    enabled: true,
    attachments: [
      {
        id: 'file',
        filename: 'large.pdf',
        mimeType: 'application/pdf',
        size: null,
        bytes: null,
        state: 'downloading',
        error: null,
      },
    ],
  };
  const second: AppleMailDetail = { ...first, id: 'second', title: 'Second', attachments: [] };
  let finishOldPoll!: (detail: InspectionDetail) => void;
  const inspectContent = vi.fn((id: string) =>
    id === 'second'
      ? Promise.resolve(second)
      : inspectContent.mock.calls.length === 1
        ? Promise.resolve(first)
        : new Promise<InspectionDetail>((resolve) => {
            finishOldPoll = resolve;
          }),
  );
  setBriefForTests({ inspectContent, composeAccounts: async () => [] });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content/first'] },
        React.createElement(Probe),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/content/:id', element: React.createElement(InspectedContentPage) }),
        ),
      ),
    ),
  );
  await act(async () => {
    vi.advanceTimersByTime(1500);
  });
  expect(inspectContent).toHaveBeenCalledTimes(2);
  await act(async () => navigate('/content/second'));
  await act(async () => finishOldPoll(first));
  expect(container.querySelector('h1')?.textContent).toBe('Second');
  act(() => root!.unmount());
  root = undefined;
  await act(async () => {
    vi.advanceTimersByTime(6000);
  });
  expect(inspectContent).toHaveBeenCalledTimes(3);
});

it('clears an active transfer timer and ignores its pending read after unmount', async () => {
  vi.useFakeTimers();
  const detail: AppleMailDetail = {
    id: 'first',
    source: 'apple-mail',
    accountId: 'a',
    accountLabel: 'Mail',
    title: 'First',
    preview: '',
    timestamp: null,
    context: 'personal',
    bodyMd: '',
    bodyStatus: 'not-downloaded',
    bodyFormat: 'html',
    deepLinkUri: null,
    participants: [],
    mailbox: 'INBOX',
    read: false,
    flagged: false,
    fields: [],
    enabled: true,
    attachments: [
      {
        id: 'file',
        filename: 'large.pdf',
        mimeType: 'application/pdf',
        size: null,
        bytes: null,
        state: 'downloading',
        error: null,
      },
    ],
  };
  let finishPoll!: (value: InspectionDetail) => void;
  const inspectContent = vi
    .fn()
    .mockResolvedValueOnce(detail)
    .mockImplementation(
      () =>
        new Promise<InspectionDetail>((resolve) => {
          finishPoll = resolve;
        }),
    );
  setBriefForTests({ inspectContent, composeAccounts: async () => [] });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content/first'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/content/:id', element: React.createElement(InspectedContentPage) }),
        ),
      ),
    ),
  );
  await act(async () => {
    vi.advanceTimersByTime(1500);
  });
  expect(inspectContent).toHaveBeenCalledTimes(2);
  act(() => root!.unmount());
  root = undefined;
  await act(async () => finishPoll(detail));
  await act(async () => {
    vi.advanceTimersByTime(6000);
  });
  expect(inspectContent).toHaveBeenCalledTimes(2);
});

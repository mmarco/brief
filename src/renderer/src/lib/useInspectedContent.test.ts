// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import type { InspectionDetail } from '../../../shared/web/sourceInspection';
import type { InboxTargetRequest } from '../../../shared/web/inboxConversations';
import { useInspectedContent } from './useInspectedContent';
import { setBriefForTests } from './brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.restoreAllMocks();
});

function Reader({ id, mode = 'inbox' }: { id: string; mode?: 'inbox' | 'prioritized' }): React.ReactElement {
  const state = useInspectedContent(id, mode);
  return React.createElement('output', null, state.outside ? 'outside' : (state.detail?.id ?? 'missing'));
}

// Value: protects=an outside-Inbox deep link becomes readable after a committed folder move; fails_when=the reader ignores source commits while it has no current detail; why_new=InboxPage tests only the initial outside result and available details; seam=none
test('rechecks an outside Inbox item after a source commit makes it available', async () => {
  let changed: ((event: { accountId: string; sequence: number }) => void) | undefined;
  let inInbox = false;
  const detail = { id: 'gmail:moved', source: 'gmail', accountId: 'G', attachments: [] } as unknown as InspectionDetail;
  const inspect = vi.fn(async () =>
    inInbox ? { state: 'available' as const, detail } : { state: 'outside' as const, contentAvailable: true as const },
  );
  setBriefForTests({
    inspectInboxContent: inspect,
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => {
        changed = undefined;
      };
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Reader, { id: 'gmail:moved' })));
  expect(host.textContent).toBe('outside');
  expect(inspect).toHaveBeenCalledTimes(1);

  await act(async () => changed?.({ accountId: 'contacts', sequence: 1 }));
  expect(inspect).toHaveBeenCalledTimes(1);

  inInbox = true;
  await act(async () => {
    changed?.({ accountId: 'G', sequence: 2 });
    await Promise.resolve();
  });
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe('gmail:moved');
});

test('rechecks an outside Prioritized item when Contact policy commits', async () => {
  let changed: ((event: { accountId: string; sequence: number }) => void) | undefined;
  let promoted = false;
  const detail = { id: 'slack:held', source: 'slack', accountId: 'S', attachments: [] } as unknown as InspectionDetail;
  const inspect = vi.fn(async () =>
    promoted ? { state: 'available' as const, detail } : { state: 'outside' as const, contentAvailable: true as const },
  );
  setBriefForTests({
    inspectInboxContent: inspect,
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => {
        changed = undefined;
      };
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Reader, { id: 'slack:held', mode: 'prioritized' })));
  expect(host.textContent).toBe('outside');
  promoted = true;
  await act(async () => changed?.({ accountId: 'contacts', sequence: 1 }));
  expect(host.textContent).toBe('slack:held');
  expect(inspect).toHaveBeenLastCalledWith('slack:held', 'prioritized');
});

test('revalidates a held Content detail through background reads', async () => {
  let changed: ((event: { accountId: string; sequence: number }) => void) | undefined;
  const detail = { id: 'gmail:held', source: 'gmail', accountId: 'G', attachments: [] } as unknown as InspectionDetail;
  const foreground = vi.fn(async () => ({ state: 'available' as const, detail }));
  const background = vi.fn(async () => ({ state: 'available' as const, detail }));
  setBriefForTests({
    inspectInboxContent: foreground,
    backgroundReads: { inspectInboxContent: background },
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => undefined;
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Reader, { id: 'gmail:held' })));
  expect(foreground).toHaveBeenCalledTimes(1);
  await act(async () => changed?.({ accountId: 'G', sequence: 1 }));
  expect(background).toHaveBeenCalledTimes(1);
  expect(foreground).toHaveBeenCalledTimes(1);
});

const inboxRequest: InboxTargetRequest = {
  scope: { source: 'gmail', accountId: 'G' },
  recordId: 'gmail:held',
  conversation: { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 'thread' } },
  context: true,
};
function InboxReader(): React.ReactElement {
  const state = useInspectedContent(inboxRequest.recordId, 'content', inboxRequest);
  return React.createElement('output', null, state.error || state.detail?.id || 'loading');
}
function mountInbox(inspectInboxContext: ReturnType<typeof vi.fn>, background?: ReturnType<typeof vi.fn>): void {
  setBriefForTests({
    inspectInboxContext,
    backgroundReads: { inspectInboxContext: background ?? vi.fn() },
    onSourceDataChanged: () => () => {},
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  root.render(React.createElement(InboxReader));
}

// Value: protects=an expanded Inbox email survives a concurrent committed source/read change; fails_when=the validated context read exposes a transient generation rejection as a broken reader; seam=IPC response
test('retries a changed Inbox context before presenting its verified email', async () => {
  const detail = { id: 'gmail:held', source: 'gmail', accountId: 'G', attachments: [] } as unknown as InspectionDetail;
  const inspect = vi.fn().mockRejectedValueOnce(new Error('inbox-conversations-changed')).mockResolvedValue(detail);
  const background = vi.fn();
  await act(async () => mountInbox(inspect, background));
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(background).not.toHaveBeenCalled();
  expect(inspect).toHaveBeenLastCalledWith(inboxRequest);
  expect(host.textContent).toBe('gmail:held');
});

test.each([
  ['inbox-conversations-changed', 3],
  ['record unavailable', 1],
])('bounds Inbox context retries for %s and offers a readable error', async (message, calls) => {
  const inspect = vi.fn().mockRejectedValue(new Error(message));
  await act(async () => mountInbox(inspect));
  expect(inspect).toHaveBeenCalledTimes(calls);
  expect(host.textContent).toBe('Could not load this email. Retry or review its source in Settings.');
  expect(host.textContent).not.toContain(message);
});

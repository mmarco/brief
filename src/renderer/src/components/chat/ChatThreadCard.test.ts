// @vitest-environment jsdom
/** A Threads card's reason line and its Brief-local Unfollow (complete-uat-ws03-chat-threads-stars D3). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatThread, ThreadReason } from '../../../../shared/web/chat';
import { ChatThreadCard } from './ChatThreadCard';
import { setBriefForTests } from '../../lib/brief.js';

let root: Root, host: HTMLDivElement;
const scope = { sources: ['slack', 'imessage'] as Array<'slack' | 'imessage'>, accountIds: [] };
const thread = (over: Partial<ChatThread> = {}): ChatThread => ({
  source: 'slack',
  accountId: 'a',
  nativeConversationId: 'C1',
  parentId: '1700000000.000001',
  newest: 1,
  preview: 'root',
  replies: 2,
  unread: 1,
  followed: false,
  followState: null,
  reasons: [],
  parentImported: true,
  conversation: {
    source: 'slack',
    accountId: 'a',
    nativeConversationId: 'C1',
    label: 'design',
    kind: 'channel',
    newest: 1,
    count: 3,
    unread: 1,
    enabled: false,
    coverage: null,
    archived: false,
    selected: true,
    unavailable: false,
  },
  ...over,
});
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setBriefForTests(null);
});
async function render(t: ChatThread) {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatThreadCard, { thread: t, scope, onVisible: () => {}, onRetry: () => {} }),
      ),
    ),
  );
}
const buttons = (): string[] => [...host.querySelectorAll('button')].map((b) => b.textContent ?? '');
const button = (text: string): HTMLButtonElement =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;

it('shows the reason line using the exact copy', async () => {
  const all: ThreadReason[] = [
    'followed',
    'mention',
    'broadcast-channel',
    'broadcast-here',
    'broadcast-everyone',
    'replied',
    'authored',
  ];
  await render(thread({ reasons: all }));
  expect(host.querySelector('[data-testid="chat-thread-reasons"]')?.textContent).toBe(
    'Followed in Brief · Mentions you · @channel · @here · @everyone · You replied · You started this discussion',
  );
  await render(thread({ reasons: ['authored'] }));
  expect(host.querySelector('[data-testid="chat-thread-reasons"]')?.textContent).toBe('You started this discussion');
});

it('Slack cards offer Unfollow', async () => {
  const setChatFollow = vi.fn().mockResolvedValue(undefined);
  setBriefForTests({ setChatFollow } as never);
  await render(thread({ reasons: ['mention'] }));
  expect(buttons()).toContain('Unfollow');
  await act(async () => button('Unfollow').click());
  expect(setChatFollow).toHaveBeenCalledWith(
    { source: 'slack', accountId: 'a', nativeConversationId: 'C1', parentId: '1700000000.000001' },
    false,
  );
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('a failed follow keeps the previous state and offers Retry', async () => {
  const setChatFollow = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(undefined);
  setBriefForTests({ setChatFollow } as never);
  await render(thread({ reasons: ['followed'], followState: 'followed', followed: true }));
  await act(async () => button('Unfollow').click());
  // The card still offers Unfollow (nothing changed) and says the choice did not save.
  expect(buttons()).toContain('Unfollow');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not unfollow this discussion.');
  await act(async () => button('Retry').click());
  expect(setChatFollow).toHaveBeenCalledTimes(2);
  expect(setChatFollow.mock.calls[1]![1]).toBe(false);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

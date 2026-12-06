// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AttentionConversationRow } from '../../../../shared/web/attention';
import { setBriefForTests } from '../../lib/brief';
import { AttentionConversationRules } from './AttentionConversationRules';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
  vi.useRealTimers();
});

const ref = (accountId: string, id: string) => ({
  source: 'slack' as const,
  accountId,
  identity: { kind: 'native' as const, id },
});
const row = (accountId: string, id: string, label: string): AttentionConversationRow => ({
  conversation: ref(accountId, id),
  label,
  origin: 'catalog',
  attention: { level: 'never', origin: 'source-mute', capability: 'known', nextChangeAt: null },
  capabilities: { messageStar: 'known', conversationStar: 'known', mute: 'known' },
  messageCount: 0,
  incomplete: false,
  membersOrigin: 'native',
  membersComplete: true,
  memberCount: 2,
});
const statuses = [
  {
    id: 'slack',
    status: 'connected',
    accounts: [
      { id: 'A', key: 'a', label: 'Team A', count: 0, state: 'connected' },
      { id: 'B', key: 'b', label: 'Team B', count: 0, state: 'connected' },
    ],
  },
];
const button = (label: string): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find((node) => node.textContent?.trim() === label);
const render = async (): Promise<void> => {
  await act(async () => root.render(React.createElement(AttentionConversationRules)));
};

it('includes Apple Mail and iMessage accounts from source summaries even without connector account rows', async () => {
  const list = vi.fn(async () => ({ rows: [], nextCursor: null, generation: 'g1', incomplete: false }));
  setBriefForTests({
    listConnectorStatus: async () => [
      { id: 'apple-mail', status: 'connected' },
      { id: 'imessage', status: 'connected' },
    ],
    inspectionSummaries: async () => [
      { source: 'apple-mail', accountId: 'mail-1', label: 'On My Mac', count: 0, enabled: true, phase: 'complete' },
      {
        source: 'imessage',
        accountId: 'store-1',
        label: 'Messages on this Mac',
        count: 0,
        enabled: true,
        phase: 'complete',
      },
    ],
    listAttentionConversations: list,
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  await render();
  const source = host.querySelector<HTMLSelectElement>('select[aria-label="Source"]')!;
  expect([...source.options].map((option) => option.value)).toEqual(['apple-mail', 'imessage']);
  expect(list).toHaveBeenCalledWith({ source: 'apple-mail', accountId: 'mail-1', limit: 50 });
  await act(async () => {
    source.value = 'imessage';
    source.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(list).toHaveBeenLastCalledWith({ source: 'imessage', accountId: 'store-1', limit: 50 });
});

it('chooses an exact account, shows catalog rows without messages, pages at 50 and fences stale account replies', async () => {
  let answerA: ((value: unknown) => void) | undefined;
  const list = vi.fn((request: { accountId: string; cursor?: string }) => {
    if (request.accountId === 'A')
      return new Promise((resolve) => {
        answerA = resolve;
      });
    return Promise.resolve(
      request.cursor
        ? { rows: [row('B', 'C2', 'Second')], nextCursor: null, generation: 'g1', incomplete: false }
        : { rows: [row('B', 'C1', 'First')], nextCursor: 'next', generation: 'g1', incomplete: false },
    );
  });
  setBriefForTests({
    listConnectorStatus: async () => statuses,
    inspectionSummaries: async () => [],
    listAttentionConversations: list,
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  await render();
  expect(list).toHaveBeenCalledWith({ source: 'slack', accountId: 'A', limit: 50 });
  await act(async () => {
    const account = host.querySelector<HTMLSelectElement>('select[aria-label="Account"]')!;
    account.value = 'B';
    account.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(list).toHaveBeenLastCalledWith({ source: 'slack', accountId: 'B', limit: 50 });
  await act(async () =>
    answerA?.({ rows: [row('A', 'X', 'Stale')], nextCursor: null, generation: 'g0', incomplete: false }),
  );
  expect(host.textContent).toContain('First');
  expect(host.textContent).not.toContain('Stale');
  await act(async () => button('Show more conversations')!.click());
  expect(list).toHaveBeenLastCalledWith({ source: 'slack', accountId: 'B', limit: 50, cursor: 'next' });
  expect(host.textContent).toContain('Second');
});

it('keeps a picker selection foreground after a quiet account refresh', async () => {
  let changed: ((event: { accountId: string }) => void) | undefined;
  const foreground = vi.fn(async (request: { accountId: string }) => ({
    rows: [row(request.accountId, 'C1', request.accountId)],
    nextCursor: null,
    generation: 'g1',
    incomplete: false,
  }));
  const background = vi.fn(foreground.getMockImplementation()!);
  setBriefForTests({
    listConnectorStatus: async () => statuses,
    inspectionSummaries: async () => [],
    listAttentionConversations: foreground,
    backgroundReads: { listAttentionConversations: background },
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: (callback: (event: { accountId: string }) => void) => {
      changed = callback;
      return () => {};
    },
  });
  await render();
  await act(async () => changed?.({ accountId: 'A' }));
  expect(background).toHaveBeenCalledTimes(1);
  await act(async () => {
    const account = host.querySelector<HTMLSelectElement>('select[aria-label="Account"]')!;
    account.value = 'B';
    account.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(foreground).toHaveBeenLastCalledWith({ source: 'slack', accountId: 'B', limit: 50 });
});

it('reads bounded members on demand and marks held or incomplete rosters honestly', async () => {
  const members = vi.fn(async (request: { cursor?: string }) =>
    request.cursor
      ? { rows: [{ id: 'u2', label: 'Ben', origin: 'native' }], nextCursor: null, generation: 'm1', complete: true }
      : { rows: [{ id: 'u1', label: 'Ana', origin: 'native' }], nextCursor: 'more', generation: 'm1', complete: true },
  );
  setBriefForTests({
    listConnectorStatus: async () => statuses,
    inspectionSummaries: async () => [],
    listAttentionConversations: async () => ({
      rows: [row('A', 'C1', 'Team channel')],
      nextCursor: null,
      generation: 'g1',
      incomplete: false,
    }),
    listAttentionConversationMembers: members,
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  await render();
  expect(members).not.toHaveBeenCalled();
  await act(async () => button('View members')!.click());
  expect(members).toHaveBeenCalledWith({ conversation: ref('A', 'C1'), limit: 50 });
  expect(host.textContent).toContain('Ana');
  await act(async () => button('Show more members')!.click());
  expect(members).toHaveBeenLastCalledWith({ conversation: ref('A', 'C1'), limit: 50, cursor: 'more' });
  expect(host.textContent).toContain('Ben');
});

it('does not append an older account page after the picker changes', async () => {
  let finishMore: ((value: unknown) => void) | undefined;
  const list = vi.fn((request: { accountId: string; cursor?: string }) => {
    if (request.accountId === 'A' && request.cursor)
      return new Promise((resolve) => {
        finishMore = resolve;
      });
    return Promise.resolve({
      rows: [row(request.accountId, 'C1', request.accountId === 'A' ? 'Old account' : 'New account')],
      nextCursor: request.accountId === 'A' ? 'more' : null,
      generation: request.accountId,
      incomplete: false,
    });
  });
  setBriefForTests({
    listConnectorStatus: async () => statuses,
    inspectionSummaries: async () => [],
    listAttentionConversations: list,
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  await render();
  act(() => button('Show more conversations')!.click());
  await act(async () => {
    const account = host.querySelector<HTMLSelectElement>('select[aria-label="Account"]')!;
    account.value = 'B';
    account.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () =>
    finishMore?.({
      rows: [row('A', 'C2', 'Stale continuation')],
      nextCursor: null,
      generation: 'A',
      incomplete: false,
    }),
  );
  expect(host.textContent).toContain('New account');
  expect(host.textContent).not.toContain('Stale continuation');
});

it('commits explicit choices and Reset through exact target, then reloads the acquired state', async () => {
  const write = vi.fn(async () => {});
  let changed: ((change: { kind: string; accountIds: string[] }) => void) | undefined;
  const list = vi.fn(async () => ({
    rows: [
      write.mock.calls.length
        ? {
            ...row('A', 'C1', 'Team channel'),
            attention: {
              level: 'always' as const,
              origin: 'explicit' as const,
              capability: 'known' as const,
              nextChangeAt: null,
            },
          }
        : row('A', 'C1', 'Team channel'),
    ],
    nextCursor: null,
    generation: 'g1',
    incomplete: false,
  }));
  setBriefForTests({
    listConnectorStatus: async () => statuses,
    inspectionSummaries: async () => [],
    listAttentionConversations: list,
    setConversationAttention: write,
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
    onInboxLocalChanged: (callback: (change: { kind: string; accountIds: string[] }) => void) => {
      changed = callback;
      return () => {
        changed = undefined;
      };
    },
  });
  await render();
  await act(async () => button('Always')!.click());
  expect(write).toHaveBeenCalledWith({ conversation: ref('A', 'C1'), level: 'always' });
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => button('Reset')!.click());
  expect(write).toHaveBeenLastCalledWith({ conversation: ref('A', 'C1'), level: null });
  await act(async () => changed?.({ kind: 'attention-conversation', accountIds: ['A'] }));
  expect(list).toHaveBeenCalledTimes(4);
});

it('refreshes an open WhatsApp rule at finite mute expiry without a source event', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100);
  const accounts = [
    {
      id: 'whatsapp',
      status: 'connected',
      accounts: [{ id: 'W', key: 'w', label: 'Phone', count: 0, state: 'connected' }],
    },
  ];
  const list = vi.fn(async () => ({
    rows: [
      {
        ...row('W', 'jid', 'Family chat'),
        conversation: { source: 'whatsapp' as const, accountId: 'W', identity: { kind: 'native' as const, id: 'jid' } },
        attention:
          Date.now() < 200
            ? {
                level: 'never' as const,
                origin: 'source-mute' as const,
                capability: 'known' as const,
                nextChangeAt: 200,
              }
            : { level: null, origin: 'none' as const, capability: 'known' as const, nextChangeAt: null },
      },
    ],
    nextCursor: null,
    generation: 'g1',
    incomplete: false,
  }));
  const status = vi.fn(async () => accounts);
  setBriefForTests({
    listConnectorStatus: status,
    inspectionSummaries: async () => [],
    listAttentionConversations: list,
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  await render();
  expect(host.textContent).toContain('Muted in source');
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(list).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain('Muted in source');
  vi.setSystemTime(100);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(list).toHaveBeenCalledTimes(3);
  expect(host.textContent).toContain('Muted in source');
  expect(status).toHaveBeenCalledTimes(1);
});

it('rechecks an open finite mute after resume and a backward clock change', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100);
  const list = vi.fn(async () => ({
    rows: [
      {
        ...row('A', 'C1', 'Timed channel'),
        attention: {
          level: 'never' as const,
          origin: 'source-mute' as const,
          capability: 'known' as const,
          nextChangeAt: 200,
        },
      },
    ],
    nextCursor: null,
    generation: 'g1',
    incomplete: false,
  }));
  setBriefForTests({
    listConnectorStatus: async () => statuses,
    inspectionSummaries: async () => [],
    listAttentionConversations: list,
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  await render();
  vi.setSystemTime(150);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(list).toHaveBeenCalledTimes(2);
  vi.setSystemTime(50);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(list).toHaveBeenCalledTimes(3);
});

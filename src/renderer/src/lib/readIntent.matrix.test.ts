// @vitest-environment jsdom
/** D4 trigger matrix. Each row drives a real renderer owner with distinct bridge facades. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, it, vi, expect } from 'vitest';
import { useAttentionGroups } from '../components/people/groupParts.js';
import { ChatsColumn } from '../components/ChatsColumn.js';
import { ChatThreadFeed } from '../components/chat/ChatThreadFeed.js';
import type { ChatScope, ChatThread, ChatThreadExcerpt } from '../../../shared/web/chat.js';
import { brief, setBriefForTests } from './brief.js';
import { useInspectedContent } from './useInspectedContent.js';
import { useInboxListPages } from '../hooks/useInboxListPages.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};
const mount = async (node: React.ReactElement): Promise<void> => {
  await act(async () => root.render(React.createElement(MemoryRouter, null, node)));
};
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function content(): Promise<void> {
  let changed: ((event: { accountId: string }) => void) | undefined;
  const foreground = vi.fn(async (id: string) => ({ id, accountId: 'mail' }));
  const background = vi.fn(async (id: string) => ({ id, accountId: 'mail' }));
  setBriefForTests({
    inspectContent: foreground,
    backgroundReads: { inspectContent: background },
    onSourceDataChanged: (callback: (event: { accountId: string }) => void) => {
      changed = callback;
      return () => {};
    },
    onConnectorStatusChanged: () => () => {},
  });
  let state: ReturnType<typeof useInspectedContent>;
  const Probe = ({ id }: { id: string }): null => {
    state = useInspectedContent(id);
    return null;
  };
  await mount(React.createElement(Probe, { id: 'one' }));
  expect(foreground).toHaveBeenCalledWith('one'); // initial detail
  await act(async () => state!.refresh());
  expect(foreground).toHaveBeenCalledTimes(2); // explicit Refresh
  await act(async () => changed?.({ accountId: 'mail' }));
  expect(background).toHaveBeenCalledWith('one'); // held detail revalidation
  await mount(React.createElement(Probe, { id: 'two' }));
  expect(foreground).toHaveBeenCalledWith('two'); // selection
  await mount(React.createElement(Probe, { id: 'one' }));
  expect(foreground).toHaveBeenCalledTimes(4); // Back to selected detail
  // Cursor paging and warm refill are exercised by the companion readIntent.test.ts owner matrix.
}

async function contact(): Promise<void> {
  // People's Group rows (restructure-people-three-tabs): the first read is foreground, a Contacts commit revalidates
  // in the background.
  let changed: ((event: { accountId: string }) => void) | undefined;
  const answer = async () => ({ view: {}, rows: [], nextCursor: null });
  const foreground = vi.fn(answer);
  const background = vi.fn(answer);
  setBriefForTests({
    attentionGroups: foreground,
    backgroundReads: { attentionGroups: background },
    onSourceDataChanged: (callback: (event: { accountId: string }) => void) => {
      changed = callback;
      return () => {};
    },
  });
  function Probe(): null {
    useAttentionGroups();
    return null;
  }
  await mount(React.createElement(Probe));
  expect(foreground).toHaveBeenCalledTimes(1); // initial Group rows
  await act(async () => changed?.({ accountId: 'contacts' }));
  expect(background).toHaveBeenCalledTimes(1); // Contacts commit
  expect(foreground).toHaveBeenCalledTimes(1);
  // The People list's own triggers are covered by ContactListPage.test.ts.
}

async function inbox(): Promise<void> {
  let changed: (() => void) | undefined;
  const foreground = vi.fn(async (query: { cursor?: string }) => ({
    rows: [{ id: query.cursor ?? 'first' }],
    nextCursor: query.cursor ? null : 'more',
  }));
  const background = vi.fn(async () => ({ rows: [{ id: 'quiet' }], nextCursor: 'more' }));
  setBriefForTests({
    inboxStarred: foreground,
    backgroundReads: { inboxStarred: background },
    onSourceDataChanged: (callback: () => void) => {
      changed = callback;
      return () => {};
    },
  });
  let pages: ReturnType<typeof useInboxListPages<{ id: string }, { total: number }>>;
  const Probe = ({ filter }: { filter: string }): null => {
    pages = useInboxListPages({
      key: filter,
      enabled: true,
      historyKey: 'd4-inbox-matrix',
      visit: 'visit',
      read: (cursor, lane = 'foreground') =>
        brief(lane)
          .inboxStarred({ choice: { kind: 'all' }, limit: 50, ...(cursor ? { cursor } : {}) })
          .then((page) => ({
            items: page.rows as unknown as { id: string }[],
            nextCursor: page.nextCursor,
            meta: { total: 2 },
          })),
    });
    return null;
  };
  await mount(React.createElement(Probe, { filter: 'all' }));
  expect(foreground).toHaveBeenCalledTimes(1); // initial list
  await act(async () => pages!.next());
  expect(foreground).toHaveBeenCalledTimes(2); // explicit page
  await act(async () => pages!.previous());
  expect(foreground).toHaveBeenCalledTimes(3);
  await act(async () => pages!.refresh());
  expect(foreground).toHaveBeenCalledTimes(4); // explicit Refresh
  await act(async () => changed?.());
  expect(background).toHaveBeenCalledTimes(1); // source event
  await mount(React.createElement(Probe, { filter: 'unread' }));
  expect(foreground).toHaveBeenCalledTimes(5); // filter change
  await mount(React.createElement(Probe, { filter: 'all' }));
  expect(foreground).toHaveBeenCalledTimes(6); // Back to prior filter
  foreground.mockRejectedValueOnce(new Error('retryable'));
  await act(async () => pages!.refresh());
  expect(foreground).toHaveBeenCalledTimes(7);
  await act(async () => pages!.retry());
  expect(foreground).toHaveBeenCalledTimes(8); // explicit Retry
  // Inbox reader expansion, read-state events, and timer counts have adjacent owner tests.
}

async function savedAsk(): Promise<void> {
  let changed: (() => void) | undefined;
  const row = {
    id: 'ask',
    title: 'Saved Ask',
    titleIsCustom: false,
    lastActiveAt: Date.now(),
    messageCount: 1,
    hasRemovedSources: false,
    streaming: false,
  };
  const foreground = vi.fn(async (query: { cursor?: string | null }) => ({
    rows: [row],
    nextCursor: query.cursor ? null : 'next',
  }));
  const background = vi.fn(async () => ({ rows: [row], nextCursor: null }));
  setBriefForTests({
    listChats: foreground,
    backgroundReads: { listChats: background },
    onChatsChanged: (callback: () => void) => {
      changed = callback;
      return () => {};
    },
  });
  await mount(React.createElement(ChatsColumn));
  expect(foreground).toHaveBeenCalledTimes(1); // initial saved list
  await act(async () => changed?.());
  expect(background).toHaveBeenCalledTimes(1); // saved change
  // Saved Ask branching, tool-event refresh, Back, and first-load event races have adjacent tests.
}

async function providerChat(): Promise<void> {
  const observers: Array<{ callback: IntersectionObserverCallback; node?: Element }> = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private entry: { callback: IntersectionObserverCallback; node?: Element };
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback };
        observers.push(this.entry);
      }
      observe(node: Element) {
        this.entry.node = node;
      }
      disconnect() {}
    },
  );
  const scope: ChatScope = { sources: ['slack'], accountIds: ['account'] };
  const thread = (id: string): ChatThread => ({
    source: 'slack',
    accountId: 'account',
    nativeConversationId: 'channel',
    parentId: id,
    newest: 1,
    preview: 'root',
    replies: 1,
    unread: 0,
    followed: false,
    parentImported: true,
    followState: null,
    reasons: [],
    conversation: {
      source: 'slack',
      accountId: 'account',
      nativeConversationId: 'channel',
      label: id,
      kind: 'channel',
      newest: 1,
      count: 1,
      unread: 0,
      archived: false,
      selected: true,
      unavailable: false,
      enabled: true,
      coverage: null,
    },
  });
  const excerpt = (discussion: ChatThreadExcerpt['discussion']): ChatThreadExcerpt => ({
    discussion,
    original: null,
    latest: [],
    hidden: 1,
    replies: 1,
    generation: discussion.parentId,
    incomplete: false,
  });
  const foreground = vi.fn(async (request: { discussions: ChatThreadExcerpt['discussion'][] }) =>
    request.discussions.map(excerpt),
  );
  const background = vi.fn(async (request: { discussions: ChatThreadExcerpt['discussion'][] }) =>
    request.discussions.map(excerpt),
  );
  const replies = vi.fn(async () => ({ messages: [], olderCursor: null, total: 1 }));
  setBriefForTests({
    chatThreadExcerpts: foreground,
    backgroundReads: { chatThreadExcerpts: background },
    chatThreadReplies: replies,
  });
  const render = async (threads: ChatThread[], revision = 0): Promise<void> =>
    mount(React.createElement(ChatThreadFeed, { threads, scope, revision }));
  const reveal = async (index: number): Promise<void> => {
    const observer = observers[index]!;
    await act(async () =>
      observer.callback(
        [{ target: observer.node!, isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
  };
  await render([thread('one')]);
  expect(foreground).not.toHaveBeenCalled(); // invisible excerpts are not read
  await reveal(0);
  expect(foreground).toHaveBeenCalledTimes(1); // initial visible thread
  await render([thread('one'), thread('two')]);
  await reveal(1);
  expect(foreground).toHaveBeenCalledTimes(2); // newly revealed thread
  expect(background).not.toHaveBeenCalled();
  await render([thread('one'), thread('two')], 1);
  expect(background).toHaveBeenCalledTimes(1); // held revision
  await act(async () => host.querySelector<HTMLButtonElement>('.chat-thread-gap button')!.click());
  expect(replies).toHaveBeenCalledTimes(1); // explicit expansion
}

const matrix = [
  { family: 'Content', exercise: content },
  { family: 'Contact', exercise: contact },
  { family: 'Inbox', exercise: inbox },
  { family: 'provider Chat', exercise: providerChat },
  { family: 'saved Ask', exercise: savedAsk },
] as const;

it.each(matrix)('$family routes its applicable D4 triggers through the actual facade', async ({ exercise }) => {
  await exercise();
  await settle();
});

it('Content keeps its first foreground detail in flight when connector status changes', async () => {
  let changed: (() => void) | undefined;
  let finish!: (value: { id: string; accountId: string }) => void;
  const foreground = vi.fn(
    () =>
      new Promise<{ id: string; accountId: string }>((resolve) => {
        finish = resolve;
      }),
  );
  const background = vi.fn(async () => ({ id: 'one', accountId: 'mail' }));
  setBriefForTests({
    inspectContent: foreground,
    backgroundReads: { inspectContent: background },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: (callback: () => void) => {
      changed = callback;
      return () => {};
    },
  });
  let state: ReturnType<typeof useInspectedContent>;
  const Probe = (): null => {
    state = useInspectedContent('one');
    return null;
  };
  await mount(React.createElement(Probe));
  expect(foreground).toHaveBeenCalledTimes(1);
  act(() => changed?.());
  expect(background).not.toHaveBeenCalled();
  await act(async () => finish({ id: 'one', accountId: 'mail' }));
  expect(state!.detail?.id).toBe('one');
  expect(background).toHaveBeenCalledTimes(1);
});

it('Content retries a failed first detail through foreground on a connector change', async () => {
  let changed: (() => void) | undefined;
  const foreground = vi
    .fn()
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue({ id: 'one', accountId: 'mail' });
  const background = vi.fn(async () => ({ id: 'one', accountId: 'mail' }));
  setBriefForTests({
    inspectContent: foreground,
    backgroundReads: { inspectContent: background },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: (callback: () => void) => {
      changed = callback;
      return () => {};
    },
  });
  let state: ReturnType<typeof useInspectedContent>;
  const Probe = (): null => {
    state = useInspectedContent('one');
    return null;
  };
  await mount(React.createElement(Probe));
  expect(state!.error).toContain('unavailable');
  await act(async () => changed?.());
  expect(foreground).toHaveBeenCalledTimes(2);
  expect(background).not.toHaveBeenCalled();
  expect(state!.detail?.id).toBe('one');
});

it('Inbox retains its first foreground page across a source commit, then revalidates quietly', async () => {
  let changed: (() => void) | undefined;
  let finish!: (page: { rows: []; nextCursor: null }) => void;
  const foreground = vi.fn(
    () =>
      new Promise<{ rows: []; nextCursor: null }>((resolve) => {
        finish = resolve;
      }),
  );
  const background = vi.fn(async () => ({ rows: [], nextCursor: null }));
  setBriefForTests({
    inboxStarred: foreground,
    backgroundReads: { inboxStarred: background },
    onSourceDataChanged: (callback: () => void) => {
      changed = callback;
      return () => {};
    },
  });
  const Probe = (): null => {
    useInboxListPages({
      key: 'initial',
      enabled: true,
      historyKey: 'd4-inbox-initial',
      visit: 'first',
      read: (cursor, lane = 'foreground') =>
        brief(lane)
          .inboxStarred({ choice: { kind: 'all' }, limit: 50, ...(cursor ? { cursor } : {}) })
          .then((page) => ({ items: page.rows, nextCursor: page.nextCursor, meta: null })),
    });
    return null;
  };
  await mount(React.createElement(Probe));
  await act(async () => changed?.());
  expect(foreground).toHaveBeenCalledTimes(1);
  expect(background).not.toHaveBeenCalled();
  await act(async () => finish({ rows: [], nextCursor: null }));
  expect(background).toHaveBeenCalledTimes(1);
});

it('saved Ask retains its first foreground list across an early change, then revalidates quietly', async () => {
  let changed: (() => void) | undefined;
  let finish!: (page: { rows: []; nextCursor: null }) => void;
  const foreground = vi.fn(
    () =>
      new Promise<{ rows: []; nextCursor: null }>((resolve) => {
        finish = resolve;
      }),
  );
  const background = vi.fn(async () => ({ rows: [], nextCursor: null }));
  setBriefForTests({
    listChats: foreground,
    backgroundReads: { listChats: background },
    onChatsChanged: (callback: () => void) => {
      changed = callback;
      return () => {};
    },
  });
  await mount(React.createElement(ChatsColumn));
  await act(async () => changed?.());
  expect(foreground).toHaveBeenCalledTimes(1);
  expect(background).not.toHaveBeenCalled();
  await act(async () => finish({ rows: [], nextCursor: null }));
  expect(background).toHaveBeenCalledTimes(1);
});

it('Content revalidates a matching source commit that arrived during its first foreground detail', async () => {
  let changed: ((event: { accountId: string }) => void) | undefined;
  let finish!: (value: { id: string; accountId: string }) => void;
  const foreground = vi.fn(
    () =>
      new Promise<{ id: string; accountId: string }>((resolve) => {
        finish = resolve;
      }),
  );
  const background = vi.fn(async () => ({ id: 'one', accountId: 'mail' }));
  setBriefForTests({
    inspectContent: foreground,
    backgroundReads: { inspectContent: background },
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: (callback: (event: { accountId: string }) => void) => {
      changed = callback;
      return () => {};
    },
  });
  const Probe = (): null => {
    useInspectedContent('one');
    return null;
  };
  await mount(React.createElement(Probe));
  act(() => changed?.({ accountId: 'mail' }));
  expect(foreground).toHaveBeenCalledTimes(1);
  expect(background).not.toHaveBeenCalled();
  await act(async () => finish({ id: 'one', accountId: 'mail' }));
  expect(background).toHaveBeenCalledTimes(1);
});

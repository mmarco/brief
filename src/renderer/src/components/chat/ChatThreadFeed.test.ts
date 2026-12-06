// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatThread, ChatThreadExcerpt, ChatMessage } from '../../../../shared/web/chat';
import { ChatThreadFeed } from './ChatThreadFeed';
import { setBriefForTests } from '../../lib/brief.js';
vi.mock('./ChatMessageView', () => ({
  ChatMessageView: ({ message }: { message: ChatMessage }) =>
    React.createElement('p', { 'data-chat-record': message.id }, message.preview),
}));
const virtual = vi.fn();
vi.mock('react-virtuoso', () => ({
  Virtuoso: (props: { data: ChatMessage[]; itemContent: (i: number, m: ChatMessage) => React.ReactNode }) => {
    virtual(props);
    return React.createElement(
      'div',
      { 'data-virtual-count': props.data.length },
      props.data.slice(0, 3).map((m, i) => props.itemContent(i, m)),
    );
  },
}));
let root: Root, host: HTMLDivElement;
const observers: Array<{ node?: Element; callback: IntersectionObserverCallback }> = [];
const scope = { sources: ['slack'] as ['slack'], accountIds: ['a'] };
const thread = (i: number): ChatThread => ({
  source: 'slack',
  accountId: 'a',
  nativeConversationId: 'C1',
  parentId: `1700000000.${String(i).padStart(6, '0')}`,
  newest: 1,
  preview: 'root',
  replies: 122,
  unread: 0,
  followed: false,
  parentImported: true,
  followState: null,
  reasons: [],
  conversation: {
    source: 'slack',
    accountId: 'a',
    nativeConversationId: 'C1',
    label: `Channel ${i}`,
    kind: 'channel',
    newest: 1,
    count: 200,
    unread: 0,
    enabled: false,
    coverage: null,
    archived: false,
    selected: true,
    unavailable: false,
  },
});
const message = (id: string): ChatMessage => ({
  id,
  nativeId: id,
  conversation: scope.sources[0] ? { source: 'slack', accountId: 'a', nativeConversationId: 'C1' } : thread(0),
  timestamp: 1,
  order: id,
  direction: 'incoming',
  context: 'work',
  preview: id,
  bodyMd: id,
  abbreviated: false,
  deleted: false,
  unread: true,
  who: null,
  parentId: null,
  replyCount: 0,
  detail: null,
});
const excerpt = (discussion: ChatThreadExcerpt['discussion']): ChatThreadExcerpt => ({
  discussion,
  original: message('original'),
  latest: [message('tail1'), message('tail2')],
  hidden: 120,
  replies: 122,
  generation: discussion.parentId,
  incomplete: false,
});
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  observers.length = 0;
  virtual.mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      entry: { node?: Element; callback: IntersectionObserverCallback };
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
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(threads: ChatThread[], key = 'page', revision = 0) {
  await act(async () =>
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(ChatThreadFeed, { key, threads, scope, revision })),
    ),
  );
}
async function visible(indices: number[]) {
  await act(async () => {
    for (const index of indices) {
      const observer = observers[index]!;
      observer.callback(
        [{ target: observer.node, isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    }
  });
}
async function click(text: string) {
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === text || b.querySelector('span')?.textContent === text)!
      .click(),
  );
}
it('batches only visible missing cards with one flight, bounds 16 targets, and abandons page results', async () => {
  let resolve!: (value: ChatThreadExcerpt[]) => void;
  const read = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<ChatThreadExcerpt[]>((r) => {
          resolve = r;
        }),
    )
    .mockImplementation(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
      discussions.map(excerpt),
    );
  setBriefForTests({ chatThreadExcerpts: read });
  const threads = Array.from({ length: 20 }, (_, i) => thread(i));
  await render(threads);
  expect(read).not.toHaveBeenCalled();
  await visible(Array.from({ length: 20 }, (_, i) => i));
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]?.[0].discussions).toHaveLength(16);
  await act(async () => resolve(read.mock.calls[0]?.[0].discussions.map(excerpt)));
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1]?.[0].discussions).toHaveLength(4);
  await render([thread(40)], 'new-page');
  expect(host.textContent).not.toContain('original');
  expect(host.querySelectorAll('article')).toHaveLength(1);
});
it('uses foreground for a newly revealed excerpt after a previous batch, then background for its revision', async () => {
  const foreground = vi.fn(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
    discussions.map(excerpt),
  );
  const background = vi.fn(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
    discussions.map(excerpt),
  );
  setBriefForTests({ chatThreadExcerpts: foreground, backgroundReads: { chatThreadExcerpts: background } });
  await render([thread(0), thread(1)]);
  await visible([0]);
  expect(foreground).toHaveBeenCalledTimes(1);
  await visible([1]);
  expect(foreground).toHaveBeenCalledTimes(2);
  expect(background).not.toHaveBeenCalled();
  await render([thread(0), thread(1)], 'page', 1);
  expect({ foreground: foreground.mock.calls.length, background: background.mock.calls.length }).toEqual({
    foreground: 2,
    background: 1,
  });
});
it('renders original/gap/tail, expands bounded windows, virtualizes long middles and collapses without affecting other cards', async () => {
  const read = vi.fn(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
      discussions.map(excerpt),
    ),
    replies = vi
      .fn()
      .mockResolvedValueOnce({
        messages: Array.from({ length: 50 }, (_, i) => message(`middle${i + 50}`)),
        olderCursor: 'older',
        total: 120,
      })
      .mockResolvedValueOnce({
        messages: Array.from({ length: 50 }, (_, i) => message(`middle${i}`)),
        olderCursor: 'earlier',
        total: 120,
      });
  setBriefForTests({ chatThreadExcerpts: read, chatThreadReplies: replies });
  await render([thread(0)]);
  await visible([0]);
  expect([...host.querySelectorAll('[data-chat-record]')].map((n) => n.textContent)).toEqual([
    'original',
    'tail1',
    'tail2',
  ]);
  await click('Show 120 more replies');
  expect(replies.mock.calls[0]?.[0]).toMatchObject({ limit: 50 });
  expect(host.querySelector('[aria-expanded=true]')).not.toBeNull();
  await click('Load older replies');
  expect(replies.mock.calls[1]?.[0].cursor).toBe('older');
  expect(host.querySelector('[data-virtual-count]')?.getAttribute('data-virtual-count')).toBe('100');
  await click('Show less');
  expect([...host.querySelectorAll('[data-chat-record]')].map((n) => n.textContent)).toEqual([
    'original',
    'tail1',
    'tail2',
  ]);
});
it('reports retryable card failures and retains other successful excerpts', async () => {
  const read = vi
    .fn()
    .mockImplementationOnce(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
      discussions.map(excerpt),
    )
    .mockRejectedValueOnce(Error('unavailable'))
    .mockImplementation(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
      discussions.map(excerpt),
    );
  setBriefForTests({ chatThreadExcerpts: read });
  await render([thread(0), thread(1)]);
  await visible([0]);
  await visible([1]);
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  expect(host.querySelectorAll('[data-chat-record]')).toHaveLength(3);
  await click('Retry');
  expect(host.querySelectorAll('[data-chat-record]')).toHaveLength(6);
});
it('continues batches after development StrictMode effect replay', async () => {
  const read = vi.fn(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
    discussions.map(excerpt),
  );
  setBriefForTests({ chatThreadExcerpts: read });
  await act(async () =>
    root.render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ChatThreadFeed, { threads: [thread(0), thread(1)], scope }),
        ),
      ),
    ),
  );
  const active = observers.slice(-2);
  await act(async () =>
    active[0]!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver),
  );
  await act(async () =>
    active[1]!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver),
  );
  expect(read).toHaveBeenCalledTimes(2);
  expect(host.querySelectorAll('[data-chat-record]')).toHaveLength(6);
});
it('fences a changed revision while a batch is pending and restores expanded held responses', async () => {
  let resolve!: (value: ChatThreadExcerpt[]) => void;
  const read = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<ChatThreadExcerpt[]>((r) => {
          resolve = r;
        }),
    )
    .mockImplementation(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
      discussions.map(excerpt),
    );
  const replies = vi.fn().mockResolvedValue({ messages: [message('held-middle')], olderCursor: null, total: 1 });
  setBriefForTests({ chatThreadExcerpts: read, chatThreadReplies: replies });
  const threads = [thread(0)];
  await render(threads);
  await visible([0]);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatThreadFeed, { key: 'page', threads, scope, revision: 1 }),
      ),
    ),
  );
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => resolve(read.mock.calls[0]?.[0].discussions.map(excerpt)));
  expect(read).toHaveBeenCalledTimes(2);
  await click('Show 120 more replies');
  expect(host.textContent).toContain('held-middle');
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatThreadFeed, { key: 'page', threads, scope, revision: 2 }),
      ),
    ),
  );
  expect(read).toHaveBeenCalledTimes(3);
  expect(replies).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('held-middle');
  expect(host.querySelector('[aria-expanded=true]')).not.toBeNull();
});
// Value: protects=expanding a card focuses its anchor on the next frame without CSS.escape (absent in jsdom, so the
// late frame threw an unhandled error under full-suite load), and a frame still pending at unmount does nothing;
// fails_when=the frame callback needs CSS.escape again or outlives the card; why_new=npm test flake after the #181
// merge; seam=jsdom's real requestAnimationFrame
it('focuses the expanded anchor on a real frame, and a frame pending at unmount does nothing', async () => {
  const replies = vi.fn().mockResolvedValue({ messages: [message('held-middle')], olderCursor: null, total: 1 });
  setBriefForTests({
    chatThreadExcerpts: vi.fn(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
      discussions.map(excerpt),
    ),
    chatThreadReplies: replies,
  });
  const frame = (): Promise<void> => new Promise((done) => requestAnimationFrame(() => done()));
  const revise = (revision: number) =>
    act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ChatThreadFeed, { key: 'page', threads: [thread(0)], scope, revision }),
        ),
      ),
    );
  await render([thread(0)]);
  await visible([0]);
  await click('Show 120 more replies');
  // A new revision re-reads the expanded card, which restores its window and focuses the anchor on the next frame.
  await revise(1);
  const anchor = host.querySelector<HTMLElement>('[data-chat-record="held-middle"]')!;
  anchor.tabIndex = 0;
  await act(async () => frame());
  expect(document.activeElement).toBe(anchor);
  // Restore again and unmount before the frame runs: the cancelled frame neither throws nor focuses.
  act(() => anchor.blur());
  await revise(2);
  expect(replies).toHaveBeenCalledTimes(3);
  const before = document.activeElement;
  const cancel = vi.spyOn(window, 'cancelAnimationFrame');
  act(() => root.unmount());
  expect(cancel).toHaveBeenCalledTimes(1);
  cancel.mockRestore();
  await frame();
  await frame();
  expect(document.activeElement).toBe(before);
  root = createRoot(host);
});
it('preserves a focused live intermediate anchor without replaying unrelated older windows', async () => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  const read = vi.fn(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
      discussions.map(excerpt),
    ),
    replies = vi
      .fn()
      .mockResolvedValueOnce({
        messages: Array.from({ length: 50 }, (_, i) => message(`middle${i + 50}`)),
        olderCursor: 'older',
        total: 120,
      })
      .mockResolvedValueOnce({
        messages: Array.from({ length: 50 }, (_, i) => message(`middle${i + 55}`)),
        olderCursor: 'new-older',
        total: 125,
      });
  setBriefForTests({ chatThreadExcerpts: read, chatThreadReplies: replies });
  const threads = [thread(0)];
  await render(threads);
  await visible([0]);
  await click('Show 120 more replies');
  const focused = host.querySelector<HTMLElement>('[data-chat-record="middle95"]')!;
  focused.tabIndex = 0;
  act(() => focused.focus());
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatThreadFeed, { key: 'page', threads, scope, revision: 1 }),
      ),
    ),
  );
  expect(replies).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-chat-record="middle95"]')).not.toBeNull();
  await click('Show less');
  expect(document.activeElement?.querySelector('span')?.textContent).toBe('Show 120 more replies');
});
// Value: protects=Inbox Threads opens a card's root in the Inbox reader while Chat keeps its conversation links;
// fails_when=onOpen is ignored, opens before the root is known, or Chat loses its links;
// why_new=consolidate-inbox-filters 6.7; seam=the card's title and Open discussion actions
it('with onOpen the card opens its original (else its first latest reply) instead of linking', async () => {
  const onOpen = vi.fn();
  const read = vi.fn(async ({ discussions }: { discussions: ChatThreadExcerpt['discussion'][] }) =>
    discussions.map((d, i) => (i === 0 ? excerpt(d) : { ...excerpt(d), original: null })),
  );
  setBriefForTests({ chatThreadExcerpts: read });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatThreadFeed, { threads: [thread(0), thread(1)], scope, onOpen }),
      ),
    ),
  );
  const opens = () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].filter((b) => /Open discussion/.test(b.textContent ?? ''));
  // Before its excerpt names the root, a card cannot open.
  expect(opens().map((b) => b.disabled)).toEqual([true, true]);
  expect(host.querySelector('a')).toBeNull();
  await visible([0, 1]);
  await act(async () => opens()[0]!.click());
  expect(onOpen).toHaveBeenLastCalledWith(thread(0), 'original');
  await act(async () => opens()[1]!.click());
  expect(onOpen).toHaveBeenLastCalledWith(thread(1), 'tail1');
  await act(async () => host.querySelector<HTMLButtonElement>('.chat-thread-card__title')!.click());
  expect(onOpen).toHaveBeenLastCalledWith(thread(0), 'original');
  await render([thread(0)], 'links');
  expect([...host.querySelectorAll('a')].map((a) => a.textContent)).toEqual([
    'Channel 0',
    'Open discussionarrow_forward',
  ]);
});

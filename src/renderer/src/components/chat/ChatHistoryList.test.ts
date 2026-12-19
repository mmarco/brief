// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { ChatHistory, ChatMessage } from '../../../../shared/web/chat';
import { ChatHistoryList } from './ChatHistoryList';
import { useChatHistory } from '../../lib/useChatHistory';
import { useChatState } from '../../lib/chatState';
import { setBriefForTests } from '../../lib/brief.js';

const viewport = vi.hoisted(() => ({ renderRows: true, initialPosition: vi.fn(), scrollToIndex: vi.fn() }));
vi.mock('../../lib/useChatHistory', () => ({ useChatHistory: vi.fn() }));
vi.mock('../../lib/chatState', () => ({ useChatState: vi.fn() }));
const discussionRenderers = vi.hoisted(() => vi.fn());
vi.mock('./ChatMessageView', async () => {
  const { ChatDiscussionDisclosure } = await import('./ChatDiscussionDisclosure');
  return {
    ChatMessageView: ({
      message,
      onReadChoice,
      discussion,
      renderDiscussion,
    }: {
      message: ChatMessage;
      onReadChoice?: (id: string) => void;
      discussion?: { held: number; reported: number | null; incomplete: boolean };
      renderDiscussion?: (parentId: string) => React.ReactNode;
    }) => {
      discussionRenderers(renderDiscussion);
      return React.createElement(
        'div',
        {
          'data-chat-record': message.id,
          tabIndex: -1,
          'data-held-replies': discussion?.held,
          'data-incomplete-replies': discussion?.incomplete,
        },
        message.preview,
        React.createElement('button', { onClick: () => onReadChoice?.(message.id) }, 'Choose unread'),
        React.createElement(ChatDiscussionDisclosure, { message, discussion, renderDiscussion }),
      );
    },
  };
});
vi.mock('react-virtuoso', () => ({
  Virtuoso: React.forwardRef(function TestVirtuoso(
    {
      data,
      firstItemIndex,
      initialTopMostItemIndex,
      rangeChanged,
      itemContent,
    }: {
      data: ChatMessage[];
      firstItemIndex: number;
      initialTopMostItemIndex: unknown;
      rangeChanged: (range: { startIndex: number; endIndex: number }) => void;
      itemContent: (index: number, message: ChatMessage) => React.ReactNode;
    },
    ref,
  ) {
    viewport.initialPosition(initialTopMostItemIndex);
    React.useImperativeHandle(ref, () => ({ scrollToIndex: viewport.scrollToIndex }), []);
    React.useEffect(() => {
      rangeChanged({ startIndex: firstItemIndex, endIndex: firstItemIndex });
    }, [firstItemIndex, rangeChanged]);
    return React.createElement(
      'div',
      null,
      viewport.renderRows
        ? data.map((message, index) => React.createElement('div', { key: message.id }, itemContent(index, message)))
        : null,
    );
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const conversation = { source: 'imessage' as const, accountId: 'account', nativeConversationId: 'chat' };
const message = (id: string): ChatMessage => ({
  id,
  nativeId: id,
  conversation,
  timestamp: 100,
  order: '100',
  direction: 'incoming',
  context: 'personal',
  preview: id,
  bodyMd: id,
  abbreviated: false,
  deleted: false,
  unread: true,
  who: null,
  parentId: null,
  replyCount: null,
  detail: null,
});
const read = vi.fn(),
  refresh = vi.fn();
let host: HTMLDivElement, root: Root, history: ChatHistory;
beforeEach(() => {
  discussionRenderers.mockClear();
  viewport.initialPosition.mockClear();
  viewport.scrollToIndex.mockClear();
  vi.useFakeTimers();
  viewport.renderRows = true;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  read.mockReset();
  refresh.mockReset();
  history = {
    conversation: {
      ...conversation,
      label: 'Chat',
      kind: 'direct',
      newest: 100,
      count: 2,
      unread: 2,
      archived: false,
      selected: true,
      unavailable: false,
      enabled: true,
      coverage: null,
    },
    messages: [message('visible'), message('offscreen')],
    total: 2,
    olderCursor: null,
    newerCursor: null,
    parentImported: true,
    incompleteContext: false,
  };
  vi.mocked(useChatState).mockReturnValue({ refresh } as unknown as ReturnType<typeof useChatState>);
  vi.mocked(useChatHistory).mockImplementation(() => ({
    key: 'chat',
    history,
    firstIndex: 100,
    focusId: null,
    loading: false,
    busy: false,
    error: '',
    arrivals: false,
    load: vi.fn(),
    refresh: vi.fn(),
    focus: vi.fn(),
  }));
  setBriefForTests({ markChatRecords: read, inboxChatHistory: async () => ({ replies: {} }) as never });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
it('opens a conversation at the end of the window with the sent message above its reply', async () => {
  history = {
    ...history,
    messages: [
      { ...message('Sent message'), direction: 'outgoing', unread: false },
      { ...message('Received reply'), order: '101', timestamp: 101 },
    ],
  };
  const mocked = vi.mocked(useChatHistory),
    loadHistory = mocked.getMockImplementation()!;
  mocked.mockImplementation((request) => ({ ...loadHistory(request), focusId: 'Received reply' }));
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  expect(viewport.initialPosition).toHaveBeenLastCalledWith({ index: 1, align: 'end', offset: 0 });
  expect(viewport.scrollToIndex).toHaveBeenCalledWith({ index: 1, align: 'end', offset: 0 });
  expect([...host.querySelectorAll('[data-chat-record]')].map((row) => row.getAttribute('data-chat-record'))).toEqual([
    'Sent message',
    'Received reply',
  ]);
});

it('centers an exact message on a fresh open and restores the recorded offset on return', async () => {
  const mocked = vi.mocked(useChatHistory),
    loadHistory = mocked.getMockImplementation()!;
  const request = { conversation, aroundId: 'visible' };
  await act(async () => root.render(React.createElement(ChatHistoryList, { request, key: 'fresh' })));
  expect(viewport.initialPosition).toHaveBeenLastCalledWith({ index: 0, align: 'center', offset: 0 });
  expect(viewport.scrollToIndex).toHaveBeenCalledWith({ index: 0, align: 'center', offset: 0 });

  mocked.mockImplementation((target) => ({
    ...loadHistory(target),
    focusId: 'offscreen',
    viewportOffset: 28,
  }));
  await act(async () => root.render(React.createElement(ChatHistoryList, { request, key: 'return' })));
  expect(viewport.initialPosition).toHaveBeenLastCalledWith({ index: 1, align: 'start', offset: -28 });
  expect(viewport.scrollToIndex).toHaveBeenCalledWith({ index: 1, align: 'start', offset: -28 });
});

it('places a day separator at each start and a held reply divider after the Slack original', async () => {
  history = { ...history, messages: [message('one'), message('two'), { ...message('three'), timestamp: 86_400_100 }] };
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  const dayRows = host.querySelectorAll('.chat-history__day');
  expect(dayRows).toHaveLength(2);
  expect(dayRows[0]?.nextElementSibling?.getAttribute('data-chat-record')).toBe('one');
  expect(dayRows[1]?.nextElementSibling?.getAttribute('data-chat-record')).toBe('three');

  const slack = { ...conversation, source: 'slack' as const };
  history = {
    ...history,
    messages: [
      { ...message('root'), conversation: slack },
      { ...message('reply'), conversation: slack, parentId: 'root' },
    ],
    total: 3,
  };
  await act(async () =>
    root.render(
      React.createElement(ChatHistoryList, { request: { conversation: slack, parentId: 'root' }, inThread: true }),
    ),
  );
  expect(host.querySelector('.chat-history__day')).toBeNull();
  const replies = host.querySelector('.chat-thread-pane__reply-count');
  expect(replies?.textContent).toBe('2 replies');
  expect(replies?.nextElementSibling?.getAttribute('data-chat-record')).toBe('reply');
});
it('focuses a selected row after history refreshes before the virtual row mounts', async () => {
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const request = { conversation, aroundId: 'visible' };
  try {
    viewport.renderRows = false;
    await act(async () => root.render(React.createElement(ChatHistoryList, { request })));
    expect(frames.size).toBeGreaterThan(0);
    history = { ...history, messages: [...history.messages] };
    await act(async () => root.render(React.createElement(ChatHistoryList, { request })));
    viewport.renderRows = true;
    await act(async () => root.render(React.createElement(ChatHistoryList, { request })));
    await act(async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const pending = [...frames.values()];
        frames.clear();
        pending.forEach((callback) => callback(0));
      }
    });
    expect(document.activeElement).toBe(host.querySelector('[data-chat-record="visible"]'));
  } finally {
    vi.unstubAllGlobals();
  }
});
it('does not automatically read context-only discussion rows', async () => {
  read.mockResolvedValue(undefined);
  await act(async () =>
    root.render(React.createElement(ChatHistoryList, { request: { conversation }, contextOnly: true })),
  );
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(read).not.toHaveBeenCalled();
});
it('does not mark visible Slack Thread replies read when the pane opens', async () => {
  read.mockResolvedValue(undefined);
  history = {
    ...history,
    conversation: { ...history.conversation, source: 'slack' },
    messages: history.messages.map((row) => ({
      ...row,
      conversation: { ...row.conversation, source: 'slack' },
      parentId: 'parent',
    })),
  };
  await act(async () =>
    root.render(
      React.createElement(ChatHistoryList, {
        request: { conversation: { ...conversation, source: 'slack' }, parentId: 'parent' },
        inThread: true,
      }),
    ),
  );
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(read).not.toHaveBeenCalled();
});
it('marks only displayed unread rows, surfaces a failed mark and retries those rows', async () => {
  read.mockRejectedValueOnce(new Error('worker stopped')).mockResolvedValue(undefined);
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(read).toHaveBeenCalledWith(['visible'], true);
  expect(host.textContent).toContain('Could not mark displayed messages read.');
  await act(async () => host.querySelector<HTMLButtonElement>('.chat-history [role="alert"] button')!.click());
  expect(refresh).toHaveBeenCalledOnce();
  history = { ...history, messages: [...history.messages] };
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1]).toEqual([['visible'], true]);
});

it('does not undo an explicit unread choice when an automatic visible-read timer was already queued', async () => {
  read.mockResolvedValue(undefined);
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(read).not.toHaveBeenCalled();
  history = { ...history, messages: [...history.messages] };
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(read).not.toHaveBeenCalled();
});

it('keeps explicit unread choices when an in-flight automatic read fails and is retried', async () => {
  let reject!: (reason: Error) => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectRead) => {
          reject = rejectRead;
        }),
    )
    .mockResolvedValue(undefined);
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
  await act(async () => reject(Error('worker stopped')));
  await act(async () => host.querySelector<HTMLButtonElement>('[role=alert] button')!.click());
  history = { ...history, messages: [...history.messages] };
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(read).toHaveBeenCalledTimes(1);
});

it('gets bounded native iMessage reply evidence once for loaded roots without reading their bodies', async () => {
  const counts = vi.fn(async () => ({ replies: { visible: { held: 2, reported: null, incomplete: true } } }));
  setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  expect(counts).toHaveBeenCalledTimes(1);
  expect(counts).toHaveBeenCalledWith(
    expect.objectContaining({
      scope: { source: 'imessage', accountId: 'account' },
      recordId: 'visible',
      ids: ['visible', 'offscreen'],
      limit: 50,
    }),
  );
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).toBe('2');
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-incomplete-replies')).toBe('true');
  expect(read).not.toHaveBeenCalled();
  const renderDiscussion = discussionRenderers.mock.calls.at(-1)?.[0] as (parentId: string) => React.ReactElement;
  const nested = renderDiscussion('root');
  expect(nested.type).toBe(ChatHistoryList);
  expect(nested.props).toMatchObject({
    request: { conversation, parentId: 'root', limit: 25 },
    inThread: true,
    autoFocus: false,
    contextOnly: true,
  });
});

it('batches more than one loaded page at 50 IDs per count read', async () => {
  history = { ...history, messages: Array.from({ length: 51 }, (_, index) => message(`root-${index}`)) };
  const counts = vi.fn(async (_query: { ids: string[] }) => ({ replies: {} }) as never);
  setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  expect(counts).toHaveBeenCalledTimes(2);
  expect(counts.mock.calls.map(([query]) => query.ids.length)).toEqual([50, 1]);
});

it('refreshes reply evidence when a held root is revalidated', async () => {
  let held = 0;
  const counts = vi.fn(async () => ({ replies: { visible: { held: ++held, reported: null, incomplete: false } } }));
  setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).toBe('1');
  history = { ...history, messages: history.messages.map((row) => ({ ...row })) };
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  expect(counts).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).toBe('2');
});

it.each(['success', 'failure', 'zero'] as const)(
  'keeps an expanded Messages discussion while read-state reply metadata revalidates: %s',
  async (outcome) => {
    type ReplyPage = { replies: Record<string, { held: number; reported: null; incomplete: boolean }> };
    let resolve!: (page: ReplyPage) => void, reject!: (reason: Error) => void;
    const counts = vi
      .fn()
      .mockResolvedValueOnce({ replies: { visible: { held: 1, reported: null, incomplete: false } } })
      .mockImplementationOnce(
        () =>
          new Promise<ReplyPage>((yes, no) => {
            resolve = yes;
            reject = no;
          }),
      )
      .mockResolvedValue({ replies: { visible: { held: 1, reported: null, incomplete: false } } });
    setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
    const historyImplementation = vi.mocked(useChatHistory).getMockImplementation()!;
    vi.mocked(useChatHistory).mockImplementation((request, visit) => {
      const state = historyImplementation(request, visit);
      return request.parentId
        ? {
            ...state,
            history: { ...history, messages: [{ ...message('child'), parentId: 'visible' }] },
          }
        : state;
    });
    const render = () =>
      root.render(
        React.createElement(MemoryRouter, null, React.createElement(ChatHistoryList, { request: { conversation } })),
      );
    await act(async () => render());
    const toggle = [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('1 held reply'),
    )!;
    await act(async () => toggle.click());
    const region = host.querySelector('[aria-label="Held discussion"]')!;
    await act(async () => region.querySelector<HTMLButtonElement>('[data-chat-record="child"] button')!.click());
    history = { ...history, messages: history.messages.map((row) => ({ ...row, unread: false })) };
    await act(async () => render());
    expect(counts).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[aria-label="Held discussion"]')).toBe(region);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    if (outcome === 'failure') {
      await act(async () => reject(new Error('reader stopped')));
      expect(host.querySelector('[aria-label="Held discussion"]')).toBe(region);
      expect(host.textContent).toContain('Held reply counts are unavailable.');
      await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    } else {
      await act(async () =>
        resolve({ replies: { visible: { held: outcome === 'zero' ? 0 : 1, reported: null, incomplete: false } } }),
      );
    }
    expect(host.querySelector('[aria-label="Held discussion"]') !== null).toBe(outcome !== 'zero');
    if (outcome !== 'zero') {
      await act(async () => toggle.click());
      expect(host.querySelector('[aria-label="Held discussion"]')).toBeNull();
    }
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(read).not.toHaveBeenCalled();
  },
);

it('ignores a failed reply read superseded by current held evidence', async () => {
  let reject!: (reason: Error) => void;
  const counts = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_yes, no) => {
          reject = no;
        }),
    )
    .mockResolvedValue({ replies: { visible: { held: 2, reported: null, incomplete: false } } });
  setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
  const render = () => root.render(React.createElement(ChatHistoryList, { request: { conversation } }));
  await act(async () => render());
  history = { ...history, messages: history.messages.map((row) => ({ ...row })) };
  await act(async () => render());
  await act(async () => reject(new Error('old request failed')));
  expect(host.textContent).not.toContain('Held reply counts are unavailable.');
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).toBe('2');
  history = { ...history, messages: [] };
  await act(async () => render());
  expect(host.querySelector('[data-chat-record="visible"]')).toBeNull();
});

it.each(['resolve', 'reject'] as const)(
  'discards a count request settled after its target is removed: %s',
  async (outcome) => {
    let release!: (value: { replies: Record<string, { held: number; reported: null; incomplete: boolean }> }) => void;
    let reject!: (reason: Error) => void;
    const counts = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((yes, no) => {
            release = yes;
            reject = no;
          }),
      )
      .mockImplementation(() => new Promise(() => {}));
    setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
    const render = () => root.render(React.createElement(ChatHistoryList, { request: { conversation } }));
    const original = history.messages;
    await act(async () => render());
    history = { ...history, messages: [] };
    await act(async () => render());
    await act(async () =>
      outcome === 'resolve'
        ? release({ replies: { visible: { held: 9, reported: null, incomplete: false } } })
        : reject(new Error('inbox-target-missing')),
    );
    expect(host.textContent).not.toContain('Held reply counts are unavailable.');
    expect(host.querySelector('[data-chat-record="visible"]')).toBeNull();
    // Even the same object returning needs current evidence, never its deleted visit's count.
    history = { ...history, messages: original };
    await act(async () => render());
    expect(counts).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).not.toBe('9');
  },
);

it('ignores an older count reply after the same root is revalidated', async () => {
  let release!: (value: { replies: Record<string, { held: number; reported: null; incomplete: boolean }> }) => void;
  const counts = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValue({ replies: { visible: { held: 2, reported: null, incomplete: false } } });
  setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  history = { ...history, messages: history.messages.map((row) => ({ ...row })) };
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).toBe('2');
  await act(async () => release({ replies: { visible: { held: 9, reported: null, incomplete: false } } }));
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).toBe('2');
});

it('drops a late reply-count result after the account changes', async () => {
  let release!: (value: { replies: Record<string, { held: number; reported: null; incomplete: boolean }> }) => void;
  const counts = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValue({ replies: { second: { held: 1, reported: null, incomplete: false } } });
  setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  history = { ...history, messages: [message('second')] };
  await act(async () =>
    root.render(
      React.createElement(ChatHistoryList, {
        request: { conversation: { ...conversation, accountId: 'other' } },
      }),
    ),
  );
  expect(counts).toHaveBeenCalledTimes(2);
  await act(async () => release({ replies: { visible: { held: 9, reported: null, incomplete: false } } }));
  expect(host.querySelector('[data-chat-record="second"]')?.getAttribute('data-held-replies')).toBe('1');
  expect(host.querySelector('[data-chat-record="visible"]')).toBeNull();
});

it('shows unavailable reply evidence and retries the bounded read', async () => {
  const counts = vi
    .fn()
    .mockRejectedValueOnce(new Error('reader stopped'))
    .mockResolvedValue({ replies: { visible: { held: 2, reported: null, incomplete: false } } });
  setBriefForTests({ inboxChatHistory: counts, markChatRecords: read });
  await act(async () => root.render(React.createElement(ChatHistoryList, { request: { conversation } })));
  expect(host.textContent).toContain('Held reply counts are unavailable.');
  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(counts).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-chat-record="visible"]')?.getAttribute('data-held-replies')).toBe('2');
});

// messaging-polish D4: a send that the user just made shows last in the history and comes into view.
it('a new pending send at the end of the history comes into view; a centered message stays put', async () => {
  const send = (partId: string, dispatchedAt: number) => ({
    partId,
    source: 'imessage' as const,
    dispatchedAt,
    nativeMessageId: null,
    state: 'sending' as const,
    service: 'iMessage',
    batchId: 'batch',
    revision: 1,
    accountId: 'account',
    draftId: 'draft',
    kind: 'text' as const,
    text: `Sent ${partId}`,
    filename: null,
    errorCode: null,
    superseded: false,
    remaining: 'none' as const,
    batchUnsent: false,
    syncPending: false,
    blocksDraft: false,
  });
  const render = (sends: ReturnType<typeof send>[], aroundId?: string) =>
    act(async () =>
      root.render(
        React.createElement(ChatHistoryList, {
          request: { conversation, ...(aroundId ? { aroundId } : {}) },
          sends,
        }),
      ),
    );
  await render([]);
  viewport.scrollToIndex.mockClear();
  await render([send('one', 500)]);
  expect(host.querySelector('[data-chat-send="one"]')?.textContent).toContain('Sent one');
  expect(viewport.scrollToIndex).toHaveBeenCalledWith({ index: 'LAST', align: 'end' });
  viewport.scrollToIndex.mockClear();
  await render([send('one', 500)]);
  expect(viewport.scrollToIndex).not.toHaveBeenCalled();

  act(() => root.unmount());
  root = createRoot(host);
  await render([], 'visible');
  viewport.scrollToIndex.mockClear();
  await render([send('two', 500)], 'visible');
  expect(viewport.scrollToIndex).not.toHaveBeenCalledWith({ index: 'LAST', align: 'end' });
});

// Final review I2: a Slack thread reply shows its delivery state and recovery under the reply in the thread pane.
it('a thread history shows the sends it is given, with their state, and a context-only history shows none', async () => {
  const slack = { ...conversation, source: 'slack' as const };
  history = {
    ...history,
    messages: [
      { ...message('root'), conversation: slack },
      { ...message('reply'), conversation: slack, parentId: 'root' },
    ],
    total: 2,
  };
  const reply = {
    partId: 'reply-send',
    source: 'slack' as const,
    dispatchedAt: 900_000_000,
    nativeMessageId: null,
    state: 'uncertain' as const,
    service: null,
    batchId: 'reply-send',
    revision: 1,
    accountId: 'account',
    draftId: 'draft',
    kind: 'text' as const,
    text: 'Thread reply',
    filename: null,
    errorCode: null,
    superseded: false,
    remaining: 'none' as const,
    batchUnsent: false,
    syncPending: false,
    blocksDraft: true,
  };
  const renderSendState = (send: { partId: string }) => React.createElement('span', null, `state ${send.partId}`);
  await act(async () =>
    root.render(
      React.createElement(ChatHistoryList, {
        request: { conversation: slack, parentId: 'root' },
        inThread: true,
        sends: [reply],
        renderSendState,
      }),
    ),
  );
  expect(host.querySelector('[data-chat-send="reply-send"]')?.textContent).toContain('state reply-send');
  await act(async () =>
    root.render(
      React.createElement(ChatHistoryList, {
        request: { conversation: slack, parentId: 'root' },
        inThread: true,
        contextOnly: true,
        sends: [reply],
        renderSendState,
      }),
    ),
  );
  expect(host.querySelector('[data-chat-send]')).toBeNull();
});

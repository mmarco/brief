// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ChatStateProvider } from './chatState';
import { clearChatHistoryWindows, useChatHistory, mergeChatMessages } from './useChatHistory';
import type {
  ChatHistory,
  ChatHistoryRequest,
  ChatLocalChange,
  ChatMessage,
  SourceConversation,
} from '../../../shared/web/chat';
import { brief, setBriefForTests } from './brief.js';
import { createNavigationVisitState } from './navigationVisitState.js';
const visits = createNavigationVisitState();
vi.mock('./navigationHistoryContext.js', () => ({ useNavigationVisitStore: () => visits }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const conversation: SourceConversation = {
  source: 'imessage',
  accountId: 'account',
  nativeConversationId: 'chat',
  label: 'Anna',
  kind: 'direct',
  newest: 110,
  count: 110,
  unread: 0,
  archived: false,
  selected: true,
  unavailable: false,
  enabled: true,
  coverage: null,
};
const message = (i: number): ChatMessage => ({
  id: `message:${String(i).padStart(3, '0')}`,
  nativeId: String(i),
  conversation,
  timestamp: i,
  order: String(i),
  direction: 'incoming',
  context: 'personal',
  preview: `message ${i}`,
  bodyMd: `body ${i}`,
  abbreviated: false,
  deleted: false,
  unread: false,
  who: null,
  parentId: null,
  replyCount: null,
  detail: null,
});
const history = (
  start: number,
  end: number,
  olderCursor: string | null = null,
  newerCursor: string | null = null,
): ChatHistory => ({
  conversation: { ...conversation, newest: Math.max(110, end) },
  total: Math.max(110, end),
  messages: Array.from({ length: end - start + 1 }, (_, i) => message(i + start)),
  olderCursor,
  newerCursor,
  parentImported: true,
  incompleteContext: false,
});
let host: HTMLDivElement,
  root: Root,
  state: ReturnType<typeof useChatHistory>,
  listener: (change: ChatLocalChange) => void;
const read = vi.fn(),
  selected = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  clearChatHistoryWindows();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  read.mockReset();
  selected.mockReset();
  setBriefForTests({
    chatNavigation: async () => ({ mode: 'chat', sources: ['imessage'], accountIds: [], hiddenAccountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: (fn: typeof listener) => {
      listener = fn;
      return () => {};
    },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    inspectionSummaries: async () => [],
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
    chatHistory: read,
    chatSelectedMessages: selected,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
function Probe({ request, visitId }: { request: ChatHistoryRequest; visitId?: string }) {
  state = useChatHistory(request, visitId);
  return React.createElement(
    'p',
    null,
    `${state.loading}:${state.history?.messages.map((m) => m.id).join(',') ?? ''}:${state.error}:${state.arrivals}`,
  );
}
async function mount(request: ChatHistoryRequest = { conversation }, visitId?: string) {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          ChatStateProvider,
          null,
          React.createElement(Probe, { request, ...(visitId ? { visitId } : {}) }),
        ),
      ),
    ),
  );
}
it('re-reads an evicted loaded history through bounded selected-message reads', async () => {
  visits.retain(new Set(['older', 'other']));
  read.mockImplementation(async (query: ChatHistoryRequest) =>
    query.direction === 'older' ? history(61, 85, 'older') : history(86, 110, 'older'),
  );
  selected.mockImplementation(async (_ref: unknown, ids: string[]) =>
    ids.map((id) => message(Number(id.split(':')[1]))),
  );
  await mount({ conversation }, 'older');
  expect(state.viewportOffset).toBeUndefined();
  await act(async () => state.load('older'));
  await act(async () => state.focus('message:070', 28));
  expect(state.history?.messages).toHaveLength(50);
  await act(async () => root.unmount());
  clearChatHistoryWindows();
  root = createRoot(host);
  await mount({ conversation }, 'other');
  expect(state.history?.messages).toHaveLength(25);
  expect(state.viewportOffset).toBeUndefined();
  await act(async () => root.unmount());
  clearChatHistoryWindows();
  root = createRoot(host);
  selected.mockClear();
  await mount({ conversation }, 'older');
  expect(state.history?.messages).toHaveLength(50);
  expect(state.focusId).toBe('message:070');
  expect(state.viewportOffset).toBe(28);
  expect(selected.mock.calls.every((call) => call[1].length <= 50)).toBe(true);
  const saved = visits.get('older', `chat-history:${JSON.stringify([conversation, null])}`);
  expect(saved).toBeDefined();
  expect(JSON.stringify(saved)).not.toContain('body 70');
});
it('keeps the loaded visit window when a local Reply adds an around-record target', async () => {
  visits.retain(new Set(['reply-visit']));
  read.mockImplementation(async (query: ChatHistoryRequest) =>
    query.direction === 'older' ? history(61, 85, 'older') : history(86, 110, 'older'),
  );
  selected.mockImplementation(async (_ref: unknown, ids: string[]) =>
    ids.map((id) => message(Number(id.split(':')[1]))),
  );
  await mount({ conversation }, 'reply-visit');
  await act(async () => state.load('older'));
  expect(state.history?.messages).toHaveLength(50);
  await act(async () => root.unmount());
  root = createRoot(host);
  await mount({ conversation, aroundId: 'message:070' }, 'reply-visit');
  expect(state.history?.messages).toHaveLength(50);
});
it('drops a delayed old-visit rehydrate when a fresh visit takes the same conversation', async () => {
  visits.retain(new Set(['stale', 'fresh']));
  read.mockImplementation(async (query: ChatHistoryRequest) =>
    query.direction === 'older' ? history(61, 85, 'older') : history(86, 110, 'older'),
  );
  selected.mockImplementation(async (_ref: unknown, ids: string[]) =>
    ids.map((id) => message(Number(id.split(':')[1]))),
  );
  await mount({ conversation }, 'stale');
  await act(async () => state.load('older'));
  await act(async () => root.unmount());
  clearChatHistoryWindows();
  root = createRoot(host);
  let finish: (rows: ChatMessage[]) => void = () => undefined;
  selected.mockImplementationOnce(
    () =>
      new Promise<ChatMessage[]>((resolve) => {
        finish = resolve;
      }),
  );
  await mount({ conversation }, 'stale');
  await mount({ conversation }, 'fresh');
  await act(async () => finish(history(61, 110).messages));
  expect(state.history?.messages).toHaveLength(25);
  expect(state.focusId).toBe('message:110');
});
it('starts at newest for a new visit on the still-mounted conversation', async () => {
  visits.retain(new Set(['original', 'new-root']));
  read.mockImplementation(async (query: ChatHistoryRequest) =>
    query.direction === 'older' ? history(61, 85, 'older') : history(86, 110, 'older'),
  );
  await mount({ conversation }, 'original');
  await act(async () => state.load('older'));
  expect(state.history?.messages).toHaveLength(50);
  await mount({ conversation }, 'new-root');
  expect(state.history?.messages).toHaveLength(25);
});
async function revision(n: number) {
  await act(async () => {
    listener({ sequence: n, kind: 'read', accountIds: ['account'] });
    await vi.advanceTimersByTimeAsync(80);
  });
}
it('uses background reads for committed provider history after the first foreground window', async () => {
  read.mockResolvedValue(history(1, 2));
  const backgroundHistory = vi.fn(async () => history(1, 3));
  const backgroundSelected = vi.fn(async (_ref, ids: string[]) => ids.map((id) => message(Number(id.split(':')[1]))));
  setBriefForTests({
    ...brief(),
    backgroundReads: {
      ...brief('background'),
      chatHistory: backgroundHistory,
      chatSelectedMessages: backgroundSelected,
    },
  });
  await mount();
  expect(read).toHaveBeenCalledTimes(1);
  await revision(1);
  expect(backgroundSelected).toHaveBeenCalledTimes(1);
  expect(backgroundHistory).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
});
it('keeps tied native ordering and deduplicates shared boundary records', () => {
  const m = message(1);
  expect(mergeChatMessages([m], [{ ...m, preview: 'new' }, message(0)]).map((row) => row.preview)).toEqual([
    'message 0',
    'new',
  ]);
});
it('prepends continuous manual history, preserves the anchor index, restores Back and revalidates removed bodies in batches of at most 50', async () => {
  read
    .mockResolvedValueOnce(history(61, 110, 'older'))
    .mockResolvedValueOnce(history(11, 60, 'oldest'))
    .mockResolvedValueOnce(history(61, 110, 'older'));
  await mount();
  act(() => state.focus('message:080'));
  await act(async () => state.load('older'));
  expect(state.history?.messages).toHaveLength(100);
  expect(state.firstIndex).toBe(999950);
  expect(state.focusId).toBe('message:080');
  selected.mockImplementation(async (_ref, ids: string[]) =>
    ids
      .filter((id) => id !== 'message:020')
      .map((id) => message(Number(id.split(':')[1])))
      .reverse(),
  );
  await mount({ conversation: { ...conversation, nativeConversationId: 'other' } });
  read.mockResolvedValue(history(61, 110, 'older'));
  await mount();
  expect(state.history?.messages).toHaveLength(99);
  expect(state.history?.messages.some((m) => m.id === 'message:020')).toBe(false);
  expect(state.firstIndex).toBe(999950);
  expect(state.history?.messages[0]?.id).toBe('message:011');
  expect(state.history?.messages.at(-1)?.id).toBe('message:110');
  expect(selected.mock.calls.every((call) => call[1].length <= 50)).toBe(true);
});
it('appends only contiguous newest arrivals and exposes Refresh for a deep-link gap without replacing the window', async () => {
  read.mockResolvedValueOnce(history(30, 79, 'older', 'later'));
  await mount({ conversation, aroundId: 'message:055' });
  selected.mockImplementation(async (_ref, ids: string[]) => ids.map((id) => message(Number(id.split(':')[1]))));
  read.mockResolvedValue(history(90, 139, 'older'));
  await revision(1);
  expect(state.arrivals).toBe(true);
  expect(state.history?.messages.at(-1)?.id).toBe('message:079');
  await act(async () => state.refresh());
  expect(state.history?.messages.at(-1)?.id).toBe('message:139');
  read.mockResolvedValue(history(95, 144, 'older'));
  await revision(2);
  expect(state.history?.messages.at(-1)?.id).toBe('message:144');
  expect(state.arrivals).toBe(false);
});
it('masks stale conversation replies and clears held bodies when the source becomes unavailable', async () => {
  let resolve: (result: ChatHistory) => void = () => {};
  const backgroundSelected = vi.fn(async () => {
    throw new Error('account-removing');
  });
  setBriefForTests({
    ...brief(),
    backgroundReads: { ...brief('background'), chatSelectedMessages: backgroundSelected },
  });
  read
    .mockImplementationOnce(
      () =>
        new Promise<ChatHistory>((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValue(history(1, 2));
  await mount();
  await mount({ conversation: { ...conversation, nativeConversationId: 'other' } });
  await act(async () => resolve(history(61, 110)));
  expect(state.history?.messages).toHaveLength(2);
  await revision(1);
  expect(backgroundSelected).toHaveBeenCalledTimes(1);
  expect(state.history).toBeNull();
  expect(state.error).toContain('unavailable');
  expect(host.textContent).not.toContain('message:001');
});
it('opens and loads older history 25 messages at a time', async () => {
  read.mockResolvedValueOnce(history(86, 110, 'older')).mockResolvedValueOnce(history(61, 85, 'oldest'));
  await mount();
  expect(read.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ limit: 25 }));
  await act(async () => state.load('older'));
  expect(read.mock.calls[1]?.[0]).toEqual(expect.objectContaining({ limit: 25, cursor: 'older', direction: 'older' }));
  expect(state.history?.messages).toHaveLength(50);
});
it('revalidates a revision received during the first foreground history read', async () => {
  let releaseFirst: (result: ChatHistory) => void = () => undefined;
  read.mockImplementationOnce(
    () =>
      new Promise<ChatHistory>((resolve) => {
        releaseFirst = resolve;
      }),
  );
  const background = vi.fn(async () => history(110, 111));
  const backgroundSelected = vi.fn(async () => [message(110)]);
  Object.assign(brief().backgroundReads, { chatHistory: background, chatSelectedMessages: backgroundSelected });
  await mount();
  await revision(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(background).not.toHaveBeenCalled();
  await act(async () => releaseFirst(history(110, 110)));
  expect(background).toHaveBeenCalledTimes(1);
  expect(state.history?.messages.map((item) => item.id)).toEqual(['message:110', 'message:111']);
});

it('keeps held history visible when a quiet revision read fails', async () => {
  read.mockResolvedValue(history(110, 110));
  const backgroundSelected = vi.fn(async () => {
    throw new Error('reader unavailable');
  });
  Object.assign(brief().backgroundReads, { chatSelectedMessages: backgroundSelected });
  await mount();
  await revision(1);
  expect(backgroundSelected).toHaveBeenCalledTimes(1);
  expect(state.history?.messages.map((item) => item.id)).toEqual(['message:110']);
  expect(state.error).toContain('unavailable');
});

it('unmasks a cached visit when its quiet restore read fails', async () => {
  read.mockResolvedValue(history(110, 110));
  await mount({ conversation }, 'cached-quiet-failure');
  expect(state.history?.messages.map((item) => item.id)).toEqual(['message:110']);
  await act(async () => root.unmount());
  root = createRoot(host);
  const backgroundSelected = vi.fn(async () => {
    throw new Error('reader unavailable');
  });
  setBriefForTests({
    ...brief(),
    backgroundReads: { ...brief('background'), chatSelectedMessages: backgroundSelected },
  });
  await mount({ conversation }, 'cached-quiet-failure');
  expect(backgroundSelected).toHaveBeenCalledTimes(1);
  expect(state.loading).toBe(false);
  expect(state.history?.messages.map((item) => item.id)).toEqual(['message:110']);
  expect(host.textContent).toContain('message:110');
});

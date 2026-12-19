// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { it, expect, vi, afterEach } from 'vitest';
import { AskThreadPane } from './AskThreadPane';
import { setBriefForTests } from '../../lib/brief';
import { clearInboxWindows } from '../../lib/useInboxWindow';
import { teamsMessage } from '../../../preview/data/chatExamples';
vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  return {
    Virtuoso: React.forwardRef((p: any, ref: any) => {
      // Virtualizer double accepts heterogeneous reader rows and exposes only the rendered window.
      React.useImperativeHandle(ref, () => ({ scrollToIndex: vi.fn() }));
      React.useEffect(
        () => p.rangeChanged?.({ startIndex: p.firstItemIndex, endIndex: p.firstItemIndex + p.data.length - 1 }),
        [p.data],
      );
      return React.createElement(
        'div',
        {},
        p.data.map((m: any, i: number) => React.createElement('div', { key: m.id }, p.itemContent(i, m))), // Virtualizer double accepts heterogeneous reader rows and exposes only the rendered window.
      );
    }),
  };
});
vi.mock('../chat/ChatMessageView', () => ({
  ChatMessageView: ({ message }: any) =>
    // Partial reader test double supplies only the fields and callbacks used by this scenario.
    React.createElement('article', { 'data-chat-record': message.id }, message.bodyMd),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root | undefined, host: HTMLDivElement | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  setBriefForTests(null);
  clearInboxWindows();
  vi.unstubAllGlobals();
});
it('retains loaded context on refresh failure in the real bounded history reader', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const callbacks = new Set<(change: any) => void>(); // Event double forwards only the source-change fields consumed by this reader.
  const history = vi
    .fn()
    .mockResolvedValueOnce({
      history: {
        messages: [
          {
            id: 'selected',
            nativeId: '1',
            conversation: { source: 'slack', accountId: 'S', nativeConversationId: 'C' },
            timestamp: 1,
            direction: 'incoming',
            context: 'work',
            preview: 'Live body',
            bodyMd: 'Live body',
            deleted: false,
            unread: true,
            who: null,
            parentId: null,
            replyCount: 0,
            detail: null,
          },
        ],
        total: 1,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { kind: 'channel', label: 'channel', coverage: null },
      },
      anchorId: 'selected',
      discussion: null,
      replies: {},
    })
    .mockRejectedValue(new Error('temporary read failure'));
  setBriefForTests({
    resolveAskThreadTarget: async () => ({
      kind: 'thread',
      target: {
        recordId: 'selected',
        conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'C' } },
        key: 'C',
        previousId: null,
        nextId: null,
        latestId: 'selected',
        messageCount: 1,
        accountLabel: 'Work',
      },
    }),
    readAskThreadChatHistory: history,
    onSourceDataChanged: (cb: (change: any) => void) => {
      // Event double forwards only the source-change fields consumed by this reader.
      callbacks.add(cb);
      return () => callbacks.delete(cb);
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        {},
        React.createElement(AskThreadPane, {
          selection: { chatId: 'chat', itemId: 'copy', headMessageId: 'head' },
          onSelect: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    ),
  );
  expect(host.textContent).toContain('Live body');
  await act(async () => {
    for (const cb of [...callbacks]) cb({ accountId: 'S', sequence: 1 });
  });
  expect(host.textContent).toContain('Live body');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Retry');
  expect(host.textContent).not.toContain('Frozen body');
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ limit: 25, headMessageId: 'head', itemId: 'copy' }));
});
// Value: protects=Ask's thread pane opens a cited original with its held replies folded (Inbox Threads alone discloses
// them, consolidate-inbox-filters); fails_when=Ask's adapter passes discloseReplies or the reader discloses by default;
// why_new=merge of #181 into consolidate-inbox-filters (review Minor 3); seam=the real pane and chat reader
it('leaves a cited Slack original’s Thread closed when Ask opens it', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const message = (id: string, parentId: string | null) => ({
    id,
    nativeId: id,
    conversation: { source: 'slack', accountId: 'S', nativeConversationId: 'C' },
    timestamp: 1,
    direction: 'incoming',
    context: 'work',
    preview: id,
    bodyMd: id,
    deleted: false,
    unread: false,
    who: null,
    parentId,
    replyCount: parentId ? 0 : 1,
    detail: null,
  });
  const history = vi.fn(async (q: { parentId?: string }) => ({
    history: {
      messages: q.parentId ? [message('reply', 'root')] : [message('root', null)],
      total: 1,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: { kind: 'channel', label: 'channel', coverage: null },
    },
    anchorId: q.parentId ? 'reply' : 'root',
    discussion: null,
    replies: { root: { held: 1, reported: 1, incomplete: false } },
  }));
  setBriefForTests({
    resolveAskThreadTarget: async () => ({
      kind: 'thread',
      target: {
        recordId: 'root',
        conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'C' } },
        key: 'C',
        previousId: null,
        nextId: null,
        latestId: 'root',
        messageCount: 2,
        accountLabel: 'Work',
      },
    }),
    readAskThreadChatHistory: history,
    onSourceDataChanged: () => () => {},
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        {},
        React.createElement(AskThreadPane, {
          selection: { chatId: 'chat', itemId: 'copy', headMessageId: 'head' },
          onSelect: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    ),
  );
  expect(host.textContent).toContain('root');
  expect(host.querySelectorAll('.inbox-discussion')).toHaveLength(0);
  expect(history).not.toHaveBeenCalledWith(expect.objectContaining({ parentId: 'root' }));
  expect(host.querySelector('button.inbox-reply-toggle')?.textContent).toContain('1 reply');
});

it('replaces the loading title with the saved Teams conversation when a citation resolves', async () => {
  setBriefForTests({
    resolveAskThreadTarget: async () => ({
      kind: 'teams',
      target: {
        account: 'a',
        conversation: 'c',
        name: 'Launch',
        message: 'p',
        parent: null,
        revision: 1,
        messages: [{ id: 'p', author: 'Maya', body: 'Thursday', sentAt: 1, replies: 0, files: [], reactions: [] }],
        conversationRef: { source: 'teams', accountId: 'teams-a', nativeConversationId: 'c' },
        history: [teamsMessage({ id: 'record-p', nativeId: 'p', bodyMd: 'Thursday' })],
        recordId: 'record-p',
      },
    }),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        {},
        React.createElement(AskThreadPane, {
          selection: { chatId: 'chat', itemId: 'copy', headMessageId: 'head' },
          onSelect: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    ),
  );
  expect(host.textContent).toContain('Thursday');
  expect(host.textContent).not.toContain('Loading conversation');
});

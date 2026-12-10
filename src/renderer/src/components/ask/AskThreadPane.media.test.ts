// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { AskThreadPane } from './AskThreadPane';
import { brief, setBriefForTests } from '../../lib/brief';
import { clearInboxWindows } from '../../lib/useInboxWindow';
import type { AskThreadSelection } from '../../../../shared/web/askThreadReader';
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
        p.components?.Header ? React.createElement(p.components.Header) : null,
        p.data.map((m: any, i: number) => React.createElement('div', { key: m.id }, p.itemContent(i, m))), // Virtualizer double accepts heterogeneous reader rows and exposes only the rendered window.
      );
    }),
  };
});
vi.mock('../../lib/chatState', () => {
  const useChatState = () => ({ refresh: vi.fn() });
  return { useChatState, useOptionalChatState: useChatState };
});
vi.mock('../chat/ChatMessageActions', () => ({ ChatMessageActions: () => null }));
vi.mock('../content-detail/MediaGallery', () => ({
  default: ({ manifest }: any) => React.createElement('img', { src: manifest.attachments[0]?.url, alt: 'Live image' }), // Partial reader test double supplies only the fields and callbacks used by this scenario.
}));
vi.mock('../content-detail/InspectedContentReader', () => ({
  InspectedContentReader: ({ inspection }: any) =>
    // Partial reader test double supplies only the fields and callbacks used by this scenario.
    React.createElement('div', {}, inspection.detail?.id, inspection.error),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root, visible: boolean;
const observers = new Set<(value: boolean) => void>(),
  changes = new Set<(change: any) => void>(); // Event double forwards only the source-change fields consumed by this reader.
const selection: AskThreadSelection = { chatId: 'chat', itemId: 'copy', headMessageId: 'head' };
const conversation = { source: 'imessage', accountId: 'I', identity: { kind: 'native', id: 'conversation' } } as const;
const target = (recordId = 'selected') => ({
  kind: 'thread',
  target: {
    recordId,
    conversation,
    key: 'I',
    previousId: null,
    nextId: 'second',
    latestId: 'second',
    messageCount: 2,
    accountLabel: 'Messages',
  },
});
function message(id: string) {
  return {
    id,
    nativeId: id,
    conversation: { source: 'imessage', accountId: 'I', nativeConversationId: 'conversation' },
    timestamp: 1,
    order: id,
    direction: 'incoming',
    context: 'personal',
    preview: id,
    bodyMd: id,
    deleted: false,
    unread: true,
    who: null,
    parentId: null,
    replyCount: 0,
    abbreviated: false,
    detail: {
      id,
      source: 'imessage',
      accountId: 'I',
      enabled: true,
      participants: [],
      reactions: [],
      attachments: [
        {
          id: 'image',
          filename: 'pixel.png',
          mimeType: 'image/png',
          size: 64,
          bytes: 64,
          state: 'copied',
          error: null,
        },
      ],
      bodyStatus: 'ok',
      chat: null,
    },
  };
}
const manifest = (id: string) => ({
  recordId: id,
  accountId: 'I',
  source: 'imessage',
  revision: 1,
  grantId: `grant-${id}`,
  attachments: [
    {
      id: 'image',
      kind: 'image',
      filename: 'pixel.png',
      state: 'available',
      preview: 'ready',
      url: 'brief-media://image/pixel',
    },
  ],
});
beforeEach(() => {
  visible = false;
  observers.clear();
  changes.clear();
  clearInboxWindows();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      targets = new Set<Element>();
      notify: (value: boolean) => void;
      constructor(cb: IntersectionObserverCallback) {
        this.notify = (value) => {
          const entries = [...this.targets].map((target) => ({
            target,
            isIntersecting: value && !target.closest('[data-chat-record="context"]'),
          }));
          cb(entries as IntersectionObserverEntry[], this as unknown as IntersectionObserver);
        };
        observers.add(this.notify);
      }
      observe(target: Element) {
        this.targets.add(target);
        this.notify(visible);
      }
      disconnect() {
        this.targets.clear();
        observers.delete(this.notify);
      }
    },
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setBriefForTests({
    resolveAskThreadTarget: async (q: AskThreadSelection) => target(q.recordId),
    readAskThreadChatHistory: async (q: AskThreadSelection) => ({
      history: {
        messages: [message(q.recordId ?? 'selected'), message('context')],
        total: 2,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { kind: 'dm', label: 'Held conversation', coverage: null },
      },
      anchorId: q.recordId ?? 'selected',
      discussion: null,
      replies: {},
    }),
    contentMedia: vi.fn(async (id: string) => manifest(id)),
    releaseContentMedia: vi.fn(async () => {}),
    setRecordRead: vi.fn(async () => {}),
    markChatConversationRead: vi.fn(),
    attachmentAction: vi.fn(),
    onSourceDataChanged: (cb: (change: any) => void) => {
      // Event double forwards only the source-change fields consumed by this reader.
      changes.add(cb);
      return () => changes.delete(cb);
    },
    onConnectorStatusChanged: () => () => {},
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
  clearInboxWindows();
  vi.unstubAllGlobals();
});
const open = async (s = selection) =>
  act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        {},
        React.createElement(AskThreadPane, { selection: s, onSelect: vi.fn(), onClose: vi.fn() }),
      ),
    ),
  );
const show = async () =>
  act(async () => {
    visible = true;
    for (const notify of [...observers]) notify(true);
  });
it('activates only the visible selected live image and releases it on close', async () => {
  await open();
  expect(brief().contentMedia).not.toHaveBeenCalled();
  expect(brief().setRecordRead).not.toHaveBeenCalled();
  await show();
  // The thread pane is never the retained-record detail owner: it declares no 'retained-detail' scope.
  expect(brief().contentMedia).toHaveBeenCalledWith('selected', undefined, expect.any(String), undefined);
  expect(brief().contentMedia).toHaveBeenCalledTimes(1);
  expect(brief().setRecordRead).toHaveBeenCalledWith('selected', true);
  expect(brief().markChatConversationRead).not.toHaveBeenCalled();
  expect(brief().attachmentAction).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(brief().releaseContentMedia).toHaveBeenCalledWith('grant-selected');
});
it('releases a late old grant after replacement and keeps the new selected read exact', async () => {
  let release!: (value: any) => void; // Partial reader test double supplies only the fields and callbacks used by this scenario.
  const media = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = r;
        }),
    )
    .mockImplementation(async (id: string) => manifest(id));
  Object.assign(brief(), { contentMedia: media });
  await open();
  await show();
  await open({ ...selection, recordId: 'second' });
  await show();
  await act(async () => release(manifest('selected')));
  expect(brief().releaseContentMedia).toHaveBeenCalledWith('grant-selected');
  expect(brief().setRecordRead).toHaveBeenCalledWith('second', true);
  expect(brief().setRecordRead).not.toHaveBeenCalledWith('context', true);
});
it('releases selected media when the source becomes unavailable', async () => {
  await open();
  await show();
  Object.assign(brief(), {
    resolveAskThreadTarget: async () => ({ kind: 'unavailable', reason: 'source-unavailable' }),
    readAskThreadChatHistory: async () => {
      throw new Error('source-record-unavailable');
    },
  });
  await act(async () => {
    for (const cb of [...changes]) cb({ accountId: 'I', sequence: 1 });
  });
  expect(host.querySelector('[data-chat-record]')).toBeNull();
  expect(brief().releaseContentMedia).toHaveBeenCalledWith('grant-selected');
});
// Value: protects=Ask opens a cited Outlook Mail thread in the email reader like Gmail's; fails_when=the pane sends Outlook to the chat reader; why_new=new source kind; seam=bridge double
it.each(['gmail', 'outlook-mail'] as const)(
  'inspects only the selected %s email until explicit expansion and keeps failed detail inert',
  async (source) => {
    const rows = ['before', 'selected', 'after'].map((id) => ({
      id,
      source,
      accountId: 'G',
      title: id,
      preview: id,
      from: 'sender',
      timestamp: 1,
      context: 'work',
      unread: true,
    }));
    const inspect = vi
      .fn()
      .mockRejectedValueOnce(new Error('read failed'))
      .mockImplementation(async (q: any) => ({
        // Partial reader test double supplies only the fields and callbacks used by this scenario.
        id: q.recordId,
        source,
        accountId: 'G',
        enabled: true,
        attachments: [],
      }));
    Object.assign(brief(), {
      resolveAskThreadTarget: async () => ({
        kind: 'thread',
        target: {
          ...target().target,
          conversation: { source, accountId: 'G', identity: { kind: 'native', id: 'mail' } },
        },
      }),
      readAskThreadEmailHistory: async () => ({ rows, total: 3, olderCursor: null, newerCursor: null }),
      inspectAskThreadContent: inspect,
      // The live reader's reply box (improve-inbox-reply-composers task 9): it reads, and opens nothing untouched.
      emailThreadReplyDrafts: vi.fn(async () => []),
      composeAccounts: vi.fn(async () => []),
      onComposeStatus: () => () => {},
      composeOpen: vi.fn(),
    });
    await open();
    expect(brief().composeOpen).not.toHaveBeenCalled();
    expect(inspect.mock.calls.map(([q]) => q.recordId)).toEqual(['selected']);
    expect(brief().contentMedia).not.toHaveBeenCalled();
    expect(brief().setRecordRead).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Retry email')!.click());
    await show();
    expect(brief().setRecordRead).toHaveBeenCalledWith('selected', true);
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Show 2 other messages"]')!.click());
    await act(async () => host.querySelectorAll<HTMLButtonElement>('.inbox-email-toggle')[0]!.click());
    expect(inspect.mock.calls.map(([q]) => q.recordId)).toEqual(['selected', 'selected', 'before']);
    expect(brief().setRecordRead).not.toHaveBeenCalledWith('before', true);
    expect(brief().setRecordRead).not.toHaveBeenCalledWith('after', true);
  },
);

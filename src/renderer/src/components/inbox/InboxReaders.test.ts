// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import type { InboxTargetRequest } from '../../../../shared/web/inboxConversations';
import type { ChatMessage } from '../../../../shared/web/chat';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
type InitialLocation = number | { index: number; align: 'start'; offset: number } | null | undefined;
const mounts = vi.hoisted(() => ({
  locations: [] as InitialLocation[],
  entries: [] as { id: string; location: InitialLocation }[],
  // Each list's scrollToIndex calls after mount, keyed by its first item.
  scrolls: [] as { id: string; location: unknown }[],
  hidden: false,
}));
vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  return {
    Virtuoso: React.forwardRef((p: any, ref: any) => {
      const location = p.initialTopMostItemIndex as InitialLocation;
      mounts.locations.push(location);
      mounts.entries.push({ id: p.data[0]?.id ?? '', location });
      const first = p.data[0]?.id ?? '';
      React.useImperativeHandle(ref, () => ({
        scrollToIndex: (target: unknown) => mounts.scrolls.push({ id: first, location: target }),
      }));
      React.useEffect(() => {
        p.rangeChanged?.({ startIndex: p.firstItemIndex, endIndex: p.firstItemIndex + p.data.length - 1 });
        p.totalListHeightChanged?.(p.data.length * 80 + 40);
      }, [p.data]);
      return React.createElement(
        'div',
        {
          'data-testid': 'virtuoso-item-list',
          className: p.className,
          onScroll: p.onScroll,
          style: { ...p.style, visibility: mounts.hidden ? 'hidden' : 'visible' },
          ref: (node: HTMLElement | null) => p.scrollerRef?.(node),
        },
        p.components.Header(),
        p.data.map((item: any, i: number) => React.createElement('div', { key: item.id }, p.itemContent(i, item))),
        p.components.Footer(),
      );
    }),
  };
});
const seen = vi.hoisted(() => ({
  messages: [] as any[],
  pane: null as { returnFocusTo?: () => HTMLElement | null } | null,
}));
vi.mock('../chat/ChatMessageView', async () => {
  const React = await import('react');
  return {
    ChatMessageView: (p: any) => {
      seen.messages.push(p);
      return React.createElement(
        'article',
        { 'data-chat-record': p.message.id },
        p.message.id,
        React.createElement('button', { onClick: () => p.onReadChoice(p.message.id) }, 'Mark unread'),
      );
    },
  };
});
vi.mock('../chat/SlackThreadPane', async () => {
  const React = await import('react');
  return {
    SlackThreadPane: (props: {
      history: React.ReactNode;
      onClose: () => void;
      returnFocusTo?: () => HTMLElement | null;
    }) => {
      seen.pane = props;
      return React.createElement(
        'section',
        { className: 'chat-thread-pane' },
        React.createElement('button', { 'aria-label': 'Close thread', onClick: props.onClose }, 'Close thread'),
        props.history,
      );
    },
  };
});
vi.mock('../content-detail/InspectedContentReader', async () => {
  const React = await import('react');
  return {
    InspectedContentReader: (p: any) =>
      React.createElement(
        'div',
        { 'data-body': p.inspection.detail?.id },
        p.inspection.detail?.id ?? p.inspection.error,
      ),
  };
});
import { InboxChatReader, OPENED_MESSAGE_TOP_GAP } from './InboxChatReader';
import { InboxEmailThreadReader } from './InboxEmailThreadReader';
import { clearInboxWindows } from '../../lib/useInboxWindow';
import { ReaderReplyContext } from './readerReplyContext';
import { clearComposeSessionsForTests, focusRequested, openAnswers } from '../../lib/composeSessions';
import { brief, setBriefForTests } from '../../lib/brief.js';
import { MemoryRouter } from 'react-router-dom';
import { NavigationHistoryProvider } from '../../lib/navigationHistoryContext';
import { InboxReplyLayout } from './InboxReplyLayout';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement,
  root: Root,
  autoVisible = true;
const observers: Array<(visible: boolean) => void> = [];
const request: InboxTargetRequest = {
  scope: {},
  recordId: 'reply1',
  conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'C' } },
};
const imessageRequest: InboxTargetRequest = {
  ...request,
  conversation: { source: 'imessage', accountId: 'I', identity: { kind: 'native', id: 'iMessage;-;jonas' } },
};
const message = (id: string, parentId: string | null = null): ChatMessage => ({
  id,
  nativeId: id,
  conversation: { source: 'slack', accountId: 'S', nativeConversationId: 'C' },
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
  parentId,
  replyCount: 0,
  detail: null,
});
const callbacks = { onRecord: vi.fn(), onDisplayed: vi.fn(), onReadChoice: vi.fn() };
beforeEach(() => {
  autoVisible = true;
  observers.length = 0;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      callback: IntersectionObserverCallback;
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback;
        observers.push((visible) =>
          callback([{ isIntersecting: visible } as IntersectionObserverEntry], {} as IntersectionObserver),
        );
      }
      observe(node: Element) {
        this.callback(
          [{ target: node, isIntersecting: autoVisible } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      }
      disconnect() {}
    },
  );
  clearInboxWindows();
  seen.messages = [];
  mounts.locations = [];
  mounts.entries = [];
  mounts.scrolls = [];
  mounts.hidden = false;
  Object.values(callbacks).forEach((fn) => fn.mockClear());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setBriefForTests({ onSourceDataChanged: () => () => {}, onConnectorStatusChanged: () => () => {} });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
it('remembers a changed pixel offset while scrolling inside one tall chat row', async () => {
  const read = vi.fn(async (query: { parentId?: string }) => ({
    history: {
      messages: query.parentId ? [message('reply1', 'root1')] : [message('root1')],
      total: 1,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: { coverage: null },
    },
    discussion: { parentId: 'root1', originalId: 'root1' },
    anchorId: query.parentId ? 'reply1' : 'root1',
    replies: { root1: { held: 1, reported: 1, incomplete: false } },
  }));
  Object.assign(brief(), { inboxChatHistory: read });
  const props = { request: imessageRequest, sessionKey: 'returning-visit', ...callbacks };
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  const scroller = host.querySelector<HTMLElement>('.inbox-chat-history > [data-testid="virtuoso-item-list"]')!;
  const row = host.querySelector<HTMLElement>('.inbox-chat-history [data-chat-record="root1"]')!;
  const outerWrapper = host.querySelector<HTMLElement>('.inbox-chat-history [data-inbox-message="root1"]')!;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 559 } as DOMRect);
  vi.spyOn(outerWrapper, 'getBoundingClientRect').mockReturnValue({ top: -379, bottom: 700 } as DOMRect);
  const outerPosition = vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ top: -379 } as DOMRect);
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  const nested = host.querySelector<HTMLElement>('.inbox-discussion > [data-testid="virtuoso-item-list"]')!;
  const nestedRow = host.querySelector<HTMLElement>('.inbox-discussion [data-chat-record="reply1"]')!;
  const nestedWrapper = host.querySelector<HTMLElement>('.inbox-discussion [data-inbox-message="reply1"]')!;
  vi.spyOn(nested, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 360 } as DOMRect);
  vi.spyOn(nestedWrapper, 'getBoundingClientRect').mockReturnValue({ top: -210, bottom: 200 } as DOMRect);
  vi.spyOn(nestedRow, 'getBoundingClientRect').mockReturnValue({ top: -210 } as DOMRect);
  scroller.style.visibility = 'hidden';
  await act(async () => nested.dispatchEvent(new Event('scroll')));
  scroller.style.visibility = 'visible';
  // Opening a nested row can focus/remeasure the outer list before navigation unmounts it.
  // That programmatic scroll must not replace the position saved at activation.
  await act(async () => nestedRow.querySelector('button')!.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  outerPosition.mockReturnValue({ top: -281 } as DOMRect);
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  await act(async () => root.render(null));
  mounts.locations = [];
  mounts.entries = [];
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  expect(mounts.locations[0]).toEqual({ index: 0, align: 'start', offset: 379 });
  expect(mounts.entries.find((entry) => entry.id === 'reply1')?.location).toEqual({
    index: 0,
    align: 'start',
    offset: 210,
  });
  // Virtuoso's first range callback can precede its final scroll/layout.
  // Returning again without a user scroll must retain the saved pixel offset.
  await act(async () => root.render(null));
  mounts.locations = [];
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  expect(mounts.locations[0]).toEqual({ index: 0, align: 'start', offset: 379 });
  const returnedScroller = host.querySelector<HTMLElement>('.inbox-chat-history > [data-testid="virtuoso-item-list"]')!;
  const returnedRow = host.querySelector<HTMLElement>('.inbox-chat-history [data-chat-record="root1"]')!;
  const returnedWrapper = host.querySelector<HTMLElement>('.inbox-chat-history [data-inbox-message="root1"]')!;
  vi.spyOn(returnedScroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 559 } as DOMRect);
  vi.spyOn(returnedWrapper, 'getBoundingClientRect').mockReturnValue({ top: -410, bottom: 700 } as DOMRect);
  const returnedPosition = vi.spyOn(returnedRow, 'getBoundingClientRect').mockReturnValue({ top: -410 } as DOMRect);
  await act(async () => returnedScroller.dispatchEvent(new Event('wheel')));
  await act(async () => returnedScroller.dispatchEvent(new Event('scroll')));
  const returnedAction = host.querySelector<HTMLElement>('.inbox-discussion [data-chat-record="reply1"] button')!;
  await act(async () => returnedAction.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  returnedPosition.mockReturnValue({ top: -300 } as DOMRect);
  await act(async () => returnedScroller.dispatchEvent(new Event('scroll')));
  await act(async () => returnedAction.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  returnedPosition.mockReturnValue({ top: -200 } as DOMRect);
  await act(async () => returnedScroller.dispatchEvent(new Event('scroll')));
  await act(async () => root.render(null));
  mounts.locations = [];
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  expect(mounts.locations[0]).toEqual({ index: 0, align: 'start', offset: 300 });
});
it('anchors the intersecting outer row when the virtualizer range starts on an offscreen row', async () => {
  const read = vi.fn(async (query: { parentId?: string }) => ({
    history: {
      messages: query.parentId ? [message('reply1', 'root2')] : [message('root1'), message('root2')],
      total: query.parentId ? 1 : 2,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: { coverage: null },
    },
    discussion: { parentId: 'root2', originalId: 'root2' },
    anchorId: query.parentId ? 'reply1' : 'root2',
    replies: { root2: { held: 1, reported: 1, incomplete: false } },
  }));
  Object.assign(brief(), { inboxChatHistory: read });
  const props = { request, sessionKey: 'offscreen-range-visit', ...callbacks };
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  const scroller = host.querySelector<HTMLElement>('.inbox-chat-history > [data-testid="virtuoso-item-list"]')!;
  const first = host.querySelector<HTMLElement>('.inbox-chat-history [data-inbox-message="root1"]')!;
  const second = host.querySelector<HTMLElement>('.inbox-chat-history [data-inbox-message="root2"]')!;
  const firstArticle = first.querySelector<HTMLElement>('[data-chat-record="root1"]')!;
  const secondArticle = second.querySelector<HTMLElement>('[data-chat-record="root2"]')!;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 559 } as DOMRect);
  vi.spyOn(first, 'getBoundingClientRect').mockReturnValue({ top: -600, bottom: -50 } as DOMRect);
  vi.spyOn(second, 'getBoundingClientRect').mockReturnValue({ top: -50, bottom: 600 } as DOMRect);
  vi.spyOn(firstArticle, 'getBoundingClientRect').mockReturnValue({ top: -600 } as DOMRect);
  vi.spyOn(secondArticle, 'getBoundingClientRect').mockReturnValue({ top: -50 } as DOMRect);
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  await act(async () => root.render(null));
  mounts.locations = [];
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  expect(mounts.locations[0]).toEqual({ index: 1, align: 'start', offset: 50 });
});
it('opens the exact native attention reply and keeps 2/2/3 original disclosures independent', async () => {
  const read = vi.fn(async (q: any) => {
    const messages = q.parentId
      ? [message(q.parentId === 'root1' ? 'reply1' : q.parentId + '-reply', q.parentId)]
      : ['root1', 'root2', 'root3'].map((id) => message(id));
    return {
      history: {
        messages,
        total: q.parentId ? 2 : 3,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: { parentId: 'root1', originalId: 'root1' },
      anchorId: q.parentId ? 'reply1' : 'root1',
      replies: {
        root1: { held: 2, reported: 2, incomplete: false },
        root2: { held: 2, reported: 2, incomplete: false },
        root3: { held: 3, reported: 3, incomplete: false },
      },
    };
  });
  Object.assign(brief(), { inboxChatHistory: read });
  await act(async () => root.render(React.createElement(InboxChatReader, { request: imessageRequest, ...callbacks })));
  expect(host.querySelectorAll('.inbox-reply-toggle')).toHaveLength(3);
  expect(host.querySelectorAll('.inbox-discussion')).toHaveLength(1);
  expect(host.querySelector<HTMLElement>('.inbox-discussion .inbox-history-list')?.style.height).toBe('120px');
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ recordId: 'reply1', parentId: 'root1', limit: 25 }));
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.inbox-reply-toggle')[1]!.click());
  expect(host.querySelectorAll('.inbox-discussion')).toHaveLength(2);
  // A displayed target counts at once, with no added delay (speed-inbox-and-unread D5).
  await act(async () => {});
  expect(callbacks.onDisplayed).toHaveBeenCalledWith('reply1');
  expect(seen.messages.every((p) => p.inboxContext === true)).toBe(true);
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.inbox-reply-toggle')[0]!.click());
  expect(host.querySelectorAll('.inbox-discussion')).toHaveLength(1);
  expect(host.textContent).toContain('Show 3 replies');
});
it('names the expanded Messages reply without adding source-store wording', async () => {
  const native = { source: 'imessage' as const, accountId: 'I', nativeConversationId: 'iMessage;-;jonas' };
  const original = { ...message('original'), nativeId: 'FX-REFERENCE-0002', conversation: native };
  const reply = { ...message('reply', original.nativeId), conversation: native };
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async (q: { parentId?: string }) => ({
      history: {
        messages: q.parentId ? [reply] : [original],
        total: 1,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { ...native, label: 'Jonas Berg', kind: 'direct', coverage: null },
      },
      discussion: null,
      anchorId: original.id,
      replies: q.parentId ? {} : { [original.id]: { held: 1, reported: 1, incomplete: false } },
    })),
  });
  await act(async () =>
    root.render(
      React.createElement(InboxChatReader, {
        request: {
          scope: {},
          recordId: original.id,
          conversation: {
            source: 'imessage',
            accountId: 'I',
            identity: { kind: 'native', id: native.nativeConversationId },
          },
        },
        ...callbacks,
      }),
    ),
  );
  const disclosure = host.querySelector<HTMLButtonElement>('.inbox-reply-toggle')!;
  expect(disclosure.textContent).toContain('Show 1 reply');
  await act(async () => disclosure.click());
  expect(disclosure.textContent).toContain('Hide 1 reply');
  expect(host.querySelector('.inbox-discussion')?.textContent).toContain('reply');
});
it('shows orphan reply context honestly without inventing an original', async () => {
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async (q: any) => ({
      history: {
        messages: q.parentId ? [message('reply1', 'missing')] : [],
        total: q.parentId ? 1 : 0,
        olderCursor: null,
        newerCursor: null,
        parentImported: false,
        incompleteContext: true,
        conversation: { coverage: null },
      },
      discussion: { parentId: 'missing', originalId: null },
      anchorId: null,
      replies: {},
    })),
  });
  await act(async () => root.render(React.createElement(InboxChatReader, { request: imessageRequest, ...callbacks })));
  expect(host.textContent).toContain('original message is outside');
  expect(host.textContent).toContain('reply1');
});
it.each(['gmail', 'apple-mail'] as const)(
  'opens only selected %s body and acquires no collapsed context detail',
  async (source) => {
    const selected = 'mail2',
      mailRequest = {
        scope: {},
        recordId: selected,
        conversation: { source, accountId: 'G', identity: { kind: 'native' as const, id: 'thread' } },
      };
    const rows: InspectionItem[] = ['mail1', selected, 'mail3'].map((id) => ({
      id,
      source,
      accountId: 'G',
      title: id,
      preview: id,
      from: 'sender@example.com',
      timestamp: 1,
      context: 'work',
      unread: true,
    }));
    const details = vi.fn(async (q: any) => ({
      id: q.recordId,
      source,
      accountId: 'G',
      attachments: [],
      enabled: true,
    }));
    Object.assign(brief(), {
      inboxEmailHistory: vi.fn(async () => ({ rows, total: 3, olderCursor: null, newerCursor: null })),
      inspectInboxContext: details,
      composeAccounts: vi.fn(async () => []),
    });
    Object.assign(globalThis, {
      IntersectionObserver: class {
        observe() {}
        disconnect() {}
      },
    });
    await act(async () =>
      root.render(React.createElement(InboxEmailThreadReader, { request: mailRequest, ...callbacks })),
    );
    expect([...host.querySelectorAll('.inbox-email-toggle')].map((el) => el.getAttribute('aria-expanded'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(details).toHaveBeenCalledTimes(1);
    expect(details).toHaveBeenCalledWith(expect.objectContaining({ recordId: selected, context: true }));
    expect(host.querySelector('.inbox-email-history__heading')).toBeNull();
    expect(host.querySelector('[data-inbox-email="mail2"] .inbox-email-toggle strong')).toBeNull();
    const collapsed = host.querySelector<HTMLElement>('[data-inbox-email="mail1"]')!;
    await act(async () => collapsed.querySelector<HTMLButtonElement>('button[aria-label="Show more"]')!.click());
    expect(collapsed.querySelector('.inbox-email-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(details).toHaveBeenCalledTimes(1);
    await act(async () => collapsed.querySelector<HTMLButtonElement>('button[aria-label="Mark unread"]')!.click());
    expect(callbacks.onReadChoice).toHaveBeenCalledWith('mail1');
    expect(collapsed.querySelector('.inbox-email-toggle')?.getAttribute('aria-expanded')).toBe('false');
    expect(details).toHaveBeenCalledTimes(1);
    await act(async () => host.querySelectorAll<HTMLButtonElement>('.inbox-email-toggle')[0]!.click());
    expect(details).toHaveBeenCalledTimes(2);
    expect(details).toHaveBeenLastCalledWith(expect.objectContaining({ recordId: 'mail1', context: true }));
    expect(callbacks.onDisplayed).not.toHaveBeenCalled();
  },
);

// Value: protects=the toolbar Reply in the shared reader opens the message's inline Reply composer, expanding a
// collapsed row first, until the reader's reply box takes over (improve-inbox-reply-composers task 5, then task 9);
// Apple Mail's stays disabled with its reason while unavailable; fails_when=the toolbar Reply does nothing, leaves the
// row collapsed, opens no Reply, or Apple Mail's opens one; why_new=task 5.2; seam=composeSessions store
it.each(['gmail', 'apple-mail'] as const)('the toolbar Reply on a collapsed %s row', async (source) => {
  const mailRequest = {
    scope: {},
    recordId: 'mail2',
    conversation: { source, accountId: 'G', identity: { kind: 'native' as const, id: 'thread' } },
  };
  const rows: InspectionItem[] = ['mail1', 'mail2'].map((id) => ({
    id,
    source,
    accountId: 'G',
    title: id,
    preview: id,
    from: 'sender@example.com',
    timestamp: 1,
    context: 'work',
    unread: false,
  }));
  Object.assign(brief(), {
    inboxEmailHistory: vi.fn(async () => ({ rows, total: 2, olderCursor: null, newerCursor: null })),
    inspectInboxContext: vi.fn(async (q: { recordId: string }) => ({
      id: q.recordId,
      source,
      accountId: 'G',
      attachments: [],
    })),
    composeAccounts: vi.fn(async () => []),
  });
  Object.assign(globalThis, {
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  await act(async () =>
    root.render(React.createElement(InboxEmailThreadReader, { request: mailRequest, ...callbacks })),
  );
  const collapsed = host.querySelector<HTMLElement>('[data-inbox-email="mail1"]')!;
  const reply = collapsed.querySelector<HTMLButtonElement>('button[aria-label="Reply"]')!;
  await act(async () => reply.click());
  const expanded = collapsed.querySelector('.inbox-email-toggle')?.getAttribute('aria-expanded');
  if (source === 'gmail') {
    expect(expanded).toBe('true');
    expect(openAnswers('mail1')).toEqual(['reply']);
    // No row's actions were mounted to hear it: the composer that mounts with the body takes focus.
    expect(focusRequested('mail1', 'reply')).toBe(true);
  } else {
    expect(reply.getAttribute('aria-disabled')).toBe('true');
    expect(reply.title).toBe(
      'Apple Mail composition is unavailable until formatting and attachment validation passes.',
    );
    expect(expanded).toBe('false');
    expect(openAnswers('mail1')).toEqual([]);
  }
  clearComposeSessionsForTests();
});

// Value: protects="Toolbar Reply in the shared reader": inside the reader the toolbar Reply makes its message the reply
// box's target with Reply chosen and focuses the box, and no composer opens inside the message; fails_when=the row
// expands or an inline composer is opened; why_new=improve-inbox-reply-composers task 9.1; seam=ReaderReplyContext
it('the toolbar Reply in the reader targets the reply box', async () => {
  const mailRequest = {
    scope: {},
    recordId: 'mail2',
    conversation: { source: 'gmail' as const, accountId: 'G', identity: { kind: 'native' as const, id: 'thread' } },
  };
  const rows: InspectionItem[] = ['mail1', 'mail2'].map((id) => ({
    id,
    source: 'gmail',
    accountId: 'G',
    title: id,
    preview: id,
    from: 'sender@example.com',
    timestamp: 1,
    context: 'work',
    unread: false,
  }));
  Object.assign(brief(), {
    inboxEmailHistory: vi.fn(async () => ({ rows, total: 2, olderCursor: null, newerCursor: null })),
    inspectInboxContext: vi.fn(async (q: { recordId: string }) => ({
      id: q.recordId,
      source: 'gmail',
      accountId: 'G',
      attachments: [],
    })),
  });
  Object.assign(globalThis, {
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  const order: string[] = [];
  const reply = {
    setChatTarget: vi.fn(),
    setMailTarget: vi.fn((recordId: string, kind: string) => order.push(`target:${recordId}:${kind}`)),
    focus: vi.fn(() => order.push('focus')),
  };
  const onThread = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(
        ReaderReplyContext.Provider,
        { value: reply },
        React.createElement(InboxEmailThreadReader, { request: mailRequest, ...callbacks, onThread }),
      ),
    ),
  );
  // The box hears the thread's held rows (its default target and saved drafts come from them).
  expect(onThread).toHaveBeenLastCalledWith(
    expect.objectContaining({ accountId: 'G', rows, inspect: expect.any(Function) }),
  );
  const collapsed = host.querySelector<HTMLElement>('[data-inbox-email="mail1"]')!;
  await act(async () => collapsed.querySelector<HTMLButtonElement>('button[aria-label="Reply"]')!.click());
  expect(order).toEqual(['target:mail1:reply', 'focus']);
  expect(collapsed.querySelector('.inbox-email-toggle')?.getAttribute('aria-expanded')).toBe('false');
  expect(openAnswers('mail1')).toEqual([]);
});

// Value: protects="Toolbar Reply in the shared reader" while the history is still placing its first message: Virtuoso
// hides its item list until then, the inline reply box sits in that list, and a hidden element takes no focus;
// fails_when=the focus request is sent while the list is hidden (it is lost) or never sent once the list shows;
// why_new=gmail-compose.spec.ts lost the editor focus when Reply came 0.1 s after the thread opened;
// seam=the virtualizer mock's item list style
it('the toolbar Reply focuses the reply box once the hidden history list shows', async () => {
  mounts.hidden = true;
  const mailRequest = {
    scope: {},
    recordId: 'mail2',
    conversation: { source: 'gmail' as const, accountId: 'G', identity: { kind: 'native' as const, id: 'thread' } },
  };
  const rows: InspectionItem[] = ['mail1', 'mail2'].map((id) => ({
    id,
    source: 'gmail',
    accountId: 'G',
    title: id,
    preview: id,
    from: 'sender@example.com',
    timestamp: 1,
    context: 'work',
    unread: false,
  }));
  Object.assign(brief(), {
    inboxEmailHistory: vi.fn(async () => ({ rows, total: 2, olderCursor: null, newerCursor: null })),
    inspectInboxContext: vi.fn(async (q: { recordId: string }) => ({
      id: q.recordId,
      source: 'gmail',
      accountId: 'G',
      attachments: [],
    })),
  });
  Object.assign(globalThis, {
    IntersectionObserver: class {
      observe() {}
      disconnect() {}
    },
  });
  const order: string[] = [];
  const reply = {
    setChatTarget: vi.fn(),
    setMailTarget: vi.fn((recordId: string, kind: string) => order.push(`target:${recordId}:${kind}`)),
    focus: vi.fn(() => order.push('focus')),
  };
  await act(async () =>
    root.render(
      React.createElement(
        ReaderReplyContext.Provider,
        { value: reply },
        React.createElement(InboxEmailThreadReader, { request: mailRequest, ...callbacks }),
      ),
    ),
  );
  const collapsed = host.querySelector<HTMLElement>('[data-inbox-email="mail1"]')!;
  await act(async () => collapsed.querySelector<HTMLButtonElement>('button[aria-label="Reply"]')!.click());
  // The target changes at once; the focus waits, as a hidden box cannot take it.
  expect(order).toEqual(['target:mail1:reply']);
  await act(async () => {
    host.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]')!.style.visibility = 'visible';
  });
  expect(order).toEqual(['target:mail1:reply', 'focus']);
  // One request, one focus: the list showing again later moves no focus.
  await act(async () => {
    host.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]')!.style.visibility = 'hidden';
  });
  await act(async () => {
    host.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]')!.style.visibility = 'visible';
  });
  expect(order).toEqual(['target:mail1:reply', 'focus']);
});

// Value: protects=an email target opened without a choice (Back, a link) counts as displayed as soon as its body shows; fails_when=the email reader's 200 ms delay returns or it reports before the detail arrives; why_new=the delay was removed (speed-inbox-and-unread D5) and no test pinned the email reader's display callback; seam=the IntersectionObserver stub reports the body visible on observe
it('reports a displayed email target at once when its body arrives', async () => {
  const selected = 'mail2',
    mailRequest = {
      scope: {},
      recordId: selected,
      conversation: { source: 'gmail' as const, accountId: 'G', identity: { kind: 'native' as const, id: 'thread' } },
    };
  const rows: InspectionItem[] = ['mail1', selected].map((id) => ({
    id,
    source: 'gmail',
    accountId: 'G',
    title: id,
    preview: id,
    from: 'sender@example.com',
    timestamp: 1,
    context: 'work',
    unread: true,
  }));
  Object.assign(brief(), {
    inboxEmailHistory: vi.fn(async () => ({ rows, total: 2, olderCursor: null, newerCursor: null })),
    inspectInboxContext: vi.fn(async (q: any) => ({
      id: q.recordId,
      source: 'gmail',
      accountId: 'G',
      attachments: [],
      enabled: true,
    })),
  });
  await act(async () =>
    root.render(React.createElement(InboxEmailThreadReader, { request: mailRequest, ...callbacks })),
  );
  await act(async () => {});
  expect(callbacks.onDisplayed).toHaveBeenCalledWith(selected);
  expect(callbacks.onDisplayed).not.toHaveBeenCalledWith('mail1');
});

const nextFrame = () => act(async () => new Promise((r) => setTimeout(r, 40)));
const pinnedAt = (index: number) => ({ index, align: 'start', behavior: 'auto' });
// A chat opening keeps room above the target for its floating toolbar (float-inbox-message-toolbar).
const chatPinnedAt = (index: number) => ({ index, align: 'start', offset: -OPENED_MESSAGE_TOP_GAP, behavior: 'auto' });
const chatThree = () =>
  vi.fn(async () => ({
    history: {
      messages: ['first', 'middle', 'selected'].map((id) => message(id)),
      total: 3,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: { coverage: null },
    },
    discussion: null,
    anchorId: 'selected',
    replies: {},
  }));
const mailRows = (source: 'gmail', ids: string[]): InspectionItem[] =>
  ids.map((id) => ({
    id,
    source,
    accountId: 'G',
    title: id,
    preview: id,
    from: 'sender@example.com',
    timestamp: 1,
    context: 'work',
    unread: false,
  }));

// Value: protects=the newest email of a thread stays in view after its body loads asynchronously
// (inbox-conversations "Email body loads after opening"); fails_when=the reader positions the target only at mount
// and the late body pushes it away; why_new=improve-inbox-reply-composers 6.1; seam=mocked Virtuoso scrollToIndex
it('email reader pins the target after its body loads', async () => {
  let release!: () => void;
  const body = new Promise<void>((resolve) => (release = resolve));
  const mailRequest = {
    scope: {},
    recordId: 'mail3',
    conversation: { source: 'gmail' as const, accountId: 'G', identity: { kind: 'native' as const, id: 'thread' } },
  };
  Object.assign(brief(), {
    inboxEmailHistory: vi.fn(async () => ({
      rows: mailRows('gmail', ['mail1', 'mail2', 'mail3']),
      total: 3,
      olderCursor: null,
      newerCursor: null,
    })),
    inspectInboxContext: vi.fn(async (q: { recordId: string }) => {
      await body;
      return { id: q.recordId, source: 'gmail', accountId: 'G', attachments: [], enabled: true };
    }),
    composeAccounts: vi.fn(async () => []),
  });
  await act(async () =>
    root.render(React.createElement(InboxEmailThreadReader, { request: mailRequest, ...callbacks })),
  );
  await nextFrame();
  expect(mounts.scrolls).toContainEqual({ id: 'mail1', location: pinnedAt(2) });
  mounts.scrolls = [];
  await act(async () => release());
  await nextFrame();
  expect(host.querySelector('[data-body="mail3"]')).not.toBeNull();
  expect(mounts.scrolls).toContainEqual({ id: 'mail1', location: pinnedAt(2) });
});

// Value: protects=a fresh chat opening keeps its target in view while rows above change, and Back keeps the saved
// position (inbox-conversations "Chat media loads above the target", "Back keeps the saved position");
// fails_when=nothing calls scrollToIndex after mount, or a restored opening is pinned;
// why_new=improve-inbox-reply-composers 6.1; seam=mocked Virtuoso scrollToIndex
it('chat reader pins a fresh target', async () => {
  Object.assign(brief(), { inboxChatHistory: chatThree() });
  const props = { request: { ...request, recordId: 'selected' }, sessionKey: 'pin-fresh', ...callbacks };
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  await nextFrame();
  expect(mounts.scrolls).toContainEqual({ id: 'first', location: chatPinnedAt(2) });
  mounts.scrolls = [];
  // An image above the target grows its row; the pin follows.
  await act(async () => host.querySelector('[data-inbox-message="middle"]')!.append(document.createElement('img')));
  await nextFrame();
  expect(mounts.scrolls).toContainEqual({ id: 'first', location: chatPinnedAt(2) });
  await act(async () => root.render(null));
  mounts.scrolls = [];
  await act(async () => root.render(React.createElement(InboxChatReader, props)));
  await nextFrame();
  expect(mounts.scrolls).toEqual([]);
});

// A Slack reply opens in one separate thread pane. The original history stays mounted for return.
it('opens a Slack reply in one thread pane and restores the original on close', async () => {
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async (q: { parentId?: string }) => ({
      history: {
        messages: q.parentId ? [message('reply1', 'root1')] : [message('before'), message('root1')],
        total: q.parentId ? 1 : 2,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: { parentId: 'root1', originalId: 'root1' },
      anchorId: q.parentId ? 'reply1' : 'root1',
      replies: { root1: { held: 1, reported: 1, incomplete: false } },
    })),
  });
  await act(async () =>
    root.render(React.createElement(InboxChatReader, { request, sessionKey: 'placed', ...callbacks })),
  );
  expect(host.querySelector('.chat-thread-pane')).not.toBeNull();
  expect(host.querySelector('.inbox-discussion [data-chat-record="reply1"]')).not.toBeNull();
  expect(host.querySelector('.inbox-chat-history [data-chat-record="root1"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.chat-thread-pane button')!.click());
  expect(host.querySelector('.chat-thread-pane')).toBeNull();
  expect(host.querySelector('.inbox-chat-history [data-chat-record="root1"]')).not.toBeNull();
});

// unify-teams-shared-surfaces 5.6: a Teams channel reply opens in the same thread pane beside its channel, as a Slack
// reply does (chat-conversations "A mention leads to a reply").
it('opens a Teams channel reply in the shared thread pane', async () => {
  const teams = (id: string, parentId: string | null = null): ChatMessage => ({
    ...message(id, parentId),
    conversation: { source: 'teams', accountId: 'T', nativeConversationId: 'design' },
  });
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async (q: { parentId?: string }) => ({
      history: {
        messages: q.parentId ? [teams('reply1', 'root1')] : [teams('before'), teams('root1')],
        total: q.parentId ? 1 : 2,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: { parentId: 'root1', originalId: 'root1' },
      anchorId: q.parentId ? 'reply1' : 'root1',
      replies: { root1: { held: 1, reported: 1, incomplete: false } },
    })),
  });
  const teamsRequest: InboxTargetRequest = {
    ...request,
    conversation: { source: 'teams', accountId: 'T', identity: { kind: 'native', id: 'design' } },
  };
  await act(async () =>
    root.render(React.createElement(InboxChatReader, { request: teamsRequest, sessionKey: 'teams', ...callbacks })),
  );
  expect(host.querySelector('.chat-thread-pane')).not.toBeNull();
  expect(host.querySelector('.inbox-discussion [data-chat-record="reply1"]')).not.toBeNull();
  expect(host.querySelector('.inbox-chat-history [data-chat-record="root1"]')).not.toBeNull();
});

// A Teams reply whose post is not held opens in the thread pane, as a Slack orphan reply does, never in a second
// inline list of replies (unify-teams-shared-surfaces 5.9).
it('opens a Teams reply without its post in the thread pane only', async () => {
  const teams = (id: string, parentId: string | null = null): ChatMessage => ({
    ...message(id, parentId),
    conversation: { source: 'teams', accountId: 'T', nativeConversationId: 'design' },
  });
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async (q: { parentId?: string }) => ({
      history: {
        messages: q.parentId ? [teams('reply1', 'root1')] : [teams('before')],
        total: 1,
        olderCursor: null,
        newerCursor: null,
        parentImported: !q.parentId,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: { parentId: 'root1', originalId: null },
      anchorId: q.parentId ? 'reply1' : 'before',
      replies: {},
    })),
  });
  const teamsRequest: InboxTargetRequest = {
    ...request,
    conversation: { source: 'teams', accountId: 'T', identity: { kind: 'native', id: 'design' } },
  };
  await act(async () =>
    root.render(React.createElement(InboxChatReader, { request: teamsRequest, sessionKey: 'orphan', ...callbacks })),
  );
  expect(host.querySelector('.chat-thread-pane')).not.toBeNull();
  expect(host.querySelector('.inbox-orphan')).toBeNull();
});

// app-navigation-history, "History restores view context": the Thread is part of the visit. Back reopens a Thread the
// user had open, and a Thread the user closed stays closed with the channel composer.
it('restores the open or closed Thread when the visit returns', async () => {
  const history = vi.fn(async (q: { parentId?: string }) => ({
    history: {
      messages: q.parentId ? [message('reply1', 'root1')] : [message('root1'), message('selected')],
      total: q.parentId ? 1 : 2,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: {
        source: 'slack',
        accountId: 'S',
        nativeConversationId: 'C',
        label: 'general',
        kind: 'channel',
        enabled: true,
        coverage: null,
      },
    },
    discussion: null,
    anchorId: q.parentId ? 'reply1' : 'selected',
    replies: { root1: { held: 1, reported: 1, incomplete: false } },
  }));
  Object.assign(brief(), { inboxChatHistory: history });
  const onConversation = vi.fn();
  const visit = (shown: boolean) =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox'], future: { v7_startTransition: true, v7_relativeSplatPath: true } },
        React.createElement(
          NavigationHistoryProvider,
          null,
          shown
            ? React.createElement(InboxChatReader, {
                request: { ...request, recordId: 'selected' },
                sessionKey: 'thread-visit',
                onConversation,
                ...callbacks,
              })
            : null,
        ),
      ),
    );
  await act(async () => visit(true));
  expect(host.querySelector('.chat-thread-pane')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.inbox-reply-toggle')!.click());
  expect(host.querySelector('.inbox-discussion [data-chat-record="reply1"]')).not.toBeNull();
  // The user leaves the visit (Open record) and returns to it (Back).
  await act(async () => visit(false));
  await act(async () => visit(true));
  expect(host.querySelector('.inbox-discussion [data-chat-record="reply1"]')).not.toBeNull();
  expect(onConversation).toHaveBeenLastCalledWith(expect.objectContaining({ threadParent: 'root1' }));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Close thread"]')!.click());
  expect(host.querySelector('.chat-thread-pane')).toBeNull();
  await act(async () => visit(false));
  await act(async () => visit(true));
  expect(host.querySelector('.chat-thread-pane')).toBeNull();
  expect(onConversation).toHaveBeenLastCalledWith(expect.objectContaining({ threadParent: null }));
});

// inbox-conversations: Close or Escape returns to the surviving trigger. A Thread that Back restores did not see its
// summary take focus, so the reader names that summary as the control that gets focus when the Thread closes.
it('a restored Thread returns focus to the summary of its original', async () => {
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async (q: { parentId?: string }) => ({
      history: {
        messages: q.parentId ? [message('reply1', 'root1')] : [message('root1'), message('selected')],
        total: q.parentId ? 1 : 2,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: null,
      anchorId: q.parentId ? 'reply1' : 'selected',
      replies: { root1: { held: 1, reported: 1, incomplete: false } },
    })),
  });
  const visit = (shown: boolean) =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox'], future: { v7_startTransition: true, v7_relativeSplatPath: true } },
        React.createElement(
          NavigationHistoryProvider,
          null,
          shown
            ? React.createElement(InboxChatReader, {
                request: { ...request, recordId: 'selected' },
                sessionKey: 'thread-focus',
                ...callbacks,
              })
            : null,
        ),
      ),
    );
  await act(async () => visit(true));
  await act(async () => host.querySelector<HTMLButtonElement>('.inbox-reply-toggle')!.click());
  // A summary that the user activates is the opener the pane already holds.
  expect(seen.pane?.returnFocusTo).toBeUndefined();
  await act(async () => visit(false));
  await act(async () => visit(true));
  expect(host.querySelector('.chat-thread-pane')).not.toBeNull();
  expect(seen.pane?.returnFocusTo?.()).toBe(host.querySelector('.inbox-chat-history .inbox-reply-toggle'));
});

// Reply on a message of the open Thread only focuses its field: the Thread keeps its loaded window and position.
it('Reply inside the open Thread keeps that Thread and its window', async () => {
  const history = vi.fn(async (q: { parentId?: string }) => ({
    history: {
      messages: q.parentId ? [message('reply1', 'root1'), message('reply2', 'root1')] : [message('root1')],
      total: q.parentId ? 2 : 1,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: { coverage: null },
    },
    discussion: null,
    anchorId: q.parentId ? 'reply1' : 'root1',
    replies: { root1: { held: 2, reported: 2, incomplete: false } },
  }));
  Object.assign(brief(), { inboxChatHistory: history });
  const openThread = { current: null as ((parent: string, recordId: string, focus: boolean) => void) | null };
  await act(async () =>
    root.render(
      React.createElement(
        InboxReplyLayout.Provider,
        {
          value: {
            mailHost: document.createElement('div'),
            recordId: 'root1',
            openThread,
            switchComposer: { current: null },
          },
        },
        React.createElement(InboxChatReader, {
          request: { ...request, recordId: 'root1' },
          sessionKey: 'reply-in-thread',
          ...callbacks,
        }),
      ),
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('.inbox-reply-toggle')!.click());
  const pane = host.querySelector('.chat-thread-pane');
  expect(pane).not.toBeNull();
  const threadReads = history.mock.calls.filter(([q]) => q.parentId).length;
  await act(async () => openThread.current!('root1', 'reply2', true));
  expect(host.querySelector('.chat-thread-pane')).toBe(pane);
  expect(history.mock.calls.filter(([q]) => q.parentId).length).toBe(threadReads);
});

// Value: protects=new arrivals do not re-render the whole reader through the reply box report; a change the box uses
// does reach it; fails_when=the report depends on the whole SourceConversation (newest, count, unread, coverage);
// why_new=task 7 fix round 1; seam=onSourceDataChanged listener and onConversation spy
it('reports the open conversation again only when a fact the box uses changes', async () => {
  let changed: ((change: { accountId: string }) => void) | null = null;
  let facts = { count: 3, newest: 1, unread: 0, unavailable: false };
  const read = vi.fn(async () => ({
    history: {
      messages: ['first', 'selected'].map((id) => message(id)),
      total: 2,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: {
        source: 'slack',
        accountId: 'S',
        nativeConversationId: 'C',
        label: 'general',
        kind: 'channel',
        enabled: true,
        coverage: null,
        ...facts,
      },
    },
    discussion: null,
    anchorId: 'selected',
    replies: {},
  }));
  Object.assign(brief(), {
    inboxChatHistory: read,
    onSourceDataChanged: (fn: (change: { accountId: string }) => void) => {
      changed = fn;
      return () => {};
    },
  });
  const onConversation = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(InboxChatReader, {
        request: { ...request, recordId: 'selected' },
        sessionKey: 'report-facts',
        onConversation,
        ...callbacks,
      }),
    ),
  );
  expect(onConversation).toHaveBeenCalledTimes(1);
  expect(onConversation).toHaveBeenLastCalledWith(
    expect.objectContaining({ conversation: expect.objectContaining({ count: 3 }), threadParent: null }),
  );
  const refresh = async () => {
    const calls = read.mock.calls.length;
    await act(async () => changed!({ accountId: 'S' }));
    await nextFrame();
    expect(read.mock.calls.length).toBeGreaterThan(calls);
  };
  facts = { ...facts, count: 4, newest: 2, unread: 1 };
  await refresh();
  expect(onConversation).toHaveBeenCalledTimes(1);
  facts = { ...facts, unavailable: true };
  await refresh();
  expect(onConversation).toHaveBeenCalledTimes(2);
  expect(onConversation).toHaveBeenLastCalledWith(
    expect.objectContaining({ conversation: expect.objectContaining({ unavailable: true }) }),
  );
});

it('target row carries reader-target--flash', async () => {
  Object.assign(brief(), {
    inboxChatHistory: chatThree(),
    inboxEmailHistory: vi.fn(async () => ({
      rows: mailRows('gmail', ['mail1', 'mail2']),
      total: 2,
      olderCursor: null,
      newerCursor: null,
    })),
    inspectInboxContext: vi.fn(async (q: { recordId: string }) => ({
      id: q.recordId,
      source: 'gmail',
      accountId: 'G',
      attachments: [],
    })),
    composeAccounts: vi.fn(async () => []),
  });
  await act(async () =>
    root.render(
      React.createElement(InboxChatReader, {
        request: { ...request, recordId: 'selected' },
        sessionKey: 'flash-chat',
        ...callbacks,
      }),
    ),
  );
  expect([...host.querySelectorAll<HTMLElement>('.reader-target--flash')].map((n) => n.dataset.inboxMessage)).toEqual([
    'selected',
  ]);
  await act(async () =>
    root.render(
      React.createElement(InboxEmailThreadReader, {
        request: {
          scope: {},
          recordId: 'mail2',
          conversation: { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 'thread' } },
        },
        sessionKey: 'flash-mail',
        ...callbacks,
      }),
    ),
  );
  expect([...host.querySelectorAll<HTMLElement>('.reader-target--flash')].map((n) => n.dataset.inboxEmail)).toEqual([
    'mail2',
  ]);
});

it('new openings anchor the target while Back restores that opening’s reading position', async () => {
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async () => ({
      history: {
        messages: ['first', 'middle', 'selected'].map((id) => message(id)),
        total: 3,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: null,
      anchorId: 'selected',
      replies: {},
    })),
  });
  const selected = { ...request, recordId: 'selected' };
  await act(async () =>
    root.render(React.createElement(InboxChatReader, { request: selected, sessionKey: 'opening-A', ...callbacks })),
  );
  expect(mounts.locations[0]).toEqual({ index: 2, align: 'start', offset: -OPENED_MESSAGE_TOP_GAP });
  // Scrolling can change the reading position without changing Virtuoso's mounted range.
  const scroller = host.querySelector<HTMLElement>('.inbox-history-list')!;
  const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top }) as DOMRect;
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(rect(100, 500));
  vi.spyOn(host.querySelector<HTMLElement>('[data-inbox-message="first"]')!, 'getBoundingClientRect').mockReturnValue(
    rect(0, 80),
  );
  vi.spyOn(host.querySelector<HTMLElement>('[data-inbox-message="middle"]')!, 'getBoundingClientRect').mockReturnValue(
    rect(88, 220),
  );
  vi.spyOn(
    host.querySelector<HTMLElement>('[data-inbox-message="selected"]')!,
    'getBoundingClientRect',
  ).mockReturnValue(rect(220, 400));
  vi.spyOn(host.querySelector<HTMLElement>('[data-chat-record="middle"]')!, 'getBoundingClientRect').mockReturnValue(
    rect(88, 220),
  );
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  await act(async () => root.render(null));
  mounts.locations = [];
  await act(async () =>
    root.render(React.createElement(InboxChatReader, { request: selected, sessionKey: 'opening-B', ...callbacks })),
  );
  expect(mounts.locations[0]).toEqual({ index: 2, align: 'start', offset: -OPENED_MESSAGE_TOP_GAP });
  await act(async () => root.render(null));
  mounts.locations = [];
  await act(async () =>
    root.render(React.createElement(InboxChatReader, { request: selected, sessionKey: 'opening-A', ...callbacks })),
  );
  expect(mounts.locations[0]).toEqual({ index: 1, align: 'start', offset: 12 });
});

it('keeps a clipped selected reply inactive until its article intersects every reader viewport', async () => {
  autoVisible = false;
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async (q: any) => ({
      history: {
        messages: q.parentId ? [message('reply1', 'root1')] : [message('root1')],
        total: 1,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: { parentId: 'root1', originalId: 'root1' },
      anchorId: q.parentId ? 'reply1' : 'root1',
      replies: { root1: { held: 1, reported: 1, incomplete: false } },
    })),
  });
  await act(async () => root.render(React.createElement(InboxChatReader, { request, ...callbacks })));
  await act(async () => new Promise((r) => setTimeout(r, 220)));
  expect(callbacks.onDisplayed).not.toHaveBeenCalled();
  expect(seen.messages.filter((p) => p.current).at(-1)?.displayed).toBe(false);
  await act(async () => observers.at(-1)!(true));
  await act(async () => new Promise((r) => setTimeout(r, 220)));
  expect(callbacks.onDisplayed).toHaveBeenCalledWith('reply1');
  expect(seen.messages.filter((p) => p.current).at(-1)?.displayed).toBe(true);
  await act(async () => observers.at(-1)!(false));
  expect(seen.messages.filter((p) => p.current).at(-1)?.displayed).toBe(false);
});

it('waits for the virtualizer to finish its hidden initial measurement before target read or media activation', async () => {
  mounts.hidden = true;
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async () => ({
      history: {
        messages: [message('reply1')],
        total: 1,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: null,
      anchorId: 'reply1',
      replies: {},
    })),
  });
  await act(async () => root.render(React.createElement(InboxChatReader, { request, ...callbacks })));
  await act(async () => new Promise((r) => setTimeout(r, 220)));
  expect(callbacks.onDisplayed).not.toHaveBeenCalled();
  expect(seen.messages.filter((p) => p.current).at(-1)?.displayed).toBe(false);
  await act(async () => {
    host.querySelector<HTMLElement>('[data-testid="virtuoso-item-list"]')!.style.visibility = 'visible';
  });
  await act(async () => new Promise((r) => setTimeout(r, 220)));
  expect(callbacks.onDisplayed).toHaveBeenCalledWith('reply1');
  expect(seen.messages.filter((p) => p.current).at(-1)?.displayed).toBe(true);
});

it('the email thread asks for 25 messages', async () => {
  const history = vi.fn(async () => ({ rows: [], total: 0, olderCursor: null, newerCursor: null }));
  Object.assign(brief(), { inboxEmailHistory: history, inspectInboxContext: vi.fn(async () => null) });
  await act(async () => root.render(React.createElement(InboxEmailThreadReader, { request, ...callbacks })));
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ limit: 25 }));
});
// Value: protects=opening a thread from Inbox Threads shows its original with its replies (inbox-filters
// "Threads in Inbox follows the source choice"), while an ordinary chat opening keeps replies folded;
// fails_when=a Threads opening leaves the root's replies folded or other views start disclosing them;
// why_new=consolidate-inbox-filters 6.7; seam=the chat reader's first window
it('a root opened under Threads discloses its held replies; elsewhere they stay folded', async () => {
  const read = vi.fn(async (q: any) => ({
    history: {
      messages: q.parentId ? [message('reply1', 'root1')] : [message('root1'), message('root2')],
      total: q.parentId ? 1 : 2,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
      conversation: { coverage: null },
    },
    discussion: null,
    anchorId: q.parentId ? 'reply1' : 'root1',
    replies: { root1: { held: 1, reported: 1, incomplete: false }, root2: { held: 1, reported: 1, incomplete: false } },
  }));
  Object.assign(brief(), { inboxChatHistory: read });
  await act(async () =>
    root.render(
      React.createElement(InboxChatReader, {
        request: { ...imessageRequest, recordId: 'root1' },
        sessionKey: 'all-visit',
        ...callbacks,
      }),
    ),
  );
  expect(host.querySelectorAll('.inbox-discussion')).toHaveLength(0);
  // Each opening is its own navigation (InboxPage passes location.key; the reader keys its window by it, #181).
  await act(async () =>
    root.render(
      React.createElement(InboxChatReader, {
        request: { ...imessageRequest, recordId: 'root1', scope: { view: 'threads' } },
        sessionKey: 'threads-visit',
        ...callbacks,
      }),
    ),
  );
  expect(host.querySelectorAll('.inbox-discussion')).toHaveLength(1);
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ recordId: 'root1', parentId: 'root1' }));
  expect(host.querySelector('.inbox-reply-toggle')?.getAttribute('aria-expanded')).toBe('true');
});

// Value: protects=the Inbox reader shows a WhatsApp album as one grid, as Chat does (messaging-polish D3, task 12b);
// fails_when=each member draws its own row, or a selected member is not opened, marked or counted displayed;
// seam=the chat reader's Virtuoso rows with ChatMessageView mocked.
it('Inbox reader draws one album grid for 4 members', async () => {
  const chat = { source: 'whatsapp' as const, accountId: 'W', nativeConversationId: '120363001@g.us' };
  const wa = (id: string, albumKey: string | null): ChatMessage => ({
    ...message(id),
    conversation: chat,
    context: 'personal',
    // Partial detail: the links and sender evidence that the album rows read.
    detail: {
      source: 'whatsapp',
      participants: [{ role: 'sender', self: false, name: 'Bo', address: '+15550003333', contact: null }],
      attachments: [],
      reactions: [],
      albumKey,
      hdOfKey: null,
    } as unknown as ChatMessage['detail'],
  });
  const members = ['a1', 'a2', 'a3', 'a4'].map((id) => wa(id, 'ALBUM1'));
  Object.assign(brief(), {
    inboxChatHistory: vi.fn(async () => ({
      history: {
        messages: [wa('before', null), ...members],
        total: 5,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: { coverage: null },
      },
      discussion: null,
      anchorId: 'a3',
      replies: {},
    })),
  });
  const whatsappRequest: InboxTargetRequest = {
    scope: {},
    recordId: 'a3',
    conversation: { source: 'whatsapp', accountId: 'W', identity: { kind: 'native', id: '120363001@g.us' } },
  };
  await act(async () =>
    root.render(React.createElement(InboxChatReader, { request: whatsappRequest, sessionKey: 'album', ...callbacks })),
  );
  await act(async () => new Promise((r) => setTimeout(r, 220)));
  // 2 rows: the plain message and 1 album row drawn by its first member.
  expect([...host.querySelectorAll('[data-chat-record]')].map((row) => row.getAttribute('data-chat-record'))).toEqual([
    'before',
    'a1',
  ]);
  const albumRow = seen.messages.filter((p) => p.message.id === 'a1').at(-1);
  expect(albumRow?.album?.members.map((m: ChatMessage) => m.id)).toEqual(['a1', 'a2', 'a3', 'a4']);
  expect(seen.messages.filter((p) => p.message.id === 'before').at(-1)?.album).toBeUndefined();
  // The selected member opens, marks and counts at its album's row.
  expect(mounts.locations[0]).toEqual(expect.objectContaining({ index: 1 }));
  expect(albumRow?.current).toBe(true);
  expect(host.querySelector('[data-inbox-message="a1"] [data-testid="inbox-attention-marker"]')).not.toBeNull();
  expect(callbacks.onDisplayed).toHaveBeenCalledWith('a3');
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { InboxConversationTarget } from '../../../../shared/web/inboxConversations';
import { InboxConversationReader } from './InboxConversationReader';
import { brief, setBriefForTests } from '../../lib/brief.js';

vi.mock('./InboxEmailThreadReader', () => ({
  InboxEmailThreadReader: () => React.createElement('div', { 'data-testid': 'mail-reader' }),
}));
type ChatReaderMockProps = {
  stopRef?: { current: (() => void) | null };
  onConversation?: (opened: { conversation: unknown; threadParent: string | null }) => void;
};
type BoxMockProps = { onFirstEdit?: () => void } & Record<string, unknown>;
const chat = vi.hoisted(() => ({
  stop: null as null | (() => void),
  props: [] as BoxMockProps[],
  reader: [] as unknown[],
}));
vi.mock('./InboxChatReader', async () => {
  const { ReaderReplyContext } = await import('./readerReplyContext');
  return {
    InboxChatReader: (props: ChatReaderMockProps) => {
      chat.reader.push(React.useContext(ReaderReplyContext));
      React.useEffect(() => {
        if (props.stopRef) props.stopRef.current = chat.stop;
        props.onConversation?.({ conversation: slackConversation, threadParent: '1700000000.000100' });
      }, []);
      return React.createElement('div', { 'data-testid': 'chat-reader' });
    },
  };
});
vi.mock('./ReaderReplyBox', () => ({
  ReaderReplyBox: (props: BoxMockProps) => {
    chat.props.push(props);
    return React.createElement('button', { 'data-testid': 'reply-box', onClick: () => props.onFirstEdit?.() });
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const request = { scope: { source: 'gmail' as const }, recordId: 'gmail:1' };
const target: InboxConversationTarget = {
  scope: request.scope,
  conversation: { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 'thread' } },
  key: 'group',
  recordId: request.recordId,
  qualifying: true,
  attention: null,
  latestId: request.recordId,
  previousId: null,
  nextId: null,
  messageCount: 1,
  stars: [],
  starred: false,
};
const slackConversation = vi.hoisted(() => ({
  source: 'slack' as const,
  accountId: 'S',
  nativeConversationId: 'C',
  label: 'general',
  kind: 'channel' as const,
  newest: 1,
  count: 1,
  unread: 0,
  archived: false,
  selected: true,
  unavailable: false,
  enabled: true,
  coverage: null,
}));
let host: HTMLDivElement, root: Root;
const onTarget = vi.fn();
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  onTarget.mockClear();
  setBriefForTests({ onSourceDataChanged: () => () => {} });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it('keeps an unavailable selection honest and recovers from a failed target read on Retry', async () => {
  const resolve = vi
    .fn()
    .mockRejectedValueOnce(Error('reader unavailable'))
    .mockResolvedValueOnce(null)
    .mockResolvedValue(target);
  Object.assign(brief(), { resolveInboxConversationTarget: resolve });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(InboxConversationReader, {
          request,
          onSelect: vi.fn(),
          onTarget,
          onRecord: vi.fn(),
          onDisplayed: vi.fn(),
          onReadChoice: vi.fn(),
        }),
      ),
    ),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Cannot verify this Inbox selection');
  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(host.textContent).toContain('outside the selected Inbox view');
  expect(host.querySelector<HTMLAnchorElement>('a')?.getAttribute('href')).toContain('/content/');
  await act(async () => root.render(null));
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(InboxConversationReader, {
          request,
          onSelect: vi.fn(),
          onTarget,
          onRecord: vi.fn(),
          onDisplayed: vi.fn(),
          onReadChoice: vi.fn(),
        }),
      ),
    ),
  );
  expect(host.querySelector('[data-testid="mail-reader"]')).not.toBeNull();
  expect(resolve).toHaveBeenCalledTimes(3);
});

it('ignores older target replies after rapid A to B to A navigation', async () => {
  const releases: Array<(value: InboxConversationTarget | null) => void> = [];
  const resolve = vi.fn(
    () =>
      new Promise<InboxConversationTarget | null>((release) => {
        releases.push(release);
      }),
  );
  Object.assign(brief(), { resolveInboxConversationTarget: resolve });
  const render = async (recordId: string) =>
    act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(InboxConversationReader, {
            request: { ...request, recordId },
            onSelect: vi.fn(),
            onTarget,
            onRecord: vi.fn(),
            onDisplayed: vi.fn(),
            onReadChoice: vi.fn(),
          }),
        ),
      ),
    );
  await render('gmail:1');
  await render('gmail:2');
  await render('gmail:1');
  expect(resolve).toHaveBeenCalledTimes(3);
  onTarget.mockClear();
  await act(async () => {
    releases[0]!(target);
    releases[1]!({ ...target, recordId: 'gmail:2' });
  });
  expect(onTarget).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="mail-reader"]')).toBeNull();
  await act(async () => releases[2]!(target));
  expect(onTarget).toHaveBeenCalledTimes(1);
  expect(onTarget).toHaveBeenCalledWith(target);
  expect(host.querySelector('[data-testid="mail-reader"]')).not.toBeNull();
});

// Value: protects=the shared live reader ends with the chat reply box, gives its history the reply context, and the
// box's first edit stops the target pin (inbox-conversations "The conversation reader ends with a reply box");
// fails_when=the box is missing, Reply has no context to act on, or typing keeps moving the history;
// why_new=improve-inbox-reply-composers 7.1; seam=mocked chat reader and box
it('a chat conversation ends with the reply box, and its first edit stops the pin', async () => {
  const slackTarget: InboxConversationTarget = {
    ...target,
    scope: { source: 'slack' },
    conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'C' } },
    recordId: 'slack:1',
    latestId: 'slack:1',
  };
  chat.stop = vi.fn();
  chat.props = [];
  chat.reader = [];
  Object.assign(brief(), { resolveInboxConversationTarget: vi.fn(async () => slackTarget) });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(InboxConversationReader, {
          request: { scope: { source: 'slack' }, recordId: 'slack:1' },
          onSelect: vi.fn(),
          onTarget,
          onRecord: vi.fn(),
          onDisplayed: vi.fn(),
          onReadChoice: vi.fn(),
        }),
      ),
    ),
  );
  const layout = host.querySelector('.conversation-source-reader')!;
  expect([...layout.children].map((n) => n.getAttribute('data-testid'))).toEqual(['chat-reader', 'reply-box']);
  expect(chat.props.at(-1)).toMatchObject({
    conversation: slackConversation,
    source: 'slack',
    live: true,
    threadParent: '1700000000.000100',
  });
  const reader = chat.reader.at(-1) as { setChatTarget: unknown; focus: unknown } | null;
  expect(reader?.setChatTarget).toBeTypeOf('function');
  expect(reader?.focus).toBeTypeOf('function');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="reply-box"]')!.click());
  expect(chat.stop).toHaveBeenCalledTimes(1);
});

it('an email thread gets no chat reply box or reply context', async () => {
  chat.props = [];
  Object.assign(brief(), { resolveInboxConversationTarget: vi.fn(async () => target) });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(InboxConversationReader, {
          request,
          onSelect: vi.fn(),
          onTarget,
          onRecord: vi.fn(),
          onDisplayed: vi.fn(),
          onReadChoice: vi.fn(),
        }),
      ),
    ),
  );
  expect(host.querySelector('[data-testid="mail-reader"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="reply-box"]')).toBeNull();
  expect(chat.props).toEqual([]);
});

// Value: protects=a conversation that the new list does not hold stays open in the reader after an Unread or Starred
// toggle (move-unread-starred-to-filters; inbox-filters "A selected item that the new list does not hold SHALL stay
// open in the reader"): the reader resolves under the other list's scope when its own refuses the record;
// fails_when=the reader shows "outside the selected Inbox view" for a record of the other list, or reads the fallback
// although its own scope holds the record; why_new=move-unread-starred-to-filters 3.3
it('resolves under the fallback scope when its own scope does not hold the record', async () => {
  const fallbackScope = { source: 'gmail' as const, mode: 'standard' as const };
  const starredRequest = { scope: { source: 'gmail' as const, view: 'starred' as const }, recordId: 'gmail:1' };
  const resolve = vi.fn(async (asked: { scope: { view?: string } }) =>
    asked.scope.view === 'starred' ? null : { ...target, scope: asked.scope },
  );
  Object.assign(brief(), { resolveInboxConversationTarget: resolve });
  const render = (fallback: typeof fallbackScope | undefined) =>
    act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(InboxConversationReader, {
            request: starredRequest,
            ...(fallback ? { fallbackScope: fallback } : {}),
            onSelect: vi.fn(),
            onTarget,
            onRecord: vi.fn(),
            onDisplayed: vi.fn(),
            onReadChoice: vi.fn(),
          }),
        ),
      ),
    );
  await render(undefined);
  expect(host.textContent).toContain('outside the selected Inbox view');
  await render(fallbackScope);
  expect(host.querySelector('[data-testid="mail-reader"]')).not.toBeNull();
  expect(resolve).toHaveBeenLastCalledWith({ ...starredRequest, scope: fallbackScope });
  expect(onTarget).toHaveBeenLastCalledWith(expect.objectContaining({ scope: fallbackScope }));
  // Its own scope holds the record: the fallback is not read.
  resolve.mockClear();
  resolve.mockImplementation(async (asked) => ({ ...target, scope: asked.scope }));
  await act(async () => root.render(null));
  await render(fallbackScope);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledWith(starredRequest);
});

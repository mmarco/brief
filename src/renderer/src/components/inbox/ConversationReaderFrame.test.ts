// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { ReaderReplyTray } from './ReaderReplyTray';
import { ConversationReaderFrame } from './ConversationReaderFrame';
import { ReaderStarShortcutContext } from './readerMailHeader';
import type { ConversationReaderPort } from './conversationReaderPort';
import type { HeldThreadSelection } from '../../../../shared/web/askThreadReader';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { InboxEmailThreadReader } from './InboxEmailThreadReader';
import { InboxChatReader } from './InboxChatReader';
import { clearInboxWindows } from '../../lib/useInboxWindow';
import { setBriefForTests } from '../../lib/brief';
vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  return {
    Virtuoso: React.forwardRef((p: any, ref: any) => {
      // Virtualizer double accepts heterogeneous reader rows and exposes only the rendered window.
      React.useImperativeHandle(ref, () => ({ scrollToIndex: vi.fn() }));
      return React.createElement(
        'div',
        {},
        p.components?.Header ? React.createElement(p.components.Header) : null,
        p.data.map((item: any, i: number) => React.createElement('div', { key: item.id }, p.itemContent(i, item))), // Virtualizer double accepts heterogeneous reader rows and exposes only the rendered window.
      );
    }),
  };
});
vi.mock('../content-detail/InspectedContentReader', async () => {
  const { MailEnvelope } =
    await vi.importActual<typeof import('../content-detail/MailDetail')>('../content-detail/MailDetail');
  return {
    // The inspection boundary is replaced; the envelope still consumes its real header-ownership context.
    InspectedContentReader: ({ inspection }: any) =>
      React.createElement(
        'div',
        { 'data-body': inspection.detail?.id },
        inspection.detail &&
          React.createElement(MailEnvelope, { participants: inspection.detail.participants ?? [], actions: null }),
      ),
  };
});
vi.mock('../chat/ChatMessageView', () => ({
  ChatMessageView: ({ message }: any) => React.createElement('article', { 'data-chat-record': message.id }, message.id), // Partial reader test double supplies only the fields and callbacks used by this scenario.
}));
vi.mock('../chat/SlackThreadPane', async () => {
  const React = await import('react');
  return {
    SlackThreadPane: ({ history, onClose }: { history: React.ReactNode; onClose: () => void }) =>
      React.createElement(
        'section',
        { className: 'chat-thread-pane' },
        React.createElement('button', { onClick: onClose }, 'Close thread'),
        history,
      ),
  };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  clearInboxWindows();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setBriefForTests({ onSourceDataChanged: () => () => {}, onConnectorStatusChanged: () => () => {} });
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private cb: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.cb([{ target, isIntersecting: true }] as IntersectionObserverEntry[], this as any); // Partial observer double supplies only the callback behavior under test.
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
it('retains shared frame controls and lets nested controls consume Escape', async () => {
  const close = vi.fn(),
    toggle = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'gmail',
        heading: {
          recordId: 'mail',
          title: 'Acme agreement',
          source: 'gmail',
          accountLabel: 'Work account',
          timestamp: 1,
        },
        accountLabel: 'Work account',
        timestamp: 1,
        unread: true,
        onClose: close,
        onToggleRead: toggle,
        children: React.createElement(
          'button',
          { id: 'nested', onKeyDown: (e: React.KeyboardEvent) => e.preventDefault() },
          'Nested',
        ),
      }),
    ),
  );
  expect(host.textContent).toContain('Gmail');
  expect(host.querySelector('h2')?.textContent).toBe('Acme agreement');
  // The source line comes first, then the subject (compact-inbox-density-and-controls D9).
  expect(host.textContent!.indexOf('Gmail')).toBeLessThan(host.textContent!.indexOf('Acme agreement'));
  expect(host.textContent).toContain('Work account');
  expect(host.querySelector('time')?.textContent).toBeTruthy();
  expect(host.querySelector('[data-testid="inbox-toggle-read"]')).toBeNull();
  expect(toggle).not.toHaveBeenCalled();
  await act(async () =>
    host
      .querySelector('#nested')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  );
  expect(close).not.toHaveBeenCalled();
  await act(async () =>
    host
      .querySelector('section')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  );
  expect(close).toHaveBeenCalledOnce();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-close-reader"]')!.click());
  expect(close).toHaveBeenCalledTimes(2);
});
// spec: inbox-conversations "Mail and chat use compact source-specific headers" (compact-inbox-density-and-controls D9);
// fails_when=the mail header puts the subject before the source line, the star off the subject line, the history
// slot below the envelope, or gives a chat reader a history slot or an envelope.
it('orders the mail header as source line, subject line, history slot, rule, sender line', async () => {
  const mail = {
    participants: [
      { role: 'sender' as const, address: 'anna@example.com', name: 'Anna Lindqvist', contact: null },
      { role: 'to' as const, address: 'me@example.com', name: 'Me', contact: null },
    ],
    accountAddress: 'me@example.com',
  };
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'gmail',
        heading: {
          recordId: 'mail',
          title: 'Q3 pricing review',
          source: 'gmail',
          accountLabel: 'Work',
          timestamp: 1,
          mail,
        },
        accountLabel: 'Work',
        timestamp: 1,
        onClose: vi.fn(),
        actions: React.createElement('button', { 'data-testid': 'frame-star' }, 'Star'),
        layout: { expanded: false, onToggleExpanded: vi.fn() },
        children: null,
      }),
    ),
  );
  const bar = host.querySelector('[data-testid="inbox-reader-bar"]')!;
  const [sourceLine, titleLine, history, rule, senderLine, ...rest] = [...bar.children];
  expect(rest).toEqual([]);
  expect(sourceLine!.textContent).toContain('Gmail');
  expect(sourceLine!.textContent).toContain('Work');
  expect(sourceLine!.querySelector('[aria-label="Expand reader"]')).not.toBeNull();
  expect(sourceLine!.querySelector('[data-testid="inbox-close-reader"]')).not.toBeNull();
  expect(titleLine!.querySelector('h2')?.textContent).toBe('Q3 pricing review');
  // The title line holds the title only; the frame draws a host's control on the first line for any source
  // (unify-inbox-reader-headers D2). Inbox passes no conversation star for mail (D3).
  expect(titleLine!.children).toHaveLength(1);
  expect(sourceLine!.querySelector('[data-testid="frame-star"]')).not.toBeNull();
  expect(sourceLine!.querySelector('time')).not.toBeNull();
  expect(history!.getAttribute('data-testid')).toBe('reader-mail-history');
  expect(rule!.classList.contains('reader-pane-rule')).toBe(true);
  // The sender line: the envelope, then the selected message's actions at its end. The date is on the first line.
  expect(senderLine!.classList.contains('reader-pane-envelope-line')).toBe(true);
  const envelope = senderLine!.firstElementChild!;
  expect(envelope.getAttribute('data-testid')).toBe('reader-mail-envelope');
  expect(envelope.querySelector('strong')?.textContent).toBe('Anna Lindqvist');
  expect(envelope.querySelector('[aria-label="Message details"]')).not.toBeNull();
  expect(envelope.querySelector('time')).toBeNull();
  expect(senderLine!.lastElementChild?.classList.contains('reader-pane-mail-actions')).toBe(true);
  // A chat reader keeps its star beside the source facts and has no history slot, rule or envelope.
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'slack',
        heading: { recordId: 'chat', title: '#general', source: 'slack', accountLabel: 'Acme', timestamp: 1 },
        onClose: vi.fn(),
        actions: React.createElement('button', { 'data-testid': 'frame-star' }, 'Star'),
        children: null,
      }),
    ),
  );
  expect(host.querySelector('.reader-pane-end [data-testid="frame-star"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="reader-mail-history"]')).toBeNull();
  expect(host.querySelector('.reader-pane-rule')).toBeNull();
  expect(host.querySelector('[data-testid="reader-mail-envelope"]')).toBeNull();
});
it('shows Messages service and conversation context without replacing the account identity', async () => {
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'imessage',
        heading: { recordId: 'message', title: 'Jonas Berg', source: 'imessage', accountLabel: null, timestamp: 1 },
        accountLabel: 'Messages fixture',
        conversationKind: 'direct',
        onClose: vi.fn(),
        children: null,
      }),
    ),
  );
  const source = host.querySelector('.brief-inbox__reader-source');
  expect(source?.textContent).toBe('Messages · iMessage · Direct conversation');
  expect(source?.getAttribute('title')).toBe('Messages fixture');
  expect(host.querySelector('.reader-pane--messages')).not.toBeNull();
});
it('keeps Inbox stars beside source facts without a header read toggle and closes a headless reader on Escape', async () => {
  const close = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'slack',
        timestamp: 1,
        unread: false,
        onClose: close,
        onToggleRead: () => {},
        actions: React.createElement('button', { 'data-testid': 'frame-star' }, 'Star'),
        children: null,
      }),
    ),
  );
  const buttons = [...host.querySelectorAll('.brief-inbox__reader-actions button')].map((b) =>
    b.getAttribute('data-testid'),
  );
  expect(buttons).toEqual(['inbox-close-reader']);
  expect(host.querySelector('.reader-pane-end [data-testid="frame-star"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="inbox-toggle-read"]')).toBeNull();
  // A local draft has its own head (readerOpen false) and still closes on Escape.
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        readerOpen: false,
        closeOnEscape: true,
        onClose: close,
        children: React.createElement('div', { id: 'draft' }, 'Draft'),
      }),
    ),
  );
  expect(host.querySelector('[data-testid="inbox-reader-bar"]')).toBeNull();
  await act(async () =>
    host
      .querySelector('#draft')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  );
  expect(close).toHaveBeenCalledOnce();
  // Closed and not closable: Escape does nothing.
  await act(async () =>
    root.render(React.createElement(ConversationReaderFrame, { readerOpen: false, onClose: close, children: null })),
  );
  await act(async () =>
    host
      .querySelector('section')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  );
  expect(close).toHaveBeenCalledOnce();
});
const selection: HeldThreadSelection = {
  recordId: 'selected',
  conversation: { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 'T' } },
};
const callbacks = { onRecord: vi.fn(), onDisplayed: vi.fn(), onReadChoice: vi.fn() };
it('keeps message parties in a headless reader even when it publishes a heading', async () => {
  const p = port(['selected']);
  await act(async () =>
    root.render(
      React.createElement(InboxEmailThreadReader, {
        selection,
        port: p,
        ...callbacks,
        onHeading: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('[aria-label="Message parties"]')).not.toBeNull();
});
it('anchors an exact native reply through the shared port', async () => {
  const readChat = vi.fn(async (window: any) => {
    // Partial reader test double supplies only the fields and callbacks used by this scenario.
    const id = window.parentId ? 'reply' : 'root';
    return {
      history: {
        messages: [
          {
            id,
            nativeId: id,
            timestamp: 1,
            direction: 'incoming',
            context: 'work',
            preview: id,
            bodyMd: id,
            deleted: false,
            unread: true,
            who: null,
            parentId: window.parentId ?? null,
            replyCount: 1,
            detail: null,
            conversation: { source: 'slack', accountId: 'S', nativeConversationId: 'C' },
          },
        ],
        total: 1,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
        conversation: {
          source: 'slack',
          accountId: 'S',
          nativeConversationId: 'C',
          kind: 'channel',
          label: 'channel',
          coverage: null,
        },
      },
      anchorId: 'root',
      discussion: { originalId: 'root', parentId: 'root' },
      replies: window.parentId ? {} : { root: { held: 1, reported: 1, incomplete: false } },
    } as any; // Partial reader test double supplies only the fields and callbacks used by this scenario.
  });
  const chatSelection: HeldThreadSelection = {
    recordId: 'reply',
    conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'C' } },
  };
  await act(async () =>
    root.render(
      React.createElement(InboxChatReader, {
        selection: chatSelection,
        port: { readChat, readEmail: vi.fn(), inspect: vi.fn() },
        sessionKey: 'ask:reply',
        ...callbacks,
      }),
    ),
  );
  expect(readChat).toHaveBeenCalledWith(expect.objectContaining({ parentId: 'root', limit: 25 }), 'foreground');
  expect(host.querySelector('[data-chat-record="reply"]')).toBeTruthy();
  expect(callbacks.onRecord).toHaveBeenCalledWith(expect.objectContaining({ id: 'reply' }));
});
function port(ids: string[]) {
  const rows: InspectionItem[] = ids.map((id) => ({
    id,
    source: 'gmail',
    accountId: 'G',
    title: id,
    preview: id,
    from: 'sender',
    timestamp: 1,
    context: 'work',
    unread: true,
  }));
  return {
    readChat: vi.fn(),
    readEmail: vi.fn(async () => ({ rows, total: rows.length, olderCursor: null, newerCursor: null })),
    inspect: vi.fn(async (id) => ({ id, source: 'gmail', accountId: 'G', attachments: [], enabled: true }) as any), // Partial reader test double supplies only the fields and callbacks used by this scenario.
  } satisfies ConversationReaderPort;
}
it('uses one mail header and a compact history disclosure without a selected-message action band', async () => {
  const p = port(['before', 'selected', 'after']);
  const heading = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'gmail',
        heading: { recordId: 'selected', title: 'Selected subject', source: 'gmail', accountLabel: null, timestamp: 1 },
        onClose: vi.fn(),
        children: React.createElement(InboxEmailThreadReader, {
          selection,
          port: p,
          sessionKey: 'compact-history',
          ...callbacks,
          onHeading: heading,
        }),
      }),
    ),
  );
  const bar = host.querySelector('[data-testid="inbox-reader-bar"]')!;
  expect(bar.querySelector('[aria-label="Message actions"]')).not.toBeNull();
  expect(host.querySelector('[data-inbox-email="selected"] .inbox-email__header')).toBeNull();
  expect(host.querySelector('[data-inbox-email="before"]')).toBeNull();
  expect(host.querySelector('[data-inbox-email="after"]')).toBeNull();
  expect(host.textContent).toContain('2 other messages');
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected']);
  const body = host.querySelector('[data-body="selected"]');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Show 2 other messages"]')!.click());
  expect(host.querySelector('[data-inbox-email="before"] .inbox-email-toggle')).not.toBeNull();
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected']);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-inbox-email="before"] .inbox-email-toggle')!.click(),
  );
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected', 'before']);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Hide 2 other messages"]')!.click());
  expect(host.querySelector('[data-body="selected"]')).toBe(body);
  expect(host.querySelector('[data-inbox-email="before"]')).toBeNull();
});
it('expands only the selected email body through its authorized port', async () => {
  const p = port(['before', 'selected', 'after']);
  callbacks.onDisplayed.mockClear();
  await act(async () =>
    root.render(
      React.createElement(InboxEmailThreadReader, { selection, port: p, sessionKey: 'ask:one', ...callbacks }),
    ),
  );
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected']);
  expect(host.querySelector('.inbox-email-history__heading')).toBeNull();
  expect(callbacks.onDisplayed).toHaveBeenCalledWith('selected');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.inbox-email-toggle')[0]!.click());
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected', 'before']);
  expect(host.querySelector('[data-body="after"]')).toBeNull();
  expect(callbacks.onDisplayed).not.toHaveBeenCalledWith('before');
  expect(callbacks.onDisplayed).not.toHaveBeenCalledWith('after');
});
it('separates Ask and Inbox cached windows for identical native identities', async () => {
  const inbox = port(['inbox-only', 'selected']),
    ask = port(['selected', 'ask-only']);
  const open = async (sessionKey: string, p: ConversationReaderPort) =>
    act(async () =>
      root.render(React.createElement(InboxEmailThreadReader, { selection, port: p, sessionKey, ...callbacks })),
    );
  await open('inbox:one', inbox);
  await act(async () => root.render(null));
  await open('ask:one', ask);
  expect(host.textContent).toContain('ask-only');
  expect(host.textContent).not.toContain('inbox-only');
  await act(async () => root.render(null));
  await open('inbox:one', inbox);
  expect(host.textContent).toContain('inbox-only');
  expect(host.textContent).not.toContain('ask-only');
});

it('restores width before closing, preserves its child, and respects rich editors and portalled popups', async () => {
  const close = vi.fn(),
    toggle = vi.fn();
  const child = React.createElement(
    'article',
    { id: 'same-reader' },
    React.createElement('div', { contentEditable: true, suppressContentEditableWarning: true }, 'Rich draft'),
  );
  const render = (expanded: boolean) =>
    act(async () =>
      root.render(
        React.createElement(ConversationReaderFrame, {
          source: 'slack',
          onClose: close,
          children: child,
          layout: { expanded, onToggleExpanded: toggle },
        }),
      ),
    );
  await render(false);
  const reader = host.querySelector('#same-reader');
  expect(host.querySelector('[aria-label="Expand reader"]')).not.toBeNull();
  await render(true);
  expect(host.querySelector('#same-reader')).toBe(reader);
  expect(host.querySelector('[aria-label="Restore split view"]')).not.toBeNull();
  const escape = (node: Element) =>
    act(() => {
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
  escape(host.querySelector('[contenteditable]')!);
  expect(toggle).not.toHaveBeenCalled();
  const popup = document.createElement('div');
  popup.setAttribute('role', 'menu');
  document.body.append(popup);
  escape(host.querySelector('section')!);
  expect(toggle).not.toHaveBeenCalled();
  popup.remove();
  escape(host.querySelector('section')!);
  expect(toggle).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  await render(false);
  escape(host.querySelector('section')!);
  expect(close).toHaveBeenCalledOnce();
});

it('publishes selected mail facts without inspecting collapsed or newer reply targets', async () => {
  const p = port(['before', 'selected', 'after']);
  p.inspect.mockImplementation(
    async (id) =>
      ({
        id,
        source: 'gmail',
        accountId: 'G',
        attachments: [],
        enabled: true,
        participants: [{ role: 'sender', address: `${id}@example.com`, name: id, contact: null }],
        accountAddress: 'self@example.com',
      }) as any,
  ); // This port double supplies only inspected header facts.
  const heading = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(InboxEmailThreadReader, {
        selection,
        port: p,
        sessionKey: 'heading',
        ...callbacks,
        onHeading: heading,
      }),
    ),
  );
  expect(heading.mock.calls.at(-1)?.[0]).toMatchObject({
    recordId: 'selected',
    mail: { participants: [expect.objectContaining({ address: 'selected@example.com' })] },
  });
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected']);
  await act(async () => host.querySelectorAll<HTMLButtonElement>('.inbox-email-toggle')[2]!.click());
  expect(heading.mock.calls.at(-1)?.[0].recordId).toBe('selected');
  expect(heading.mock.calls.at(-1)?.[0].mail.participants[0].address).toBe('selected@example.com');
});

it('collapses the open tray before restoring width when Escape starts in the header', async () => {
  const close = vi.fn(),
    toggle = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'slack',
        onClose: close,
        layout: { expanded: true, onToggleExpanded: toggle },
        children: React.createElement(ReaderReplyTray, {
          label: 'Reply',
          presentation: { hasDraft: false, statusText: null, blockingError: null },
          children: React.createElement('textarea'),
        }),
      }),
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="reader-reply-opener"]')!.click());
  await act(async () =>
    host
      .querySelector('[data-testid="inbox-reader-bar"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  );
  expect(host.querySelector<HTMLElement>('[data-testid="reader-reply-editor"]')!.hidden).toBe(true);
  expect(toggle).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

// spec: inbox-conversations "Disclosure does not load bodies" (compact-inbox-density-and-controls D9); fails_when=the
// disclosure renders outside the header's history slot, starts open, or Show reads another message's detail.
it('puts a collapsed history disclosure in the header slot that reads no other message', async () => {
  const p = port(['first', 'second', 'selected']);
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'gmail',
        heading: {
          recordId: 'selected',
          title: 'Q3 pricing review',
          source: 'gmail',
          accountLabel: null,
          timestamp: 1,
        },
        onClose: vi.fn(),
        children: React.createElement(InboxEmailThreadReader, {
          selection,
          port: p,
          sessionKey: 'history-slot',
          ...callbacks,
          onHeading: vi.fn(),
        }),
      }),
    ),
  );
  const slot = host.querySelector('[data-testid="inbox-reader-bar"] [data-testid="reader-mail-history"]')!;
  const toggle = slot.querySelector<HTMLButtonElement>('[data-mail-history-toggle]')!;
  expect(slot.textContent).toContain('2 earlier messages');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-testid="inbox-email-history"] [data-mail-history-toggle]')).toBeNull();
  expect(host.querySelectorAll('[data-inbox-email]')).toHaveLength(1);
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected']);
  await act(async () => toggle.click());
  expect(slot.querySelector('[data-mail-history-toggle]')?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelectorAll('[data-inbox-email]')).toHaveLength(3);
  expect(host.querySelector('[data-inbox-email="selected"] [data-body="selected"]')).not.toBeNull();
  expect(p.inspect.mock.calls.map(([id]) => id)).toEqual(['selected']);
});

for (const [ids, label] of [
  [['before', 'selected'], '1 earlier message'],
  [['selected', 'after'], '1 later message'],
  [['before', 'selected', 'after'], '2 other messages'],
] as const)
  it(`names ${label} truthfully in the compact history strip`, async () => {
    const p = port([...ids]);
    await act(async () =>
      root.render(
        React.createElement(ConversationReaderFrame, {
          source: 'gmail',
          onClose: vi.fn(),
          children: React.createElement(InboxEmailThreadReader, {
            selection,
            port: p,
            ...callbacks,
            onHeading: vi.fn(),
          }),
        }),
      ),
    );
    expect(
      host.querySelector('[data-testid="reader-mail-history"] [data-mail-history-toggle]')?.getAttribute('aria-label'),
    ).toBe(`Show ${label}`);
    expect(host.querySelectorAll('[data-inbox-email]')).toHaveLength(1);
  });

// Value: protects=every source uses one first line: date, link slot, star, Expand, Close, in that order
// (unify-inbox-reader-headers D2; inbox-conversations "The reader header has one layout for every source");
// fails_when=a source hides the date, or the star or the link moves to another line; why_new=the frame placed the
// date, the link and the star by source.
it.each(['gmail', 'slack', 'whatsapp', 'imessage', 'apple-notes'] as const)(
  'orders the end of the first line the same way for %s',
  async (source) => {
    await act(async () =>
      root.render(
        React.createElement(ConversationReaderFrame, {
          source,
          heading: { recordId: 'r', title: 'Title', source, accountLabel: 'Account', timestamp: 86_400_000 },
          accountLabel: 'Account',
          timestamp: 86_400_000,
          onClose: () => {},
          actions: React.createElement('button', { 'data-testid': 'star' }, 'Star'),
          layout: { expanded: false, onToggleExpanded: () => {} },
          children: null,
        }),
      ),
    );
    const end = host.querySelector('[data-testid="reader-header-end"]')!;
    expect(end.closest('.reader-pane-source-line')).not.toBeNull();
    const order = [...end.children].map(
      (child) => (child as HTMLElement).dataset.testid ?? child.tagName.toLowerCase(),
    );
    expect(order).toEqual(['time', 'reader-source-link', 'star', 'reader-pane-controls']);
    const controls = [...end.querySelectorAll('[data-testid="reader-pane-controls"] button')].map((button) =>
      button.getAttribute('aria-label'),
    );
    expect(controls).toEqual(['Expand reader', 'Close reader']);
    // The title line holds the title only.
    expect(host.querySelector('.reader-pane-title-line')!.children).toHaveLength(1);
  },
);

it('shows no date for a record with no date, and keeps the order of the other items', async () => {
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'slack',
        heading: { recordId: 'r', title: 'Title', source: 'slack', accountLabel: 'Account', timestamp: null },
        accountLabel: 'Account',
        timestamp: null,
        onClose: () => {},
        children: null,
      }),
    ),
  );
  const end = host.querySelector('[data-testid="reader-header-end"]')!;
  expect(end.querySelector('time')).toBeNull();
  expect([...end.children].map((child) => (child as HTMLElement).dataset.testid)).toEqual([
    'reader-source-link',
    'reader-pane-controls',
  ]);
});

// Value: protects=only a host that asks (Inbox) lets S star the selected mail message; the Assistant, Contact and
// Knowledge frames leave the key alone, so a hidden or second pane never stars a message (unify-inbox-reader-headers
// D3, review finding); fails_when=the frame turns the shortcut on by default; why_new=every compact frame took S.
it.each([
  [true, true],
  [false, false],
  [undefined, false],
])('offers the star shortcut to its reader only when the host asks: %s', async (starShortcut, expected) => {
  let seen: boolean | null = null;
  const Probe = (): null => {
    seen = React.useContext(ReaderStarShortcutContext);
    return null;
  };
  await act(async () =>
    root.render(
      React.createElement(ConversationReaderFrame, {
        source: 'gmail',
        onClose: () => {},
        starShortcut,
        children: React.createElement(Probe),
      }),
    ),
  );
  expect(seen).toBe(expected);
});

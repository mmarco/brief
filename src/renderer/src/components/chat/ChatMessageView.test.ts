// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../../../shared/web/chat';
import { ChatMessageView } from './ChatMessageView';
import presentation from './__fixtures__/presentation.json';
import { setBriefForTests } from '../../lib/brief.js';
import { resetMessageReactionsForTests } from '../../lib/useMessageReaction';
import type { SlackDetail, WhatsappDetail } from '../../../../shared/web/sourceInspection';
const chatRefresh = vi.hoisted(() => vi.fn());
vi.mock('../../lib/chatState', () => ({ useOptionalChatState: () => ({ refresh: chatRefresh }) }));
vi.mock('../content-detail/ContentMedia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../content-detail/ContentMedia')>()),
  ContentMedia: () => null,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());
it('keeps record actions and assistive attribution for compact continuations and outgoing bubbles', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  const message = {
    id: 'm',
    nativeId: '1',
    parentId: null,
    timestamp: Date.UTC(2026, 9, 1),
    direction: 'incoming',
    conversation: { source: 'slack', accountId: 'a', nativeConversationId: 'c' },
    detail: null,
    who: null,
    bodyMd: 'Hello',
    preview: 'Hello',
    context: 'work',
    abbreviated: false,
    unread: false,
    replyCount: 0,
    deleted: false,
  } as ChatMessage;
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatMessageView, { message, runPosition: 'middle', actionLayout: 'inbox' }),
      ),
    ),
  );
  expect(host.querySelector('article')?.className).toContain('chat-message--middle');
  expect(host.querySelector('article')?.className).toContain('chat-message--slack');
  expect(host.querySelector('header strong')?.className).toContain('brief-visually-hidden');
  expect(host.querySelector('header + .chat-message__bubble + .chat-message-actions')).not.toBeNull();
  expect(host.querySelector('[aria-label="Mark unread"]')).not.toBeNull();
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatMessageView, {
          message: {
            ...message,
            conversation: { ...message.conversation, source: 'imessage' },
            direction: 'outgoing',
            deleted: true,
            // The reader sends no body for a message whose text Brief never kept (retain-deleted-source-records).
            bodyMd: null,
            preview: '',
          },
        }),
      ),
    ),
  );
  expect(host.querySelector('article')?.className).toContain('chat-message--outgoing');
  expect(host.textContent).toContain('Me');
  expect(host.textContent).not.toContain('Hello');
  expect(host.textContent).toContain('Deleted at source');
  expect(host.textContent).toContain('Brief had not kept its text or files');
  const bubble = host.querySelector('.chat-message__bubble');
  expect(bubble).not.toBeNull();
  expect(bubble?.querySelector('header, time, .chat-message-actions')).toBeNull();
  expect(host.querySelector('.chat-message__time')).not.toBeNull();
  await act(async () => root.unmount());
});

it('keeps Inbox attachment-only messages under the sender with their actions available', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const message = { ...(presentation.slack as ChatMessage), bodyMd: null };
  try {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ChatMessageView, { message, inboxContext: true, actionLayout: 'inbox' }),
        ),
      ),
    );
    const body = host.querySelector('header + .chat-message__bubble');
    expect(body?.querySelector('[data-testid="slack-files"]')?.textContent).toContain('actual.png');
    expect(body?.nextElementSibling?.getAttribute('aria-label')).toBe('Message actions');
  } finally {
    await act(async () => root.unmount());
  }
});

it('opens the exact Slack record from a separate held reply summary', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const opened: Array<[string, HTMLButtonElement]> = [];
  const message = { ...(presentation.slack as ChatMessage), id: 'exact-record', replyCount: 2 };
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatMessageView, {
          message,
          displayed: false,
          threadSummary: { held: 2, people: ['Ana', 'Me'], lastReplyAt: message.timestamp + 60_000 },
          onOpenThread: (id, trigger) => opened.push([id, trigger]),
        }),
      ),
    ),
  );
  const summary = host.querySelector<HTMLButtonElement>('.chat-message__thread-summary');
  expect(summary?.textContent).toContain('2 replies');
  expect(summary?.getAttribute('aria-label')).toContain('Ana');
  expect(summary?.getAttribute('aria-label')).toContain('Last reply');
  expect(summary?.querySelectorAll('.chat-message__thread-people .avatar')).toHaveLength(2);
  expect(summary?.querySelector('time')).not.toBeNull();
  expect(summary?.closest('.chat-reactions')).toBeNull();
  expect(host.querySelector('.chat-message-actions')).not.toBeNull();
  await act(async () => summary?.click());
  expect(opened).toEqual([['exact-record', summary]]);
  await act(async () => root.unmount());
});

it('shows one final timestamp per bubble run and retains source flags outside hidden attribution', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  const base = presentation.whatsapp as ChatMessage;
  const detail = base.detail!;
  if (detail.source !== 'whatsapp') throw new Error('Expected WhatsApp fixture');
  const message: ChatMessage = {
    ...base,
    direction: 'outgoing',
    detail: { ...detail, editedAt: base.timestamp, forwarded: true },
  };
  for (const runPosition of ['first', 'middle', 'last'] as const) {
    await act(async () =>
      root.render(
        React.createElement(MemoryRouter, null, React.createElement(ChatMessageView, { message, runPosition })),
      ),
    );
    expect(host.querySelectorAll('.chat-message__time')).toHaveLength(runPosition === 'last' ? 1 : 0);
    const flags = host.querySelector('.chat-message__flags')!;
    expect(flags.textContent).toContain('Edited');
    expect(flags.textContent).toContain('Forwarded');
    expect(flags.closest('header, .brief-visually-hidden')).toBeNull();
  }
  await act(async () => root.unmount());
});

it.each(['slack', 'imessage'] as const)(
  'keeps each held %s reader reply attributable and its body first',
  async (source) => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const message = { ...(presentation[source] as ChatMessage), detail: null, bodyMd: 'Held reply text' };
    try {
      await act(async () =>
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(ChatMessageView, {
              message,
              inThread: true,
              inboxContext: true,
              actionLayout: 'inbox',
              runPosition: 'middle',
            }),
          ),
        ),
      );
      const article = host.querySelector('article')!;
      const header = article.querySelector('header')!;
      const body = article.querySelector('.chat-message__bubble')!;
      const actions = article.querySelector('.chat-message-actions')!;
      expect(article.querySelector('.chat-message__avatar .avatar')).not.toBeNull();
      expect(header.querySelector('strong')?.classList.contains('brief-visually-hidden')).toBe(false);
      expect(header.querySelector('time')?.dateTime).toBe(new Date(message.timestamp).toISOString());
      expect(article.querySelectorAll('time')).toHaveLength(1);
      expect(body.textContent).toContain('Held reply text');
      expect(body.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      await act(async () => root.unmount());
    }
  },
);

// Value: protects=truthful copy for a message deleted at source; fails_when=a retained message claims its text is
// unavailable, or a pre-upgrade tombstone shows text it never had; seam=ChatMessageView with reader-shaped messages.
it('shows the text Brief kept for a message deleted at source, labelled, instead of claiming it is unavailable', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatMessageView, {
          message: {
            ...(presentation.whatsapp as ChatMessage),
            deleted: true,
            bodyMd: 'Kept retained words',
            preview: 'Kept retained words',
            detail: null,
          },
        }),
      ),
    ),
  );
  expect(host.textContent).toContain('Deleted at source');
  expect(host.textContent).toContain('Kept retained words');
  expect(host.textContent).not.toContain('unavailable');
  await act(async () => root.unmount());
});

// Value: protects=the chat rhythm of a body list and quote without touching reactions or nested lists; fails_when=a chat list rule also matches `ul.chat-reactions` or `li > ul`; why_new=preserve-source-formatting review 2; seam=chat.css
it('gives a body list and quote the 8px rhythm and keeps the reaction and nested list margins', () => {
  const style = document.createElement('style');
  style.textContent = ['markdown.css', 'chat.css', 'source-readers.css']
    .map((name) => readFileSync(`src/renderer/src/styles/${name}`, 'utf8'))
    .join('\n');
  document.head.append(style);
  const host = document.createElement('div');
  host.className = 'brief-theme';
  host.innerHTML =
    '<article class="chat-message"><div class="chat-message__content"><section class="content-body">' +
    '<div class="markdown-viewer"><p>text</p><ul><li>a<ul><li>b</li></ul></li></ul><blockquote><p>q</p></blockquote><p>end</p></div>' +
    '</section><ul class="chat-reactions"><li>x</li></ul></div></article>';
  document.body.append(host);
  try {
    const margins = (selector: string) => {
      const computed = getComputedStyle(host.querySelector(selector)!);
      return [computed.marginTop, computed.marginBottom];
    };
    expect(margins('.markdown-viewer > ul')).toEqual(['0px', '8px']);
    expect(margins('.markdown-viewer > blockquote')).toEqual(['12px', '8px']);
    expect(margins('.chat-reactions')[0]).toBe('8px');
    // jsdom does not resolve `margin-block`, so the nested list is checked by rule:
    // no chat.css rule may set its margin over markdown.css's `li > :where(ul, ol)`.
    const chat = new CSSStyleSheet();
    chat.replaceSync(readFileSync('src/renderer/src/styles/chat.css', 'utf8'));
    const nested = host.querySelector('.markdown-viewer li > ul')!;
    const chatMargins = [...chat.cssRules]
      .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && /margin/.test(rule.style.cssText))
      .filter((rule) => nested.matches(rule.selectorText))
      .map((rule) => rule.selectorText);
    expect(chatMargins).toEqual([]);
  } finally {
    host.remove();
    style.remove();
  }
});

// Value: protects=a chat body read by its source's rules (preserve-source-formatting 4.3); fails_when=ChatMessageView
// shows a Slack, iMessage or retained WhatsApp body as standard Markdown, or needs the detail to name the dialect;
// seam=ChatMessageView with fixture-shaped messages.
async function renderMessage(message: ChatMessage): Promise<{ host: HTMLDivElement; done: () => Promise<void> }> {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () =>
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatMessageView, { message }))),
  );
  return { host, done: async () => act(async () => root.unmount()) };
}

it('shows a Slack nested list with or without the detail', async () => {
  const slack = presentation.slack as ChatMessage;
  // No files: the fixture's files open on mount, which needs the preload bridge.
  const withDetail = slack.detail ? { ...slack.detail, attachments: [] } : null;
  for (const detail of [withDetail, null]) {
    const { host, done } = await renderMessage({ ...slack, detail, bodyMd: '• a\n    ◦ b' });
    expect(host.querySelector('.chat-message__bubble ul ul li')?.textContent).toBe('b');
    await done();
  }
});

it('shows an iMessage body as typed, one line per line', async () => {
  const { host, done } = await renderMessage({ ...(presentation.imessage as ChatMessage), bodyMd: '# hi\nthere' });
  const body = host.querySelector('[data-testid="content-body-md"]')!;
  expect(body.querySelector('h1')).toBeNull();
  expect(body.querySelectorAll('br')).toHaveLength(1);
  expect(body.textContent).toContain('# hi');
  await done();
});

it('reads the retained text of a deleted WhatsApp message with WhatsApp marks', async () => {
  const { host, done } = await renderMessage({
    ...(presentation.whatsapp as ChatMessage),
    deleted: true,
    bodyMd: '*hi*',
    preview: 'hi',
    detail: null,
  });
  expect(host.querySelector('[data-testid="content-body-md"] strong')?.textContent).toBe('hi');
  await done();
});

// add-slack-custom-emoji-images D6: Chat, the Chat thread pane and the Inbox reader show a message through this view.
it('shows a saved custom emoji as an image in a Slack message body and on its reaction chip', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  const base = presentation.slack as ChatMessage;
  const detail = base.detail!;
  if (detail.source !== 'slack') throw new Error('Expected Slack fixture');
  const image = '0123456789abcdef0123456789abcdef';
  const message: ChatMessage = {
    ...base,
    bodyMd: 'Nice :chef-kiss: :unknown-one:',
    detail: {
      ...detail,
      emoji: { 'chef-kiss': { image, animated: false } },
      attachments: [],
      reactions: [
        { emoji: 'chef-kiss', count: 2, self: true, by: ['Avery Chen'] },
        { emoji: 'tada', count: 1, self: false, by: [] },
      ],
    },
  };
  await act(async () =>
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatMessageView, { message }))),
  );
  expect(host.querySelector('.markdown-viewer img.markdown-emoji')?.getAttribute('src')).toBe(
    `brief-emoji://e/${image}`,
  );
  expect(host.querySelector('.markdown-viewer')?.textContent).toBe('Nice  :unknown-one:');
  const chips = [...host.querySelectorAll('.chat-reactions li')];
  expect(chips[0]?.querySelector('img.reaction-emoji')?.getAttribute('alt')).toBe(':chef-kiss:');
  expect(chips[0]?.textContent?.trim()).toBe('2');
  expect(chips[1]?.textContent).toBe('🎉 1');
  await act(async () => root.unmount());
});

it('groups native reactions by emoji and reveals only the people for the focused chip', async () => {
  const base = presentation.imessage as ChatMessage;
  const detail = base.detail;
  if (detail?.source !== 'imessage') throw new Error('Expected iMessage fixture');
  const reaction = { type: 'love', emoji: '❤️', direction: 'incoming', contact: null, timestamp: 1 } as const;
  const { host, done } = await renderMessage({
    ...base,
    detail: {
      ...detail,
      attachments: [],
      reactions: [
        { ...reaction, sender: 'Avery Chen' },
        { ...reaction, sender: 'Jordan Lee' },
        { ...reaction, type: 'like', emoji: '👍', sender: 'Casey Morris' },
      ],
    },
  });
  document.body.append(host);
  try {
    const chips = [...host.querySelectorAll<HTMLButtonElement>('.chat-reactions button')];
    expect(chips.map((chip) => chip.textContent)).toEqual(['❤️ 2', '👍 1']);
    expect(host.textContent).not.toContain('Avery Chen');
    await act(async () => chips[0]?.focus());
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toBe('Avery Chen and Jordan Lee');
    expect(document.querySelector('.message-reaction-tooltip__names')?.textContent).toBe('Avery Chen and Jordan Lee');
  } finally {
    await done();
    host.remove();
  }
});

it('uses the Slack total when some of the people who reacted are unavailable', async () => {
  const base = presentation.slack as ChatMessage;
  const detail = base.detail;
  if (detail?.source !== 'slack') throw new Error('Expected Slack fixture');
  const { host, done } = await renderMessage({
    ...base,
    detail: {
      ...detail,
      attachments: [],
      reactions: [{ emoji: 'bus', count: 3, self: true, by: ['Avery Chen'] }],
    },
  });
  document.body.append(host);
  try {
    const chip = host.querySelector<HTMLButtonElement>('.chat-reactions button');
    expect(chip?.textContent).toBe('🚌 3');
    await act(async () => chip?.focus());
    const tooltip = document.querySelector('[role="tooltip"]');
    expect(tooltip?.textContent).toBe('You and Avery Chen. 1 name unavailable');
  } finally {
    await done();
    host.remove();
  }
});

it('uses Slack identity evidence without adding anyone beyond its reported total', async () => {
  const base = presentation.slack as ChatMessage;
  const detail = base.detail;
  if (detail?.source !== 'slack') throw new Error('Expected Slack fixture');
  const { host, done } = await renderMessage({
    ...base,
    detail: {
      ...detail,
      attachments: [],
      reactions: [
        { emoji: 'bus', count: 2, self: true, by: ['Avery Chen', 'Jordan Lee'] },
        { emoji: 'tada', count: 1, self: false, by: ['You'] },
      ],
    },
  });
  document.body.append(host);
  try {
    const [bus, celebration] = host.querySelectorAll<HTMLButtonElement>('.chat-reactions button');
    await act(async () => bus?.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Avery Chen and Jordan Lee');
    expect(celebration?.hasAttribute('data-self')).toBe(false);
    await act(async () => celebration?.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('You');
  } finally {
    await done();
    host.remove();
  }
});

it('uses the WhatsApp self flag when showing reaction attribution', async () => {
  const base = presentation.whatsapp as ChatMessage;
  const detail = base.detail;
  if (detail?.source !== 'whatsapp') throw new Error('Expected WhatsApp fixture');
  const { host, done } = await renderMessage({
    ...base,
    detail: {
      ...detail,
      attachments: [],
      reactions: [{ emoji: '👍', sender: '+14155551234', self: true, contact: null, timestamp: 1 }],
    },
  });
  document.body.append(host);
  try {
    const chip = host.querySelector<HTMLButtonElement>('.chat-reactions button');
    expect(chip?.textContent).toBe('👍 1');
    await act(async () => chip?.focus());
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Me');
  } finally {
    await done();
    host.remove();
  }
});

// add-emoji-reactions-and-picker D6: a live Slack or WhatsApp message offers the user's own reaction controls.
describe('reaction controls', () => {
  const action = vi.fn(),
    catalog = vi.fn();
  let emit: ((change: { recordId: string }) => void) | null = null;
  const REQUEST = '00000000-0000-4000-8000-0000000000aa';
  const setup = (): void => {
    resetMessageReactionsForTests();
    chatRefresh.mockReset();
    action.mockReset().mockResolvedValue({ ok: true });
    catalog.mockReset().mockResolvedValue([]);
    setBriefForTests({
      messageReactionAction: action,
      slackEmojiCatalog: catalog,
      getRecentEmoji: vi.fn(async () => []),
      addRecentEmoji: vi.fn(async () => []),
      messageStarStates: vi.fn(async () => []),
      onMessageReactionsChanged: (listener: (change: { recordId: string }) => void) => {
        emit = listener;
        return () => (emit = null);
      },
    });
  };
  const slackMessage = (detail: Partial<SlackDetail>): ChatMessage => {
    const base = presentation.slack as ChatMessage;
    if (base.detail?.source !== 'slack') throw new Error('Expected Slack fixture');
    return { ...base, detail: { ...base.detail, attachments: [], canReact: { ok: true }, ...detail } };
  };
  const whatsappMessage = (detail: Partial<WhatsappDetail>): ChatMessage => {
    const base = presentation.whatsapp as ChatMessage;
    if (base.detail?.source !== 'whatsapp') throw new Error('Expected WhatsApp fixture');
    return { ...base, detail: { ...base.detail, attachments: [], canReact: { ok: true }, ...detail } };
  };
  const chips = (host: HTMLElement): HTMLButtonElement[] => [
    ...host.querySelectorAll<HTMLButtonElement>('.chat-reactions .message-reaction-chip'),
  ];
  const named = (scope: ParentNode, text: string): HTMLButtonElement | undefined =>
    [...scope.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === text || b.getAttribute('aria-label') === text,
    );
  async function openDetails(chip: HTMLButtonElement): Promise<HTMLElement> {
    // A popover that just closed returns focus on the next task; let it land before the next one opens.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(async () => chip.click());
    return document.querySelector<HTMLElement>('.message-reaction-details')!;
  }
  async function mounted(message: ChatMessage): Promise<{ host: HTMLDivElement; done: () => Promise<void> }> {
    setup();
    const shown = await renderMessage(message);
    document.body.append(shown.host);
    return {
      host: shown.host,
      done: async () => {
        await shown.done();
        shown.host.remove();
        setBriefForTests(null);
      },
    };
  }

  it('marks the own chip and its name, marks pending and not-confirmed chips, and ends the row with Add reaction', async () => {
    const { host, done } = await mounted(
      slackMessage({
        reactions: [
          { emoji: '+1', count: 2, self: true, by: ['You', 'Avery Chen'] },
          {
            emoji: 'tada',
            count: 1,
            self: true,
            by: ['You'],
            request: { requestId: REQUEST, state: 'pending', action: 'add' },
          },
          {
            emoji: 'eyes',
            count: 1,
            self: true,
            by: ['You'],
            request: { requestId: REQUEST, state: 'unconfirmed', action: 'add' },
          },
          { emoji: 'bus', count: 1, self: false, by: ['Avery Chen'] },
        ],
      }),
    );
    try {
      const [own, pending, unconfirmed, other] = chips(host);
      expect(own!.hasAttribute('data-own')).toBe(true);
      expect(own!.getAttribute('aria-label')).toMatch(/, you reacted$/);
      expect(other!.hasAttribute('data-own')).toBe(false);
      expect(other!.getAttribute('aria-label')).not.toContain('you reacted');
      expect(pending!.getAttribute('data-request')).toBe('pending');
      expect(pending!.querySelector('.message-reaction-chip__mark')).not.toBeNull();
      expect(pending!.getAttribute('aria-label')).toBe('1 reaction with :tada:, pending, you reacted');
      expect(unconfirmed!.getAttribute('data-request')).toBe('unconfirmed');
      expect(unconfirmed!.querySelector('.message-reaction-chip__mark')).not.toBeNull();
      // The list holds the chips only; Add reaction follows it in the same row, outside the list.
      const list = host.querySelector('.chat-reactions ul[aria-label="Reactions"]')!;
      expect(list.querySelectorAll(':scope > li')).toHaveLength(4);
      expect(list.querySelector('[aria-label="Add reaction"]')).toBeNull();
      expect(list.nextElementSibling?.querySelector('button')?.getAttribute('aria-label')).toBe('Add reaction');
      // The not-confirmed chip's details offer Dismiss with its own request ID; its own action waits.
      const details = await openDetails(unconfirmed!);
      expect(details.textContent).toContain('Brief could not confirm the reaction.');
      expect(named(details, 'Remove your reaction')?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => named(details, 'Dismiss')!.click());
      expect(action).toHaveBeenCalledWith({
        requestId: REQUEST,
        recordId: slackMessage({}).id,
        emoji: { slackName: 'eyes' },
        action: 'dismiss',
      });
      expect(action).toHaveBeenCalledTimes(1);
    } finally {
      await done();
    }
  });

  it("offers Add your reaction on another person's chip and Remove your reaction only on the user's own", async () => {
    const message = slackMessage({
      reactions: [
        { emoji: 'tada', count: 2, self: false, by: ['Avery Chen', 'Jordan Lee'] },
        { emoji: '+1::skin-tone-3', count: 1, self: true, by: ['You'] },
      ],
    });
    const { host, done } = await mounted(message);
    try {
      const [theirs, mine] = chips(host);
      let details = await openDetails(theirs!);
      expect(named(details, 'Add your reaction')).toBeDefined();
      expect(named(details, 'Remove your reaction')).toBeUndefined();
      expect(action).not.toHaveBeenCalled();
      await act(async () => named(details, 'Add your reaction')!.click());
      expect(action).toHaveBeenCalledWith(
        expect.objectContaining({ recordId: message.id, emoji: { slackName: 'tada' }, action: 'add' }),
      );
      details = await openDetails(mine!);
      expect(named(details, 'Add your reaction')).toBeUndefined();
      await act(async () => named(details, 'Remove your reaction')!.click());
      // The exact name Slack stored for the chip, skin tone included.
      expect(action).toHaveBeenLastCalledWith(
        expect.objectContaining({ emoji: { slackName: '+1::skin-tone-3' }, action: 'remove' }),
      );
      expect(action).toHaveBeenCalledTimes(2);
    } finally {
      await done();
    }
  });

  it('gives a Slack picker its own account custom list and a WhatsApp picker none', async () => {
    const slack = await mounted(slackMessage({ reactions: [{ emoji: 'tada', count: 1, self: false, by: [] }] }));
    try {
      expect(catalog).not.toHaveBeenCalled();
      await act(async () => named(slack.host, 'Add reaction')!.click());
      await vi.waitFor(() => expect(document.querySelector('[data-emoji-cell]')).not.toBeNull());
      expect(catalog).toHaveBeenCalledWith({ accountId: slackMessage({}).conversation.accountId });
      expect(action).not.toHaveBeenCalled();
    } finally {
      await slack.done();
    }
    const whatsapp = await mounted(
      whatsappMessage({ reactions: [{ emoji: '👍', sender: 'Avery', self: false, contact: null, timestamp: 1 }] }),
    );
    try {
      await act(async () => named(whatsapp.host, 'Add reaction')!.click());
      await vi.waitFor(() => expect(document.querySelector('[data-emoji-cell]')).not.toBeNull());
      expect(catalog).not.toHaveBeenCalled();
      expect(document.querySelector('[role="tab"][aria-label="Custom emoji"]')).toBeNull();
      const details = await openDetails(chips(whatsapp.host)[0]!);
      expect(named(details, 'Add your reaction')).toBeDefined();
    } finally {
      await whatsapp.done();
    }
  });

  it('draws no row for a message whose only chip the source confirmed removed', async () => {
    const { host, done } = await mounted(slackMessage({ reactions: [] }));
    try {
      expect(host.querySelector('.chat-reactions')).toBeNull();
      expect(named(host, 'Add reaction')).toBeUndefined();
      expect(host.querySelector('.message-reaction-note')).toBeNull();
      // The toolbar still offers React.
      expect(named(host, 'React')).toBeDefined();
    } finally {
      await done();
    }
  });

  it('draws no reaction control for iMessage or for a copy without availability', async () => {
    const base = presentation.imessage as ChatMessage;
    if (base.detail?.source !== 'imessage') throw new Error('Expected iMessage fixture');
    const reaction = {
      type: 'love',
      emoji: '❤️',
      direction: 'outgoing',
      contact: null,
      timestamp: 1,
      sender: 'Me',
    } as const;
    const imessage = await mounted({ ...base, detail: { ...base.detail, attachments: [], reactions: [reaction] } });
    try {
      expect(chips(imessage.host)).toHaveLength(1);
      expect(chips(imessage.host)[0]!.getAttribute('aria-label')).toBe('1 reaction with ❤️');
      expect(named(imessage.host, 'Add reaction')).toBeUndefined();
      expect(named(imessage.host, 'React')).toBeUndefined();
      expect(named(await openDetails(chips(imessage.host)[0]!), 'Add your reaction')).toBeUndefined();
    } finally {
      await imessage.done();
    }
    const frozen = slackMessage({ reactions: [{ emoji: 'tada', count: 1, self: true, by: ['You'] }] });
    if (frozen.detail?.source === 'slack') delete frozen.detail.canReact;
    const copy = await mounted(frozen);
    try {
      expect(chips(copy.host)).toHaveLength(1);
      expect(chips(copy.host)[0]!.getAttribute('aria-label')).toBe('1 reaction with :tada:');
      expect(named(copy.host, 'Add reaction')).toBeUndefined();
      expect(named(copy.host, 'React')).toBeUndefined();
    } finally {
      await copy.done();
    }
  });

  it('draws one failure line with the reason and Dismiss, and Dismiss sends only dismiss', async () => {
    const { host, done } = await mounted(
      slackMessage({
        reactions: [
          {
            emoji: 'tada',
            count: 1,
            self: false,
            by: ['Avery Chen'],
            request: { requestId: REQUEST, state: 'failed', action: 'add', reason: 'reaction-limit' },
          },
        ],
        reactionRequests: [
          { requestId: REQUEST, state: 'failed', reason: 'reaction-limit', emoji: 'tada', action: 'add' },
        ],
      }),
    );
    try {
      const lines = [...host.querySelectorAll('.message-reaction-note')];
      expect(lines).toHaveLength(1);
      expect(lines[0]!.textContent).toContain('🎉');
      expect(lines[0]!.textContent).toContain('This message cannot take more reactions.');
      // A failed request marks no chip.
      expect(chips(host)[0]!.hasAttribute('data-request')).toBe(false);
      await act(async () => named(lines[0]!, 'Dismiss')!.click());
      expect(action).toHaveBeenCalledTimes(1);
      expect(action).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: REQUEST, emoji: { slackName: 'tada' }, action: 'dismiss' }),
      );
    } finally {
      await done();
    }
  });

  it('reads its record again when main announces its own record, and for no other record', async () => {
    const message = slackMessage({ reactions: [] });
    const { done } = await mounted(message);
    try {
      expect(emit).not.toBeNull();
      act(() => emit!({ recordId: 'slack:another' }));
      expect(chatRefresh).not.toHaveBeenCalled();
      act(() => emit!({ recordId: message.id }));
      expect(chatRefresh).toHaveBeenCalledTimes(1);
    } finally {
      await done();
    }
    // A host with its own window (the Inbox reader) reads it again instead of Chat's.
    setup();
    const own = vi.fn();
    const host = document.createElement('div'),
      root = createRoot(host);
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ChatMessageView, { message, onReactionsChanged: own }),
        ),
      ),
    );
    act(() => emit!({ recordId: message.id }));
    expect(own).toHaveBeenCalledTimes(1);
    expect(chatRefresh).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    setBriefForTests(null);
  });
});

it('leaves Reply off a Slack reply in its Thread only, and offers Copy message for held text', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  const reply = {
    id: 'reply',
    nativeId: '2',
    parentId: '1',
    timestamp: Date.UTC(2026, 9, 1),
    direction: 'incoming',
    conversation: { source: 'slack', accountId: 'a', nativeConversationId: 'c' },
    detail: null,
    who: null,
    bodyMd: 'See *you* there',
    preview: 'See you there',
    context: 'work',
    abbreviated: false,
    unread: false,
    replyCount: 0,
    deleted: false,
  } as ChatMessage;
  const labels = async (message: ChatMessage, inThread: boolean, threadField = inThread) => {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ChatMessageView, { message, inThread, threadField }),
        ),
      ),
    );
    return [...host.querySelectorAll('.chat-message-actions button')].map((b) => b.getAttribute('aria-label'));
  };
  expect(await labels(reply, true)).toEqual(['Star', 'Mark unread', 'Show more']);
  // The Thread's original message, and the same reply outside a Thread, keep Reply.
  expect(await labels({ ...reply, id: 'original', parentId: null }, true)).toContain('Reply');
  // Slack stores the thread's own id on its original message: that message is no reply.
  expect(await labels({ ...reply, id: 'root', nativeId: '1', parentId: '1' }, true)).toContain('Reply');
  expect(await labels(reply, false)).toContain('Reply');
  // An expanded discussion inside a conversation history has no thread field, so its replies keep Reply.
  expect(await labels(reply, true, false)).toContain('Reply');
  // A WhatsApp quote and an iMessage reply act on that exact message, so they keep their Reply.
  const whatsapp = { ...reply, id: 'wa', conversation: { ...reply.conversation, source: 'whatsapp' } } as ChatMessage;
  expect(await labels(whatsapp, true)).toContain('Reply');
  const imessage = { ...reply, id: 'im', conversation: { ...reply.conversation, source: 'imessage' } } as ChatMessage;
  expect(await labels(imessage, true)).toContain('Reply in Messages');

  const menu = async (message: ChatMessage): Promise<(string | null)[]> => {
    await labels(message, false);
    const more = host.querySelector<HTMLButtonElement>('button[aria-label="Show more"]')!;
    await act(async () => more.focus());
    await act(async () => more.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    const items = [...document.querySelectorAll('[role=menuitem]')].map((n) => n.textContent);
    await act(async () =>
      document
        .querySelector('[role=menu]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    return items;
  };
  expect(await menu({ ...reply, id: 'text' })).toEqual(['articleOpen record', 'content_copyCopy message']);
  expect(await menu({ ...reply, id: 'deleted', deleted: true })).toEqual(['articleOpen record']);
  expect(await menu({ ...reply, id: 'empty', bodyMd: null })).toEqual(['articleOpen record']);
  // A body cut short by the read is not the whole message.
  expect(await menu({ ...reply, id: 'long', abbreviated: true })).toEqual(['articleOpen record']);
  act(() => root.unmount());
  host.remove();
});

// Value: protects=the Slack-style Inbox toolbar (float-inbox-message-toolbar); fails_when=the Inbox inline toolbar
// returns to the text flow on a wide fine-pointer layout, loses its frame, reaches compact replies, or a first row
// raises it out of the history; seam=message-actions.css rule text (the Electron check reads the computed layout).
// Value: protects=a whole floating toolbar on the message at the top of the history (the reader scrolls an opened
// message there); fails_when=a row at the top edge keeps the raised toolbar, which the history cuts in half, or a row
// lower down loses the raise; seam=ChatMessageView in a scroll container with measured boxes.
it('keeps the floating toolbar inside a row whose top edge is at the top of the history', async () => {
  const host = document.createElement('div');
  const scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  host.append(scroller);
  document.body.append(host);
  const message = {
    id: 'top',
    nativeId: '1',
    parentId: null,
    timestamp: Date.UTC(2026, 9, 1),
    direction: 'incoming',
    conversation: { source: 'slack', accountId: 'a', nativeConversationId: 'c' },
    detail: null,
    who: null,
    bodyMd: 'Hello',
    preview: 'Hello',
    context: 'work',
    abbreviated: false,
    unread: false,
    replyCount: 0,
    deleted: false,
  } as ChatMessage;
  const scrollerRoot = createRoot(scroller);
  await act(async () =>
    scrollerRoot.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatMessageView, { message, runPosition: 'single', actionLayout: 'inbox' }),
      ),
    ),
  );
  const article = scroller.querySelector('article')!;
  const box = (top: number, height = 40) =>
    ({ top, bottom: top + height, left: 0, right: 600, width: 600, height, x: 0, y: top }) as DOMRect;
  scroller.getBoundingClientRect = () => box(100);
  const toolbar = article.querySelector<HTMLElement>('.chat-message-actions')!;
  Object.defineProperty(toolbar, 'offsetHeight', { configurable: true, value: 38 });
  const inside = () => article.classList.contains('chat-message--actions-inside');
  const top = () => article.style.getPropertyValue('--chat-message-actions-top');
  const enter = () => act(async () => article.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
  const leave = () =>
    act(async () => article.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: host })));
  try {
    // Top edge 4px below the history's top: half of a raised toolbar (19px) would be cut.
    article.getBoundingClientRect = () => box(104);
    await enter();
    expect(inside()).toBe(true);
    expect(top()).toBe('0px');
    // The history scrolls under a still pointer: the row moves down, the toolbar rises again.
    article.getBoundingClientRect = () => box(160);
    await act(async () => scroller.dispatchEvent(new Event('scroll')));
    expect(inside()).toBe(false);
    // A tall row whose top is 60px above the history: the toolbar stays at the visible top of the row.
    article.getBoundingClientRect = () => box(40, 400);
    await act(async () => scroller.dispatchEvent(new Event('scroll')));
    expect(inside()).toBe(true);
    expect(top()).toBe('60px');
    // Leaving the row resets it, so a starred row at rest has the same place as every other row.
    await leave();
    expect(inside()).toBe(false);
    article.getBoundingClientRect = () => box(104);
    await act(async () => scroller.dispatchEvent(new Event('scroll')));
    expect(inside()).toBe(false);
    // Keyboard focus measures too.
    article.getBoundingClientRect = () => box(100);
    await act(async () => toolbar.querySelector('button')!.focus());
    expect(inside()).toBe(true);
  } finally {
    await act(async () => scrollerRoot.unmount());
    host.remove();
  }
});

describe('the floating Inbox message toolbar', () => {
  // One space for each run of white space: Prettier wraps a long selector over lines.
  const css = readFileSync('src/renderer/src/components/chat/message-actions.css', 'utf8').replace(/\s+/g, ' ');
  const media = '@media (hover: hover) and (pointer: fine) and (min-width: 701px) {';
  // A rule inside the wide fine-pointer media query: the nearest `@media` before it is that query, still open.
  const rule = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    const query = css.lastIndexOf('@media', at);
    expect(css.slice(query, query + media.length)).toBe(media);
    expect(css.slice(query, at)).not.toContain('} }');
    return css.slice(at, css.indexOf('}', at));
  };
  const floating =
    '.brief-theme .chat-action-message.chat-message--inline-actions:not(.chat-message--compact-reply) .chat-message__content > .chat-message-actions';

  it('floats over the top-right edge of the row with a frame, on wide fine-pointer layouts only', () => {
    const text = rule(floating);
    expect(text).toContain('position: absolute;');
    expect(text).toContain('inset-inline-end: 0;');
    expect(text).toContain('margin: 0;');
    expect(text).toContain('border: 1px solid var(--brief-outline);');
    expect(text).toContain('background: var(--brief-surface);');
    expect(text).toContain('top: 0;');
    expect(text).toContain('translate: 0 -50%;');
  });

  it('lets a focused button with a cut top count as in view, so focus never scrolls the history', () => {
    // Focus on a button half above the history's top edge would scroll the list. The virtual list then moves by a row
    // and unmounts the row, which closes an open menu and drops focus.
    expect(rule(`${floating} button`)).toContain('scroll-margin-top: -24px;');
  });

  it('keeps the toolbar inside a row at the top edge of the history, at its measured offset', () => {
    const text = rule(
      '.brief-theme .chat-action-message.chat-message--actions-inside.chat-message--inline-actions:not(.chat-message--compact-reply) .chat-message__content > .chat-message-actions',
    );
    expect(text).toContain('translate: none;');
    expect(text).toContain('top: var(--chat-message-actions-top, 0px);');
  });

  it('lets the pointer through a starred toolbar at rest, except on its star', () => {
    const rest =
      '.brief-theme .chat-action-message.chat-message--inline-actions:not(.chat-message--compact-reply, :hover, :focus-within) .chat-message__content > .chat-message-actions:not([data-menu-open], [data-pending])';
    const text = rule(rest);
    expect(text).toContain('pointer-events: none;');
    expect(text).toContain('background: transparent;');
    expect(rule(`${rest} > :is(.message-star, .message-star__retry)`)).toContain('pointer-events: auto;');
  });

  it('outranks the Slack rule that loads later', () => {
    // source-readers.css gives Slack toolbars `top: 4px` with 5 classes and loads after this file.
    const classes = (selector: string) =>
      (selector.replace(/:not\([^)]*\)/g, ':not(.x)').match(/\.[a-z][\w-]*/g) ?? []).length;
    expect(classes(floating)).toBeGreaterThan(5);
  });

  it('keeps the toolbar inside the row below a day label, so the first message in the history is not clipped', () => {
    const text = rule(
      '.brief-theme .reader-chat-day + .chat-action-message.chat-message--inline-actions:not(.chat-message--compact-reply) .chat-message__content > .chat-message-actions',
    );
    expect(text).toContain('translate: none;');
  });
});

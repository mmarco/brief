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
import { TeamsChatProvider } from './teamsChat';
import { teamsMessage } from '../../../preview/data/chatExamples';
import type { SlackDetail, WhatsappDetail } from '../../../../shared/web/sourceInspection';
// Action fixtures use October 1. Keep them inside the 30-day read window.
vi.mock('../../lib/useReadDay', () => ({ useReadDay: () => Date.UTC(2026, 9, 2) }));
const chatRefresh = vi.hoisted(() => vi.fn());
vi.mock('../../lib/chatState', () => ({ useOptionalChatState: () => ({ refresh: chatRefresh }) }));
// The shared media viewer draws nothing here; its props say which record and file it would show.
const contentMedia = vi.hoisted(() => vi.fn((_props: Record<string, unknown>) => null));
vi.mock('../content-detail/ContentMedia', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../content-detail/ContentMedia')>()),
  ContentMedia: (props: Record<string, unknown>) => contentMedia(props),
}));
// jsdom has no IntersectionObserver, so no thumbnail grant arrives; a test sets the granted stills here.
const thumbnails = vi.hoisted(() => ({ map: new Map<string, Array<{ id: string; url: string | null }>>() }));
vi.mock('../../lib/useVisibleAttachmentThumbnails', () => ({ useVisibleAttachmentThumbnails: () => thumbnails.map }));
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
  const errors = vi.spyOn(console, 'error');
  try {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(ChatMessageView, {
            message,
            inboxContext: true,
            actionLayout: 'inbox',
            deferMedia: true,
          }),
        ),
      ),
    );
    const body = host.querySelector('header + .chat-message__bubble');
    expect(body?.querySelector('[data-testid="slack-files"]')?.textContent).toContain('actual.png');
    expect(body?.nextElementSibling?.getAttribute('aria-label')).toBe('Message actions');
    expect(errors.mock.calls.some(([warning]) => String(warning).includes('same key'))).toBe(false);
  } finally {
    errors.mockRestore();
    await act(async () => root.unmount());
  }
});

it('shows a WhatsApp attachment without an empty notice and keeps other sources unchanged', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const base = presentation.whatsapp as ChatMessage;
  if (base.detail?.source !== 'whatsapp') throw new Error('Expected WhatsApp fixture');
  const file = {
    id: 'photo',
    mediaType: 'image',
    filename: 'photo.jpg',
    mimeType: 'image/jpeg',
    state: 'unavailable',
    size: null,
    bytes: null,
    error: 'whatsapp-media-not-downloadable',
  } as NonNullable<typeof base.detail>['attachments'][number];
  const message = {
    ...base,
    bodyMd: null,
    detail: { ...base.detail, bodyStatus: 'source-empty' as const, attachments: [file] },
  };
  const render = async (value: ChatMessage) =>
    act(async () =>
      root.render(React.createElement(MemoryRouter, null, React.createElement(ChatMessageView, { message: value }))),
    );
  await render(message);
  expect(host.querySelector('[data-testid="content-body-notice-source-empty"]')).toBeNull();
  expect(host.textContent).toContain('photo.jpg');
  await render({ ...message, detail: { ...message.detail, attachments: [] } });
  expect(host.querySelector('[data-testid="content-body-notice-source-empty"]')).not.toBeNull();
  const slack = presentation.slack as ChatMessage;
  await render({ ...slack, bodyMd: null, detail: { ...slack.detail!, bodyStatus: 'source-empty' } });
  expect(host.querySelector('[data-testid="content-body-notice-source-empty"]')).not.toBeNull();
  await act(async () => root.unmount());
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

// Value: protects=a sender no Contact holds previews its recorded number, the source's suggested name and the group
// (messaging-polish D1); fails_when=the sender name stays plain text, the card names a Contact or offers View profile;
// seam=ChatMessageView with a fixture-shaped WhatsApp group message.
it('WhatsApp group sender with no Contact opens the no-Contact card', async () => {
  const base = presentation.whatsapp as ChatMessage;
  const detail = base.detail;
  if (detail?.source !== 'whatsapp') throw new Error('Expected WhatsApp fixture');
  const { host, done } = await renderMessage({
    ...base,
    detail: {
      ...detail,
      attachments: [],
      quoted: null,
      chat: { name: 'Harbor Lofts Residents', kind: 'group', contact: null },
      participants: [
        { role: 'sender', self: false, name: 'Lena', address: '+15550142290', contact: null },
        { role: 'to', self: true, name: null, address: '+14155552699', contact: null },
      ],
    },
  });
  document.body.append(host);
  try {
    const trigger = host.querySelector<HTMLElement>('header [data-contact-profile-trigger]');
    expect(trigger?.textContent).toBe('Lena');
    await act(async () => trigger!.focus());
    const card = document.querySelector('[role="dialog"]');
    expect(card?.getAttribute('aria-label')).toBe('Profile for +15550142290');
    expect(card?.querySelector('strong')?.textContent).toBe('+15550142290');
    expect(card?.textContent).toContain('~ Lena');
    expect(card?.querySelector('.contact-profile-card__origin')?.textContent).toBe('WhatsApp · Harbor Lofts Residents');
    expect(card?.querySelector('a')?.getAttribute('href')).toBe('/contacts?query=%2B15550142290&status=all');
    expect(card?.textContent).not.toContain('View profile');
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
  expect(await menu({ ...reply, id: 'text' })).toEqual([
    'articleOpen record',
    'content_copyCopy message',
    'deleteDelete from Brief',
  ]);
  expect(await menu({ ...reply, id: 'deleted', deleted: true })).toEqual(['articleOpen record']);
  expect(await menu({ ...reply, id: 'empty', bodyMd: null })).toEqual([
    'articleOpen record',
    'deleteDelete from Brief',
  ]);
  // A body cut short by the read is not the whole message.
  expect(await menu({ ...reply, id: 'long', abbreviated: true })).toEqual([
    'articleOpen record',
    'deleteDelete from Brief',
  ]);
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

// unify-teams-shared-surfaces task 4.5: a Teams message uses the shared view and toolbar. The Teams action owner adds
// edit, delete and reactions only where its held grant allows; rendering sends nothing to Teams.
describe('Teams messages', () => {
  const render = async (
    message: ChatMessage,
    kind: 'channel' | 'direct',
    owned: boolean,
    previewFiles: { message: string; fileId: string }[] = [],
  ) => {
    const teamsAction = vi.fn(),
      previewTeamsFile = vi.fn(async () => null),
      setMessageStar = vi.fn(async (recordId: string, starred: boolean) => ({
        recordId,
        starred,
        sync: 'local',
        failure: null,
        providerOrigin: null,
      })),
      markChatRecords = vi.fn();
    const teamsMessagePermissions = vi.fn(async (_a: string, _c: string, _r: string | null, ids: { id: string }[]) => ({
      send: true,
      owned: owned ? ids.map((m) => ({ id: m.id, revision: 1, edit: true, delete: true })) : [],
      reactions: ids.map((m) => ({ id: m.id, revision: 1, choices: ['👍', '❤️'], current: null })),
      previewFiles,
    }));
    setBriefForTests({
      teamsAction,
      previewTeamsFile,
      setMessageStar,
      markChatRecords,
      teamsMessagePermissions,
      messageStarStates: async (ids: string[]) =>
        ids.map((recordId) => ({ recordId, starred: false, sync: 'provider', failure: null, providerOrigin: null })),
      readTeamsView: async () => ({
        accounts: [{ key: 'tenant:alex', address: 'alex@example.org' }],
        conversations: [
          {
            id: message.conversation.nativeConversationId,
            kind,
            teamId: kind === 'channel' ? 't' : null,
            name: 'Design',
          },
        ],
        messages: [],
        more: false,
        older: false,
      }),
    } as never);
    const host = document.createElement('div'),
      root = createRoot(host);
    document.body.append(host);
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            TeamsChatProvider,
            { accountKey: 'tenant:alex', conversation: message.conversation.nativeConversationId, revision: 0 },
            React.createElement(ChatMessageView, { message }),
          ),
        ),
      ),
    );
    for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    return {
      host,
      root,
      teamsAction,
      previewTeamsFile,
      setMessageStar,
      markChatRecords,
      teamsMessagePermissions,
    };
  };
  const openMenu = async (host: HTMLElement) =>
    act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Show more"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
    );
  // Each item's label, without its icon's ligature text.
  const menuText = () =>
    [...document.body.querySelectorAll('[role=menuitem]')].map((item) =>
      [...item.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join('')
        .trim(),
    );

  it('renders a Teams post with the shared toolbar and offers edit and delete only for an owned revision', async () => {
    const post = teamsMessage({ direction: 'outgoing', files: ['notes.pdf'] });
    const owned = await render(post, 'channel', true);
    expect(owned.host.querySelector('article.chat-message--teams')).not.toBeNull();
    expect(owned.host.querySelector('[role=group][aria-label="Message actions"]')).not.toBeNull();
    expect(owned.host.textContent).toContain('notes.pdf');
    // A channel post takes no reaction; a post with a file cannot be edited.
    expect(owned.host.querySelector('button[aria-label="React"]')).toBeNull();
    await openMenu(owned.host);
    expect(menuText()).toContain('Delete post');
    expect(menuText().some((text) => text?.startsWith('Edit'))).toBe(false);
    expect(owned.teamsAction).not.toHaveBeenCalled();
    expect(owned.markChatRecords).not.toHaveBeenCalled();
    act(() => owned.root.unmount());
    owned.host.remove();

    const other = await render(teamsMessage(), 'channel', false);
    await openMenu(other.host);
    // Local removal remains available without a Teams edit or delete grant.
    expect(menuText()).toContain('Delete from Brief');
    expect(menuText().filter((text) => /Edit|Delete/.test(text ?? ''))).toEqual(['Delete from Brief']);
    act(() => other.root.unmount());
    other.host.remove();
  });

  // unify-teams-shared-surfaces 5.10: a Teams message star is the shared Brief star of its record, kept Only in Brief.
  it('stars a Teams message through the shared star write, never a Teams-only call', async () => {
    const { host, root, setMessageStar, teamsAction } = await render(teamsMessage(), 'direct', false);
    for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    const star = host.querySelector<HTMLButtonElement>('button[aria-label="Star"]');
    expect(star).not.toBeNull();
    await act(async () => star!.click());
    for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(setMessageStar).toHaveBeenCalledWith(teamsMessage().id, true);
    expect(teamsAction).not.toHaveBeenCalled();
    act(() => root.unmount());
    host.remove();
  });

  it('offers the Teams reactions in a chat, and sends one only when the user picks it', async () => {
    const chat = teamsMessage({
      conversation: { source: 'teams', accountId: 'teams', nativeConversationId: '19:chat' },
    });
    const { host, root, teamsAction } = await render(chat, 'direct', false);
    const react = host.querySelector<HTMLButtonElement>('button[aria-label="React"]');
    expect(react).not.toBeNull();
    expect(teamsAction).not.toHaveBeenCalled();
    teamsAction.mockResolvedValue('confirmed');
    await act(async () => react!.click());
    // The selector engine does not match an emoji in an attribute value, so the label is compared here.
    const thumbs = [...document.body.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === 'React with 👍',
    );
    await act(async () => thumbs!.click());
    expect(teamsAction).toHaveBeenCalledWith(
      expect.objectContaining({
        accountKey: 'tenant:alex',
        action: { conversation: '19:chat', message: 'post', revision: 1, kind: 'reaction', emoji: '👍' },
      }),
    );
    act(() => root.unmount());
    host.remove();
  });

  // Value: protects=a Teams delete needs a second explicit action, and an uncertain result is never retried from the
  // same message; fails_when=the menu deletes at once, or offers Delete again after an uncertain result; why_new=moved
  // from the earlier Teams reader tests (TeamsMessageActions.test.ts) when unify-teams-shared-surfaces 6.1 deleted it;
  // seam=none
  it('asks for a second action before a delete, and offers no retry after an uncertain result', async () => {
    const post = teamsMessage({ direction: 'outgoing' });
    const { host, root, teamsAction } = await render(post, 'channel', true);
    teamsAction.mockResolvedValue('uncertain');
    await openMenu(host);
    const remove = [...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')].find((item) =>
      item.textContent?.includes('Delete post'),
    );
    await act(async () => remove!.click());
    const confirm = document.body.querySelector('[role=dialog]');
    expect(confirm?.textContent).toContain('Delete this post?');
    expect(document.activeElement?.textContent).toBe('Cancel');
    expect(teamsAction).not.toHaveBeenCalled();
    await act(async () =>
      [...confirm!.querySelectorAll('button')].find((b) => b.textContent?.endsWith('Delete post'))!.click(),
    );
    expect(teamsAction).toHaveBeenCalledTimes(1);
    expect(teamsAction).toHaveBeenCalledWith(
      expect.objectContaining({
        accountKey: 'tenant:alex',
        action: expect.objectContaining({ kind: 'delete', message: 'post', revision: 1, confirmed: true }),
      }),
    );
    expect(host.textContent).toContain('Couldn’t confirm');
    await openMenu(host);
    // Local removal remains available without a Teams edit or delete grant.
    expect(menuText()).toContain('Delete from Brief');
    expect(menuText().filter((text) => /Edit|Delete/.test(text ?? ''))).toEqual(['Delete from Brief']);
    expect(teamsAction).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    host.remove();
  });

  // Cancel on the editor and closing the delete dialog give focus back to the message's toolbar menu button.
  it('returns focus to the toolbar after Cancel on an edit or a delete', async () => {
    const post = teamsMessage({ direction: 'outgoing' });
    const { host, root, teamsAction } = await render(post, 'channel', true);
    const more = host.querySelector<HTMLButtonElement>('button[aria-label="Show more"]')!;
    const choose = async (label: string) => {
      await openMenu(host);
      await act(async () =>
        [...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')]
          .find((item) => item.textContent?.includes(label))!
          .click(),
      );
      for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };
    await choose('Edit post');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Edit post');
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!.click());
    for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.activeElement).toBe(more);

    await choose('Delete post');
    expect(document.activeElement?.textContent).toBe('Cancel');
    await act(async () =>
      [...document.body.querySelector('[role=dialog]')!.querySelectorAll('button')]
        .find((b) => b.textContent === 'Cancel')!
        .click(),
    );
    for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.body.querySelector('[role=dialog]')).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(teamsAction).not.toHaveBeenCalled();
    act(() => root.unmount());
    host.remove();
  });

  // A virtualized history remounts a row when it scrolls back into view. The uncertain state of a change comes from
  // main's held grants (pending), not from the row's own state, so the remounted row still offers no second change.
  it('offers no change again after an uncertain delete when the row remounts', async () => {
    const post = teamsMessage({ direction: 'outgoing' });
    const pending = new Set<string>();
    const teamsAction = vi.fn(async () => {
      pending.add('post');
      return 'uncertain' as const;
    });
    setBriefForTests({
      teamsAction,
      markChatRecords: vi.fn(),
      teamsMessagePermissions: vi.fn(async (_a: string, _c: string, _r: string | null, ids: { id: string }[]) => ({
        send: true,
        owned: ids.filter((m) => !pending.has(m.id)).map((m) => ({ id: m.id, revision: 1, edit: true, delete: true })),
        ...(ids.some((m) => pending.has(m.id))
          ? { pending: ids.filter((m) => pending.has(m.id)).map((m) => m.id) }
          : {}),
      })),
      messageStarStates: async (ids: string[]) =>
        ids.map((recordId) => ({ recordId, starred: false, sync: 'provider', failure: null, providerOrigin: null })),
      readTeamsView: async () => ({
        accounts: [{ key: 'tenant:alex', address: 'alex@example.org' }],
        conversations: [{ id: post.conversation.nativeConversationId, kind: 'channel', teamId: 't', name: 'Design' }],
        messages: [],
        more: false,
        older: false,
      }),
    } as never);
    const host = document.createElement('div'),
      root = createRoot(host);
    document.body.append(host);
    const show = async (row: boolean) => {
      await act(async () =>
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              TeamsChatProvider,
              { accountKey: 'tenant:alex', conversation: post.conversation.nativeConversationId, revision: 0 },
              row ? React.createElement(ChatMessageView, { message: post }) : null,
            ),
          ),
        ),
      );
      for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    };
    try {
      await show(true);
      await openMenu(host);
      await act(async () =>
        [...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')]
          .find((item) => item.textContent?.includes('Delete post'))!
          .click(),
      );
      const confirm = document.body.querySelector('[role=dialog]')!;
      await act(async () =>
        [...confirm.querySelectorAll('button')].find((b) => b.textContent?.endsWith('Delete post'))!.click(),
      );
      expect(host.textContent).toContain('Couldn’t confirm');
      // The row scrolls out of the virtualized history and back in.
      await show(false);
      await show(true);
      expect(host.textContent).toContain('Couldn’t confirm the change. Check Teams before trying again.');
      await openMenu(host);
      // Local removal remains available without a Teams edit or delete grant.
      expect(menuText()).toContain('Delete from Brief');
      expect(menuText().filter((text) => /Edit|Delete/.test(text ?? ''))).toEqual(['Delete from Brief']);
      expect(teamsAction).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  // Value: protects=a held Teams file opens only through its stored ID and an exact grant; fails_when=a file of another
  // message's grant gets a preview, or the preview sends anything but stored IDs; why_new=moved from the earlier Teams
  // reader tests (TeamsPanel.test.ts) when unify-teams-shared-surfaces 6.1 deleted it; seam=none
  it('previews a held file only through its stored ID and an exact grant', async () => {
    const post = teamsMessage({ files: ['notes.pdf'] });
    const granted = await render(post, 'channel', false, [{ message: 'post', fileId: 'file-0' }]);
    const preview = [...granted.host.querySelectorAll('button')].find((b) => b.textContent === 'Preview notes.pdf');
    await act(async () => preview!.click());
    expect(granted.previewTeamsFile).toHaveBeenCalledWith(
      'tenant:alex',
      post.conversation.nativeConversationId,
      'post',
      'file-0',
    );
    act(() => granted.root.unmount());
    granted.host.remove();

    const other = await render(post, 'channel', false, [{ message: 'other', fileId: 'file-0' }]);
    expect(other.host.textContent).toContain('notes.pdf');
    expect([...other.host.querySelectorAll('button')].some((b) => b.textContent === 'Preview notes.pdf')).toBe(false);
    expect(other.previewTeamsFile).not.toHaveBeenCalled();
    act(() => other.root.unmount());
    other.host.remove();
  });
});

// Value: protects=a quoted sender no Contact holds previews its recorded number in Chat (messaging-polish D1, Task 2
// review Important 1); fails_when=the "Replying to" name stays plain text; seam=ChatMessageView.
it('WhatsApp quoted sender with no Contact opens the no-Contact card', async () => {
  const base = presentation.whatsapp as ChatMessage;
  const detail = base.detail;
  if (detail?.source !== 'whatsapp') throw new Error('Expected WhatsApp fixture');
  const { host, done } = await renderMessage({
    ...base,
    detail: {
      ...detail,
      attachments: [],
      chat: { name: 'Harbor Lofts Residents', kind: 'group', contact: null },
      quoted: { messageId: 'q1', sender: 'Lena', senderAddress: '+15550142290', senderContact: null, preview: 'Hi' },
    },
  });
  document.body.append(host);
  try {
    const trigger = host.querySelector<HTMLElement>('.chat-message__quote [data-contact-profile-trigger]');
    expect(trigger?.textContent).toBe('Lena');
    await act(async () => trigger!.focus());
    const card = document.querySelector('[role="dialog"]');
    expect(card?.getAttribute('aria-label')).toBe('Profile for +15550142290');
    expect(card?.querySelector('.contact-profile-card__origin')?.textContent).toBe('WhatsApp · Harbor Lofts Residents');
  } finally {
    await done();
    host.remove();
  }
});

// messaging-polish D3: the loaded members of 1 WhatsApp album draw as 1 grid, and each member keeps its own record.
describe('WhatsApp album grid', () => {
  const setMessageStar = vi.fn(async (recordId: string, starred: boolean) => ({
    recordId,
    starred,
    sync: 'local',
    failure: null,
    providerOrigin: null,
  }));
  const member = (n: number, over: { caption?: string; hdOf?: string } = {}): ChatMessage => {
    const base = presentation.whatsapp as ChatMessage;
    if (base.detail?.source !== 'whatsapp') throw new Error('Expected WhatsApp fixture');
    const id = over.hdOf ? `whatsapp:hd-${n}` : `whatsapp:album-${n}`;
    const caption = over.caption ?? null;
    return {
      ...base,
      id,
      nativeId: over.hdOf ? `HDCOPY${n}` : `ALBUMMEMBER${n}`,
      parentId: null,
      timestamp: base.timestamp + n,
      bodyMd: caption,
      preview: caption ?? '',
      detail: {
        ...base.detail,
        id,
        quoted: null,
        forwarded: false,
        editedAt: null,
        bodyMd: caption,
        bodyStatus: caption ? 'ok' : 'source-empty',
        reactions: [],
        attachments: [
          {
            id: over.hdOf ? `hd-file-${n}` : `file-${n}`,
            mediaType: 'image',
            filename: `photo-${n}.jpg`,
            mimeType: 'image/jpeg',
            size: 10,
            bytes: 10,
            state: 'downloaded',
            error: null,
          },
        ],
        albumKey: over.hdOf ? null : 'ALBUM1',
        hdOfKey: over.hdOf ?? null,
      },
    };
  };
  const album = (count: number): ChatMessage[] =>
    Array.from({ length: count }, (_, i) => member(i + 1, i === 0 ? { caption: 'Lake weekend' } : {}));
  async function show(members: ChatMessage[], hdCopies?: Map<string, ChatMessage>) {
    setMessageStar.mockClear();
    contentMedia.mockClear();
    setBriefForTests({
      setMessageStar,
      markChatRecords: vi.fn(),
      messageStarStates: async (ids: string[]) =>
        ids.map((recordId) => ({ recordId, starred: false, sync: 'local', failure: null, providerOrigin: null })),
      onMessageReactionsChanged: () => () => undefined,
    } as never);
    const host = document.createElement('div'),
      root = createRoot(host);
    document.body.append(host);
    const render = async () =>
      act(async () =>
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(ChatMessageView, { message: members[0]!, album: { members, hdCopies } }),
          ),
        ),
      );
    await render();
    return {
      host,
      render,
      tiles: () => [...host.querySelectorAll<HTMLElement>('.album-grid__tile')],
      done: async () => {
        await act(async () => root.unmount());
        host.remove();
      },
    };
  }
  const settle = async (rounds = 5) => {
    for (let i = 0; i < rounds; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  };

  // Value: protects=one album shows as one message with its caption once (spec "Four photos with a caption");
  // fails_when=each member draws its own row, the caption repeats, or a captionless member says it has no body.
  it('four members render 2×2 with the caption once and no empty-body text', async () => {
    const { host, tiles, done } = await show(album(4));
    try {
      expect(host.querySelectorAll('article')).toHaveLength(1);
      expect(host.querySelectorAll('header strong')).toHaveLength(1);
      expect(host.querySelector('.album-grid__tiles')?.getAttribute('data-count')).toBe('4');
      expect(tiles().map((tile) => tile.dataset.albumMember)).toEqual(album(4).map((m) => m.id));
      expect(host.querySelector('.album-grid__caption')?.textContent).toBe('Lake weekend');
      expect(host.textContent?.split('Lake weekend')).toHaveLength(2);
      expect(host.querySelector('[data-testid^="content-body-notice"]')).toBeNull();
      expect(host.textContent).not.toMatch(/has no body/i);
      expect(host.querySelector('.album-grid__more')).toBeNull();
      // The row has no toolbar of its own: each tile carries its member's.
      expect(host.querySelector('.chat-message__content > .chat-message-actions')).toBeNull();
      expect(tiles().map((tile) => tile.querySelectorAll('.chat-message-actions').length)).toEqual([1, 1, 1, 1]);
    } finally {
      await done();
    }
  });

  // Value: protects=an album of more than four shows four tiles and counts the rest (spec "Six photos").
  it('six members show +2', async () => {
    const { host, tiles, done } = await show(album(6));
    try {
      expect(tiles()).toHaveLength(4);
      const more = host.querySelectorAll('.album-grid__more');
      expect(more).toHaveLength(1);
      expect(more[0]?.textContent).toBe('+2');
      expect(more[0]?.closest('.album-grid__tile')).toBe(tiles()[3]);
      expect(tiles()[3]?.querySelector('.album-grid__open')?.getAttribute('aria-label')).toBe(
        'Open photo-4.jpg, 4 of 6, 2 more',
      );
    } finally {
      await done();
    }
  });

  // Value: protects=opening a tile opens that member in the shared viewer, which reaches every loaded member
  // (spec "Six photos"); fails_when=the viewer opens at another member or cannot reach members 5 and 6.
  it('tile 2 opens the viewer and reaches member 6', async () => {
    const members = album(6);
    const { host, tiles, done } = await show(members);
    try {
      await act(async () => tiles()[1]!.querySelector<HTMLButtonElement>('.album-grid__open')!.click());
      expect(host.querySelector('.album-grid__position')?.textContent).toBe('2 of 6');
      expect(contentMedia).toHaveBeenLastCalledWith(
        expect.objectContaining({ recordId: members[1]!.id, selectedFileId: 'file-2', whatsapp: true }),
      );
      const next = host.querySelector<HTMLButtonElement>('button[aria-label="Next item"]')!;
      for (let i = 0; i < 4; i++) await act(async () => next.click());
      expect(host.querySelector('.album-grid__position')?.textContent).toBe('6 of 6');
      expect(contentMedia).toHaveBeenLastCalledWith(
        expect.objectContaining({ recordId: members[5]!.id, selectedFileId: 'file-6' }),
      );
      expect(next.disabled).toBe(true);
      // Member 6 has no tile; the viewer carries its own actions.
      expect(host.querySelector('.album-grid__viewer')?.getAttribute('data-album-member')).toBe(members[5]!.id);
      expect(host.querySelector('.album-grid__viewer .chat-message-actions')).not.toBeNull();
      await act(async () =>
        [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Close preview')!.click(),
      );
      expect(host.querySelector('.album-grid__viewer')).toBeNull();
    } finally {
      await done();
    }
  });

  // Value: protects=each member stays its own record (spec "Act on one member"); fails_when=a star on one tile writes
  // another member or the album's first record.
  it('star on tile 2 changes only member 2', async () => {
    const members = album(4);
    const { tiles, done } = await show(members);
    try {
      await settle();
      const star = tiles()[1]!.querySelector<HTMLButtonElement>('button[aria-label="Star"]');
      expect(star).not.toBeNull();
      await act(async () => star!.click());
      await settle(3);
      expect(setMessageStar).toHaveBeenCalledTimes(1);
      expect(setMessageStar).toHaveBeenCalledWith(members[1]!.id, true);
    } finally {
      await done();
    }
  });

  // Value: protects=controller ruling 1: a member's tile and viewer prefer its HD copy's media when that copy has a
  // thumbnail grant, else the original's; fails_when=the tile ignores a granted HD copy or needs one to show anything.
  it("the tile uses the HD copy's thumbnail when granted", async () => {
    const members = album(3);
    const hd = member(2, { hdOf: members[1]!.nativeId });
    thumbnails.map = new Map([
      [members[1]!.id, [{ id: 'file-2', url: 'blob:original-2' }]],
      [hd.id, [{ id: 'hd-file-2', url: 'blob:hd-2' }]],
    ]);
    const { tiles, render, done } = await show(members, new Map([[members[1]!.id, hd]]));
    try {
      expect(tiles()[1]?.dataset.albumMember).toBe(members[1]!.id);
      expect(tiles()[1]?.querySelector('img')?.getAttribute('src')).toBe('blob:hd-2');
      expect(tiles()[0]?.querySelector('img')).toBeNull();
      await act(async () => tiles()[1]!.querySelector<HTMLButtonElement>('.album-grid__open')!.click());
      expect(contentMedia).toHaveBeenLastCalledWith(
        expect.objectContaining({ recordId: hd.id, selectedFileId: 'hd-file-2' }),
      );
      // Without a grant for the HD copy, the original's still and file show.
      thumbnails.map = new Map([[members[1]!.id, [{ id: 'file-2', url: 'blob:original-2' }]]]);
      await render();
      expect(tiles()[1]?.querySelector('img')?.getAttribute('src')).toBe('blob:original-2');
      expect(contentMedia).toHaveBeenLastCalledWith(
        expect.objectContaining({ recordId: members[1]!.id, selectedFileId: 'file-2' }),
      );
    } finally {
      thumbnails.map = new Map();
      await done();
    }
  });
});

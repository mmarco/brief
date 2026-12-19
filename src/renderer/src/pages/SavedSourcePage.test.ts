// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { ChatView, ContextItem } from '../../../shared/web/types.js';
import { SavedSourcePage } from './SavedSourcePage.js';
import { allDayKey } from '../../../shared/web/allDayDate.js';
import { formatRecordDate } from '../lib/listDate.js';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

function messageCopy(id = 'message'): ContextItem {
  return {
    id,
    chatId: 'chat',
    messageId: 'answer',
    contentId: 'record-1',
    reference: { kind: 'source', source: 'slack', accountId: 'account-a', recordId: 'record-1' },
    entry: {
      contentId: 'record-1',
      source: 'slack',
      context: 'personal',
      timestamp: 1,
      title: 'Saved message',
      threadId: null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: 'Frozen message text',
    },
    origin: 'retrieval',
    attachedAt: 1,
    sourceRemoved: false,
    toolCallId: null,
    sentAs: 'snippet',
  };
}

function RouteProbe(): React.ReactElement {
  const location = useLocation();
  return React.createElement('output', { 'data-testid': 'current-route' }, location.pathname + location.search);
}

async function mountGateway(start = '/ask/chat/sources/message?open=inbox'): Promise<void> {
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [start] },
        React.createElement(RouteProbe),
        React.createElement(Link, { to: '/ask/chat/sources/other' }, 'Other source'),
        React.createElement(Link, { to: '/ask/chat/sources/message' }, 'Plain copy'),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
          React.createElement(Route, { path: '/inbox', element: React.createElement('p', null, 'Inbox target') }),
          React.createElement(Route, { path: '/ask/:chatId', element: React.createElement('p', null, 'Ask thread') }),
        ),
      ),
    );
  });
}

function shownRoute(): string {
  return host.querySelector('[data-testid="current-route"]')?.textContent ?? '';
}

it('redirects a marked messaging copy to its Ask thread without probing Inbox', async () => {
  const item = messageCopy();
  const resolver = vi.fn(async (request: { recordId: string; conversation: object; scope: object }) => ({
    scope: request.scope,
    conversation: request.conversation,
    key: 'group',
    recordId: request.recordId,
    qualifying: true,
    latestId: 'record-1',
    previousId: null,
    nextId: null,
    messageCount: 1,
  }));
  setBriefForTests({
    getChat: async () => ({ items: [item] }),
    getContactForSourceCard: async () => null,
    chatRecordTarget: async () => ({
      conversation: { source: 'slack', accountId: 'account-a', nativeConversationId: 'channel-1' },
      messageId: 'record-1',
      parentId: null,
    }),
    resolveInboxConversationTarget: resolver,
  });
  await mountGateway();
  expect(host.textContent).toContain('Ask thread');
  const url = new URL(shownRoute(), 'http://brief.local');
  expect(url.pathname).toBe('/ask/chat');
  expect(url.searchParams.get('thread')).toBe('message');
  expect(resolver).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain('Frozen message text');
});

it('defers unavailable live messages to the pane and keeps the plain copy readable', async () => {
  const item = messageCopy();
  setBriefForTests({
    getChat: async () => ({ items: [item] }),
    getContactForSourceCard: async () => null,
    chatRecordTarget: async () => null,
  });
  await mountGateway();
  expect(shownRoute()).toBe('/ask/chat?thread=message');
  const copyLink = host.querySelector<HTMLAnchorElement>('a[href="/ask/chat/sources/message"]');
  expect(host.textContent).not.toContain('Frozen message text');
  await act(async () => copyLink!.click());
  expect(shownRoute()).toBe('/ask/chat/sources/message');
  expect(host.textContent).toContain('Frozen message text');
  expect(host.textContent).toContain('only this snippet');
});

// add-slack-custom-emoji-images (Non-Goals): a saved Ask source copy stays inert. It shows the code as typed.
it('a frozen Slack copy shows a custom emoji code as typed and mounts no image', async () => {
  const copy = messageCopy();
  copy.entry.bodyMd = 'Frozen :chef-kiss: text';
  setBriefForTests({
    getChat: async () => ({ items: [copy] }),
    getContactForSourceCard: async () => null,
    chatRecordTarget: async () => null,
    messageStarStates: async () => [],
    setMessageStar: vi.fn(),
  });
  await mountGateway('/ask/chat/sources/message');
  expect(host.textContent).toContain('Frozen :chef-kiss: text');
  expect(host.querySelector('img')).toBeNull();
});

it('a frozen Ask source copy renders no star or composer', async () => {
  const states = vi.fn(async () => []),
    star = vi.fn();
  setBriefForTests({
    getChat: async () => ({ items: [messageCopy()] }),
    getContactForSourceCard: async () => null,
    chatRecordTarget: async () => null,
    messageStarStates: states,
    setMessageStar: star,
  });
  await mountGateway('/ask/chat/sources/message');
  expect(host.textContent).toContain('Frozen message text');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(host.querySelector('button[aria-label="Star"]')).toBeNull();
  expect(host.querySelector('.message-star, .chat-message-actions')).toBeNull();
  expect(host.querySelector('.mail-composer, .chat-composer, .reader-reply')).toBeNull();
  expect(states).not.toHaveBeenCalled();
  expect(star).not.toHaveBeenCalled();
});

it('routes a legacy Slack profile link to current Ask content and keeps its saved copy readable', async () => {
  const item = messageCopy();
  item.entry.metadataLines = ['Slack profile: Ada'];
  const chatRecordTarget = vi.fn();
  setBriefForTests({
    getChat: async () => ({ items: [item] }),
    getContactForSourceCard: async () => 'contact-1',
    chatRecordTarget,
  });
  await mountGateway();
  expect(shownRoute()).toBe('/ask/chat?thread=message');
  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/ask/chat/sources/message"]')!.click());
  expect(shownRoute()).toBe('/ask/chat/sources/message');
  expect(host.textContent).toContain('Frozen message text');
  expect(chatRecordTarget).not.toHaveBeenCalled();
});

it('shows saved-source unavailable when a marked route cannot load its copy', async () => {
  setBriefForTests({
    getChat: async () => {
      throw new Error('read failed');
    },
  });
  await mountGateway();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Saved source unavailable');
  expect(shownRoute()).toContain('open=inbox');
});

it('does not offer a different source when the requested copy is absent', async () => {
  setBriefForTests({ getChat: async () => ({ items: [messageCopy('other')] }) });
  await mountGateway();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Saved source unavailable');
  expect(host.textContent).not.toContain('Frozen message text');
});

it('does not invoke the former live resolver from the gateway', async () => {
  setBriefForTests({
    getChat: async () => ({ items: [messageCopy()] }),
    getContactForSourceCard: async () => {
      throw new Error('reader unavailable');
    },
  });
  await mountGateway();
  expect(shownRoute()).toBe('/ask/chat?thread=message');
  expect(host.querySelector('a[href="/ask/chat/sources/message"]')).not.toBeNull();
});

it('keeps plain-copy navigation independent of the former live resolution', async () => {
  let releaseTarget: ((value: object) => void) | undefined;
  const resolveInboxConversationTarget = vi.fn(
    async (request: { scope: object; conversation: object; recordId: string }) => ({
      scope: request.scope,
      conversation: request.conversation,
      recordId: request.recordId,
      key: 'group',
      qualifying: true,
      latestId: 'record-1',
      previousId: null,
      nextId: null,
      messageCount: 1,
    }),
  );
  setBriefForTests({
    getChat: async () => ({ items: [messageCopy()] }),
    getContactForSourceCard: async () => null,
    chatRecordTarget: () =>
      new Promise((resolve) => {
        releaseTarget = resolve;
      }),
    resolveInboxConversationTarget,
  });
  await mountGateway();
  expect(shownRoute()).toBe('/ask/chat?thread=message');
  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/ask/chat/sources/message"]')!.click());
  expect(shownRoute()).toBe('/ask/chat/sources/message');
  await act(async () =>
    releaseTarget?.({
      conversation: { source: 'slack', accountId: 'account-a', nativeConversationId: 'channel-1' },
      messageId: 'record-1',
      parentId: null,
    }),
  );
  expect(shownRoute()).toBe('/ask/chat/sources/message');
  expect(host.textContent).toContain('Frozen message text');
  expect(resolveInboxConversationTarget).not.toHaveBeenCalled();
});

it('cannot redirect an earlier marked source after the route changes', async () => {
  let releaseFirst: ((value: ChatView) => void) | undefined;
  const other = { ...messageCopy('other'), entry: { ...messageCopy().entry, title: 'Other frozen message' } };
  const getChat = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<ChatView>((resolve) => {
          releaseFirst = resolve;
        }),
    )
    .mockResolvedValue({ items: [other] } as ChatView);
  const resolveInboxConversationTarget = vi.fn();
  setBriefForTests({ getChat, resolveInboxConversationTarget });
  await mountGateway();
  expect(host.textContent).toContain('Loading');
  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/ask/chat/sources/other"]')!.click());
  expect(host.textContent).toContain('Other frozen message');
  await act(async () => releaseFirst!({ items: [messageCopy()] } as ChatView));
  expect(shownRoute()).toBe('/ask/chat/sources/other');
  expect(host.textContent).toContain('Other frozen message');
  expect(resolveInboxConversationTarget).not.toHaveBeenCalled();
});

it('does not show the previous saved source while the route changes', async () => {
  const items = [
    {
      id: 'first',
      chatId: 'chat',
      entry: {
        title: 'First source',
        source: 'gmail',
        timestamp: null,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: 'Private first body',
      },
    },
    {
      id: 'second',
      chatId: 'chat',
      entry: {
        title: 'Second source',
        source: 'gmail',
        timestamp: null,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: 'Second body',
      },
    },
  ] as unknown as ContextItem[];
  let releaseSecond: ((chat: ChatView) => void) | undefined;
  let calls = 0;
  setBriefForTests({
    getChat: () => {
      calls++;
      return calls === 1
        ? Promise.resolve({ items } as ChatView)
        : new Promise<ChatView>((resolve) => {
            releaseSecond = resolve;
          });
    },
  });
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/first'] },
        React.createElement(Link, { to: '/ask/chat/sources/second' }, 'Next source'),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    );
  });
  expect(host.textContent).toContain('Private first body');
  act(() => {
    host.querySelector<HTMLAnchorElement>('a[href="/ask/chat/sources/second"]')!.click();
  });
  expect(host.textContent).toContain('Loading saved source');
  expect(host.textContent).not.toContain('Private first body');
  await act(async () => {
    releaseSecond!({ items } as ChatView);
  });
  expect(host.textContent).toContain('Second body');
});

it('says whether the model saw a snippet or the whole record', async () => {
  const items = [
    {
      id: 'snip',
      chatId: 'chat',
      sentAs: 'snippet',
      sourceRemoved: true,
      entry: {
        title: 'Snippet source',
        source: 'gmail',
        timestamp: null,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: 'a snippet',
      },
    },
  ] as unknown as ContextItem[];
  setBriefForTests({ getChat: () => Promise.resolve({ items } as ChatView) });
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/snip'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    );
  });
  expect(host.querySelector('[data-testid="saved-source-sent-as"]')?.textContent).toBe(
    'The model saw only this snippet of the record.',
  );
});

it('returns to the chat in its one layout while current data stays separate from the frozen whole copy', async () => {
  const item = {
    id: 'whole',
    chatId: 'chat',
    contentId: 'record',
    sentAs: 'whole',
    sourceRemoved: false,
    reference: { kind: 'source', source: 'gmail', recordId: 'record', accountId: 'a' },
    entry: {
      title: 'Saved title',
      source: 'gmail',
      timestamp: null,
      bodyStatus: 'ok',
      metadataLines: [],
      bodyMd: 'Frozen body',
    },
  } as unknown as ContextItem;
  const commands: string[] = [];
  setBriefForTests(
    new Proxy(
      { getChat: () => Promise.resolve({ items: [item] } as ChatView) },
      {
        get: (target, name: string) => {
          commands.push(name);
          return target[name as keyof typeof target];
        },
      },
    ),
  );
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/whole?view=files'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    ),
  );
  expect(host.querySelector('a[href="/ask/chat"]')?.textContent).toBe('Back to chat');
  expect(host.querySelector('a[href="/content/record"]')?.textContent).toBe('Open current source');
  expect(host.querySelector('.saved-source__body')?.textContent).toBe('Frozen body');
  expect(host.textContent).toContain('whole record');
  expect(host.textContent).toContain('does not include attachment bytes');
  // Only the saved copy is read; the purge subscription is an event, not a read.
  expect(commands.filter((name) => !name.startsWith('on'))).toEqual(['getChat']);
});

it('keeps a removed source copy readable and invalid view values return to default Ask', async () => {
  const item = {
    id: 'removed',
    chatId: 'chat',
    sentAs: 'snippet',
    sourceRemoved: true,
    entry: {
      title: 'Deleted source',
      source: 'gmail',
      timestamp: null,
      bodyStatus: 'ok',
      metadataLines: [],
      bodyMd: 'Still readable',
    },
  } as unknown as ContextItem;
  setBriefForTests({ getChat: async () => ({ items: [item] }) });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/removed?view=unknown'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    ),
  );
  expect(host.querySelector('.saved-source__body')?.textContent).toBe('Still readable');
  expect(host.textContent).toContain('The live source is no longer available');
  expect(host.querySelector('a[href^="/content/"]')).toBeNull();
  expect(host.querySelector('a[href="/ask/chat"]')).not.toBeNull();
});

it('shows frozen image facts after Disconnect and treats an older copy as unknown', async () => {
  const items = [
    {
      id: 'image',
      chatId: 'chat',
      sentAs: 'whole',
      sourceRemoved: true,
      entry: {
        title: 'Image message',
        source: 'whatsapp',
        timestamp: null,
        bodyStatus: 'source-empty',
        metadataLines: [],
        bodyMd: '',
        attachmentFacts: {
          coverage: 'complete',
          attachments: [
            {
              kind: 'image',
              filename: 'photo.jpg',
              mimeType: 'image/jpeg',
              declaredSize: 42,
              availability: 'not-downloaded',
            },
          ],
        },
      },
    },
    {
      id: 'old',
      chatId: 'chat',
      sentAs: 'whole',
      sourceRemoved: true,
      entry: {
        title: 'Old message',
        source: 'whatsapp',
        timestamp: null,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: '',
      },
    },
  ] as unknown as ContextItem[];
  setBriefForTests({ getChat: () => Promise.resolve({ items } as ChatView) });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/image'] },
        React.createElement(Link, { to: '/ask/chat/sources/old' }, 'Older'),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    ),
  );
  expect(host.textContent).toContain('image · photo.jpg · image/jpeg · 42 bytes · not-downloaded');
  expect(host.textContent).toContain('The live source is no longer available');
  await act(async () => {
    host.querySelector<HTMLAnchorElement>('a[href="/ask/chat/sources/old"]')!.click();
  });
  await act(async () => {});
  expect(host.textContent).toContain('Attachment information was not saved');
  expect(host.textContent).not.toContain('No attachments reported');
});

it('dates an all-day copy by its date alone, and an older copy as before', async () => {
  const key = allDayKey('2026-10-03');
  const items = [
    {
      id: 'day',
      chatId: 'chat',
      sentAs: 'whole',
      entry: {
        title: 'Founders day',
        source: 'apple-calendar',
        timestamp: key,
        allDay: true,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: '',
      },
    },
    {
      id: 'old',
      chatId: 'chat',
      sentAs: 'whole',
      entry: {
        title: 'Older copy',
        source: 'apple-calendar',
        timestamp: key,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: '',
      },
    },
  ] as unknown as ContextItem[];
  setBriefForTests({ getChat: () => Promise.resolve({ items } as ChatView) });
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/day'] },
        React.createElement(Link, { to: '/ask/chat/sources/old' }, 'Older'),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    );
  });
  expect(host.textContent).toContain(formatRecordDate(key, true));
  expect(host.textContent).toContain('All day');
  await act(async () => {
    host.querySelector<HTMLAnchorElement>('a[href="/ask/chat/sources/old"]')!.click();
  });
  await act(async () => {});
  expect(host.textContent).toContain(formatRecordDate(key, false));
});

it('renders the actual partial snippet as Markdown, with safe links and no live read', async () => {
  const item = {
    id: 'partial',
    chatId: 'chat',
    sentAs: 'snippet',
    sourceRemoved: true,
    entry: {
      title: 'Partial',
      source: 'gmail',
      timestamp: null,
      bodyStatus: 'not-downloaded',
      metadataLines: ['Sender: Anna'],
      bodyMd:
        '# Frozen heading\n\n| A | B |\n| --- | --- |\n| saved | **text** |\n\n[safe](https://example.com) [forged](/content/live)\n\n*unfinished',
    },
  } as unknown as ContextItem;
  const commands: string[] = [];
  setBriefForTests(
    new Proxy(
      { getChat: async () => ({ items: [item] }) },
      {
        get: (target, name: string) => {
          commands.push(name);
          return target[name as keyof typeof target];
        },
      },
    ),
  );
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/partial'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    ),
  );
  expect(host.querySelector('.saved-source__body h1')?.textContent).toBe('Frozen heading');
  expect(host.querySelector('.saved-source__body table strong')?.textContent).toBe('text');
  expect(host.textContent).toContain('*unfinished');
  expect(host.textContent).toContain('Body status: not-downloaded');
  expect(host.textContent).toContain('only this snippet');
  expect(host.textContent).toContain('Attachment information was not saved');
  expect(host.querySelectorAll('.markdown-link')).toHaveLength(1);
  expect(host.querySelector('a[href="/content/live"]')).toBeNull();
  // Only the saved copy is read; the purge subscription is an event, not a read.
  expect(commands.filter((name) => !name.startsWith('on'))).toEqual(['getChat']);
});
it('reports a failed saved copy read', async () => {
  setBriefForTests({
    getChat: async () => {
      throw Error('unavailable');
    },
  });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/ask/chat/sources/missing'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/ask/:chatId/sources/:itemId',
            element: React.createElement(SavedSourcePage),
          }),
        ),
      ),
    ),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Saved source unavailable');
});

it("opens a saved Slack profile card's live source as its Contact, and a Slack message as its Content detail", async () => {
  const items = [
    {
      id: 'card',
      chatId: 'chat',
      entry: {
        title: 'Ana',
        source: 'slack',
        timestamp: null,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: 'Ana Lopez',
        reference: { kind: 'source', source: 'slack', accountId: 'acc', recordId: 'slack-profile' },
      },
    },
    {
      id: 'msg',
      chatId: 'chat',
      entry: {
        title: 'Hi',
        source: 'slack',
        timestamp: null,
        bodyStatus: 'ok',
        metadataLines: [],
        bodyMd: 'Hi',
        reference: { kind: 'source', source: 'slack', accountId: 'acc', recordId: 'slack-message' },
      },
    },
  ] as unknown as ContextItem[];
  setBriefForTests({
    getChat: async () => ({ items }) as ChatView,
    getContactForSourceCard: async (id: string) => (id === 'slack-profile' ? 'contact-ana' : null),
  });
  for (const [itemId, href] of [
    ['card', '/contact/contact-ana'],
    ['msg', '/content/slack-message'],
  ] as const) {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: [`/ask/chat/sources/${itemId}`], key: itemId },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/ask/:chatId/sources/:itemId',
              element: React.createElement(SavedSourcePage),
            }),
          ),
        ),
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.querySelector('[data-testid="saved-source-live"]')?.getAttribute('href')).toBe(href);
  }
});

// Value: protects=the version viewer offers Delete from Brief, labels Deleted at source and legacy evidence, and drops a
// copy purged in another window at once then re-reads; fails_when=the viewer keeps source content
// after acceptance or offers a fallback for a purged citation; seam=bridge fake with captured purge listener.
it('drops a copy purged in another window at once, offers no fallback, then shows the reader’s content-free copy', async () => {
  const item = { ...messageCopy(), lifecycle: 'deleted-at-source' as const, provenance: 'legacy-unverified' as const };
  const chat = (copy: ContextItem) => ({ items: [copy] }) as unknown as ChatView;
  let purge!: (change: { recordIds: string[]; accountIds: string[] }) => void;
  const reread = { resolve: (_: ChatView) => undefined as void };
  const reads: Array<Promise<ChatView>> = [
    Promise.resolve(chat(item)),
    new Promise<ChatView>((resolve) => {
      reread.resolve = resolve;
    }),
  ];
  setBriefForTests({
    getChat: vi.fn(() => reads.shift() ?? Promise.resolve(chat(item))),
    sourceRecordPurgeProgress: vi.fn(async () => null),
    onSourceDataChanged: () => () => undefined,
    onSourceEvidencePurged: (cb: typeof purge) => {
      purge = cb;
      return () => undefined;
    },
  });
  await mountGateway('/ask/chat/sources/message');
  expect(host.textContent).toContain('Frozen message text');
  expect(host.querySelector('[data-testid="source-status-note"]')?.textContent).toContain('Deleted at source');
  expect(host.querySelector('[data-testid="saved-source-legacy"]')).not.toBeNull();
  const remove = host.querySelector<HTMLButtonElement>('[data-testid="record-more"]');
  expect(remove?.disabled).toBe(false);

  await act(async () => purge({ recordIds: ['record-1'], accountIds: [] }));
  const afterPurgeText = host.textContent!;
  expect(afterPurgeText).toContain('Deleted from Brief');
  expect(afterPurgeText).not.toContain('Frozen message text');
  expect(afterPurgeText).not.toContain('Saved message');
  expect(host.querySelector('[data-testid="saved-source-live"]')).toBeNull();
  expect(host.querySelector('[data-testid="record-more"]')).toBeNull();
  // The re-read the purge asked for answers with the reader's content-free copy.
  await act(async () => reread.resolve(chat({ ...messageCopy(), lifecycle: 'deleted-from-brief' })));
  expect(host.textContent).not.toContain('Frozen message text');
});

// Value: protects=focus after Delete from Brief in the version viewer when the broadcast precedes the reply;
// fails_when=focus is lost to the body; seam=the real dialog with a bridge fake emitting the purge first.
it('moves focus to the viewer’s Deleted from Brief heading when the broadcast arrives before the reply', async () => {
  const { deleteBridge, confirmDeleteFromBrief } = await import('../components/testing/deleteFromBrief.js');
  let gone = false;
  const bridge = deleteBridge('record-1', 'slack');
  setBriefForTests({
    ...bridge,
    getChat: vi.fn(async () =>
      gone
        ? ({ items: [{ ...messageCopy(), lifecycle: 'deleted-from-brief' }] } as unknown as ChatView)
        : ({ items: [messageCopy()] } as unknown as ChatView),
    ),
    onSourceDataChanged: () => () => undefined,
    sourceRecordDelete: async (request: { recordId: string; token: string }) => {
      gone = true;
      return bridge.sourceRecordDelete(request);
    },
  });
  await mountGateway('/ask/chat/sources/message');
  await confirmDeleteFromBrief(host);
  const heading = document.activeElement as HTMLElement;
  expect(heading.tagName).toBe('H1');
  expect(heading.textContent).toBe('Deleted from Brief');
  expect(host.textContent).not.toContain('Frozen message text');
});

// Value: protects=a saved copy read by its recorded body format (preserve-source-formatting 4.3, D3); fails_when=an
// older copy without a format loses its Markdown reading, or a text copy parses its asterisks; seam=SavedSourcePage.
it('reads a saved mail copy by its recorded format and keeps Markdown for an older copy', async () => {
  for (const bodyFormat of [undefined, 'text'] as const) {
    const item = messageCopy();
    item.reference = { kind: 'source', source: 'gmail', accountId: 'account-a', recordId: 'record-1' };
    item.entry = { ...item.entry, source: 'gmail', bodyMd: '**bold**', ...(bodyFormat ? { bodyFormat } : {}) };
    setBriefForTests({
      getChat: async () => ({ items: [item] }),
      getContactForSourceCard: async () => null,
      chatRecordTarget: async () => null,
    });
    await mountGateway('/ask/chat/sources/message');
    const body = host.querySelector('.saved-source__body')!;
    if (bodyFormat) {
      expect(body.querySelector('strong')).toBeNull();
      expect(body.textContent).toContain('**bold**');
    } else {
      expect(body.querySelector('strong')?.textContent).toBe('bold');
    }
    act(() => root.unmount());
    root = createRoot(host);
  }
});

// Value: protects=an older saved copy of a source other than mail or calendar reads by its source's rule (final review,
// finding 2); fails_when=an iMessage copy without a format parses `# hi` as a heading; seam=SavedSourcePage.
it('reads an older saved iMessage copy without a format as typed', async () => {
  const item = messageCopy();
  item.reference = { kind: 'source', source: 'imessage', accountId: 'account-a', recordId: 'record-1' };
  // messageCopy records no bodyFormat: this is a copy saved before copies recorded one.
  item.entry = { ...item.entry, source: 'imessage', bodyMd: '# hi' };
  setBriefForTests({
    getChat: async () => ({ items: [item] }),
    getContactForSourceCard: async () => null,
    chatRecordTarget: async () => null,
  });
  await mountGateway('/ask/chat/sources/message');
  const body = host.querySelector('.saved-source__body')!;
  expect(body.querySelector('h1, h2, h3, h4, h5, h6')).toBeNull();
  expect(body.textContent).toContain('# hi');
});

// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief.js';
type FeedProps = {
  threads: unknown[];
  onOpen: (thread: { accountId: string; parentId: string }, recordId: string) => void;
};
const feed = vi.hoisted(() => ({ props: null as FeedProps | null }));
const chat = vi.hoisted(() => ({ navigation: { sources: [] as string[] } }));
vi.mock('../chat/ChatThreadFeed', () => ({
  ChatThreadFeed: (props: FeedProps) => ((feed.props = props), null),
}));
vi.mock('../../lib/chatState', () => ({
  useChatState: () => ({ revision: 0, summaries: [], navigation: chat.navigation }),
}));
const { InboxThreadsView, chatScopeOfChoice } = await import('./InboxThreadsView');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
let chatThreads: ReturnType<typeof vi.fn>;
const onChoose = vi.fn(),
  onOpen = vi.fn();
const flush = () => act(async () => {});
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  onChoose.mockClear();
  onOpen.mockClear();
  chatThreads = vi.fn(async () => ({
    items: [{ accountId: 'S', parentId: 'p1' }],
    nextCursor: null,
    total: 1,
    mentionCoverage: [],
  }));
  setBriefForTests({ chatThreads, onSourceDataChanged: () => () => {}, onInboxLocalChanged: () => () => {} });
  feed.props = null;
  chat.navigation.sources = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (choice: React.ComponentProps<typeof InboxThreadsView>['choice']) =>
  act(async () =>
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(InboxThreadsView, { choice, onChoose, onOpen })),
    ),
  );
// Value: protects=Threads reads only the Slack, Messages and Teams accounts within the Inbox choice (ruling K19;
// unify-teams-shared-surfaces 5.4); fails_when=a mail or WhatsApp choice maps to a feed scope, Teams is left out, or an
// account choice widens to its source; why_new=consolidate-inbox-filters 6.7; seam=the choice-to-Chat-scope mapping
it('maps the choice to the Chat scope of Slack, Messages and Teams only', () => {
  expect(chatScopeOfChoice({ kind: 'all' })).toEqual({ sources: ['slack', 'imessage', 'teams'], accountIds: [] });
  expect(chatScopeOfChoice({ kind: 'group', group: 'messaging' })).toEqual({
    sources: ['slack', 'imessage', 'teams'],
    accountIds: [],
  });
  expect(chatScopeOfChoice({ kind: 'source', source: 'slack', accountId: 'S' })).toEqual({
    sources: ['slack'],
    accountIds: ['S'],
  });
  expect(chatScopeOfChoice({ kind: 'source', source: 'teams', accountId: 'T' })).toEqual({
    sources: ['teams'],
    accountIds: ['T'],
  });
  expect(chatScopeOfChoice({ kind: 'group', group: 'email' })).toBeNull();
  expect(chatScopeOfChoice({ kind: 'source', source: 'whatsapp', accountId: null })).toBeNull();
  expect(chatScopeOfChoice({ kind: 'source', source: 'gmail', accountId: 'G' })).toBeNull();
});
// Value: protects=Review Focus 4, mail-only Threads issues no feed read and offers Messaging only;
// fails_when=the empty state reads the feed or loses its offer; why_new=consolidate-inbox-filters 6.7;
// seam=the Threads view's empty states
it('Email only explains mail threads, offers Messaging only and reads nothing', async () => {
  await render({ kind: 'group', group: 'email' });
  await flush();
  expect(host.textContent).toContain('Mail threads stay together in their conversation in Inbox.');
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show Messaging only')!.click(),
  );
  expect(onChoose).toHaveBeenCalledWith({ kind: 'group', group: 'messaging' });
  expect(chatThreads).not.toHaveBeenCalled();
  expect(feed.props).toBeNull();
});
it('WhatsApp alone explains quotes and reads nothing', async () => {
  await render({ kind: 'source', source: 'whatsapp', accountId: null });
  await flush();
  expect(host.textContent).toContain('WhatsApp replies are quotes. Read them within the conversation.');
  expect(host.textContent).not.toContain('Show Messaging only');
  expect(chatThreads).not.toHaveBeenCalled();
});
// Value: protects=Messaging only reads the feed in its Chat scope and a thread opens through the Inbox reader;
// fails_when=the feed is read in another scope or opening a thread leaves the Inbox; why_new=consolidate-inbox-filters 6.7;
// seam=the Threads view's feed and its onOpen
it('Messaging only reads the feed and opening a thread selects its root in the Inbox reader', async () => {
  await render({ kind: 'group', group: 'messaging' });
  await flush();
  expect(chatThreads).toHaveBeenCalledWith({ scope: { sources: ['slack', 'imessage', 'teams'], accountIds: [] } });
  expect(feed.props!.threads).toEqual([{ accountId: 'S', parentId: 'p1' }]);
  feed.props!.onOpen({ accountId: 'S', parentId: 'p1' }, 'slack:root-record');
  expect(onOpen).toHaveBeenCalledWith({ accountId: 'S', parentId: 'p1' }, 'slack:root-record');
});

// Value: protects=a Teams discussion is a card of the one shared feed, whatever the Chat selector holds
// (unify-teams-shared-surfaces 5.6); fails_when=a second Teams thread list reads the earlier Teams IPC or follows the
// Chat selection; why_new=5.6 removes TeamsFollowedThreads; seam=the Threads view's feed
it('lists a Teams discussion in the shared feed and reads no separate Teams list', async () => {
  chat.navigation.sources = ['slack'];
  setBriefForTests({
    chatThreads: vi.fn(async () => ({
      items: [{ accountId: 'T', parentId: 'post', source: 'teams' }],
      nextCursor: null,
      total: 1,
      mentionCoverage: [],
    })),
    onSourceDataChanged: () => () => {},
    onInboxLocalChanged: () => () => {},
  });
  await render({ kind: 'source', source: 'teams', accountId: null });
  await flush();
  expect(feed.props!.threads).toEqual([{ accountId: 'T', parentId: 'post', source: 'teams' }]);
  expect(host.querySelector('[data-testid="inbox-teams-threads"]')).toBeNull();
});

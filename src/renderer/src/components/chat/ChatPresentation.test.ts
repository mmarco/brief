import { ChatNavigationCache, readNavigationPage } from '../../lib/chatNavigationCache';
// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import presentation from './__fixtures__/presentation.json';
import { ChatMessageView } from './ChatMessageView';
import { ChatSourceNotice, chatCoverageLine } from './ChatSourceNotice';
import { ChatSourceSelector } from './ChatSourceSelector';
import { ChatSourcesPage } from '../../pages/chat/ChatSourcesPage';
import { ChatRail } from './ChatRail';
import { CHAT_SCHEMA } from '../../../../shared/web/ipc/chatSchema';
import type { ChatMessage, ChatNavigationState, SourceConversation } from '../../../../shared/web/chat';
import type { InspectionSummary } from '../../../../shared/web/sourceInspection';
import type { ConnectorState } from '../../../../shared/web/types';
import { brief, setBriefForTests } from '../../lib/brief.js';
const state = {
  cache: new ChatNavigationCache(readNavigationPage),
  navigation: {
    mode: 'chat',
    sources: ['slack', 'whatsapp', 'imessage'],
    accountIds: [],
    hiddenAccountIds: [],
  } as ChatNavigationState,
  summaries: [] as InspectionSummary[],
  statuses: [] as ConnectorState[],
  jobs: [],
  ready: true,
  choose: vi.fn(),
  refresh: vi.fn(),
  revision: 0,
};
vi.mock('../../lib/chatState', () => ({ useChatState: () => state, useOptionalChatState: () => state }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const media = vi.fn(),
  action = vi.fn(),
  release = vi.fn(),
  native = vi.fn(),
  search = vi.fn();
const virtual = vi.fn();
vi.mock('react-virtuoso', () => ({
  Virtuoso: (props: { data: unknown[]; itemContent: (index: number, row: unknown) => React.ReactNode }) => {
    virtual(props);
    return React.createElement(
      'div',
      { 'data-testid': 'virtual-rail' },
      props.data
        .slice(0, 5)
        .map((row, index) => React.createElement('div', { key: index }, props.itemContent(index, row))),
    );
  },
}));
beforeEach(() => {
  state.cache = new ChatNavigationCache(readNavigationPage);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of [media, action, release, native, search, state.choose, state.refresh]) mock.mockReset();
  state.statuses = [];
  state.summaries = [];
  state.navigation = { mode: 'chat', sources: ['slack', 'whatsapp', 'imessage'], accountIds: [], hiddenAccountIds: [] };
  media.mockImplementation(async (recordId: string) => ({ recordId, grantId: 'a'.repeat(64), attachments: [] }));
  action.mockResolvedValue(undefined);
  release.mockResolvedValue(undefined);
  setBriefForTests({
    contentMedia: media,
    releaseContentMedia: release,
    cancelContentMedia: async () => {},
    attachmentAction: action,
    saveSourceFileCopy: async () => {},
    chatNativeRecord: native,
    markChatRecords: async () => {},
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    search,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  state.cache.dispose();
});
function Location() {
  return React.createElement('output', null, useLocation().pathname + useLocation().search);
}
async function render(node: React.ReactNode) {
  await act(async () => root.render(React.createElement(MemoryRouter, null, node, React.createElement(Location))));
}
async function message(row: ChatMessage, displayed: boolean) {
  await render(React.createElement(ChatMessageView, { message: row, displayed }));
}
const summary = (source: InspectionSummary['source'], over: Partial<InspectionSummary> = {}): InspectionSummary => ({
  source,
  accountId: source,
  label: source,
  count: 10,
  enabled: true,
  phase: 'complete',
  lastSuccess: 1,
  lowerBound: null,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
  ...over,
});
it('loads the next sidebar catalog page without passing remembered mode into the strict scope', async () => {
  const row = presentation.slack as ChatMessage,
    conversation = {
      ...row.conversation,
      label: 'First channel',
      kind: 'channel',
      count: 100,
      newest: row.timestamp,
      unread: 4,
      enabled: true,
      coverage: null,
      archived: false,
      selected: true,
      unavailable: false,
      refusal: null,
    };
  const catalog = vi.fn(async (request: unknown) => {
    const parsed = CHAT_SCHEMA.conversations.parse(request);
    return {
      items: [parsed.cursor ? { ...conversation, label: 'Second channel', nativeConversationId: 'C2' } : conversation],
      total: 2,
      nextCursor: parsed.cursor ? null : 'next-page',
    };
  });
  Object.assign(brief(), {
    chatRecentDirects: async () => [],
    chatConversations: catalog,
    chatFavorites: async () => ({ items: [], total: 0, nextCursor: null }),
    chatThreads: async () => ({ items: [], total: 0, nextCursor: null }),
  });
  state.cache.setMode('recent', 'all');
  await render(React.createElement(ChatRail, { onNavigate: () => {} }));
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === 'More conversations')!
      .click(),
  );
  expect(host.textContent).toContain('First channel');
  expect(host.textContent).toContain('Second channel');
  expect(host.textContent).not.toContain('Could not load more');
  expect(catalog).toHaveBeenLastCalledWith({
    scope: { sources: ['imessage', 'slack', 'whatsapp'], accountIds: [] },
    kinds: ['channel', 'private', 'direct', 'group'],
    order: 'alphabetical',
    cursor: 'next-page',
  });
});
it('bounds a large conversation rail through the owned virtualizer without dropping native destinations', async () => {
  host.className = 'chat-rail-body';
  virtual.mockClear();
  const row = presentation.slack as ChatMessage;
  const items = Array.from({ length: 51 }, (_, i) => ({
    ...row.conversation,
    label: `Channel ${i}`,
    nativeConversationId: `C${i}`,
    kind: 'channel' as const,
    count: 1,
    newest: row.timestamp,
    unread: 0,
    enabled: true,
    coverage: null,
    archived: false,
    selected: true,
    unavailable: false,
    refusal: null,
  }));
  state.cache.setMode('recent', 'all');
  Object.assign(brief(), {
    chatRecentDirects: async () => [],
    chatConversations: async (request: { cursor?: string }) => ({
      items: request.cursor ? items.slice(50) : items.slice(0, 50),
      total: 51,
      nextCursor: request.cursor ? null : 'next',
    }),
    chatFavorites: async () => ({ items: [], total: 0, nextCursor: null }),
    chatThreads: async () => ({ items: [], total: 0, nextCursor: null }),
  });
  await render(React.createElement(ChatRail, { onNavigate: () => {} }));
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === 'More conversations')!
      .click(),
  );
  expect(host.querySelector('[data-testid=virtual-rail]')).not.toBeNull();
  expect(host.querySelectorAll('.chat-rail-row').length).toBeLessThan(51);
  const props = virtual.mock.calls.filter(([props]) => props?.data).at(-1)![0] as {
    data: Array<string | SourceConversation>;
    customScrollParent: HTMLElement;
  };
  expect(props.customScrollParent).toBe(host);
  expect(props.data.filter((item) => typeof item !== 'string')).toEqual(items);
  expect(host.querySelector('a[href*="C0"]')).not.toBeNull();
});
it('opens the local media grant for a displayed Slack row without downloading files and releases it as the row leaves', async () => {
  const row = presentation.slack as ChatMessage;
  await message(row, false);
  expect(action).not.toHaveBeenCalled();
  expect(media).not.toHaveBeenCalled();
  expect(host.textContent).toContain('3');
  await message(row, true);
  expect(action).not.toHaveBeenCalled();
  expect(media.mock.calls[0]?.[0]).toBe(row.id);
  await message(row, false);
  expect(release).toHaveBeenCalledWith('a'.repeat(64));
  expect(host.querySelector('[data-testid="content-media"]')).toBeNull();
});
it('Inbox context never fetches files or media automatically, while the displayed selected target retains existing actions', async () => {
  const whatsappWithFile = {
    ...presentation.whatsapp,
    detail: {
      ...presentation.whatsapp.detail,
      attachments: [
        {
          id: 'whatsapp:file',
          mediaType: 'image',
          filename: 'map.png',
          mimeType: 'image/png',
          size: 127,
          bytes: 127,
          state: 'downloaded',
          error: null,
        },
      ],
    },
  } as ChatMessage;
  for (const row of [presentation.slack as ChatMessage, whatsappWithFile]) {
    action.mockClear();
    media.mockClear();
    await render(React.createElement(ChatMessageView, { message: row, displayed: true, inboxContext: true }));
    expect(action).not.toHaveBeenCalled();
    expect(media).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Queued to download now');
    await render(
      React.createElement(ChatMessageView, { message: row, displayed: false, current: true, inboxContext: true }),
    );
    expect(action).not.toHaveBeenCalled();
    expect(media).not.toHaveBeenCalled();
    await render(
      React.createElement(ChatMessageView, { message: row, displayed: true, current: true, inboxContext: true }),
    );
    expect(media.mock.calls.some(([id]) => id === row.id)).toBe(true);
  }
  media.mockClear();
  await render(
    React.createElement(ChatMessageView, {
      message: presentation.whatsapp as ChatMessage,
      displayed: true,
      current: true,
      inboxContext: true,
    }),
  );
  expect(media).not.toHaveBeenCalled();
});
it('feed presentation avoids automatic media and provider file acquisition but keeps explicit actions', async () => {
  const row = presentation.slack as ChatMessage;
  const mark = vi.fn().mockResolvedValue(undefined);
  Object.assign(brief(), { markChatRecords: mark });
  await render(React.createElement(ChatMessageView, { message: row, feed: true }));
  expect(action).not.toHaveBeenCalled();
  expect(media).not.toHaveBeenCalled();
  expect(mark).not.toHaveBeenCalled();
  expect(host.querySelector('.chat-message__links a[href*="/content/"]')).toBeNull();
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.getAttribute('aria-label') === 'Mark unread')!
      .click(),
  );
  expect(mark).toHaveBeenCalledWith([row.id], false);
});
it('keeps WhatsApp edits/quotes native, resolves only this chat, and never grants tombstone media', async () => {
  const row = presentation.whatsapp as ChatMessage,
    ref = row.conversation;
  await message(row, false);
  expect(host.textContent).toContain('Forwarded');
  expect(host.textContent).toContain('Edited');
  expect(host.querySelector('a[href*="parent="]')).toBeNull();
  native.mockResolvedValue(null);
  await act(async () => host.querySelector<HTMLButtonElement>('blockquote button')!.click());
  expect(native).toHaveBeenCalledWith(ref, 'parent');
  expect(host.textContent).toContain('outside the imported history');
  native.mockResolvedValue('whatsapp:parent');
  await act(async () => host.querySelector<HTMLButtonElement>('blockquote button')!.click());
  expect(host.querySelector('output')!.textContent).toContain('message=whatsapp%3Aparent');
  const tombstone = presentation.tombstone as ChatMessage;
  await message(tombstone, true);
  // A tombstone whose text Brief never kept says so truthfully (retain-deleted-source-records).
  expect(host.textContent).toContain('Deleted at source');
  expect(host.textContent).toContain('Brief had not kept its text or files');
  expect(media).not.toHaveBeenCalled();
  expect(action).not.toHaveBeenCalled();
});
it('shows iMessage service/reactions and exact native thread/full-record links', async () => {
  const row = presentation.imessage as ChatMessage;
  await message(row, false);
  expect(host.textContent).toContain('SMS');
  expect(host.textContent).toContain('❤️');
  expect(host.textContent).toContain('Long message abbreviated');
  expect(host.querySelector('[aria-label="Reply in Messages"]')).not.toBeNull();
  expect(host.querySelector('a[href="/content/imessage%3Areply"]')).not.toBeNull();
});
it('distinguishes actual connection, permission, import, pause, refusal, retained and removal facts', async () => {
  expect(chatCoverageLine(summary('imessage', { enabled: false, accountId: null }))).toContain('Connect this source');
  expect(chatCoverageLine(summary('imessage', { enabled: false }))).toContain('retained');
  expect(
    chatCoverageLine(
      summary('whatsapp', { history: { chats: 1, reached: 0, exhausted: 0, pending: 1, unanswered: 0 } }),
    ),
  ).toContain('Brief will retry automatically');
  expect(chatCoverageLine(summary('imessage', { phase: 'importing' }))).toContain('incomplete');
  expect(
    chatCoverageLine(
      summary('slack', {
        slack: { selected: 1, importing: 0, pausedUntil: Date.now() + 60000, sessionLost: false, windowDays: 365 },
      }),
    ),
  ).toContain('paused by Slack');
  expect(
    chatCoverageLine(
      summary('slack', { slack: { selected: 1, importing: 0, pausedUntil: null, sessionLost: true, windowDays: 365 } }),
    ),
  ).toContain('Sign in again');
  expect(chatCoverageLine(summary('slack', { phase: 'cleanup-pending' }))).toContain('hidden');
  state.statuses = [{ id: 'imessage', status: 'permission-denied' }];
  await render(React.createElement(ChatSourceNotice, { source: 'imessage', summary: summary('imessage') }));
  expect(host.textContent).toContain('Permission is needed');
  const conversation: SourceConversation = {
    source: 'slack',
    accountId: 'slack',
    nativeConversationId: 'C1',
    kind: 'private',
    label: 'Private',
    count: 10,
    newest: 1,
    unread: 0,
    enabled: true,
    coverage: null,
    archived: true,
    selected: false,
    unavailable: false,
    refusal: { code: 'restricted_action', at: 1 },
  };
  await render(React.createElement(ChatSourceNotice, { source: 'slack', summary: summary('slack'), conversation }));
  expect(host.textContent).toContain('archived');
  expect(host.textContent).toContain('no longer selected');
  expect(host.textContent).toContain('restricted_action');
  expect(host.textContent).toContain('committed history is retained');
});
// Value: protects=the chat notice gives the count of the set-aside Slack conversations in the words of Settings, and
// never a failure code (make-source-imports-resilient 9.4, D11); fails_when=the notice keeps "refused by Slack" or
// shows an item code; why_new=task 9.4; seam=none
it('gives the set-aside Slack conversations as a count, and no failure code', async () => {
  state.statuses = [];
  await render(
    React.createElement(ChatSourceNotice, {
      source: 'slack',
      summary: summary('slack', {
        slack: {
          selected: 3,
          importing: 0,
          pausedUntil: null,
          sessionLost: false,
          windowDays: 365,
          refused: { count: 2, examples: [] },
        },
      }),
    }),
  );
  expect(host.textContent).toContain('2 conversations set aside. Brief tries them again later');
  expect(host.textContent).toContain('the Slack row in Settings shows the count');
  expect(host.textContent).not.toContain('refused by Slack');
  const conversation: SourceConversation = {
    source: 'slack',
    accountId: 'slack',
    nativeConversationId: 'C1',
    kind: 'private',
    label: 'Private',
    count: 10,
    newest: 1,
    unread: 0,
    enabled: true,
    coverage: null,
    archived: false,
    selected: true,
    unavailable: false,
    refusal: { code: 'slack-conversation-unavailable', at: 1 },
  };
  await render(React.createElement(ChatSourceNotice, { source: 'slack', summary: summary('slack'), conversation }));
  expect(host.textContent).toContain('Slack did not answer for this conversation');
  expect(host.textContent).not.toContain('slack-conversation-unavailable');
});

it('uses exact source/account controls, filters Teams in place and sends no Search or Teams request', async () => {
  state.summaries = [
    summary('slack', { accountId: 'one' }),
    summary('slack', { accountId: 'two', enabled: false }),
    summary('whatsapp', { accountId: 'wa' }),
  ];
  await render(React.createElement(ChatSourcesPage));
  const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  await act(async () => boxes[0]!.click());
  expect(state.choose).toHaveBeenLastCalledWith({
    mode: 'chat',
    sources: ['slack', 'whatsapp', 'imessage'],
    hiddenAccountIds: ['one'],
  });
  expect(host.textContent).toContain('Disconnected');
  expect(host.textContent).toContain('No account connected');
  expect(search).not.toHaveBeenCalled();
  await render(React.createElement(ChatSourceSelector));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  );
  const teams = document.body.querySelector<HTMLElement>('[role=menuitemcheckbox][aria-label="MS Teams"]');
  expect(teams).toBeTruthy();
  await act(async () => teams!.click());
  // MS Teams is selected by the same rule as every other source (unify-teams-shared-surfaces task 4.2).
  expect(state.choose).toHaveBeenLastCalledWith(
    expect.objectContaining({ sources: ['slack', 'whatsapp', 'imessage', 'teams'] }),
  );
  expect(state.choose.mock.lastCall?.[0]).not.toHaveProperty('teamsVisible');
  expect(document.body.querySelector('[role=dialog]')).toBeNull();
  const all = [...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')].find(
    (e) => e.textContent === 'Show all',
  )!;
  await act(async () => all.click());
  expect(state.choose).toHaveBeenLastCalledWith({
    mode: 'chat',
    sources: ['slack', 'teams', 'whatsapp', 'imessage'],
    accountIds: [],
    hiddenAccountIds: [],
  });
  const none = [...document.body.querySelectorAll<HTMLElement>('[role=menuitem]')].find(
    (e) => e.textContent === 'Show none',
  )!;
  await act(async () => none.click());
  expect(state.choose).toHaveBeenLastCalledWith({
    mode: 'chat',
    sources: [],
    accountIds: [],
    hiddenAccountIds: [],
  });
  // fix-chat-hidden-accounts: selecting a source shows all of its accounts, even when a stale hidden id of that
  // source is still in the state shown (a quick deselect and select before main answered).
  state.navigation = { mode: 'chat', sources: ['whatsapp'], accountIds: [], hiddenAccountIds: ['one', 'wa-other'] };
  await render(React.createElement(ChatSourceSelector));
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  );
  const slack = [...document.body.querySelectorAll<HTMLElement>('[role=menuitemcheckbox]')].find((e) =>
    e.textContent?.includes('Slack'),
  )!;
  await act(async () => slack.click());
  expect(state.choose).toHaveBeenLastCalledWith({
    mode: 'chat',
    sources: ['whatsapp', 'slack'],
    accountIds: [],
    hiddenAccountIds: ['wa-other'],
  });
});

// Value: protects=the chat notice says a source failure in the catalog's words and never a code, and shows it only
// while the sync status gives it (make-source-imports-resilient 15.4, D10, D11); fails_when=the notice prints the
// connector's error text, or a failure stays after a later commit; why_new=task 15.4; seam=InspectionSummary
it('says a current iMessage failure in plain words from the sync status, and no code', async () => {
  state.statuses = [{ id: 'imessage', status: 'error', error: 'imessage-invalid-row' }];
  await render(
    React.createElement(ChatSourceNotice, {
      source: 'imessage',
      summary: summary('imessage', { failureCode: 'imessage-unavailable' }),
    }),
  );
  expect(host.textContent).toContain(
    'Importing Messages stopped: a part of Brief that reads this source stopped answering.',
  );
  expect(host.textContent).not.toMatch(/imessage-|Source check needs attention/);
  // After a later commit the sync status gives no failure, and the notice shows none.
  state.statuses = [];
  await render(React.createElement(ChatSourceNotice, { source: 'imessage', summary: summary('imessage') }));
  expect(host.textContent).not.toMatch(/stopped|imessage-|needs attention/);
  // Review M6: a run that failed with an item code and committed nothing after it is stuck, and the notice says so.
  await render(
    React.createElement(ChatSourceNotice, {
      source: 'imessage',
      summary: summary('imessage', { failureCode: 'imessage-invalid-row' }),
    }),
  );
  expect(host.textContent).toContain('Importing Messages stopped: 1 message has a form that Brief cannot read.');
  expect(host.textContent).not.toMatch(/imessage-/);
  state.statuses = [];
});

it('shows a source check error when Slack has no inspection failure code', async () => {
  state.statuses = [{ id: 'slack', status: 'error', error: 'slack-unavailable' }];
  await render(React.createElement(ChatSourceNotice, { source: 'slack', summary: summary('slack') }));
  expect(host.textContent).toContain('Source check needs attention.');
  expect(host.textContent).not.toContain('slack-unavailable');
  state.statuses = [];
});

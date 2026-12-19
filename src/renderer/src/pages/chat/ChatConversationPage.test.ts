// @vitest-environment jsdom
/**
 * ChatConversationPage for Microsoft Teams (unify-teams-shared-surfaces task 4.5): a Teams conversation opens in the
 * shared history, header and thread pane. A link from before the change names the Microsoft key and the native
 * message; the page resolves it once and shows the shared address. Opening writes nothing to Teams.
 */
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief.js';
import { NavigationHistoryProvider } from '../../lib/navigationHistoryContext';
import type { ChatHistory, ChatMessage, SourceConversation } from '../../../../shared/web/chat';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';
import type { WhatsappBatch } from '../../../../shared/web/whatsappSend';

const seen = vi.hoisted(() => ({
  history: [] as unknown[],
  pane: [] as unknown[],
  // The send tests render the real history list over this window of imported messages.
  window: null as { history: ChatHistory } | null,
}));
vi.mock('../../lib/chatState', () => ({ useChatState: () => ({ revision: 0, refresh: vi.fn() }) }));
vi.mock('../../components/chat/ChatHistoryList', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/chat/ChatHistoryList')>();
  return {
    ...actual,
    ChatHistoryList: (props: Parameters<typeof actual.ChatHistoryList>[0]) => {
      seen.history.push(props.request);
      return seen.window
        ? React.createElement(actual.ChatHistoryList, props)
        : React.createElement('div', { 'data-testid': 'shared-history' });
    },
  };
});
vi.mock('../../lib/useChatHistory', () => ({
  useChatHistory: () => ({
    key: 'chat',
    history: seen.window?.history ?? null,
    firstIndex: 100,
    focusId: seen.window?.history.messages.at(-1)?.id ?? null,
    loading: false,
    busy: false,
    error: '',
    arrivals: false,
    load: vi.fn(),
    refresh: vi.fn(),
    focus: vi.fn(),
  }),
}));
vi.mock('../../components/chat/ChatMessageView', () => ({
  ChatMessageView: ({ message, sendState }: { message: ChatMessage; sendState?: React.ReactNode }) =>
    React.createElement('article', { 'data-chat-record': message.id }, message.preview, sendState),
}));
vi.mock('react-virtuoso', () => ({
  Virtuoso: React.forwardRef(function TestVirtuoso(
    { data, itemContent }: { data: unknown[]; itemContent: (index: number, item: unknown) => React.ReactNode },
    ref,
  ) {
    React.useImperativeHandle(ref, () => ({ scrollToIndex: () => {} }), []);
    return React.createElement(
      'div',
      { 'data-testid': 'history-rows' },
      data.map((item, index) => React.createElement('div', { key: index }, itemContent(index, item))),
    );
  }),
}));
vi.mock('../../components/chat/SlackThreadPane', () => ({
  SlackThreadPane: (props: { parentId: string; focusedRecordId: string | null }) => {
    seen.pane.push({ parentId: props.parentId, focusedRecordId: props.focusedRecordId });
    return React.createElement('aside', { 'aria-label': 'Thread' });
  },
}));
vi.mock('../../components/chat/ConversationComposer', () => ({ ConversationComposer: () => null }));
vi.mock('../../components/chat/ChatSourceNotice', () => ({ ChatSourceNotice: () => null }));
vi.mock('../../components/chat/ChatFavoriteButton', () => ({
  ChatFavoriteButton: () => React.createElement('button', { type: 'button' }, 'Favorite'),
}));
const { ChatConversationPage } = await import('./ChatConversationPage');

let root: Root, host: HTMLDivElement, path: string, go: NavigateFunction;
function Location(): null {
  const location = useLocation();
  path = location.pathname + location.search;
  go = useNavigate();
  return null;
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  seen.history = [];
  seen.pane = [];
  seen.window = null;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
const conversation = (over: Partial<SourceConversation> = {}): SourceConversation => ({
  source: 'teams',
  accountId: 'teams-account',
  nativeConversationId: 'design',
  label: 'Design',
  kind: 'channel',
  newest: 1,
  count: 3,
  unread: 0,
  archived: false,
  selected: true,
  unavailable: false,
  enabled: true,
  coverage: null,
  ...over,
});
function bridge(metadata: SourceConversation) {
  const calls = { teamsAction: vi.fn(), markChatRecords: vi.fn(), setTeamsAttention: vi.fn() };
  const chatTeamsLink = vi.fn(async (link: { accountId: string; message: string | null }) => ({
    conversation: { source: 'teams', accountId: 'teams-account', nativeConversationId: 'design' },
    messageId: link.message === 'reply' ? 'reply-record' : link.message,
    accountKey: 'tenant:alex@example.org',
  }));
  setBriefForTests({
    ...calls,
    // The send stores of the conversation: empty unless a test holds a send.
    whatsappBatches: async () => ({ rows: [], nextCursor: null }),
    imessageBatches: async () => ({ items: [], nextCursor: null }),
    slackSendAttempts: async () => ({ items: [], nextCursor: null }),
    // No part is dismissed unless a test dismisses one (messaging-polish D9).
    dismissedChatSends: async () => [],
    onWhatsappSendChanged: () => () => {},
    onImessageSendChanged: () => () => {},
    onSlackSendChanged: () => () => {},
    chatDraftForConversation: async () => null,
    chatTeamsLink,
    chatHistory: async () => ({ conversation: metadata, messages: [], total: 0 }),
    chatDiscussionState: async (ref: { parentId: string }) => ({ parentId: ref.parentId, followed: false }),
    chatNativeRecord: async () => 'post-record',
    readTeamsView: async () => ({
      accounts: [{ key: 'tenant:alex@example.org', address: 'alex@example.org' }],
      conversations: [{ id: 'design', kind: 'channel', teamId: 't', name: 'Design' }],
      messages: [],
      more: false,
      older: false,
    }),
  } as never);
  return { ...calls, chatTeamsLink };
}
async function open(url: string): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [url] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(Location),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/chat/conversation/:accountId/:nativeId',
              element: React.createElement(ChatConversationPage),
            }),
          ),
        ),
      ),
    ),
  );
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

it('opens an earlier Teams thread link in the shared history and thread pane, writing nothing to Teams', async () => {
  const calls = bridge(conversation());
  await open('/chat/conversation/tenant%3Aalex%40example.org/design?source=teams&message=reply&parent=post');
  expect(calls.chatTeamsLink).toHaveBeenCalledWith({
    accountId: 'tenant:alex@example.org',
    nativeConversationId: 'design',
    message: 'reply',
  });
  // The address takes the shared form: the Teams source account and the message record.
  expect(path).toBe('/chat/conversation/teams-account/design?source=teams&message=reply-record&parent=post');
  expect(host.querySelector('[data-testid="shared-history"]')).not.toBeNull();
  expect(seen.history.at(-1)).toMatchObject({
    conversation: { source: 'teams', accountId: 'teams-account', nativeConversationId: 'design' },
    aroundId: 'post-record',
  });
  expect(seen.pane.at(-1)).toEqual({ parentId: 'post', focusedRecordId: 'reply-record' });
  expect(host.querySelector('.chat-conversation-header')?.textContent).toContain('MS Teams');
  expect(host.textContent).not.toContain('Saved history only');
  for (const call of Object.values(calls).filter((c) => c !== calls.chatTeamsLink)) expect(call).not.toHaveBeenCalled();
});

// Value: protects=Teams read status changes only by the explicit header action; fails_when=opening the conversation
// marks it read, or the action is missing or sends another read value; why_new=moved from the earlier Teams reader tests
// (TeamsMessageActions.test.ts) when unify-teams-shared-surfaces 6.1 deleted it; seam=none
it('marks a Teams conversation read only by the explicit header action', async () => {
  const calls = bridge(conversation({ kind: 'group' }));
  calls.teamsAction.mockResolvedValue('confirmed');
  Object.assign((await import('../../lib/brief.js')).brief(), {
    readTeamsView: async () => ({
      accounts: [{ key: 'tenant:alex@example.org', address: 'alex@example.org' }],
      conversations: [{ id: 'design', kind: 'group', name: 'Design' }],
      messages: [],
      more: false,
      older: false,
      permissions: { send: false, owned: [], read: false },
    }),
  });
  await open('/chat/conversation/teams-account/design?source=teams');
  expect(calls.teamsAction).not.toHaveBeenCalled();
  const mark = host.querySelector<HTMLButtonElement>('button[aria-label="Mark as read in Teams"]');
  expect(mark).not.toBeNull();
  await act(async () => mark!.click());
  expect(calls.teamsAction).toHaveBeenCalledTimes(1);
  expect(calls.teamsAction).toHaveBeenCalledWith(
    expect.objectContaining({
      accountKey: 'tenant:alex@example.org',
      action: { kind: 'read', conversation: 'design', read: true },
    }),
  );
});

// Value: protects=a Teams conversation uses the same surface background as Slack, WhatsApp and iMessage;
// fails_when=the Teams history leaves the shared columns or gets a Teams container of its own; why_new=Teams regression
// fix 2026-12-14, moved from TeamsPanel.test.ts when unify-teams-shared-surfaces 6.1 deleted the earlier Teams
// transcript; seam=none
it('shows the Teams history on the shared chat surface background', async () => {
  bridge(conversation());
  await open('/chat/conversation/teams-account/design?source=teams');
  const history = host.querySelector('[data-testid="shared-history"]');
  expect(history?.closest('.chat-conversation-columns')).not.toBeNull();
  expect(history?.closest('[class*="teams-"]')).toBeNull();
  const css = readFileSync('src/renderer/src/styles/chat.css', 'utf8');
  const at = css.indexOf('\n.chat-conversation-columns {');
  expect(at).toBeGreaterThanOrEqual(0);
  expect(css.slice(at, css.indexOf('}', at))).toContain('background: var(--brief-surface);');
});

it('names a meeting chat and a private channel in the shared header', async () => {
  bridge(conversation({ kind: 'group', meeting: true, label: 'Weekly sync' }));
  await open('/chat/conversation/teams-account/design?source=teams');
  expect(host.querySelector('.chat-conversation-header')?.textContent).toContain('Meeting chat');
  act(() => root.unmount());
  root = createRoot(host);
  bridge(conversation({ kind: 'private', label: 'Secret' }));
  await open('/chat/conversation/teams-account/design?source=teams');
  expect(host.querySelector('.chat-conversation-header')?.textContent).toContain('Private channel');
});

it('says a link of a Teams account no longer in Brief is unavailable', async () => {
  bridge(conversation());
  Object.assign((await import('../../lib/brief.js')).brief(), { chatTeamsLink: async () => null });
  await open('/chat/conversation/tenant%3Agone%40example.org/design?source=teams');
  expect(host.textContent).toContain('Conversation unavailable');
});

it('keeps the Teams history mounted while a thread opens and closes, so focus can return to its reply summary', async () => {
  const calls = bridge(conversation());
  await open('/chat/conversation/teams-account/design?source=teams');
  const history = host.querySelector('[data-testid="shared-history"]');
  expect(history).not.toBeNull();
  // The reply summary opens the thread with the root message, and Close thread returns to the plain address.
  await act(async () =>
    go('/chat/conversation/teams-account/design?source=teams&message=post-record&parent=post', { replace: true }),
  );
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(seen.pane.at(-1)).toEqual({ parentId: 'post', focusedRecordId: 'post-record' });
  expect(host.querySelector('[data-testid="shared-history"]')).toBe(history);
  await act(async () => go('/chat/conversation/teams-account/design?source=teams', { replace: true }));
  for (let i = 0; i < 4; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(host.querySelector('aside[aria-label="Thread"]')).toBeNull();
  expect(host.querySelector('[data-testid="shared-history"]')).toBe(history);
  expect(history?.isConnected).toBe(true);
  expect(calls.chatTeamsLink).toHaveBeenCalledTimes(1);
});

// messaging-polish D1: the title of a direct conversation previews its other participant, a group title stays plain.
const whatsappMessage = (over: { contact?: { id: string; name: string; verified: boolean } | null; group?: boolean }) =>
  ({
    id: 'record-1',
    nativeId: 'native-1',
    conversation: { source: 'whatsapp', accountId: 'wa-account', nativeConversationId: '15550142290@s.whatsapp.net' },
    timestamp: 1,
    order: '1',
    direction: 'outgoing',
    context: 'personal',
    preview: 'Hi',
    bodyMd: 'Hi',
    abbreviated: false,
    deleted: false,
    unread: false,
    who: null,
    parentId: null,
    replyCount: null,
    detail: {
      source: 'whatsapp',
      direction: 'outgoing',
      chat: {
        name: over.group ? 'Harbor Lofts Residents' : 'Lena Park',
        kind: over.group ? 'group' : 'direct',
        contact: null,
      },
      participants: [
        { role: 'sender', self: true, name: null, address: '+14155552699', contact: null },
        { role: 'to', self: false, name: 'Lena', address: '+15550142290', contact: over.contact ?? null },
      ],
    },
  }) as unknown;
async function whatsappBridge(metadata: SourceConversation, message: unknown): Promise<void> {
  bridge(metadata);
  Object.assign((await import('../../lib/brief.js')).brief(), {
    chatHistory: async () => ({ conversation: metadata, messages: [message], total: 1 }),
    getContact: async (id: string) => ({
      id,
      displayName: 'Lena Park',
      identifiers: [],
      avatarUri: null,
      nameKnown: true,
    }),
  });
}
const whatsappConversation = (over: Partial<SourceConversation>): SourceConversation =>
  conversation({
    source: 'whatsapp',
    accountId: 'wa-account',
    nativeConversationId: '15550142290@s.whatsapp.net',
    label: 'Lena Park',
    kind: 'direct',
    ...over,
  });
const WHATSAPP_URL = '/chat/conversation/wa-account/15550142290%40s.whatsapp.net?source=whatsapp';

it('direct conversation title opens the participant card', async () => {
  await whatsappBridge(
    whatsappConversation({}),
    whatsappMessage({ contact: { id: 'c-lena', name: 'Lena Park', verified: true } }),
  );
  await open(WHATSAPP_URL);
  const title = host.querySelector('.chat-conversation-header h1');
  const link = title?.querySelector<HTMLAnchorElement>('a[href="/contact/c-lena"]');
  expect(link?.textContent).toBe('Lena Park');
  await act(async () => link!.focus());
  for (let i = 0; i < 2; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const card = document.querySelector('[role="dialog"]');
  expect(card?.getAttribute('aria-label')).toBe('Contact profile');
  expect(card?.querySelector('a.contact-profile-card__view')?.getAttribute('href')).toBe('/contact/c-lena');
});

it('direct conversation title without a Contact opens the no-Contact card', async () => {
  await whatsappBridge(whatsappConversation({ label: 'Lena' }), whatsappMessage({}));
  await open(WHATSAPP_URL);
  const trigger = host.querySelector<HTMLElement>('.chat-conversation-header h1 [data-contact-profile-trigger]');
  expect(trigger?.textContent).toBe('Lena');
  await act(async () => trigger!.focus());
  const card = document.querySelector('[role="dialog"]');
  expect(card?.getAttribute('aria-label')).toBe('Profile for +15550142290');
  expect(card?.textContent).toContain('~ Lena');
  expect(card?.querySelector('a')?.getAttribute('href')).toBe('/contacts?query=%2B15550142290&status=all');
});

it('group title opens no card', async () => {
  await whatsappBridge(
    whatsappConversation({ label: 'Harbor Lofts Residents', kind: 'group', nativeConversationId: '120363@g.us' }),
    whatsappMessage({ group: true, contact: { id: 'c-lena', name: 'Lena Park', verified: true } }),
  );
  await open('/chat/conversation/wa-account/120363%40g.us?source=whatsapp');
  const title = host.querySelector('.chat-conversation-header h1');
  expect(title?.textContent).toBe('Harbor Lofts Residents');
  expect(title?.querySelector('[data-contact-profile-trigger], a')).toBeNull();
});

// messaging-polish D4 and D5: the conversation shows the user's sends at their place in the history.
const JID = '15550142290@s.whatsapp.net';
const imported = (id: string, nativeId: string, timestamp: number): ChatMessage =>
  ({
    id,
    nativeId,
    conversation: { source: 'whatsapp', accountId: 'wa-account', nativeConversationId: JID },
    timestamp,
    order: String(timestamp),
    direction: 'outgoing',
    context: 'personal',
    preview: `Imported ${id}`,
    bodyMd: `Imported ${id}`,
    abbreviated: false,
    deleted: false,
    unread: false,
    who: null,
    parentId: null,
    replyCount: null,
    detail: null,
  }) as ChatMessage;
const sentBatch = (state: 'sent' | 'sending', nativeMessageId: string | null, createdAt = 2_000): WhatsappBatch => ({
  id: 'batch-1',
  draftId: 'draft-1',
  revision: 1,
  accountId: 'wa-account',
  targetJid: JID,
  createdAt,
  operations: [
    {
      id: 'part-1',
      batchId: 'batch-1',
      partIndex: 0,
      kind: 'text',
      requestDigest: 'a'.repeat(64),
      state,
      nativeMessageId,
      errorCode: null,
      synchronizationPending: false,
      text: 'On my way',
    },
  ],
});
async function sendBridge(
  messages: ChatMessage[] | 'missing',
  batches: WhatsappBatch[],
  extra: Record<string, unknown> = {},
): Promise<void> {
  const metadata = whatsappConversation({});
  bridge(metadata);
  if (messages !== 'missing')
    seen.window = {
      history: {
        conversation: metadata,
        messages,
        total: messages.length,
        olderCursor: null,
        newerCursor: null,
        parentImported: true,
        incompleteContext: false,
      },
    };
  Object.assign((await import('../../lib/brief.js')).brief(), {
    chatHistory: async () => {
      if (messages === 'missing') throw new Error('chat-conversation-missing');
      return { conversation: metadata, messages: messages.slice(-1), total: messages.length };
    },
    whatsappBatches: async () => ({ rows: batches, nextCursor: null }),
    markChatRecords: async () => undefined,
    ...extra,
  });
}
const rows = (): string[] =>
  [...host.querySelectorAll('[data-testid="history-rows"] > div')].map((row) => row.textContent ?? '');

it('pending send shows last in history with Sent', async () => {
  await sendBridge([imported('record-1', 'native-1', 1_000)], [sentBatch('sent', 'native-new')]);
  await open(WHATSAPP_URL);
  const shown = rows();
  expect(shown).toHaveLength(2);
  expect(shown[0]).toContain('Imported record-1');
  expect(shown[1]).toContain('On my way');
  expect(shown[1]).toContain('Sent');
  // The pending item is a sent message from the user, with its state under it.
  const pending = host.querySelector('[data-chat-send="part-1"]');
  expect(pending?.classList.contains('chat-message--outgoing')).toBe(true);
  expect(pending?.querySelector('.chat-sent-state')?.textContent).toContain('Sent');
});

it('imported message replaces the pending send', async () => {
  await sendBridge(
    [imported('record-1', 'native-1', 1_000), imported('record-2', 'native-new', 2_100)],
    [sentBatch('sent', 'native-new')],
  );
  await open(WHATSAPP_URL);
  expect(rows()).toHaveLength(2);
  expect(host.querySelector('[data-chat-send]')).toBeNull();
  expect(rows()[1]).toContain('Imported record-2');
  // Sent clears when the imported message arrives.
  expect(host.querySelector('.chat-sent-state')).toBeNull();
});

it('brand-new WhatsApp chat with no imported messages shows the destination title and the pending send', async () => {
  const chatDraft = vi.fn(async () => ({
    id: 'draft-1',
    source: 'whatsapp',
    accountId: 'wa-account',
    nativeConversationId: JID,
    parentId: null,
    recipients: [
      {
        source: 'whatsapp',
        accountId: 'wa-account',
        nativeId: JID,
        kind: 'phone',
        label: 'Lena Park',
        contactId: null,
      },
    ],
    body: 'On my way',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    files: [],
  }));
  await sendBridge('missing', [sentBatch('sending', null)], { chatDraft });
  await open(WHATSAPP_URL);
  expect(chatDraft).toHaveBeenCalledWith('draft-1');
  expect(host.querySelector('.chat-conversation-header h1')?.textContent).toBe('Lena Park');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  const pending = host.querySelector('[data-chat-send="part-1"]');
  expect(pending?.textContent).toContain('On my way');
  expect(pending?.querySelector('.chat-sent-state')?.textContent).toContain('Sending');

  // A send whose draft Brief no longer holds names the recipient by its identifier.
  act(() => root.unmount());
  root = createRoot(host);
  await sendBridge('missing', [sentBatch('sent', 'native-new')], { chatDraft: async () => null });
  await open(WHATSAPP_URL);
  expect(host.querySelector('.chat-conversation-header h1')?.textContent).toBe('+15550142290');
  expect(host.querySelector('[data-chat-send="part-1"]')?.textContent).toContain('Sent');
});

// Carried from Task 5: Slack Send again sends the conversation's current draft, and the actions share one busy state.
it("Slack Send again shows and sends the conversation's current draft, and a running action disables the others", async () => {
  const slack = conversation({
    source: 'slack',
    accountId: 'slack-account',
    nativeConversationId: 'D1',
    kind: 'direct',
  });
  bridge(slack);
  let finish: (value: unknown) => void = () => {};
  const slackSendAction = vi.fn(() => new Promise((resolve) => (finish = resolve)));
  const attempt = {
    id: 'attempt-1',
    accountId: 'slack-account',
    generation: 1,
    teamId: 'T1',
    selfId: 'U1',
    draftId: 'old-draft',
    draftRevision: 1,
    predecessorId: null,
    nativeConversationId: 'D1',
    parentId: null,
    body: 'Lunch?',
    composition: null,
    payload: '{}',
    payloadDigest: 'd',
    clientMessageId: 'c',
    state: 'uncertain',
    error: null,
    retryAfter: null,
    receipt: null,
    published: false,
    createdAt: 2_000,
    updatedAt: 2_000,
  } satisfies SlackSendAttempt;
  seen.window = {
    history: {
      conversation: slack,
      messages: [],
      total: 0,
      olderCursor: null,
      newerCursor: null,
      parentImported: true,
      incompleteContext: false,
    },
  };
  Object.assign((await import('../../lib/brief.js')).brief(), {
    slackSendAttempts: async () => ({ items: [attempt], nextCursor: null }),
    chatDraftForConversation: async () => ({ id: 'current-draft', revision: 4 }),
    chatDraft: async (id: string) => ({ id, source: 'slack', body: 'Lunch at noon?', revision: 4 }),
    slackSendAction,
  });
  await open('/chat/conversation/slack-account/D1?source=slack');
  const button = (name: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === name || b.getAttribute('aria-label') === name,
    );
  await act(async () => button('Send again…')!.click());
  expect(host.querySelector('[role="alertdialog"] pre')?.textContent).toBe('Lunch at noon?');
  await act(async () => button('Send again despite duplicate risk')!.click());
  expect(slackSendAction).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'resend',
      attemptId: 'attempt-1',
      draftId: 'current-draft',
      revision: 4,
      acknowledgeDuplicateRisk: true,
    }),
  );
  expect(button('Check delivery')?.disabled).toBe(true);
  await act(async () => finish({ ...attempt, state: 'dispatching' }));
});

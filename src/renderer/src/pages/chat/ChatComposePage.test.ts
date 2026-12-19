// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  createMemoryRouter,
  MemoryRouter,
  Route,
  RouterProvider,
  Routes,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from 'react-router-dom';
import { conversationHref, type ChatDraft, type ChatRecipient } from '../../../../shared/web/chat';
import type { InboxOutboxRow } from '../../../../shared/web/inboxConversations';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';
import type { ImessageBatchPage } from '../../../../shared/web/imessageSend';
import type { NewMessageDestination } from '../../../../shared/web/newMessageSend';
import { ChatComposePage, LocalDraftEditor } from './ChatComposePage';
import { openComposers, registerLocalDraft } from '../../lib/composeRegistry';
import { ComposeGuard } from '../../components/compose/ComposeGuard';
import { NavigationHistoryProvider } from '../../lib/navigationHistoryContext';
import { useChatState } from '../../lib/chatState';
import { brief, setBriefForTests } from '../../lib/brief.js';

vi.mock('../../lib/chatState', () => ({ useChatState: vi.fn() }));
vi.mock('../../components/chat/ChatSourceNotice', () => ({
  ChatSourceNotice: () => React.createElement('p', { 'data-testid': 'coverage-notice' }, 'Coverage notice'),
}));
const composer = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
  send: vi.fn(async () => {}),
}));
vi.mock('../../components/chat/ChatComposer', async () => ({
  NewTeamsComposer: ({ account, draftId }: { account: string; draftId?: string }) =>
    React.createElement('div', { 'data-testid': 'teams-composer', 'data-account': account, 'data-draft': draftId }),
  ChatComposer: (props: Record<string, unknown>) => {
    composer.props = props;
    const initial = props.initial as ChatDraft | null;
    const [body, setBody] = React.useState(initial?.body ?? '');
    const bodyRef = React.useRef(body);
    bodyRef.current = body;
    const savedBody = React.useRef(initial?.body ?? '');
    // The real composer's navigation check (guard-composer-navigation): unsaved text blocks until it is saved.
    React.useLayoutEffect(
      () =>
        registerLocalDraft({
          blocks: () => bodyRef.current !== savedBody.current,
          flush: async () => (await flushRef?.current?.()) ?? true,
        }),
      [],
    );
    const requestSend = props.requestSendRef as { current: typeof composer.send | null } | undefined;
    React.useEffect(() => {
      if (!requestSend || !props.newMessage) return;
      requestSend.current = composer.send;
      return () => {
        requestSend.current = null;
      };
    }, [requestSend, props.newMessage]);
    // The real composer's immediate save of pending text (its autosave runs after a debounce).
    const flushRef = props.flushRef as { current: (() => Promise<boolean>) | null } | undefined;
    React.useEffect(() => {
      if (!flushRef || !initial) return;
      const held = async (): Promise<boolean> => {
        if (bodyRef.current === savedBody.current) return true;
        const body = bodyRef.current;
        await brief().saveChatDraft({
          id: initial.id,
          revision: initial.revision,
          target: initial,
          body,
        });
        savedBody.current = body;
        return true;
      };
      flushRef.current = held;
      return () => {
        if (flushRef.current === held) flushRef.current = null;
      };
    }, [flushRef, initial]);
    return React.createElement(
      React.Fragment,
      null,
      React.createElement('textarea', {
        'aria-label': 'Mock composer text',
        value: body,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setBody(event.target.value),
      }),
      props.trailing as React.ReactNode,
    );
  },
}));
const conversationComposer = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('../../components/chat/ConversationComposer', () => ({
  ConversationComposer: (props: Record<string, unknown>) => {
    conversationComposer.props = props;
    return React.createElement('div', { 'data-testid': 'conversation-composer' });
  },
}));
vi.mock('../../components/chat/RecipientInput', () => ({
  RecipientInput: ({
    source,
    accountId,
    recipients,
    onChange,
  }: {
    source: 'imessage' | 'whatsapp';
    accountId: string;
    recipients: ChatRecipient[];
    onChange: (recipients: ChatRecipient[]) => void;
  }) =>
    React.createElement(
      'button',
      {
        onClick: () =>
          onChange([
            ...recipients,
            {
              source,
              accountId,
              nativeId: `1415555010${recipients.length}@s.whatsapp.net`,
              kind: 'phone',
              label: `Contact ${recipients.length + 1}`,
              contactId: null,
            },
          ]),
      },
      'Choose recipient',
    ),
}));

const inboxChoice = vi.hoisted(() => ({ value: null as { choice: unknown; loaded: boolean } | null }));
vi.mock('../../lib/inboxChoice', async (original) => ({
  ...(await original<typeof import('../../lib/inboxChoice')>()),
  useOptionalInboxChoice: () => inboxChoice.value,
}));
vi.mock('../../components/compose/MailComposer', () => ({
  MailComposer: ({
    target,
    renderSender,
    onSendStarted,
  }: {
    target: { accountId: string };
    renderSender: () => React.ReactNode;
    onSendStarted?: (attemptId: string, draftId: string) => void;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'mail-composer', 'data-account': target.accountId },
      renderSender(),
      React.createElement('button', { onClick: () => onSendStarted?.('attempt', 'draft') }, 'Send mail'),
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const match = vi.fn(),
  save = vi.fn(),
  whatsappStart = vi.fn(),
  imessageStart = vi.fn(),
  handoff = vi.fn(),
  draftRead = vi.fn(),
  imessageBatches = vi.fn(async (): Promise<ImessageBatchPage> => ({ items: [], nextCursor: null })),
  whatsappBatches = vi.fn(async () => ({ rows: [], nextCursor: null }));
const emptyTeams = async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false });
async function mountNewMessage(entries: string[]) {
  const visit = { pathname: '', search: '', navigate: null as NavigateFunction | null };
  function ObserveVisit() {
    const { pathname, search } = useLocation();
    visit.pathname = pathname;
    visit.search = search;
    visit.navigate = useNavigate();
    return React.createElement(
      Routes,
      null,
      React.createElement(Route, {
        path: '/inbox/compose',
        element: React.createElement(ChatComposePage, { unified: true }),
      }),
      React.createElement(Route, { path: '/inbox/sent', element: React.createElement('p', null, 'Sent conversation') }),
      React.createElement(Route, { path: '/inbox', element: React.createElement('p', null, 'Inbox') }),
    );
  }
  await act(async () =>
    root.render(React.createElement(MemoryRouter, { initialEntries: entries }, React.createElement(ObserveVisit))),
  );
  return visit;
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  inboxChoice.value = null;
  composer.send.mockClear();
  match.mockReset();
  save.mockReset();
  whatsappStart.mockReset();
  imessageStart.mockReset();
  handoff.mockReset();
  // A test's batches never reach the next test.
  whatsappBatches.mockReset().mockResolvedValue({ rows: [], nextCursor: null });
  imessageBatches.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(useChatState).mockReturnValue({
    summaries: [
      { source: 'imessage', accountId: 'imsg-account', label: 'Messages', phase: 'ready', enabled: true },
      { source: 'whatsapp', accountId: 'wa-account', label: 'WhatsApp', phase: 'ready', enabled: true },
      { source: 'slack', accountId: 'retained-account', label: 'Retained', phase: 'complete', enabled: false },
    ],
  } as ReturnType<typeof useChatState>);
  setBriefForTests({
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false }),
    matchChatRecipients: match,
    saveChatDraft: save,
    whatsappStartDraft: whatsappStart,
    imessageStartDraft: imessageStart,
    openImessageInMessages: handoff,
    imessageBatches,
    imessageBatch: async () => null,
    onImessageSendChanged: () => () => {},
    slackSendAttempts: async () => ({ items: [], nextCursor: null }),
    onSlackSendChanged: () => () => {},
    whatsappBatches,
    onWhatsappSendChanged: () => () => {},
    // No part is dismissed unless a test dismisses one (messaging-polish D9).
    dismissedChatSends: async () => [],
  });
});
it('opens the shared composer with an eligible chat account and sends nothing on entry', async () => {
  const composeAccounts = vi.fn(async () => []);
  setBriefForTests({
    composeAccounts,
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false }),
  });
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  expect(host.querySelector('h1')?.textContent).toBe('New message');
  expect(
    [...host.querySelectorAll<HTMLSelectElement>('select[aria-label="Send via"] option')].map((option) => option.value),
  ).toEqual(['imsg-account', 'wa-account']);
  expect(host.querySelector('[placeholder="Write your message..."]')).not.toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(imessageStart).not.toHaveBeenCalled();
  expect(whatsappStart).not.toHaveBeenCalled();
});

it('dispatches the saved Slack draft from the initial Send click', async () => {
  const accountId = 'slack-account';
  const target = { source: 'slack', accountId, nativeConversationId: 'D1' } as const;
  const initial: ChatDraft = {
    ...target,
    id: 'draft',
    revision: 1,
    parentId: null,
    body: '',
    files: [],
    recipients: [],
    createdAt: 1,
    updatedAt: 1,
  };
  const saved = { ...initial, revision: 2, body: 'Hello' };
  vi.mocked(useChatState).mockReturnValue({
    summaries: [{ source: 'slack', accountId, label: 'Slack', phase: 'ready', enabled: true }],
  } as ReturnType<typeof useChatState>);
  match.mockResolvedValue(target);
  save.mockResolvedValueOnce(initial).mockResolvedValueOnce(saved);
  setBriefForTests({
    composeAccounts: async () => [],
    readTeamsView: emptyTeams,
    matchChatRecipients: match,
    saveChatDraft: save,
    chatDraftForConversation: async () => null,
    chatDraft: async () => saved,
    slackSendDraftAttempt: async () => null,
    slackSendAttempts: async () => ({ items: [], nextCursor: null }),
    onSlackSendChanged: () => () => {},
    imessageBatches,
    onImessageSendChanged: () => () => {},
    whatsappBatches,
    onWhatsappSendChanged: () => () => {},
  });
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  await click('Choose recipient');
  const input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Hello');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(composer.send).not.toHaveBeenCalled();
  await click('Send');
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'draft', revision: 1, body: 'Hello' }));
  expect(composer.send).toHaveBeenCalledTimes(1);
});

it('replaces New message with the normal Sent conversation after the exact record is available', async () => {
  const newMessageDestination = vi
    .fn()
    .mockRejectedValueOnce(new Error('reader-busy'))
    .mockResolvedValueOnce({ state: 'waiting' })
    .mockResolvedValue({
      state: 'ready',
      recordId: 'gmail:sent',
      conversation: { source: 'gmail', accountId: 'mail-account', identity: { kind: 'native', id: 'thread' } },
    });
  setBriefForTests({
    composeAccounts: async () => [{ accountId: 'mail-account', provider: 'gmail', address: 'me@example.test' }],
    readTeamsView: emptyTeams,
    newMessageDestination,
  });
  vi.useFakeTimers();
  try {
    const visit = await mountNewMessage(['/inbox', '/inbox/compose']);
    expect(newMessageDestination).not.toHaveBeenCalled();
    await click('Send mail');
    expect(newMessageDestination).toHaveBeenCalledWith({
      source: 'gmail',
      accountId: 'mail-account',
      draftId: 'draft',
      attemptId: 'attempt',
    });
    expect(visit.pathname).toBe('/inbox/compose');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(visit.pathname).toBe('/inbox/sent');
    expect(new URLSearchParams(visit.search).get('record')).toBe('gmail:sent');
    await act(async () => visit.navigate?.(-1));
    expect(visit.pathname).toBe('/inbox');
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the current screen when a send result arrives after leaving New message', async () => {
  let confirm!: (result: NewMessageDestination) => void;
  setBriefForTests({
    composeAccounts: async () => [{ accountId: 'mail-account', provider: 'gmail', address: 'me@example.test' }],
    readTeamsView: emptyTeams,
    newMessageDestination: () =>
      new Promise((resolve) => {
        confirm = resolve;
      }),
  });
  const visit = await mountNewMessage(['/inbox/compose']);
  await click('Send mail');
  await act(async () => visit.navigate?.('/inbox'));
  await act(async () =>
    confirm({
      state: 'ready',
      recordId: 'gmail:sent',
      conversation: { source: 'gmail', accountId: 'mail-account', identity: { kind: 'native', id: 'thread' } },
    }),
  );
  expect(visit.pathname).toBe('/inbox');
});
it('routes a selected Teams account to the Teams new-chat composer', async () => {
  // Teams is a chat source now, so its source account is also in the chat summaries. It is offered once.
  vi.mocked(useChatState).mockReturnValue({
    summaries: [
      { source: 'teams', accountId: 'teams-source', label: 'alex@example.org', phase: 'complete', enabled: true },
    ],
  } as ReturnType<typeof useChatState>);
  setBriefForTests({
    composeAccounts: async () => [],
    readTeamsView: async () => ({
      accounts: [{ key: 'teams-work', address: 'alex@example.org' }],
      conversations: [],
      messages: [],
      older: false,
      more: false,
    }),
  });
  await act(async () =>
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true }))),
  );
  const sender = host.querySelector<HTMLSelectElement>('select[aria-label="Send via"]')!;
  expect([...sender.options].map((option) => option.value)).toContain('teams-work');
  expect([...sender.options].filter((option) => /Teams/.test(option.textContent ?? ''))).toHaveLength(1);
  await act(async () => {
    sender.value = 'teams-work';
    sender.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.querySelector('[data-testid="teams-composer"]')?.getAttribute('data-account')).toBe('teams-work');
});
it('offers Teams in the standalone new-chat account selector', async () => {
  setBriefForTests({
    readTeamsView: async () => ({
      accounts: [{ key: 'teams-work', address: 'alex@example.org' }],
      conversations: [],
      messages: [],
      older: false,
      more: false,
    }),
  });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/new'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/chat/new', element: React.createElement(ChatComposePage) }),
        ),
      ),
    ),
  );
  const account = host.querySelector<HTMLSelectElement>('select')!;
  expect([...account.options].map((option) => option.value)).toContain('teams-work');
  await act(async () => {
    account.value = 'teams-work';
    account.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.querySelector('[data-testid="teams-composer"]')?.getAttribute('data-account')).toBe('teams-work');
});

it('requires an explicit service for one typed Messages destination', async () => {
  imessageStart.mockResolvedValue({
    id: 'im-draft',
    source: 'imessage',
    accountId: 'imsg-account',
    nativeConversationId: null,
  });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/new'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/chat/new', element: React.createElement(ChatComposePage) }),
        ),
      ),
    ),
  );
  const address = host.querySelector<HTMLInputElement>('input[aria-label="New Messages address"]')!;
  expect(address).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(address, '+14155550101');
    address.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const service = host.querySelector<HTMLSelectElement>('select[aria-label="Messages service"]')!;
  await act(async () => {
    service.value = 'imessage';
    service.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('Continue');
  expect(imessageStart).toHaveBeenCalledWith({
    accountId: 'imsg-account',
    address: '+14155550101',
    service: 'imessage',
  });
});
it('opens Messages for a selected new group without sending from Brief', async () => {
  save.mockResolvedValue({ id: 'group-draft', revision: 1 });
  handoff.mockResolvedValue({ state: 'opened-app', instruction: 'Create this group in Messages.' });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/new'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/chat/new', element: React.createElement(ChatComposePage) }),
        ),
      ),
    ),
  );
  await click('Choose recipient');
  await click('Choose recipient');
  expect(host.textContent).toContain('Create group in Messages');
  await click('Create group in Messages');
  expect(handoff).toHaveBeenCalledWith({ kind: 'new-group', draftId: 'group-draft', revision: 1 });
  expect(imessageStart).not.toHaveBeenCalled();
  expect(host.querySelector('[role="status"]')?.textContent).toContain('Create this group in Messages.');
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
async function click(label: string): Promise<void> {
  await act(async () => {
    [...host.querySelectorAll('button')].find((button) => button.textContent === label)!.click();
  });
}
it('keeps selected native recipients on canceled account changes and clears them before switching accounts', async () => {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/new'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/chat/new', element: React.createElement(ChatComposePage) }),
        ),
      ),
    ),
  );
  await click('Choose recipient');
  const staged = openComposers().find((owner) => owner.composeId());
  expect(await staged?.close()).toBe('unsaved');
  const select = host.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    select.value = 'wa-account';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(host.textContent).toContain('Changing accounts replaces these recipients');
  await click('Keep current account');
  expect(select.value).toBe('imsg-account');
  await act(async () => {
    select.value = 'wa-account';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('Replace recipients');
  expect(select.value).toBe('wa-account');
  expect([...host.querySelectorAll('button')].find((button) => button.textContent === 'Continue')?.disabled).toBe(true);
  expect(match).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

async function openWhatsappNewChat(): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/new'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/chat/new', element: React.createElement(ChatComposePage) }),
        ),
      ),
    ),
  );
  const select = host.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    select.value = 'wa-account';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it('prepares a verified WhatsApp number only after explicit Continue', async () => {
  whatsappStart.mockResolvedValue({
    id: 'draft',
    source: 'whatsapp',
    accountId: 'wa-account',
    nativeConversationId: null,
  });
  await openWhatsappNewChat();
  const input = host.querySelector<HTMLInputElement>('input[type=tel]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '+14155550101');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(whatsappStart).not.toHaveBeenCalled();
  await click('Continue');
  expect(whatsappStart).toHaveBeenCalledTimes(1);
  expect(whatsappStart.mock.calls[0]![0]).toEqual({
    mode: 'phone',
    accountId: 'wa-account',
    phone: '+14155550101',
    selectedIdentity: '+14155550101',
  });
});

it('offers no WhatsApp group creation on the browser path (owner decision 2026-12-06)', async () => {
  vi.mocked(useChatState).mockReturnValue({
    ...vi.mocked(useChatState)(),
    statuses: [{ id: 'whatsapp' }],
  } as ReturnType<typeof useChatState>);
  await openWhatsappNewChat();
  await click('Choose recipient');
  await click('Choose recipient');
  expect(host.querySelector('input[type=checkbox]')).toBeNull();
  expect(host.textContent).not.toContain('Create a WhatsApp group');
  expect(host.textContent).not.toContain('Group name');
  expect(host.textContent).toContain('Brief does not create WhatsApp groups.');
  expect(whatsappStart).not.toHaveBeenCalled();
});

const draft = {
  id: 'd1',
  source: 'slack',
  accountId: 'slack-account',
  nativeConversationId: 'C1',
  parentId: '1.2',
  recipients: [],
  body: 'Saved text',
  revision: 2,
  createdAt: 1,
  updatedAt: 2,
  files: [],
};
async function renderEditor(
  embedded: boolean,
  initialDraft: ChatDraft | null = draft as ChatDraft,
  missingAttempt: SlackSendAttempt | null = null,
  chatHistory: (...args: unknown[]) => Promise<unknown> = vi.fn(async () => ({
    conversation: { imessageService: 'sms' },
  })),
): Promise<void> {
  composer.props = null;
  draftRead.mockReset().mockResolvedValue(initialDraft);
  setBriefForTests({
    chatDraft: draftRead,
    chatHistory,
    saveChatDraft: save,
    slackSendDraftAttempt: vi.fn(async () => missingAttempt),
    slackSendAttempts: async () => ({ items: [], nextCursor: null }),
    onSlackSendChanged: () => () => {},
    whatsappBatches,
    onWhatsappSendChanged: () => () => {},
    imessageBatches,
    imessageBatch: async () => null,
    onImessageSendChanged: () => () => {},
    dismissedChatSends: async () => [],
    chatTeamsLink: teamsLink,
    getNewTeamsChatDraft: async (query: { id: string }) => ({
      account: 'tenant:alex@example.org',
      id: query.id,
      revision: 1,
      body: 'Hello',
      recipients: [],
    }),
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false }),
  });
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(LocalDraftEditor, embedded ? { id: 'd1', embedded: true } : { id: 'd1' }),
      ),
    ),
  );
}
const teamsLink = vi.fn(async (link: { accountId: string; nativeConversationId: string }) => ({
  conversation: { source: 'teams', accountId: link.accountId, nativeConversationId: link.nativeConversationId },
  messageId: null,
  accountKey: 'tenant:alex@example.org',
}));
// unify-teams-shared-surfaces 5.6: a Teams draft from Drafts opens in the Teams conversation composer, inside the Teams
// facts of its conversation, never in the shared chat composer that cannot send to Teams.
it('opens a Teams draft from Drafts in the conversation composer of its Teams destination', async () => {
  conversationComposer.props = null;
  teamsLink.mockClear();
  const teamsDraft: ChatDraft = {
    ...draft,
    source: 'teams',
    accountId: 'teams-account',
    nativeConversationId: 'design',
    parentId: 'post',
    recipients: [],
  };
  await renderEditor(true, teamsDraft);
  await act(async () => {});
  expect(composer.props).toBeNull();
  expect(conversationComposer.props).toMatchObject({
    conversation: { source: 'teams', accountId: 'teams-account', nativeConversationId: 'design' },
    parent: 'post',
  });
  expect(teamsLink).toHaveBeenCalledWith({ accountId: 'teams-account', nativeConversationId: 'design', message: null });
});
// unify-teams-shared-surfaces 5.11: a new Teams chat's draft from Drafts opens in the new-chat composer of its account.
it('opens a new Teams chat draft from Drafts in the new-chat composer', async () => {
  const newChat: ChatDraft = {
    ...draft,
    source: 'teams',
    accountId: 'teams-account',
    nativeConversationId: null,
    parentId: null,
    recipients: [],
  };
  await renderEditor(true, newChat);
  await act(async () => {});
  expect(composer.props).toBeNull();
  const teams = host.querySelector('[data-testid="teams-composer"]');
  expect(teams?.getAttribute('data-account')).toBe('tenant:alex@example.org');
  expect(teams?.getAttribute('data-draft')).toBe('d1');
});
it('resumes an iMessage draft with Send available in Inbox', async () => {
  const imessageDraft: ChatDraft = {
    ...draft,
    source: 'imessage',
    accountId: 'imsg-account',
    nativeConversationId: null,
    parentId: null,
    recipients: [
      {
        source: 'imessage',
        accountId: 'imsg-account',
        nativeId: '+14155550100',
        label: '+14155550100',
        kind: 'phone',
        contactId: null,
      },
    ],
    imessagePreparation: {
      version: 1,
      draftRevision: 2,
      target: { kind: 'direct', address: '+14155550100' },
      service: 'imessage',
      directApproved: true,
    },
  };
  await renderEditor(true, imessageDraft);
  expect(composer.props).toMatchObject({ initial: imessageDraft, offerSend: true });
  expect(imessageBatches).toHaveBeenCalledWith({ accountId: 'imsg-account', draftId: 'd1', limit: 50 });
});
it('finds retained Messages status by account when a discarded draft is reopened', async () => {
  await renderEditor(true, null);
  expect(imessageBatches).toHaveBeenCalledWith({ accountId: 'imsg-account', draftId: 'd1', limit: 50 });
});
it('reads the held service before offering an existing iMessage conversation draft', async () => {
  const existing: ChatDraft = {
    ...draft,
    source: 'imessage',
    accountId: 'imsg-account',
    nativeConversationId: 'chat-guid',
    parentId: null,
  };
  await renderEditor(true, existing);
  expect(composer.props).toMatchObject({ initial: existing, imessageService: 'sms' });
});
it('draft page names the held conversation and shows no retained status once the draft is gone', async () => {
  const family = {
    source: 'imessage' as const,
    accountId: 'imsg-account',
    nativeConversationId: 'iMessage;+;chat-family',
    label: 'Family',
    kind: 'group' as const,
    imessageService: 'imessage' as const,
  };
  const chatHistory = vi.fn(async () => ({ conversation: family }));
  const existing: ChatDraft = {
    ...draft,
    source: 'imessage',
    accountId: 'imsg-account',
    nativeConversationId: family.nativeConversationId,
    parentId: null,
  };
  // The draft page hands its composer the held name, as the conversation page does.
  await renderEditor(true, existing, null, chatHistory);
  expect(chatHistory).toHaveBeenCalledWith({
    conversation: { source: 'imessage', accountId: 'imsg-account', nativeConversationId: family.nativeConversationId },
    limit: 1,
  });
  expect(composer.props).toMatchObject({
    initial: existing,
    imessageService: 'imessage',
    conversationLabel: { conversation: { nativeConversationId: family.nativeConversationId }, label: 'Family' },
  });
  // The draft is gone: its send state shows under the sent message in the conversation, not here (D8).
  act(() => root.unmount());
  root = createRoot(host);
  chatHistory.mockClear();
  imessageBatches.mockResolvedValue({
    items: [
      {
        id: 'held-batch',
        accountId: 'imsg-account',
        draftId: 'd1',
        revision: 2,
        service: 'imessage',
        target: { kind: 'conversation', guid: family.nativeConversationId, rowId: 1, isGroup: true },
        body: 'Saved text',
        files: [],
        createdAt: 1,
        parts: [
          {
            id: 'part',
            batchId: 'held-batch',
            index: 0,
            kind: 'text',
            state: 'uncertain',
            predecessorId: null,
            nativeGuid: null,
            nativeRowId: null,
            errorCode: null,
            file: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    ],
    nextCursor: null,
  });
  await renderEditor(true, null, null, chatHistory);
  expect(host.querySelector('[aria-label="Messages delivery status"]')).toBeNull();
  expect(host.querySelector('.chat-send-status')).toBeNull();
  expect(host.textContent).not.toContain(family.nativeConversationId);
});
it('keeps newer composer text mounted when a completed Messages origin disappears on revision refresh', async () => {
  const existing: ChatDraft = {
    ...draft,
    source: 'imessage',
    accountId: 'imsg-account',
    nativeConversationId: 'chat-guid',
    parentId: null,
  };
  await renderEditor(true, existing);
  const input = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Newer unsaved text');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const batch = {
    id: 'completed-batch',
    accountId: 'imsg-account',
    draftId: existing.id,
    revision: existing.revision,
    service: 'imessage' as const,
    target: { kind: 'conversation' as const, guid: 'chat-guid', rowId: 1 },
    body: existing.body,
    files: [],
    createdAt: 1,
    parts: [
      {
        id: 'part',
        batchId: 'completed-batch',
        index: 0,
        kind: 'text' as const,
        state: 'accepted' as const,
        predecessorId: null,
        nativeGuid: 'native',
        nativeRowId: 1,
        errorCode: null,
        file: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
  imessageBatches.mockResolvedValue({ items: [batch], nextCursor: null });
  draftRead.mockResolvedValue(null);
  vi.mocked(useChatState).mockReturnValue({
    summaries: [{ source: 'imessage', accountId: 'imsg-account', label: 'Messages', phase: 'ready' }],
    revision: 2,
  } as ReturnType<typeof useChatState>);
  await act(async () =>
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(LocalDraftEditor, { id: 'd1', embedded: true })),
    ),
  );
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')?.value).toBe(
    'Newer unsaved text',
  );
  expect(host.textContent).toContain('Messages accepted the parts');
  expect(host.textContent).toContain('Check Messages for delivery status');
  expect(host.textContent).not.toContain('Message sent.');
  expect(host.textContent).not.toContain('This local draft was removed');
  const replacement = { ...existing, id: 'd2', body: 'Newer unsaved text', revision: 1 };
  draftRead.mockResolvedValue(replacement);
  await act(async () => {
    (composer.props?.onDraftReplaced as (draft: ChatDraft) => void)(replacement);
  });
  expect(composer.props?.initial).toMatchObject({ id: 'd2', body: 'Newer unsaved text' });
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')?.value).toBe(
    'Newer unsaved text',
  );
  expect(host.textContent).toContain('Discard');
});
it('offers a fresh Messages choice after a completed typed draft is removed from Inbox', async () => {
  const direct: ChatDraft = {
    ...draft,
    source: 'imessage',
    accountId: 'imsg-account',
    nativeConversationId: null,
    parentId: null,
    recipients: [
      {
        source: 'imessage',
        accountId: 'imsg-account',
        nativeId: '+14155550100',
        label: '+14155550100',
        kind: 'phone',
        contactId: null,
      },
    ],
    imessagePreparation: {
      version: 1,
      draftRevision: 2,
      target: { kind: 'direct', address: '+14155550100' },
      service: 'sms',
      directApproved: true,
    },
  };
  await renderEditor(true, direct);
  imessageBatches.mockResolvedValue({
    items: [
      {
        id: 'completed-direct',
        accountId: 'imsg-account',
        draftId: 'd1',
        revision: 2,
        service: 'sms',
        target: { kind: 'direct', address: '+14155550100' },
        body: direct.body,
        files: [],
        createdAt: 1,
        parts: [
          {
            id: 'part',
            batchId: 'completed-direct',
            index: 0,
            kind: 'text',
            state: 'accepted',
            predecessorId: null,
            nativeGuid: 'native',
            nativeRowId: 1,
            errorCode: null,
            file: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    ],
    nextCursor: null,
  });
  draftRead.mockResolvedValue(null);
  vi.mocked(useChatState).mockReturnValue({
    summaries: [{ source: 'imessage', accountId: 'imsg-account', label: 'Messages', phase: 'ready' }],
    revision: 2,
  } as ReturnType<typeof useChatState>);
  await act(async () =>
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(LocalDraftEditor, { id: 'd1', embedded: true })),
    ),
  );
  expect(host.textContent).toContain('Messages accepted the parts');
  expect(host.textContent).toContain('Check Messages for delivery status');
  expect(host.textContent).not.toContain('Message sent.');
  expect(host.querySelector('a[href="/chat/new?compose=message"]')?.textContent).toBe('New Messages message');
  expect(host.textContent).not.toContain('This local draft was removed');
});
// chat-navigation "New destination with an unknown conversation identity": a reopened draft (for example after a
// relaunch) still shows the state of its sent parts while Brief has no conversation for them.
it('a reopened draft with no known conversation shows the state of its sent parts', async () => {
  const direct: ChatDraft = {
    ...draft,
    id: 'd1',
    source: 'imessage',
    accountId: 'imsg-account',
    nativeConversationId: null,
    parentId: null,
    imessagePreparation: {
      version: 1,
      draftRevision: 2,
      target: { kind: 'direct', address: '+14155550100' },
      service: 'imessage',
      directApproved: true,
    },
  };
  const part = (id: string, index: number, kind: 'text' | 'file') => ({
    id,
    batchId: 'held-batch',
    index,
    kind,
    state: 'uncertain' as const,
    predecessorId: null,
    nativeGuid: null,
    nativeRowId: null,
    errorCode: 'interrupted',
    file: kind === 'file' ? { id: 'file', filename: 'notes.txt', bytes: 5, sha256: 'a'.repeat(64) } : null,
    createdAt: 1,
    updatedAt: 1,
  });
  imessageBatches.mockResolvedValue({
    items: [
      {
        id: 'held-batch',
        accountId: 'imsg-account',
        draftId: 'd1',
        revision: 2,
        service: 'imessage',
        target: { kind: 'direct', address: '+14155550100' },
        body: direct.body,
        files: [],
        createdAt: 1,
        parts: [part('text-part', 0, 'text'), part('file-part', 1, 'file')],
      },
    ],
    nextCursor: null,
  });
  await renderEditor(false, direct);
  // The send store read, then the dismissal read (messaging-polish D9).
  for (let i = 0; i < 4; i++) await act(async () => Promise.resolve());
  const states = host.querySelector('[aria-label="Sent message state"]');
  expect(states?.textContent).toContain('Text · Not confirmed by Messages');
  expect(states?.textContent).toContain('notes.txt · Not confirmed by Messages');
  expect(imessageBatches).toHaveBeenCalledWith({ accountId: 'imsg-account', draftId: 'd1', limit: 50 });

  // A draft whose conversation Brief knows shows nothing here: the state is in that conversation.
  act(() => root.unmount());
  root = createRoot(host);
  await renderEditor(false, { ...direct, nativeConversationId: 'iMessage;-;+14155550100' });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(host.querySelector('[aria-label="Sent message state"]')).toBeNull();
});
it('recovers account-scoped WhatsApp status reads when the origin draft is missing after reload', async () => {
  await renderEditor(false, null);
  await act(async () => Promise.resolve());
  expect(whatsappBatches).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'wa-account', draftId: 'd1' }));
});
it('embeds an eligible Slack draft in Inbox with its explicit Send control', async () => {
  await renderEditor(true);
  expect(host.querySelector('main')).toBeNull();
  const section = host.querySelector('section.chat-draft-embedded')!;
  expect(section.querySelector('a[href="/inbox/drafts"]')?.textContent).toBe('Drafts & Sent');
  expect(section.textContent).toContain('Thread reply');
  expect(composer.props).toMatchObject({ initial: draft, target: draft, reply: true, offerSend: true });
});
it('the standalone editor keeps its page frame and links to Inbox Drafts', async () => {
  await renderEditor(false);
  expect(host.querySelector('main.chat-page a[href="/inbox/drafts"]')).not.toBeNull();
  expect(composer.props).toMatchObject({ initial: draft });
  expect(composer.props?.offerSend).toBeUndefined();
});
it('shows no send-status panel for a discarded Slack draft’s uncertain delivery and posts nothing', async () => {
  await renderEditor(true);
  const attempt: SlackSendAttempt = {
    id: 'attempt',
    accountId: draft.accountId,
    generation: 1,
    teamId: 'T1',
    selfId: 'U1',
    draftId: draft.id,
    draftRevision: draft.revision,
    predecessorId: null,
    nativeConversationId: 'C1',
    parentId: '1.2',
    body: 'Saved text',
    composition: null,
    payload: 'Saved text',
    payloadDigest: 'a'.repeat(64),
    clientMessageId: 'client',
    state: 'uncertain',
    error: 'transport-unknown',
    retryAfter: null,
    receipt: null,
    published: false,
    createdAt: 1,
    updatedAt: 1,
  };
  const action = vi.fn(async () => attempt);
  setBriefForTests({
    discardChatDraft: vi.fn(async () => undefined),
    slackSendAttempts: async () => ({
      items: [{ ...attempt, id: 'successor', predecessorId: attempt.id }, attempt],
      nextCursor: null,
    }),
    slackSendAction: action,
    onSlackSendChanged: () => () => {},
  });
  await press('Discard');
  await press('Discard draft');
  expect(host.textContent).toContain('This local draft was discarded.');
  expect(host.querySelector('.chat-send-status')).toBeNull();
  expect(bodyButton('Check delivery')).toBeUndefined();
  expect(bodyButton('Send again')).toBeUndefined();
  expect(action).not.toHaveBeenCalled();
});
it('restores a missing Slack draft from held uncertain evidence only after an explicit click', async () => {
  const attempt: SlackSendAttempt = {
    id: 'attempt',
    accountId: draft.accountId,
    generation: 1,
    teamId: 'T1',
    selfId: 'U1',
    draftId: draft.id,
    draftRevision: draft.revision,
    predecessorId: null,
    nativeConversationId: 'C1',
    parentId: '1.2',
    body: 'Exact held text',
    composition: null,
    payload: 'Exact held text',
    payloadDigest: 'a'.repeat(64),
    clientMessageId: 'client',
    state: 'uncertain',
    error: 'transport-unknown',
    retryAfter: null,
    receipt: null,
    published: false,
    createdAt: 1,
    updatedAt: 1,
  };
  const restored = { ...draft, id: 'new-draft', body: 'Exact held text', revision: 1 };
  save.mockResolvedValue(restored);
  await renderEditor(true, null, attempt);
  expect(host.querySelector('.chat-send-status')).toBeNull();
  expect(host.textContent).toContain('Restore local draft');
  expect(save).not.toHaveBeenCalled();
  await click('Restore local draft');
  expect(save).toHaveBeenCalledWith({
    revision: 0,
    target: {
      source: 'slack',
      accountId: draft.accountId,
      nativeConversationId: 'C1',
      parentId: '1.2',
      recipients: [],
    },
    body: 'Exact held text',
    slackComposition: null,
  });
  expect(composer.props).toMatchObject({ initial: restored, recoveredAttempt: attempt, offerSend: true });
});
// chat-local-drafts "Drafts ... support Resume and explicit Discard": the retired Chat Drafts page held Discard, so
// the editor (standalone and in Inbox › Drafts) offers it now (consolidate-inbox-filters), through the owned dialog.
const bodyButton = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
/** Radix moves focus on open and restores it on close a tick later. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
async function press(label: string): Promise<void> {
  await act(async () => bodyButton(label)!.click());
  await settle();
}
for (const embedded of [true, false])
  describe(embedded ? 'Discard in Inbox Drafts' : 'Discard on the standalone draft page', () => {
    it('asks in an alert dialog with focus inside; Keep draft discards nothing and returns focus to Discard', async () => {
      await renderEditor(embedded);
      const discard = vi.fn(async () => undefined);
      setBriefForTests({ chatDraft: vi.fn(async () => draft), discardChatDraft: discard });
      bodyButton('Discard')!.focus();
      await press('Discard');
      const dialog = document.body.querySelector<HTMLElement>('[role=alertdialog]')!;
      expect(dialog.textContent).toContain('private attachment copies');
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement?.textContent).toBe('Keep draft');
      await press('Keep draft');
      expect(document.body.querySelector('[role=alertdialog]')).toBeNull();
      expect(discard).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(bodyButton('Discard'));
    });
    it('Discard draft discards this revision and moves focus to the discarded status', async () => {
      await renderEditor(embedded);
      const discard = vi.fn(async () => undefined);
      setBriefForTests({ chatDraft: vi.fn(async () => draft), discardChatDraft: discard });
      bodyButton('Discard')!.focus();
      await press('Discard');
      await press('Discard draft');
      expect(discard).toHaveBeenCalledWith('d1', 2);
      const status = host.querySelector<HTMLElement>('[role=status]')!;
      expect(status.textContent).toBe('This local draft was discarded.');
      expect(document.activeElement).toBe(status);
      expect(bodyButton('Discard')).toBeUndefined();
    });
    it('a discard the draft changed under keeps the draft, says to refresh and returns focus to Discard', async () => {
      await renderEditor(embedded);
      setBriefForTests({
        chatDraft: vi.fn(async () => draft),
        discardChatDraft: vi.fn(async () => {
          throw new Error('chat-draft-conflict');
        }),
      });
      bodyButton('Discard')!.focus();
      await press('Discard');
      await press('Discard draft');
      expect(host.querySelector('[role=alert]')?.textContent).toBe(
        'The draft changed or is unavailable. Refresh before discarding.',
      );
      expect(composer.props).toMatchObject({ initial: draft });
      expect(document.activeElement).toBe(bodyButton('Discard'));
    });
  });

const MAIL_ACCOUNTS = [
  { accountId: 'a-apple', provider: 'apple-mail', address: 'me@icloud.example' },
  { accountId: 'b-gmail', provider: 'gmail', address: 'me@gmail.example' },
];
const sendVia = (): HTMLSelectElement => host.querySelector<HTMLSelectElement>('select[aria-label="Send via"]')!;

// Value: protects=New message starts on the account selected in Inbox, not on the first account by ID (email-compose,
// "New message SHALL prefer the selected eligible Inbox account"); fails_when=the composer opens on another account.
it('starts a New message on the mail account selected in Inbox', async () => {
  setBriefForTests({
    composeAccounts: async () => MAIL_ACCOUNTS,
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false }),
  });
  inboxChoice.value = { choice: { kind: 'source', source: 'gmail', accountId: null }, loaded: true };
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  expect(sendVia().value).toBe('b-gmail');
  expect(host.querySelector('[data-testid="mail-composer"]')?.getAttribute('data-account')).toBe('b-gmail');
});

it('opens no mail composer before the Inbox choice is known, then opens the selected account', async () => {
  setBriefForTests({
    composeAccounts: async () => MAIL_ACCOUNTS,
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false }),
  });
  inboxChoice.value = { choice: { kind: 'all' }, loaded: false };
  const page = () => React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true }));
  await act(async () => {
    root.render(page());
  });
  expect(host.querySelector('[data-testid="mail-composer"]')).toBeNull();
  expect(sendVia().disabled).toBe(true);
  inboxChoice.value = { choice: { kind: 'source', source: 'gmail', accountId: 'b-gmail' }, loaded: true };
  await act(async () => {
    root.render(page());
  });
  expect(host.querySelector('[data-testid="mail-composer"]')?.getAttribute('data-account')).toBe('b-gmail');
});

it('starts on the first mail account when Inbox shows all sources', async () => {
  setBriefForTests({
    composeAccounts: async () => MAIL_ACCOUNTS,
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false }),
  });
  inboxChoice.value = { choice: { kind: 'all' }, loaded: true };
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  expect(sendVia().value).toBe('a-apple');
});

// messaging-polish D8 (composer-controls "New message chat composer shows only the message").
async function openNewMessage(accountId: string): Promise<void> {
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  const select = sendVia();
  await act(async () => {
    select.value = accountId;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function typeInto(selector: string, value: string): Promise<void> {
  const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function chooseService(value: 'imessage' | 'sms'): Promise<void> {
  const service = host.querySelector<HTMLSelectElement>('select[aria-label="Messages service"]')!;
  await act(async () => {
    service.value = value;
    service.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
const startButton = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('button.chat-start-draft')!;

async function sendWhatsappNewMessage(
  destination: 'waiting' | 'stopped' = 'waiting',
): Promise<{ saved: ChatDraft; readDraft: ReturnType<typeof vi.fn> }> {
  const peer = '14155550100@s.whatsapp.net';
  const prepared: ChatDraft = {
    id: 'wa-draft',
    source: 'whatsapp',
    accountId: 'wa-account',
    nativeConversationId: peer,
    parentId: null,
    recipients: [
      {
        source: 'whatsapp',
        accountId: 'wa-account',
        nativeId: peer,
        kind: 'phone',
        label: 'Contact 1',
        contactId: null,
      },
    ],
    body: '',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    files: [],
  };
  const saved: ChatDraft = {
    ...prepared,
    body: 'Hello',
    revision: 2,
    files: [{ id: 'f1', draftId: 'wa-draft', filename: 'report.pdf', bytes: 1258291, state: 'ready', error: null }],
  };
  whatsappStart.mockResolvedValue(prepared);
  save.mockResolvedValue(saved);
  const readDraft = vi.fn(async (): Promise<ChatDraft | null> => saved);
  setBriefForTests({
    composeAccounts: async () => [],
    readTeamsView: emptyTeams,
    whatsappStartDraft: whatsappStart,
    saveChatDraft: save,
    chatDraft: readDraft,
    newMessageDestination: async () => ({ state: destination }),
    discardChatDraft: vi.fn(async () => undefined),
    slackSendDraftAttempt: async () => null,
    slackSendAttempts: async () => ({ items: [], nextCursor: null }),
    onSlackSendChanged: () => () => {},
    whatsappBatches,
    onWhatsappSendChanged: () => () => {},
    imessageBatches,
    imessageBatch: async () => null,
    onImessageSendChanged: () => () => {},
    dismissedChatSends: async () => [],
  });
  await openNewMessage('wa-account');
  await click('Choose recipient');
  await typeInto('textarea[aria-label="Message"]', 'Hello');
  await click('Send');
  return { saved, readDraft };
}

it('WhatsApp New message shows no Local draft heading, coverage notice, send preview or byte counts', async () => {
  const { saved } = await sendWhatsappNewMessage();
  expect(composer.props).toMatchObject({ initial: saved, newMessage: true });
  const headings = [...host.querySelectorAll('h1, h2, h3')].map((heading) => heading.textContent);
  expect(headings).toEqual(['New message']);
  expect(host.querySelector('a[href="/inbox/drafts"]')).toBeNull();
  expect(host.querySelector('[data-testid="coverage-notice"]')).toBeNull();
  expect(host.textContent).not.toContain('send preview');
  expect(host.textContent).not.toContain('bytes');
});

it('iMessage composer shows SMS beside Send', async () => {
  setBriefForTests({ composeAccounts: async () => [], readTeamsView: emptyTeams });
  await openNewMessage('imsg-account');
  await typeInto('input[aria-label="New Messages address"]', '+14155550101');
  await chooseService('sms');
  expect(startButton().previousElementSibling?.textContent).toBe('SMS');
  await chooseService('imessage');
  expect(startButton().previousElementSibling?.textContent).toBe('iMessage');
});

it('blocked Send shows one reason line', async () => {
  setBriefForTests({ composeAccounts: async () => [], readTeamsView: emptyTeams });
  await openNewMessage('imsg-account');
  await chooseService('sms');
  await typeInto('input[aria-label="New Messages address"]', 'alice@example.com');
  await typeInto('textarea[aria-label="Message"]', 'Hello');
  expect(startButton().disabled).toBe(true);
  const reasons = host.querySelectorAll('.message-compose__actions .chat-composer__blocked');
  expect(reasons).toHaveLength(1);
  expect(reasons[0]!.textContent).toBe('Email works with iMessage only.');
});

it('New message keeps Sending once the sent draft completes, while Brief waits for the conversation', async () => {
  const { readDraft } = await sendWhatsappNewMessage();
  await act(async () =>
    (composer.props!.onSendStarted as (send: unknown) => void)({
      source: 'whatsapp',
      accountId: 'wa-account',
      draftId: 'wa-draft',
      attemptId: 'wa-batch',
    }),
  );
  // Main completes the sent draft: the card says Sending, not that the draft was removed.
  readDraft.mockResolvedValue(null);
  vi.mocked(useChatState).mockReturnValue({
    ...vi.mocked(useChatState)(),
    revision: 2,
  } as ReturnType<typeof useChatState>);
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  expect(host.querySelector('[data-testid="inbox-local-draft"] [role="status"]')?.textContent).toBe('Sending…');
  expect(host.textContent).not.toContain('This local draft was removed');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

const startedSend = () =>
  act(async () =>
    (composer.props!.onSendStarted as (send: unknown) => void)({
      source: 'whatsapp',
      accountId: 'wa-account',
      draftId: 'wa-draft',
      attemptId: 'wa-batch',
    }),
  );
it('New message shows the state of each sent part, with Check and Send again, while the conversation is unknown', async () => {
  await sendWhatsappNewMessage();
  whatsappBatches.mockResolvedValue({
    rows: [
      {
        id: 'wa-batch',
        draftId: 'wa-draft',
        revision: 2,
        accountId: 'wa-account',
        targetJid: '14155550100@s.whatsapp.net',
        createdAt: 5,
        operations: [
          {
            id: 'wa-text',
            batchId: 'wa-batch',
            partIndex: 0,
            kind: 'text',
            requestDigest: 'a'.repeat(64),
            state: 'uncertain',
            nativeMessageId: null,
            errorCode: null,
            synchronizationPending: false,
          },
        ],
      },
    ],
    nextCursor: null,
  } as never);
  await startedSend();
  // The send store read, then the dismissal read (messaging-polish D9).
  for (let i = 0; i < 4; i++) await act(async () => Promise.resolve());
  const states = host.querySelector('[aria-label="Sent message state"]')!;
  expect(states.textContent).toContain('Text · Not confirmed by WhatsApp');
  const labels = [...states.querySelectorAll('button')].map((button) => button.textContent);
  // The draft still holds revision 2, which the uncertain part blocks: no Dismiss, so Check stays reachable (I1).
  expect(labels).toEqual(['Check', 'Send again…']);
  expect(whatsappBatches).toHaveBeenCalledWith({ accountId: 'wa-account', draftId: 'wa-draft', limit: 50 });
});
it('Discard after a New message send shows the discard, not Sending', async () => {
  await sendWhatsappNewMessage();
  await startedSend();
  await press('Discard');
  await press('Discard draft');
  expect(host.textContent).toContain('This local draft was discarded.');
  expect(host.textContent).not.toContain('Sending…');
});
it.each([
  ['not confirmed', 'create-group', 'uncertain', 'waiting'],
  ['not confirmed', 'create-group', 'uncertain', 'stopped'],
  ['not sent', 'text', 'failed-before-dispatch', 'waiting'],
  ['not sent', 'text', 'failed-before-dispatch', 'stopped'],
] as const)(
  'New message says neither Sending nor Sent while a part is %s (%s part, %s, destination %s)',
  async (_label, kind, state, destination) => {
    const { readDraft } = await sendWhatsappNewMessage(destination);
    whatsappBatches.mockResolvedValue({
      rows: [
        {
          id: 'wa-batch',
          draftId: 'wa-draft',
          revision: 2,
          accountId: 'wa-account',
          targetJid: null,
          createdAt: 5,
          operations: [
            {
              id: 'wa-group',
              batchId: 'wa-batch',
              partIndex: 0,
              kind,
              requestDigest: 'a'.repeat(64),
              state,
              nativeMessageId: null,
              errorCode: null,
              synchronizationPending: false,
            },
          ],
        },
      ],
      nextCursor: null,
    } as never);
    await startedSend();
    readDraft.mockResolvedValue(null);
    vi.mocked(useChatState).mockReturnValue({
      ...vi.mocked(useChatState)(),
      revision: 2,
    } as ReturnType<typeof useChatState>);
    await act(async () => {
      root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
    });
    for (let i = 0; i < 4; i++) await act(async () => Promise.resolve());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(composer.props?.destinationStopped).toBe(destination === 'stopped');
    expect(host.querySelector('[aria-label="Sent message state"]')).not.toBeNull();
    // The part's own state line says what happened; the page adds no progress line that claims Sending or Sent.
    const statuses = [...host.querySelectorAll('[data-testid="inbox-local-draft"] [role="status"]')].map(
      (status) => status.textContent,
    );
    expect(statuses).not.toContain('Sent');
    expect(statuses).not.toContain('Sending…');
    expect(host.textContent).not.toContain('Sending…');
  },
);
it('New message ends Sending when the destination check stops', async () => {
  const { readDraft } = await sendWhatsappNewMessage('stopped');
  await startedSend();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(composer.props?.destinationStopped).toBe(true);
  readDraft.mockResolvedValue(null);
  vi.mocked(useChatState).mockReturnValue({
    ...vi.mocked(useChatState)(),
    revision: 2,
  } as ReturnType<typeof useChatState>);
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  expect(host.textContent).not.toContain('Sending…');
  expect(host.querySelector('[data-testid="inbox-local-draft"] [role="status"]')?.textContent).toBe('Sent');
});

// messaging-polish D7 (chat-local-drafts "New message lists and resumes drafts").
describe('Drafts in New message', () => {
  const recipient = (label: string, nativeId: string): ChatRecipient => ({
    source: 'whatsapp',
    accountId: 'wa-account',
    nativeId,
    kind: 'phone',
    label,
    contactId: null,
  });
  const chatDraft = (id: string, overrides: Partial<ChatDraft>): ChatDraft => ({
    id,
    source: 'whatsapp',
    accountId: 'wa-account',
    nativeConversationId: null,
    parentId: null,
    recipients: [],
    body: '',
    revision: 1,
    createdAt: 1,
    updatedAt: 1,
    files: [],
    ...overrides,
  });
  const quote = {
    accountId: 'wa-account',
    chatJid: '14155550199@s.whatsapp.net',
    recordId: 'record',
    messageId: 'quoted',
    senderJid: '14155550199@s.whatsapp.net',
    recordRevision: 1,
  };
  const row = (draft: ChatDraft, to: string, timestamp: number): InboxOutboxRow => ({
    id: `draft:${draft.id}`,
    kind: 'local-draft',
    source: draft.source,
    accountId: draft.accountId,
    recordId: null,
    draftId: draft.id,
    to,
    subject: null,
    excerpt: draft.body,
    timestamp,
    conversation: null,
  });
  let store: Map<string, ChatDraft>;
  let visit: { pathname: string; search: string; navigate: NavigateFunction | null };
  const saves: { id: string; body: string; at: string }[] = [];
  function seed(drafts: ChatDraft[], rows: InboxOutboxRow[], extra: Record<string, unknown> = {}): void {
    store = new Map(drafts.map((item) => [item.id, item]));
    saves.length = 0;
    setBriefForTests({
      composeAccounts: async () => [],
      readTeamsView: emptyTeams,
      inboxDrafts: vi.fn(async () => ({ rows, total: rows.length, next: null })),
      chatDraft: async (id: string) => store.get(id) ?? null,
      chatHistory: async () => ({ conversation: {} }),
      saveChatDraft: async (input: { id: string; revision: number; body: string }) => {
        saves.push({ id: input.id, body: input.body, at: visit.pathname });
        const next = { ...store.get(input.id)!, body: input.body, revision: input.revision + 1 };
        store.set(next.id, next);
        return next;
      },
      newMessageDestination: async () => ({ state: 'waiting' }),
      slackSendDraftAttempt: async () => null,
      slackSendAttempts: async () => ({ items: [], nextCursor: null }),
      onSlackSendChanged: () => () => {},
      whatsappBatches,
      onWhatsappSendChanged: () => () => {},
      imessageBatches,
      imessageBatch: async () => null,
      onImessageSendChanged: () => () => {},
      dismissedChatSends: async () => [],
      onComposeStatus: () => () => {},
      onComposeQuit: () => () => {},
      onSourceDataChanged: () => () => {},
      ...extra,
    });
  }
  async function mount(entries: string[]): Promise<void> {
    visit = { pathname: '', search: '', navigate: null };
    function ObserveVisit() {
      const { pathname, search } = useLocation();
      visit.pathname = pathname;
      visit.search = search;
      visit.navigate = useNavigate();
      return React.createElement(
        Routes,
        null,
        React.createElement(Route, { path: '/chat/new', element: React.createElement(ChatComposePage) }),
        React.createElement(Route, { path: '/chat/draft/:draftId', element: React.createElement(ChatComposePage) }),
        React.createElement(Route, {
          path: '/chat/conversation/:accountId/:nativeId',
          element: React.createElement('p', null, 'Conversation'),
        }),
        React.createElement(Route, { path: '/inbox', element: React.createElement('p', null, 'Inbox') }),
      );
    }
    await act(async () =>
      root.render(React.createElement(MemoryRouter, { initialEntries: entries }, React.createElement(ObserveVisit))),
    );
    await flush();
  }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 4; i++) await act(async () => Promise.resolve());
  };
  const draftsButton = (): HTMLButtonElement =>
    host.querySelector<HTMLButtonElement>('button[aria-controls="new-message-drafts"]')!;
  const listed = (): string[] =>
    [...host.querySelectorAll('.drafts-panel__row .drafts-panel__to')].map((item) => item.textContent ?? '');
  async function choose(to: string): Promise<void> {
    const target = [...host.querySelectorAll<HTMLButtonElement>('.drafts-panel__row')].find(
      (item) => item.querySelector('.drafts-panel__to')?.textContent === to,
    )!;
    await act(async () => target.click());
    await flush();
  }
  async function openDrafts(): Promise<void> {
    await act(async () => draftsButton().click());
  }

  const priya = chatDraft('wa-priya', {
    nativeConversationId: '14155550101@s.whatsapp.net',
    recipients: [recipient('Priya', '14155550101@s.whatsapp.net')],
    body: 'See you at the station',
    files: [{ id: 'f1', draftId: 'wa-priya', filename: 'ticket.pdf', bytes: 2048, state: 'ready', error: null }],
  });
  const sam = chatDraft('wa-sam', { recipients: [recipient('Sam', '14155550102@s.whatsapp.net')], body: 'Call me' });
  const quoted = chatDraft('wa-quoted', {
    nativeConversationId: quote.chatJid,
    body: 'Agreed',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: quote.chatJid,
      group: null,
      quote,
      mentions: [],
    },
  });
  const mailRow: InboxOutboxRow = {
    ...row(sam, 'Ana', 9),
    id: 'email-draft:m1',
    kind: 'email-draft',
    source: 'gmail',
    draftId: 'm1',
  };
  const rows = [row(priya, 'Priya', 1000), row(quoted, 'Family', 2000), row(sam, 'Sam', 3000), mailRow];

  it('Drafts · 3 opens the panel newest first', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/chat/new?compose=message']);
    expect(draftsButton().querySelector('.message-compose__drafts-label')?.textContent).toBe('Drafts · 3');
    expect(draftsButton().getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('aside[aria-label="Drafts"]')).toBeNull();
    await openDrafts();
    expect(draftsButton().getAttribute('aria-expanded')).toBe('true');
    expect(listed()).toEqual(['Sam', 'Family', 'Priya']);
  });

  it('choosing a New message draft replaces the route with /chat/draft/:id and loads its account, recipient, text and file', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/inbox', '/chat/new?compose=message']);
    await openDrafts();
    await choose('Priya');
    expect(visit.pathname).toBe('/chat/draft/wa-priya');
    expect(sendVia().value).toBe('wa-account');
    expect(composer.props).toMatchObject({ initial: priya, target: priya, newMessage: true });
    expect((composer.props!.target as ChatDraft).recipients.map((item) => item.label)).toEqual(['Priya']);
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!.value).toBe(
      'See you at the station',
    );
    expect((composer.props!.initial as ChatDraft).files.map((file) => file.filename)).toEqual(['ticket.pdf']);
    // The panel stays open and marks the open draft.
    const open = host.querySelector('.drafts-panel__row[aria-current="true"] .drafts-panel__to');
    expect(open?.textContent).toBe('Priya');
    expect(saves).toEqual([]);
    // Replace: Back leaves New message.
    await act(async () => visit.navigate?.(-1));
    expect(visit.pathname).toBe('/inbox');
  });

  it('choosing a reply draft opens its conversation with the quote', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/chat/new?compose=message']);
    await openDrafts();
    await choose('Family');
    expect(`${visit.pathname}${visit.search}`).toBe(
      conversationHref({ source: 'whatsapp', accountId: 'wa-account', nativeConversationId: quote.chatJid }),
    );
    // The conversation composer reads this draft, with its quote, for that conversation; nothing changed it.
    expect(store.get('wa-quoted')).toEqual(quoted);
    expect(saves).toEqual([]);
  });

  it('switching drafts keeps the saved text of the first draft', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/chat/draft/wa-sam']);
    await openDrafts();
    const text = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!;
    expect(text.value).toBe('Call me');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Call me tonight');
      text.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Within the autosave debounce: the open draft is saved before Brief opens the next one.
    await choose('Priya');
    expect(saves).toEqual([{ id: 'wa-sam', body: 'Call me tonight', at: '/chat/draft/wa-sam' }]);
    expect(visit.pathname).toBe('/chat/draft/wa-priya');
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!.value).toBe(
      'See you at the station',
    );
    await choose('Sam');
    expect(visit.pathname).toBe('/chat/draft/wa-sam');
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!.value).toBe(
      'Call me tonight',
    );
  });

  // Final review I4 (chat-local-drafts "A chat save fails"): Brief stays in the editor with its save error.
  it('choosing another draft when the open draft cannot save stays in the editor and offers no Leave anyway', async () => {
    seed([priya, sam, quoted], rows, {
      saveChatDraft: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    await mount(['/chat/draft/wa-sam']);
    await openDrafts();
    await typeInto('textarea[aria-label="Mock composer text"]', 'Call me tonight');
    await choose('Priya');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(visit.pathname).toBe('/chat/draft/wa-sam');
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!.value).toBe(
      'Call me tonight',
    );
    expect(host.querySelector('.drafts-panel__row[aria-current="true"] .drafts-panel__to')?.textContent).toBe('Sam');
  });

  // Final review M2: each draft switch mounts a new frame. The panel keeps the last list while the next read runs.
  it('switching drafts keeps the last list and count while the next read runs', async () => {
    let reads = 0;
    seed([priya, sam, quoted], rows, {
      inboxDrafts: vi.fn(() => {
        reads += 1;
        // The first read answers; later reads are still running.
        return reads === 1 ? Promise.resolve({ rows, total: rows.length, next: null }) : new Promise(() => {});
      }),
    });
    await mount(['/chat/new?compose=message']);
    await openDrafts();
    expect(listed()).toEqual(['Sam', 'Family', 'Priya']);
    await choose('Sam');
    expect(visit.pathname).toBe('/chat/draft/wa-sam');
    expect(reads).toBeGreaterThan(1);
    expect(draftsButton().querySelector('.message-compose__drafts-label')?.textContent).toBe('Drafts · 3');
    expect(host.querySelector('aside[aria-label="Drafts"]')?.textContent).not.toContain('No drafts');
    expect(listed()).toEqual(['Sam', 'Family', 'Priya']);
  });

  it('no drafts shows no count and the empty text', async () => {
    seed([], []);
    await mount(['/chat/new?compose=message']);
    expect(draftsButton().querySelector('.message-compose__drafts-label')?.textContent).toBe('Drafts');
    await openDrafts();
    expect(host.querySelector('aside[aria-label="Drafts"]')?.textContent).toContain('No drafts');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Close drafts"]')!.click());
    expect(host.querySelector('aside[aria-label="Drafts"]')).toBeNull();
  });

  it('no Local draft heading', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/chat/draft/wa-priya']);
    expect(host.querySelector('h1')?.textContent).toBe('New message');
    const headings = [...host.querySelectorAll('h1, h2, h3')].map((heading) => heading.textContent);
    expect(headings).not.toContain('Local draft');
    expect(host.querySelector('a[href="/inbox/drafts"]')).toBeNull();
    expect(composer.props).toMatchObject({ initial: priya, newMessage: true });
  });

  // Fix round 1, I1: each route has its own frame, so nothing of one composition carries into the next.
  it('leaving unsaved New message text for a draft keeps the next draft switch saved', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/chat/new?compose=message']);
    await typeInto('textarea[aria-label="Message"]', 'Unsent hello');
    await openDrafts();
    await choose('Sam');
    // The staged text is not a draft yet: Brief asks before it leaves it.
    await press('Leave anyway');
    await flush();
    expect(visit.pathname).toBe('/chat/draft/wa-sam');
    const text = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Call me tonight');
      text.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await choose('Priya');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(saves).toEqual([{ id: 'wa-sam', body: 'Call me tonight', at: '/chat/draft/wa-sam' }]);
    expect(visit.pathname).toBe('/chat/draft/wa-priya');
  });

  it('New message from a draft opens a fresh composer', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/chat/draft/wa-priya']);
    expect(sendVia().value).toBe('wa-account');
    composer.props = null;
    await act(async () => visit.navigate?.('/chat/new?compose=message'));
    await flush();
    // The first eligible account, as on any New message; no draft is open.
    expect(sendVia().value).toBe('imsg-account');
    expect(host.querySelector('textarea[aria-label="Mock composer text"]')).toBeNull();
    expect(host.querySelector('textarea[aria-label="Message"]')).not.toBeNull();
    expect(composer.props).toBeNull();
  });

  // Fix round 1, I2: another account leaves the draft's address, so its row opens it again.
  it('choosing the open draft again after changing Send via opens it', async () => {
    seed([priya, sam, quoted], rows);
    await mount(['/chat/draft/wa-sam']);
    await openDrafts();
    await act(async () => {
      sendVia().value = 'imsg-account';
      sendVia().dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(`${visit.pathname}${visit.search}`).toBe('/chat/new?compose=message');
    expect(sendVia().value).toBe('imsg-account');
    expect(host.querySelector('textarea[aria-label="Mock composer text"]')).toBeNull();
    expect(host.querySelector('.drafts-panel__row[aria-current="true"]')).toBeNull();
    await choose('Sam');
    expect(visit.pathname).toBe('/chat/draft/wa-sam');
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mock composer text"]')!.value).toBe('Call me');
  });

  // Main's navigation guard (guard-composer-navigation) checks every move that leaves New message. New message's own
  // moves pass it once their work is saved or left; real unsaved input still stops a move.
  describe('with the navigation guard', () => {
    let router: ReturnType<typeof createMemoryRouter> | null = null;
    const prompts = (): number => document.body.querySelectorAll('[role="alertdialog"]').length;
    async function mountGuarded(entries: string[]): Promise<void> {
      // These routes have no loaders. Node's Request cannot use a jsdom signal.
      vi.stubGlobal(
        'Request',
        class extends Request {
          constructor(input: RequestInfo | URL, init?: RequestInit) {
            const { signal: _signal, ...options } = init ?? {};
            super(input, options);
          }
        },
      );
      visit = { pathname: '', search: '', navigate: null };
      function ObserveVisit() {
        const { pathname, search } = useLocation();
        visit.pathname = pathname;
        visit.search = search;
        visit.navigate = useNavigate();
        return React.createElement(
          React.Fragment,
          null,
          React.createElement(ComposeGuard),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/chat/new', element: React.createElement(ChatComposePage) }),
            React.createElement(Route, {
              path: '/chat/draft/:draftId',
              element: React.createElement(ChatComposePage),
            }),
            React.createElement(Route, {
              path: '/chat/conversation/:accountId/:nativeId',
              element: React.createElement('p', null, 'Conversation'),
            }),
            React.createElement(Route, { path: '/inbox', element: React.createElement('p', null, 'Inbox') }),
          ),
        );
      }
      router = createMemoryRouter(
        [
          {
            path: '*',
            element: React.createElement(NavigationHistoryProvider, null, React.createElement(ObserveVisit)),
          },
        ],
        { initialEntries: entries, initialIndex: entries.length - 1 },
      );
      await act(async () => root.render(React.createElement(RouterProvider, { router: router! })));
      await flush();
    }
    afterEach(() => {
      act(() => root.unmount());
      router?.dispose();
      router = null;
      vi.unstubAllGlobals();
      // The shared afterEach unmounts again: give it a fresh root.
      root = createRoot(host);
    });

    it('after Send opens the conversation without a leave question', async () => {
      const jid = '14155550102@s.whatsapp.net';
      seed([priya, sam, quoted], rows, {
        newMessageDestination: async (): Promise<NewMessageDestination> => ({
          state: 'ready',
          recordId: null,
          conversation: { source: 'whatsapp', accountId: 'wa-account', identity: { kind: 'native', id: jid } },
        }),
      });
      await mountGuarded(['/inbox', '/chat/draft/wa-sam']);
      const started = composer.props!.onSendStarted as (send: unknown) => void;
      await act(async () =>
        started({ source: 'whatsapp', accountId: 'wa-account', draftId: 'wa-sam', attemptId: 'batch' }),
      );
      await flush();
      expect(`${visit.pathname}${visit.search}`).toBe(
        conversationHref({ source: 'whatsapp', accountId: 'wa-account', nativeConversationId: jid }),
      );
      expect(prompts()).toBe(0);
    });

    it('choosing a draft saves the open draft and asks no leave question', async () => {
      seed([priya, sam, quoted], rows);
      await mountGuarded(['/chat/draft/wa-sam']);
      await openDrafts();
      await typeInto('textarea[aria-label="Mock composer text"]', 'Call me tonight');
      await choose('Priya');
      expect(saves).toEqual([{ id: 'wa-sam', body: 'Call me tonight', at: '/chat/draft/wa-sam' }]);
      expect(visit.pathname).toBe('/chat/draft/wa-priya');
      expect(prompts()).toBe(0);
    });

    it('Leave anyway on unsaved New message text opens the chosen draft after one question', async () => {
      seed([priya, sam, quoted], rows);
      await mountGuarded(['/chat/new?compose=message']);
      await typeInto('textarea[aria-label="Message"]', 'Unsent hello');
      await openDrafts();
      await choose('Sam');
      expect(prompts()).toBe(1);
      await press('Leave anyway');
      await flush();
      expect(prompts()).toBe(0);
      expect(visit.pathname).toBe('/chat/draft/wa-sam');
    });

    it('still asks before another screen replaces unsaved New message text', async () => {
      seed([priya, sam, quoted], rows);
      await mountGuarded(['/chat/new?compose=message']);
      await typeInto('textarea[aria-label="Message"]', 'Unsent hello');
      await act(async () => router!.navigate('/inbox'));
      await flush();
      expect(prompts()).toBe(1);
      await press('Keep editing');
      expect(`${visit.pathname}${visit.search}`).toBe('/chat/new?compose=message');
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!.value).toBe('Unsent hello');
    });

    it('saves an unsaved draft edit before another screen opens', async () => {
      seed([priya, sam, quoted], rows);
      await mountGuarded(['/chat/draft/wa-sam']);
      await typeInto('textarea[aria-label="Mock composer text"]', 'Call me tonight');
      await act(async () => router!.navigate('/inbox'));
      await flush();
      expect(saves).toEqual([{ id: 'wa-sam', body: 'Call me tonight', at: '/chat/draft/wa-sam' }]);
      expect(visit.pathname).toBe('/inbox');
      expect(prompts()).toBe(0);
    });
  });
});

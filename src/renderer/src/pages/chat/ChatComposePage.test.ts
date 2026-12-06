// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ChatDraft, ChatRecipient } from '../../../../shared/web/chat';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';
import type { ImessageBatchPage } from '../../../../shared/web/imessageSend';
import { ChatComposePage, LocalDraftEditor } from './ChatComposePage';
import { useChatState } from '../../lib/chatState';
import { setBriefForTests } from '../../lib/brief.js';

vi.mock('../../lib/chatState', () => ({ useChatState: vi.fn() }));
vi.mock('../../components/chat/ChatSourceNotice', () => ({ ChatSourceNotice: () => null }));
const composer = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('../../components/chat/ChatComposer', () => ({
  ChatComposer: (props: Record<string, unknown>) => {
    composer.props = props;
    const [body, setBody] = React.useState((props.initial as ChatDraft | null)?.body ?? '');
    return React.createElement('textarea', {
      'aria-label': 'Mock composer text',
      value: body,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => setBody(event.target.value),
    });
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
  MailComposer: ({ target, renderSender }: { target: { accountId: string }; renderSender: () => React.ReactNode }) =>
    React.createElement('div', { 'data-testid': 'mail-composer', 'data-account': target.accountId }, renderSender()),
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
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  inboxChoice.value = null;
  match.mockReset();
  save.mockReset();
  whatsappStart.mockReset();
  imessageStart.mockReset();
  handoff.mockReset();
  whatsappBatches.mockClear();
  imessageBatches.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  vi.mocked(useChatState).mockReturnValue({
    summaries: [
      { source: 'imessage', accountId: 'imsg-account', label: 'Messages', phase: 'ready', enabled: true },
      { source: 'whatsapp', accountId: 'wa-account', label: 'WhatsApp', phase: 'ready', enabled: true },
      { source: 'slack', accountId: 'retained-account', label: 'Retained', phase: 'complete', enabled: false },
    ],
  } as ReturnType<typeof useChatState>);
  setBriefForTests({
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
  });
});
it('opens the shared composer with an eligible chat account and sends nothing on entry', async () => {
  const composeAccounts = vi.fn(async () => []);
  setBriefForTests({ composeAccounts });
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

it('prepares a group from two selected identities without creating or sending it', async () => {
  whatsappStart.mockResolvedValue({
    id: 'draft',
    source: 'whatsapp',
    accountId: 'wa-account',
    nativeConversationId: null,
  });
  await openWhatsappNewChat();
  await click('Choose recipient');
  await click('Choose recipient');
  const checkbox = host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  await act(async () => {
    checkbox.click();
  });
  const name = [...host.querySelectorAll<HTMLInputElement>('input')].find((input) =>
    input.parentElement?.textContent?.includes('Group name'),
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Family');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(whatsappStart).not.toHaveBeenCalled();
  await click('Continue');
  expect(whatsappStart).toHaveBeenCalledTimes(1);
  expect(whatsappStart.mock.calls[0]![0]).toMatchObject({
    mode: 'selected',
    accountId: 'wa-account',
    groupName: 'Family',
  });
  expect(whatsappStart.mock.calls[0]![0].recipients).toHaveLength(2);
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
it('draft page and retained status name the held conversation', async () => {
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
  // The draft is gone: the retained status resolves the same name from its batch's conversation.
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
  const status = host.querySelector('[aria-label="Messages delivery status"]');
  expect(status?.textContent).toContain('To Family');
  expect(status?.textContent).not.toContain(family.nativeConversationId);
  expect(chatHistory).toHaveBeenCalledWith({
    conversation: { source: 'imessage', accountId: 'imsg-account', nativeConversationId: family.nativeConversationId },
    limit: 1,
  });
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
  expect(host.querySelector('a[href="/chat/new"]')?.textContent).toBe('New Messages message');
  expect(host.textContent).not.toContain('This local draft was removed');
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
it('keeps a discarded Slack draft’s uncertain delivery check in Inbox without posting on resume', async () => {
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
  expect(host.textContent).toContain('Delivery uncertain');
  expect([...host.querySelectorAll('button')].filter((button) => button.textContent === 'Check delivery')).toHaveLength(
    2,
  );
  expect(bodyButton('Send again')).toBeUndefined();
  expect(action).not.toHaveBeenCalled();
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .filter((button) => button.textContent === 'Check delivery')[1]!
      .click();
  });
  expect(action).toHaveBeenCalledWith({ action: 'check', attemptId: 'attempt' });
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
  expect(host.textContent).toContain('Delivery uncertain');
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
  setBriefForTests({ composeAccounts: async () => MAIL_ACCOUNTS });
  inboxChoice.value = { choice: { kind: 'source', source: 'gmail', accountId: null }, loaded: true };
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  expect(sendVia().value).toBe('b-gmail');
  expect(host.querySelector('[data-testid="mail-composer"]')?.getAttribute('data-account')).toBe('b-gmail');
});

it('opens no mail composer before the Inbox choice is known, then opens the selected account', async () => {
  setBriefForTests({ composeAccounts: async () => MAIL_ACCOUNTS });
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
  setBriefForTests({ composeAccounts: async () => MAIL_ACCOUNTS });
  inboxChoice.value = { choice: { kind: 'all' }, loaded: true };
  await act(async () => {
    root.render(React.createElement(MemoryRouter, null, React.createElement(ChatComposePage, { unified: true })));
  });
  expect(sendVia().value).toBe('a-apple');
});

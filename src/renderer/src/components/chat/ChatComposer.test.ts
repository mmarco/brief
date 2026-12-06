// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router-dom';
import { ChatStateProvider } from '../../lib/chatState';
import {
  NavigationHistoryProvider,
  useNavigationHistory,
  useNavigationVisitStore,
} from '../../lib/navigationHistoryContext';
import { ChatComposer, needsChatReplyFocus, sameQuote } from './ChatComposer';
import {
  CHAT_CAPABILITIES,
  type ChatDraft,
  type ChatDraftTarget,
  type ChatLocalChange,
} from '../../../../shared/web/chat';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';
import type { WhatsappBatch, WhatsappMentionSpan, WhatsappQuoteRef } from '../../../../shared/web/whatsappSend';
import { rendererRevealLabel } from '../../lib/platform';
import type { ImessageBatch } from '../../../../shared/web/imessageSend';
import { setBriefForTests } from '../../lib/brief.js';
import { formatListDate } from '../../lib/listDate.js';
import type { TextCarryRef } from '../../lib/textCarry.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const target: ChatDraftTarget = {
  source: 'slack',
  accountId: 'account',
  nativeConversationId: 'C1',
  parentId: null,
  recipients: [],
};
const draft: ChatDraft = {
  ...target,
  id: '00000000-0000-4000-8000-000000000001',
  body: '',
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  files: [],
};
const uncertain: SlackSendAttempt = {
  id: 'attempt',
  accountId: 'account',
  generation: 1,
  teamId: 'T1',
  selfId: 'U1',
  draftId: draft.id,
  draftRevision: 2,
  predecessorId: null,
  nativeConversationId: 'C1',
  parentId: null,
  body: 'Previous text',
  composition: null,
  payload: 'Previous text',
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
let host: HTMLDivElement,
  root: Root,
  router: ReturnType<typeof createMemoryRouter>,
  stored: ChatDraft,
  listener: (event: ChatLocalChange) => void;
const NativeRequest = Request;
const save = vi.fn(),
  read = vi.fn(),
  backgroundRead = vi.fn(),
  files = vi.fn(),
  send = vi.fn(),
  slackAction = vi.fn(),
  slackAttempts = vi.fn(),
  mentionSuggestions = vi.fn(),
  whatsappAction = vi.fn(),
  whatsappBatches = vi.fn(),
  imessageAction = vi.fn(),
  imessageBatches = vi.fn(),
  recentEmoji = vi.fn(),
  addRecentEmoji = vi.fn(),
  emojiCatalog = vi.fn();
beforeEach(() => {
  expect(CHAT_CAPABILITIES.whatsapp.sending).toBe(true);
  // jsdom's signal is a different realm from Node's native Request. No loaders run in this route harness.
  vi.stubGlobal(
    'Request',
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const { signal: _signal, ...options } = init ?? {};
        super(input, options);
      }
    },
  );
  // jsdom has no layout observer; the emoji picker's popover asks for one.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  stored = { ...draft };
  save.mockReset();
  read.mockReset();
  backgroundRead.mockReset();
  files.mockReset();
  send.mockReset();
  slackAction.mockReset();
  slackAttempts.mockReset();
  whatsappAction.mockReset();
  whatsappBatches.mockReset();
  imessageAction.mockReset().mockResolvedValue(null);
  imessageBatches.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  whatsappBatches.mockResolvedValue({ rows: [], nextCursor: null });
  mentionSuggestions.mockReset();
  mentionSuggestions.mockResolvedValue([]);
  recentEmoji.mockReset().mockResolvedValue([]);
  addRecentEmoji.mockReset().mockImplementation(async (entry) => [entry]);
  emojiCatalog.mockReset().mockResolvedValue([]);
  slackAttempts.mockResolvedValue({ items: [], nextCursor: null });
  slackAction.mockResolvedValue({ id: 'send-attempt', state: 'waiting' });
  save.mockImplementation(async (request) => {
    stored = {
      ...stored,
      body: request.body,
      slackComposition: request.slackComposition,
      whatsappPreparation: request.whatsappPreparation,
      imessagePreparation: request.imessagePreparation,
      revision: stored.revision + 1,
    };
    return stored;
  });
  read.mockImplementation(async () => stored);
  backgroundRead.mockImplementation(async () => stored);
  setBriefForTests({
    chatNavigation: async () => ({ mode: 'chat', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: (fn: typeof listener) => {
      listener = fn;
      return () => {};
    },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    inspectionSummaries: async () => [],
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
    saveChatDraft: save,
    chatDraft: read,
    backgroundReads: {
      chatDraft: backgroundRead,
      chatNavigation: async () => ({ mode: 'chat', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }),
      inspectionSummaries: async () => [],
      listConnectorStatus: async () => [],
      whatsappBatches,
      imessageBatches,
    },
    addChatDraftFiles: files,
    askSend: send,
    slackSendAction: slackAction,
    slackSendAttempts: slackAttempts,
    slackMentionSuggestions: mentionSuggestions,
    chatRecipients: mentionSuggestions,
    onSlackSendChanged: () => () => {},
    whatsappSendAction: whatsappAction,
    whatsappBatches,
    whatsappBatch: async () => null,
    onWhatsappSendChanged: () => () => {},
    imessageSendAction: imessageAction,
    imessageBatches,
    imessageBatch: async () => null,
    onImessageSendChanged: () => () => {},
    getRecentEmoji: recentEmoji,
    addRecentEmoji,
    slackEmojiCatalog: emojiCatalog,
  });
});
afterEach(() => {
  (CHAT_CAPABILITIES.whatsapp as { sending: boolean }).sending = true;
  act(() => root.unmount());
  router?.dispose();
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function mount(
  focusRequest?: string,
  offerSend?: boolean,
  composeTarget: ChatDraftTarget = target,
  initial: ChatDraft | null = stored,
  recoveredAttempt: SlackSendAttempt | null = null,
  replyQuote: WhatsappQuoteRef | null = null,
  imessageService: 'imessage' | 'sms' | null = null,
  conversationLabel: {
    conversation: Pick<ChatDraftTarget, 'source' | 'accountId'> & { nativeConversationId: string };
    label: string;
  } | null = null,
  embedded = false,
  extra: Record<string, unknown> = {},
) {
  router = createMemoryRouter(
    [
      {
        path: '/chat',
        element: React.createElement(
          ChatStateProvider,
          null,
          React.createElement(ChatComposer, {
            initial,
            target: composeTarget,
            focusRequest,
            recoveredAttempt,
            replyQuote,
            imessageService,
            conversationLabel,
            ...(offerSend === undefined ? {} : { offerSend }),
            ...(embedded ? { embedded } : {}),
            ...extra,
          }),
        ),
      },
      { path: '/away', element: React.createElement('p', null, 'Away') },
    ],
    { initialEntries: ['/chat'] },
  );
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
}
async function type(body: string) {
  const input = host.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, body);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
/** Clicks a text button by its text, or an icon button by its accessible name. */
async function click(label: string) {
  await act(async () => {
    [...host.querySelectorAll('button')]
      .find((button) => button.textContent === label || button.getAttribute('aria-label') === label)!
      .click();
  });
}
it('keeps a blank Slack timeline draft compact and exposes all formatting after editing', async () => {
  await mount(undefined, true, target, stored, null, null, null, null, false, { timeline: true });
  const button = [...host.querySelectorAll('button')].find((element) => element.textContent === 'Send')!;
  const formats = () =>
    [...host.querySelectorAll('[aria-label="Slack formatting"] button')].map((element) =>
      element.getAttribute('aria-label'),
    );
  expect(button.disabled).toBe(true);
  expect(formats()).toEqual(['Bold', 'Italic', 'Code', 'Link']);
  await type('A draft');
  expect(button.disabled).toBe(false);
  expect(formats()).toEqual(['Bold', 'Italic', 'Strikethrough', 'Code', 'Code block', 'Quote', 'Link']);
});
it.each([
  ['uses the held direct label in To and preview', 'iMessage;-;alice@example.com', 'Alice Chen'],
  ['uses the named group label without changing target', 'iMessage;+;chat-family', 'Family'],
])('%s', async (_name, nativeConversationId, label) => {
  stored = { ...draft, source: 'imessage', nativeConversationId };
  const conversation = {
    source: 'imessage' as const,
    accountId: stored.accountId,
    nativeConversationId: nativeConversationId!,
  };
  await mount(undefined, true, stored, stored, null, null, 'imessage', { conversation, label: label! });
  expect(host.querySelector('.chat-imessage-destination')?.textContent).toContain(`To ${label}`);
  await type('Unsent review');
  await act(async () => vi.advanceTimersByTime(500));
  expect(host.querySelector('[aria-label="Messages send preview"]')?.textContent).toContain(`To ${label}`);
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
    target: {
      source: stored.source,
      accountId: stored.accountId,
      nativeConversationId,
      parentId: null,
      recipients: [],
    },
  });
  expect(save.mock.calls.at(-1)?.[0]).not.toHaveProperty('imessagePreparation');
  expect(imessageAction).not.toHaveBeenCalled();
  expect(mentionSuggestions).not.toHaveBeenCalled();
});
it('preview says Service unknown when the service is unknown', async () => {
  stored = { ...draft, source: 'imessage', nativeConversationId: 'iMessage;+;chat-family' };
  const conversation = {
    source: 'imessage' as const,
    accountId: stored.accountId,
    nativeConversationId: 'iMessage;+;chat-family',
  };
  await mount(undefined, true, stored, stored, null, null, null, { conversation, label: 'Family' });
  expect(host.querySelector('.chat-imessage-destination')?.textContent).toContain('Service unknown');
  await type('Unsent review');
  await act(async () => vi.advanceTimersByTime(500));
  const heading = host.querySelector('[aria-label="Messages send preview"] h3')?.textContent ?? '';
  expect(heading).toContain('Service unknown');
  expect(heading).not.toContain('iMessage');
  expect(heading).not.toContain('SMS/MMS');
  expect(imessageAction).not.toHaveBeenCalled();
});
it('shows the exact iMessage destination and sends only the saved revision after explicit Send', async () => {
  const address = '+14155550100';
  stored = {
    ...draft,
    source: 'imessage',
    nativeConversationId: null,
    recipients: [
      { source: 'imessage', accountId: 'account', nativeId: address, kind: 'phone', label: address, contactId: null },
    ],
    imessagePreparation: {
      version: 1,
      draftRevision: 1,
      target: { kind: 'direct', address },
      service: 'sms',
      directApproved: true,
    },
  };
  await mount(undefined, true, stored, stored);
  expect(host.textContent).toContain(address);
  expect(host.textContent).toContain('SMS/MMS');
  expect(imessageAction).not.toHaveBeenCalled();
  await type('Hello');
  await click('Send');
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Hello', imessagePreparation: { service: 'sms' } });
  expect(imessageAction).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'accept', draftId: draft.id, revision: 2, expectedService: 'sms' }),
  );
});
it('locks a typed Messages destination during delivery and requires a fresh approval afterward', async () => {
  const address = '+14155550100';
  stored = {
    ...draft,
    source: 'imessage',
    body: 'One message',
    nativeConversationId: null,
    recipients: [
      { source: 'imessage', accountId: 'account', nativeId: address, kind: 'phone', label: address, contactId: null },
    ],
    imessagePreparation: {
      version: 1,
      draftRevision: 1,
      target: { kind: 'direct', address },
      service: 'sms',
      directApproved: true,
    },
  };
  let resolveSend: (batch: ImessageBatch) => void = () => {};
  let delivered = false;
  const completed: ImessageBatch = {
    id: 'direct-batch',
    accountId: 'account',
    draftId: stored.id,
    revision: 1,
    service: 'sms',
    target: { kind: 'direct', address },
    body: 'One message',
    files: [],
    createdAt: 1,
    parts: [
      {
        id: 'part',
        batchId: 'direct-batch',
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
  };
  imessageAction.mockImplementation(
    () =>
      new Promise<ImessageBatch>((resolve) => {
        resolveSend = resolve;
      }),
  );
  imessageBatches.mockImplementation(async () => ({ items: delivered ? [completed] : [], nextCursor: null }));
  read.mockImplementation(async () => (delivered ? null : stored));
  await mount(undefined, true, stored, stored);
  await click('Send');
  expect(host.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  expect(
    host.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')?.getAttribute('aria-disabled'),
  ).toBe('true');
  await act(async () => {
    delivered = true;
    resolveSend(completed);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(host.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  expect(host.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Messages accepted the parts');
  expect(host.textContent).toContain('Check Messages for delivery status');
  expect(host.textContent).toContain('Choose the recipient and service again');
  expect(host.textContent).not.toContain('Message sent.');
});
it('keeps a typed destination locked when accepted status cannot be refreshed', async () => {
  const address = '+14155550100';
  stored = {
    ...draft,
    source: 'imessage',
    body: 'One message',
    nativeConversationId: null,
    recipients: [
      { source: 'imessage', accountId: 'account', nativeId: address, kind: 'phone', label: address, contactId: null },
    ],
    imessagePreparation: {
      version: 1,
      draftRevision: 1,
      target: { kind: 'direct', address },
      service: 'sms',
      directApproved: true,
    },
  };
  imessageBatches.mockRejectedValue(new Error('status read failed'));
  imessageAction.mockResolvedValue({
    id: 'direct-batch',
    accountId: 'account',
    draftId: stored.id,
    revision: 1,
    service: 'sms',
    target: { kind: 'direct', address },
    body: 'One message',
    files: [],
    createdAt: 1,
    parts: [
      {
        id: 'part',
        batchId: 'direct-batch',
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
  } satisfies ImessageBatch);
  await mount(undefined, true, stored, stored);
  await click('Send');
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(imessageAction).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Accepted by Messages');
  expect(host.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  expect(
    host.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')?.getAttribute('aria-disabled'),
  ).toBe('true');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save).not.toHaveBeenCalled();
});
it('keeps a typed destination locked when an accepted action loses its response and status reads fail', async () => {
  const address = '+14155550100';
  stored = {
    ...draft,
    source: 'imessage',
    body: 'One message',
    nativeConversationId: null,
    recipients: [
      { source: 'imessage', accountId: 'account', nativeId: address, kind: 'phone', label: address, contactId: null },
    ],
    imessagePreparation: {
      version: 1,
      draftRevision: 1,
      target: { kind: 'direct', address },
      service: 'sms',
      directApproved: true,
    },
  };
  imessageBatches.mockRejectedValue(new Error('status read failed'));
  imessageAction.mockRejectedValue(new Error('accepted then response lost'));
  await mount(undefined, true, stored, stored);
  await click('Send');
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(imessageAction).toHaveBeenCalledTimes(1);
  expect(host.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  expect(
    host.querySelector<HTMLButtonElement>('button[aria-label="Attach files"]')?.getAttribute('aria-disabled'),
  ).toBe('true');
  expect(host.querySelector('a[href="/chat/new"]')?.textContent).toBe('Start a new Messages message');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save).not.toHaveBeenCalled();
});
it('keeps a native reply draft out of ordinary Send until explicit conversion', async () => {
  stored = { ...draft, source: 'imessage', nativeConversationId: 'chat-guid', parentId: 'parent', body: 'reply' };
  await mount(undefined, true, stored, stored);
  expect(host.textContent).toContain('Reply in Messages');
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Send')?.disabled,
  ).toBe(true);
  await click('Send to conversation instead');
  expect(imessageAction).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'convert-reply', draftId: draft.id, revision: 1 }),
  );
});
it('can send from a known native conversation before its first draft exists', async () => {
  const existing = { ...target, source: 'imessage' as const, nativeConversationId: 'chat-guid' };
  stored = { ...draft, ...existing, source: 'imessage' };
  await mount(undefined, true, existing, null, null, null, 'imessage');
  await type('Hello existing chat');
  await click('Send');
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ target: expect.objectContaining({ nativeConversationId: 'chat-guid' }) }),
  );
  expect(imessageAction).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'accept', expectedService: 'imessage' }),
  );
});
it('releases a completed Messages draft so a later edit creates a fresh draft', async () => {
  const existing = { ...target, source: 'imessage' as const, nativeConversationId: 'chat-guid' };
  stored = { ...draft, ...existing, source: 'imessage', body: 'First send' };
  const completed: ImessageBatch = {
    id: 'batch-1',
    accountId: 'account',
    draftId: stored.id,
    revision: stored.revision,
    service: 'imessage',
    target: { kind: 'conversation', guid: 'chat-guid', rowId: 1 },
    body: stored.body,
    files: [],
    createdAt: 1,
    parts: [
      {
        id: 'part-1',
        batchId: 'batch-1',
        index: 0,
        kind: 'text',
        state: 'accepted',
        predecessorId: null,
        nativeGuid: 'native-1',
        nativeRowId: 1,
        errorCode: null,
        file: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
  let delivered = false;
  read.mockImplementation(async () => (delivered ? null : stored));
  imessageBatches.mockImplementation(async () => ({ items: delivered ? [completed] : [], nextCursor: null }));
  imessageAction.mockImplementation(async () => {
    delivered = true;
    return completed;
  });
  await mount(undefined, true, existing, stored, null, null, 'imessage');
  await click('Send');
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
  await type('Second send');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ revision: 0, body: 'Second send' });
  expect(save.mock.calls.at(-1)?.[0]).not.toHaveProperty('id');
});
it('keeps text typed while a Messages send completes', async () => {
  const existing = { ...target, source: 'imessage' as const, nativeConversationId: 'chat-guid' };
  stored = { ...draft, ...existing, source: 'imessage', body: 'First send' };
  const completed: ImessageBatch = {
    id: 'batch-1',
    accountId: 'account',
    draftId: stored.id,
    revision: stored.revision,
    service: 'imessage',
    target: { kind: 'conversation', guid: 'chat-guid', rowId: 1 },
    body: stored.body,
    files: [],
    createdAt: 1,
    parts: [
      {
        id: 'part-1',
        batchId: 'batch-1',
        index: 0,
        kind: 'text',
        state: 'accepted',
        predecessorId: null,
        nativeGuid: 'native-1',
        nativeRowId: 1,
        errorCode: null,
        file: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
  let resolveSend: (batch: ImessageBatch) => void = () => {};
  let delivered = false;
  read.mockImplementation(async () => (delivered ? null : stored));
  imessageBatches.mockImplementation(async () => ({ items: delivered ? [completed] : [], nextCursor: null }));
  imessageAction.mockImplementation(
    () =>
      new Promise<ImessageBatch>((resolve) => {
        resolveSend = resolve;
      }),
  );
  await mount(undefined, true, existing, stored, null, null, 'imessage');
  await click('Send');
  await type('Newer unsaved text');
  await act(async () => {
    delivered = true;
    resolveSend(completed);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Newer unsaved text');
});
it('serializes rapid edits, reports Saving/Saved, flushes before navigation and sends only a local target', async () => {
  await mount();
  let resolve: (next: ChatDraft) => void = () => {};
  save.mockImplementationOnce(
    () =>
      new Promise<ChatDraft>((r) => {
        resolve = r;
      }),
  );
  await type('first');
  expect(host.textContent).toContain('Saving…');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  await type('latest');
  await act(async () => router.navigate('/away'));
  expect(router.state.location.pathname).toBe('/chat');
  await act(async () => resolve({ ...draft, body: 'first', revision: 2 }));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]?.[0]).toMatchObject({ id: draft.id, revision: 2, target, body: 'latest' });
  expect(router.state.location.pathname).toBe('/away');
});
it('saves the exact Slack revision before an explicit Send and does not send on mount', async () => {
  await mount();
  expect(slackAction).not.toHaveBeenCalled();
  await type('Hello Slack');
  await click('Send');
  expect(save).toHaveBeenCalled();
  expect(slackAction).toHaveBeenCalledTimes(1);
  expect(slackAction.mock.calls[0]?.[0]).toMatchObject({ action: 'send', draftId: draft.id, revision: 2 });
  expect(slackAction.mock.calls[0]?.[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  expect(host.querySelector('textarea')?.value).toBe('Hello Slack');
});
it('saves selected mention identity with the exact text and drops it after editing that mention', async () => {
  mentionSuggestions.mockResolvedValue([{ userId: 'UADA', label: 'Ada', handle: 'ada' }]);
  await mount();
  await type('Hi @ad');
  await act(async () => host.querySelector<HTMLButtonElement>('[role=option]')!.click());
  expect(host.querySelector('textarea')?.value).toBe('Hi @Ada');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
    body: 'Hi @Ada',
    slackComposition: { mentions: [{ start: 3, end: 7, label: 'Ada', userId: 'UADA' }] },
  });
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  await mount();
  await type('Hi @Ada!');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
    body: 'Hi @Ada!',
    slackComposition: { mentions: [{ start: 3, end: 7, userId: 'UADA' }] },
  });
  await type('Hi @Ava');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Hi @Ava', slackComposition: { mentions: [] } });
});
it('releases a Slack draft once its send is published, so the next message is a fresh draft', async () => {
  await mount();
  await type('Hello Slack');
  const sent = { ...uncertain, state: 'acknowledged' as const, error: null, draftRevision: 2, published: true };
  // Publication deletes the sent revision's draft (markSlackSendPublished); the next read shows the published attempt.
  slackAction.mockImplementation(async () => {
    read.mockResolvedValue(null);
    slackAttempts.mockResolvedValue({ items: [sent], nextCursor: null });
    return sent;
  });
  await click('Send');
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(host.querySelector('textarea')?.value).toBe('');
  expect(host.textContent).not.toContain('Could not save');
  expect(host.textContent).not.toContain('This draft was removed');
  const saves = save.mock.calls.length;
  await type('Next message');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.length).toBe(saves + 1);
  expect(save.mock.calls.at(-1)?.[0]).not.toHaveProperty('id');
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Next message', revision: 0 });
  expect(host.textContent).toContain('Saved locally');
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Send')?.disabled,
  ).toBe(false);
});
it('releases a published Slack send with a mention cleanly: nothing left to save or guard', async () => {
  mentionSuggestions.mockResolvedValue([{ userId: 'UADA', label: 'Ada', handle: 'ada' }]);
  await mount();
  await type('Hi @ad');
  await act(async () => host.querySelector<HTMLButtonElement>('[role=option]')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(350));
  const sent = {
    ...uncertain,
    state: 'acknowledged' as const,
    error: null,
    draftRevision: stored.revision,
    published: true,
  };
  slackAction.mockImplementation(async () => {
    read.mockResolvedValue(null);
    slackAttempts.mockResolvedValue({ items: [sent], nextCursor: null });
    return sent;
  });
  await click('Send');
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(host.querySelector('textarea')?.value).toBe('');
  const saves = save.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(350));
  // No save of an empty body carrying the sent mention's spans, and the leave guard lets the page go.
  expect(save.mock.calls.length).toBe(saves);
  expect(host.textContent).not.toContain('Could not save');
  await act(async () => router.navigate('/away'));
  expect(router.state.location.pathname).toBe('/away');
});
it('keeps text typed while a Slack send is published', async () => {
  await mount();
  await type('Hello Slack');
  const sent = { ...uncertain, state: 'acknowledged' as const, error: null, draftRevision: 2, published: true };
  slackAction.mockImplementation(async () => {
    read.mockResolvedValue(null);
    slackAttempts.mockResolvedValue({ items: [sent], nextCursor: null });
    return sent;
  });
  await click('Send');
  await type('Typed meanwhile');
  await act(async () => vi.advanceTimersByTimeAsync(0));
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(host.querySelector('textarea')?.value).toBe('Typed meanwhile');
  expect(save.mock.calls.at(-1)?.[0]).not.toHaveProperty('id');
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Typed meanwhile' });
});
it('keeps a newer edit when an earlier delivery acknowledgement arrives', async () => {
  let acknowledge: (value: unknown) => void = () => {};
  slackAction.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        acknowledge = resolve;
      }),
  );
  await mount();
  await type('First version');
  await click('Send');
  await type('Newer text');
  await act(async () => acknowledge({ id: 'send-attempt', state: 'acknowledged', published: false }));
  expect(host.querySelector('textarea')?.value).toBe('Newer text');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Newer text' });
});
it('previews the saved current text for uncertain resend and requires a fresh review after another edit', async () => {
  stored = { ...draft, body: 'Previous text', revision: 2 };
  slackAttempts.mockResolvedValue({ items: [uncertain], nextCursor: null });
  await mount();
  await type('Edited current text');
  await click('Send again');
  expect(host.textContent).toContain('Edited current text');
  expect(host.textContent).not.toContain('Previous text');
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Edited current text', revision: 2 });
  await type('Changed once more');
  expect(host.textContent).toContain('The draft changed. Review the current text');
  expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Confirm send again')).toBe(
    false,
  );
  expect(slackAction).not.toHaveBeenCalled();
});
it('shows only the target’s retained account attempts before a new draft exists', async () => {
  slackAttempts.mockResolvedValue({
    items: [uncertain, { ...uncertain, id: 'other', nativeConversationId: 'C2' }],
    nextCursor: null,
  });
  await mount(undefined, true, target, null);
  expect(slackAttempts).toHaveBeenCalledWith({ accountId: 'account', limit: 50 });
  expect(host.textContent).toContain('Delivery uncertain');
  expect(host.querySelectorAll('.chat-send-status__attempt')).toHaveLength(1);
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Send')?.disabled,
  ).toBe(true);
  expect(slackAction).not.toHaveBeenCalled();
});
it('does not offer a second ordinary Send for an acknowledged saved revision', async () => {
  slackAttempts.mockResolvedValue({
    items: [{ ...uncertain, state: 'acknowledged', error: null, draftRevision: draft.revision, published: false }],
    nextCursor: null,
  });
  await mount();
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Send')?.disabled,
  ).toBe(true);
  expect(host.textContent).toContain('Sync sent message');
  expect(slackAction).not.toHaveBeenCalled();
});
it('offers risk-confirmed resend from an explicitly restored new local draft', async () => {
  stored = { ...draft, id: '00000000-0000-4000-8000-000000000002', body: 'Restored current text' };
  slackAttempts.mockResolvedValue({ items: [uncertain], nextCursor: null });
  await mount(undefined, true, target, stored, uncertain);
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Send')?.disabled,
  ).toBe(true);
  await click('Send again');
  expect(host.textContent).toContain('Restored current text');
  expect(host.textContent).not.toContain('Previous text');
  await act(async () => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
  await click('Confirm send again');
  expect(slackAction).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'resend',
      attemptId: uncertain.id,
      draftId: stored.id,
      revision: stored.revision,
      acknowledgeDuplicateRisk: true,
    }),
  );
});
it('refuses attachments and an unselected Slack conversation before calling the provider action', async () => {
  stored = {
    ...draft,
    files: [{ id: 'a'.repeat(64), draftId: draft.id, filename: 'file.pdf', bytes: 12, state: 'ready', error: null }],
  };
  await mount();
  await type('Text with file');
  expect(
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Send')?.disabled,
  ).toBe(true);
  expect(slackAction).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Remove attached files');
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  stored = { ...draft, files: [], nativeConversationId: null };
  await mount(undefined, true, { ...target, nativeConversationId: null });
  await type('No selected conversation');
  await click('Send');
  expect(slackAction).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Choose an existing Slack conversation');
});
it('keeps failed text on the page and blocks navigation, then retries before explicit Slack Send', async () => {
  await mount();
  save.mockRejectedValue(new Error('conflict'));
  await type('keep this');
  await act(async () => router.navigate('/away'));
  expect(router.state.location.pathname).toBe('/chat');
  expect(host.querySelector('textarea')?.value).toBe('keep this');
  expect(host.textContent).toContain('Not saved');
  save.mockImplementation(async (request) => ({ ...draft, body: request.body, revision: 2 }));
  await click('Retry save');
  expect(host.textContent).toContain('Saved locally');
  await click('Send');
  expect(slackAction).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(host.querySelector('textarea')?.value).toBe('keep this');
});
it('requires an explicit choice for concurrent text and preserves current text for a chosen overwrite', async () => {
  await mount();
  stored = { ...draft, body: 'Other window', revision: 4 };
  await type('My text');
  await act(async () => {
    listener({ sequence: 1, kind: 'drafts', accountIds: ['account'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(host.textContent).toContain('The saved draft changed in another window');
  expect(host.querySelector('textarea')?.value).toBe('My text');
  await click('Save my text over this version');
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ revision: 4, body: 'My text' });
});
it('flushes before native file choice and adopts a metadata-only revision without losing rapid text', async () => {
  // Slack offers no attach control (composer-controls), so a Messages conversation chooses the file.
  const messages = { ...target, source: 'imessage' as const, nativeConversationId: 'chat-guid' };
  stored = { ...draft, ...messages };
  await mount(undefined, true, messages, stored, null, null, 'imessage');
  files.mockImplementation(async () => {
    stored = {
      ...stored,
      revision: stored.revision + 1,
      files: [
        { id: 'a'.repeat(64), draftId: draft.id, filename: 'private.pdf', bytes: 12, state: 'ready', error: null },
      ],
    };
  });
  await type('with file');
  await click('Attach files');
  expect(files).toHaveBeenCalledWith(draft.id);
  expect(host.textContent).toContain('private.pdf');
  expect(host.querySelector('textarea')?.value).toBe('with file');
  await type('after file');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ revision: 3, body: 'after file' });
});

it('adopts a file copied after the chooser returns only after the matching ready readback', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  const fileId = 'a'.repeat(64);
  stored = {
    ...draft,
    ...wa,
    body: 'Keep this text',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote: null,
      mentions: [],
    },
  };
  let finishChooser: () => void = () => {};
  files.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishChooser = () => {
          stored = {
            ...stored,
            revision: stored.revision + 1,
            files: [
              { id: fileId, draftId: draft.id, filename: 'private.txt', bytes: null, state: 'pending', error: null },
            ],
          };
          resolve();
        };
      }),
  );
  await mount(undefined, true, wa);
  await click('Attach files');
  await act(async () => finishChooser());
  expect(host.textContent).toContain('Staging…');
  await act(async () =>
    listener({
      sequence: 1,
      kind: 'files',
      accountIds: ['wa'],
      fileProgress: { fileId, draftId: draft.id, accountId: 'wa', copied: 12, total: 12, state: 'pending' },
    }),
  );
  expect(host.textContent).toContain('Copying 100%');
  stored = {
    ...stored,
    files: [{ id: fileId, draftId: draft.id, filename: 'private.txt', bytes: 12, state: 'ready', error: null }],
  };
  await act(async () =>
    listener({
      sequence: 2,
      kind: 'files',
      accountIds: ['other'],
      fileProgress: { fileId, draftId: draft.id, accountId: 'other', copied: 12, total: 12, state: 'ready' },
    }),
  );
  expect(backgroundRead).not.toHaveBeenCalled();
  await act(async () =>
    listener({
      sequence: 3,
      kind: 'files',
      accountIds: ['wa'],
      fileProgress: { fileId, draftId: 'other-draft', accountId: 'wa', copied: 12, total: 12, state: 'ready' },
    }),
  );
  expect(backgroundRead).not.toHaveBeenCalled();
  await act(async () =>
    listener({
      sequence: 4,
      kind: 'files',
      accountIds: ['wa'],
      fileProgress: { fileId, draftId: draft.id, accountId: 'wa', copied: 12, total: 12, state: 'ready' },
    }),
  );
  expect(backgroundRead).toHaveBeenCalledTimes(1);
  expect(backgroundRead).toHaveBeenCalledWith(draft.id);
  expect(host.textContent).toContain('12 bytes · Ready');
  expect(host.querySelector('textarea')?.value).toBe('Keep this text');
  expect(host.querySelector<HTMLButtonElement>('.chat-send')?.disabled).toBe(true);
  expect(whatsappAction).not.toHaveBeenCalled();
});

it('adopts a terminal failed file readback without enabling WhatsApp Send', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  const fileId = 'b'.repeat(64);
  stored = {
    ...draft,
    ...wa,
    body: 'Keep this text',
    files: [{ id: fileId, draftId: draft.id, filename: 'private.txt', bytes: null, state: 'pending', error: null }],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote: null,
      mentions: [],
    },
  };
  await mount(undefined, true, wa);
  expect(host.textContent).toContain('Staging…');
  stored = {
    ...stored,
    files: [
      { id: fileId, draftId: draft.id, filename: 'private.txt', bytes: null, state: 'failed', error: 'copy-failed' },
    ],
  };
  await act(async () =>
    listener({
      sequence: 1,
      kind: 'files',
      accountIds: ['wa'],
      fileProgress: { fileId, draftId: draft.id, accountId: 'wa', copied: 0, total: 12, state: 'failed' },
    }),
  );
  expect(backgroundRead).toHaveBeenCalledWith(draft.id);
  expect(host.textContent).toContain('Staging failed. Remove and attach again.');
  expect(host.querySelector('textarea')?.value).toBe('Keep this text');
  expect(host.querySelector<HTMLButtonElement>('.chat-send')?.disabled).toBe(true);
  expect(whatsappAction).not.toHaveBeenCalled();
});

it('ignores a late ready-file readback after a newer local WhatsApp edit', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  const fileId = 'c'.repeat(64);
  const quote: WhatsappQuoteRef = {
    accountId: 'wa',
    chatJid: wa.nativeConversationId!,
    recordId: 'record',
    messageId: 'native',
    senderJid: wa.nativeConversationId!,
    recordRevision: 2,
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Before',
    files: [{ id: fileId, draftId: draft.id, filename: 'private.txt', bytes: null, state: 'pending', error: null }],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote,
      mentions: [],
    },
  };
  const oldReady: ChatDraft = {
    ...stored,
    files: [{ id: fileId, draftId: draft.id, filename: 'private.txt', bytes: 12, state: 'ready', error: null }],
  };
  let finishRead: (value: ChatDraft) => void = () => {};
  backgroundRead.mockImplementation(
    () =>
      new Promise<ChatDraft>((resolve) => {
        finishRead = resolve;
      }),
  );
  await mount(undefined, true, wa);
  stored = oldReady;
  await act(async () =>
    listener({
      sequence: 1,
      kind: 'files',
      accountIds: ['wa'],
      fileProgress: { fileId, draftId: draft.id, accountId: 'wa', copied: 12, total: 12, state: 'ready' },
    }),
  );
  expect(backgroundRead).toHaveBeenCalledWith(draft.id);
  await type('After');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(stored).toMatchObject({ body: 'After', revision: 2, whatsappPreparation: { quote } });
  await act(async () => finishRead(oldReady));
  expect(host.querySelector('textarea')?.value).toBe('After');
  expect(host.textContent).toContain('12 bytes · Ready');
  expect(host.textContent).not.toContain('The saved draft changed in another window');
  expect(host.querySelector<HTMLButtonElement>('.chat-send')?.disabled).toBe(true);
});

it('sends only on Cmd/Ctrl Enter and ignores IME submission without clearing the text', async () => {
  await mount();
  await type('Shortcut preparation');
  const plainEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(async () => host.querySelector('textarea')!.dispatchEvent(plainEnter));
  expect(plainEnter.defaultPrevented).toBe(false);
  expect(slackAction).not.toHaveBeenCalled();
  await act(async () =>
    host
      .querySelector('textarea')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true, bubbles: true })),
  );
  expect(slackAction).not.toHaveBeenCalled();
  for (const key of ['metaKey', 'ctrlKey']) {
    await act(async () =>
      host
        .querySelector('textarea')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [key]: true, bubbles: true })),
    );
    expect(slackAction).toHaveBeenCalled();
    expect(host.querySelector('textarea')!.value).toBe('Shortcut preparation');
  }
  expect(send).not.toHaveBeenCalled();
  expect(save.mock.calls.every((c) => c[0].body === 'Shortcut preparation')).toBe(true);
});

it('focuses an explicit reply without replacing saved text', async () => {
  stored = { ...draft, body: 'Keep this saved reply' };
  const request = 'composer-focus-test';
  expect(needsChatReplyFocus(request, undefined)).toBe(true);
  await mount(request);
  expect(document.activeElement).toBe(host.querySelector('textarea'));
  expect(host.querySelector('textarea')?.value).toBe('Keep this saved reply');
  await act(async () => router.navigate('/away'));
  await act(async () => router.navigate(-1));
  expect(host.querySelector('textarea')?.value).toBe('Keep this saved reply');
  expect(save).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it('saves a WhatsApp Reply quote beside existing text and persists explicit removal', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: 'peer@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  const quote: WhatsappQuoteRef = {
    accountId: 'wa',
    chatJid: wa.nativeConversationId!,
    recordId: 'record',
    messageId: 'native',
    senderJid: 'peer@s.whatsapp.net',
    recordRevision: 2,
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Keep my existing text',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote: null,
      mentions: [],
    },
  };
  await mount('wa-reply-unique', true, wa, stored, null, quote);
  expect(host.querySelector('textarea')?.value).toBe('Keep my existing text');
  expect(host.querySelector('button[aria-label="Remove quote"]')).not.toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0].whatsappPreparation?.quote).toEqual(quote);
  expect(save.mock.lastCall?.[0].body).toBe('Keep my existing text');
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove quote"]')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0].whatsappPreparation?.quote).toBeNull();
  expect(stored.whatsappPreparation?.quote).toBeNull();
  expect(host.querySelector('textarea')?.value).toBe('Keep my existing text');
});

it('compares the exact WhatsApp quote identity regardless of saved field order', () => {
  const quote: WhatsappQuoteRef = {
    accountId: 'wa',
    chatJid: 'peer@s.whatsapp.net',
    recordId: 'record',
    messageId: 'native',
    senderJid: 'peer@s.whatsapp.net',
    recordRevision: 2,
  };
  const reordered: WhatsappQuoteRef = {
    recordRevision: quote.recordRevision,
    senderJid: quote.senderJid,
    messageId: quote.messageId,
    recordId: quote.recordId,
    chatJid: quote.chatJid,
    accountId: quote.accountId,
  };
  expect(sameQuote(quote, reordered)).toBe(true);
  expect(sameQuote(null, undefined)).toBe(true);
  for (const [field, value] of [
    ['accountId', 'other'],
    ['chatJid', 'other@s.whatsapp.net'],
    ['recordId', 'other'],
    ['messageId', 'other'],
    ['senderJid', 'other@s.whatsapp.net'],
    ['recordRevision', 3],
  ] as const) {
    expect(sameQuote(quote, { ...quote, [field]: value })).toBe(false);
  }
});

it.each([
  { label: 'a different saved quote', savedMessageId: 'saved-native' },
  { label: 'a removed saved quote', savedMessageId: null },
])('Use saved version restores $label before the next WhatsApp save', async ({ savedMessageId }) => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: 'peer@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  const quote: WhatsappQuoteRef = {
    accountId: 'wa',
    chatJid: wa.nativeConversationId!,
    recordId: 'initial-record',
    messageId: 'initial-native',
    senderJid: 'peer@s.whatsapp.net',
    recordRevision: 1,
  };
  const localQuote = { ...quote, recordId: 'local-record', messageId: 'local-native' };
  const savedQuote = savedMessageId ? { ...quote, recordId: 'saved-record', messageId: savedMessageId } : null;
  stored = {
    ...draft,
    ...wa,
    body: 'Initial text',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote,
      mentions: [],
    },
  };
  await mount('local-reply', true, wa, stored, null, localQuote);
  stored = {
    ...stored,
    revision: 4,
    body: 'Saved text',
    whatsappPreparation: { ...stored.whatsappPreparation!, quote: savedQuote },
  };
  await act(async () => {
    listener({ sequence: 1, kind: 'drafts', accountIds: ['wa'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(host.textContent).toContain('The saved draft changed in another window');
  await click('Use saved version');
  expect(host.querySelector('textarea')?.value).toBe('Saved text');
  expect(!!host.querySelector('button[aria-label="Remove quote"]')).toBe(savedQuote !== null);
  await type('Edited saved text');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0]).toMatchObject({ revision: 4, body: 'Edited saved text' });
  expect(save.mock.lastCall?.[0].whatsappPreparation?.quote ?? null).toEqual(savedQuote);
});

it('keeps WhatsApp typing local and sends the saved revision only on explicit Send', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: 'peer@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Before',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote: null,
      mentions: [],
    },
  };
  whatsappAction.mockResolvedValue({
    state: 'accepted',
    batch: {
      id: 'batch',
      draftId: stored.id,
      revision: 2,
      accountId: 'wa',
      targetJid: wa.nativeConversationId,
      operations: [],
    },
  });
  await mount(undefined, true, wa, stored);
  expect(whatsappAction).not.toHaveBeenCalled();
  await type('Current saved text');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(whatsappAction).not.toHaveBeenCalled();
  const plainEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  await act(async () => host.querySelector('textarea')!.dispatchEvent(plainEnter));
  expect(plainEnter.defaultPrevented).toBe(false);
  await act(async () =>
    host
      .querySelector('textarea')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true, bubbles: true })),
  );
  expect(whatsappAction).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>('button.chat-send')!.click());
  expect(whatsappAction).toHaveBeenCalledTimes(1);
  expect(whatsappAction.mock.calls[0]![0]).toMatchObject({
    action: 'accept',
    draftId: stored.id,
    revision: stored.revision,
  });
  expect(stored.body).toBe('Current saved text');
});

const whatsappDelivery = (state: 'sent' | 'uncertain') => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: 'peer@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Sent text',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote: null,
      mentions: [],
    },
  };
  const batch: WhatsappBatch = {
    id: 'wa-batch',
    draftId: stored.id,
    revision: stored.revision,
    accountId: 'wa',
    targetJid: wa.nativeConversationId,
    operations: [
      {
        id: 'wa-op',
        batchId: 'wa-batch',
        partIndex: 0,
        kind: 'text',
        requestDigest: 'a'.repeat(64),
        state,
        nativeMessageId: state === 'sent' ? 'native-1' : null,
        errorCode: state === 'sent' ? null : 'whatsapp-send-response-lost',
        synchronizationPending: state === 'sent',
      },
    ],
  };
  let delivered = false;
  // Main deletes the draft in the Sent settlement only; an uncertain part keeps it.
  read.mockImplementation(async () => (delivered && state === 'sent' ? null : stored));
  whatsappBatches.mockImplementation(async () => ({ rows: delivered ? [batch] : [], nextCursor: null }));
  whatsappAction.mockImplementation(async () => {
    delivered = true;
    return { state: 'accepted', batch };
  });
  return wa;
};

// Value: protects=a WhatsApp send whose parts are all Sent frees the composer and keeps its Sent status in view (spec
// "A sent WhatsApp draft is completed", scenario Text sent); fails_when=the sent text stays with an active Send, or the
// status disappears with the draft; why_new=completedSend handled only iMessage and Slack; seam=ChatComposer.
it('releases a completed WhatsApp send and keeps its Sent status', async () => {
  const wa = whatsappDelivery('sent');
  await mount(undefined, true, wa, stored);
  await act(async () => host.querySelector<HTMLButtonElement>('button.chat-send')!.click());
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('');
  expect(host.querySelector<HTMLButtonElement>('button.chat-send')!.disabled).toBe(true);
  expect(host.querySelector('[aria-label="WhatsApp delivery status"]')?.textContent).toContain(
    '1. Text · Sent · Waiting for import',
  );
  expect(whatsappAction).toHaveBeenCalledTimes(1);
  await type('Next message');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ revision: 0, body: 'Next message' });
  expect(save.mock.calls.at(-1)?.[0]).not.toHaveProperty('id');
});

// Value: protects=an uncertain WhatsApp part keeps its draft and text (scenario Uncertain part); fails_when=the
// composer releases a draft main kept; why_new=completedSend now covers WhatsApp; seam=ChatComposer.
it('keeps a WhatsApp draft whose send has an uncertain part', async () => {
  const wa = whatsappDelivery('uncertain');
  await mount(undefined, true, wa, stored);
  await act(async () => host.querySelector<HTMLButtonElement>('button.chat-send')!.click());
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect((host.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Sent text');
  expect(host.querySelector('[aria-label="WhatsApp delivery status"]')?.textContent).toContain(
    '1. Text · Delivery uncertain',
  );
});

it('saves a newly bound WhatsApp group against the saved destination after the pending route changes', async () => {
  const pending: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: null,
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...pending,
    nativeConversationId: 'created@g.us',
    body: 'Before',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: 'created@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  await mount(undefined, true, pending, stored);
  await type('After group creation');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0].target.nativeConversationId).toBe('created@g.us');
  expect(save.mock.lastCall?.[0].whatsappPreparation.conversationJid).toBe('created@g.us');
});

it('saves only a selected local WhatsApp mention and leaves a typed lookalike literal', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Hi @Alice',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  mentionSuggestions.mockResolvedValue([
    {
      source: 'whatsapp',
      accountId: 'wa',
      nativeId: '123@s.whatsapp.net',
      kind: 'phone',
      label: 'Élodie',
      contactId: null,
    },
  ]);
  await mount(undefined, true, wa, stored);
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(area.value.length, area.value.length);
  await click('Mention');
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Find a person to mention"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'Élo');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(200));
  await click('Élodie');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0].whatsappPreparation.mentions).toEqual([
    { start: 10, end: 17, label: 'Élodie', jid: '123@s.whatsapp.net' },
  ]);
  expect(save.mock.lastCall?.[0].body).toBe('Hi @Alice @Élodie');
});

it('previews WhatsApp text once before ordered files without dispatching', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Hello',
    files: [
      { id: 'f1', draftId: draft.id, filename: 'one.jpg', bytes: 10, state: 'ready', error: null },
      { id: 'f2', draftId: draft.id, filename: 'two.bin', bytes: 20, state: 'ready', error: null },
    ],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  whatsappAction.mockImplementation(async (action) => ({
    state: 'preview',
    draftId: action.draftId,
    revision: action.revision,
    previewId: `preview-${action.revision}`,
    files: [
      { id: 'f1', presentation: 'image', documentFallback: false },
      { id: 'f2', presentation: 'document', documentFallback: false },
    ],
  }));
  await mount(undefined, true, wa, stored);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  const preview = host.querySelector('[aria-label="WhatsApp send preview"]')!;
  expect([...preview.querySelectorAll('li')].map((row) => row.textContent)).toEqual([
    expect.stringContaining('Text'),
    expect.stringContaining('one.jpg'),
    expect.stringContaining('two.bin'),
  ]);
  expect(whatsappAction).toHaveBeenCalledWith({ action: 'preview', draftId: draft.id, revision: 1 });
  expect(whatsappAction.mock.calls.some(([action]) => action.action === 'accept')).toBe(false);
  expect(preview.textContent).toContain('one.jpg · Image');
  expect(preview.textContent).toContain('two.bin · Document');
  save.mockImplementation(async (request) => {
    stored = {
      ...stored,
      body: request.body,
      whatsappPreparation: { ...request.whatsappPreparation, quote: undefined } as NonNullable<
        ChatDraft['whatsappPreparation']
      >,
      revision: stored.revision + 1,
    };
    return stored;
  });
  await type('Hello with files');
  await act(async () => vi.advanceTimersByTimeAsync(800));
  expect(save).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Saved locally');
  expect(host.textContent).not.toContain('changed in another window');
});

it('ignores a late file inspection from an older draft revision and keeps Send fenced to the current preview', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'File',
    files: [{ id: 'f1', draftId: draft.id, filename: 'portrait.jpg', bytes: 10, state: 'ready', error: null }],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  let finishOld!: (value: unknown) => void;
  whatsappAction.mockImplementation((action) =>
    action.action === 'preview' && action.revision === 1
      ? new Promise((resolve) => {
          finishOld = resolve;
        })
      : Promise.resolve({
          state: 'preview',
          draftId: draft.id,
          revision: action.revision,
          previewId: 'new',
          files: [{ id: 'f2', presentation: 'document', documentFallback: true }],
        }),
  );
  await mount(undefined, true, wa, stored);
  expect(host.querySelector<HTMLButtonElement>('button.chat-send')?.disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  stored = {
    ...stored,
    revision: 2,
    files: [{ id: 'f2', draftId: draft.id, filename: 'new.jpg', bytes: 12, state: 'ready', error: null }],
  };
  await act(async () => {
    listener({ sequence: 1, kind: 'drafts', accountIds: ['wa'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(whatsappAction.mock.calls.some(([action]) => action.action === 'preview' && action.revision === 2)).toBe(
    false,
  );
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(host.textContent).toContain('new.jpg · Document fallback');
  expect(host.querySelector<HTMLButtonElement>('button.chat-send')?.disabled).toBe(false);
  await act(async () =>
    finishOld({
      state: 'preview',
      draftId: draft.id,
      revision: 1,
      previewId: 'old',
      files: [{ id: 'f1', presentation: 'image', documentFallback: false }],
    }),
  );
  expect(host.textContent).toContain('new.jpg · Document fallback');
  expect(host.querySelector<HTMLButtonElement>('button.chat-send')?.disabled).toBe(false);
  await click('Send');
  expect(whatsappAction.mock.calls.find(([action]) => action.action === 'accept')?.[0]).toMatchObject({
    revision: 2,
    previewId: 'new',
  });
});

it('does not inspect or enable Send for a staged file above the WhatsApp limit', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Large file',
    files: [
      {
        id: 'oversize',
        draftId: draft.id,
        filename: 'large.bin',
        bytes: 100 * 1024 * 1024 + 1,
        state: 'ready',
        error: null,
      },
    ],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  await mount(undefined, true, wa, stored);
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(whatsappAction).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLButtonElement>('button.chat-send')?.disabled).toBe(true);
  expect(host.textContent).toContain('Unavailable or still staging');
});

it('refreshes an expired file preview locally and requires another explicit Send with the new ID', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'File',
    files: [{ id: 'f1', draftId: draft.id, filename: 'portrait.jpg', bytes: 10, state: 'ready', error: null }],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  let previews = 0;
  whatsappAction.mockImplementation((action) => {
    if (action.action === 'preview') {
      previews += 1;
      return Promise.resolve({
        state: 'preview',
        draftId: draft.id,
        revision: action.revision,
        previewId: previews === 1 ? 'expired' : 'fresh',
        files: [{ id: 'f1', presentation: previews === 1 ? 'image' : 'document', documentFallback: previews > 1 }],
      });
    }
    if (action.action === 'accept' && action.previewId === 'expired')
      return Promise.reject(new Error('whatsapp-send-preview-stale'));
    return Promise.resolve({ state: 'rejected', code: 'fixture-finished' });
  });
  await mount(undefined, true, wa, stored);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(host.textContent).toContain('portrait.jpg · Image');
  await click('Send');
  expect(whatsappAction.mock.calls.filter(([action]) => action.action === 'accept')).toHaveLength(1);
  expect(host.querySelector<HTMLButtonElement>('button.chat-send')?.disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(previews).toBe(2);
  expect(host.textContent).toContain('portrait.jpg · Document fallback');
  expect(whatsappAction.mock.calls.filter(([action]) => action.action === 'accept')).toHaveLength(1);
  await click('Send');
  expect(whatsappAction.mock.calls.filter(([action]) => action.action === 'accept')).toHaveLength(2);
  expect(whatsappAction.mock.calls.at(-1)?.[0]).toMatchObject({ action: 'accept', previewId: 'fresh' });
});

it('does not refresh an old file preview after a late stale rejection for a newer saved revision', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'File',
    files: [{ id: 'f1', draftId: draft.id, filename: 'portrait.jpg', bytes: 10, state: 'ready', error: null }],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  let rejectOld!: (error: Error) => void;
  whatsappAction.mockImplementation((action) =>
    action.action === 'preview'
      ? Promise.resolve({
          state: 'preview',
          draftId: draft.id,
          revision: action.revision,
          previewId: `preview-${action.revision}`,
          files: [
            {
              id: 'f1',
              presentation: action.revision === 1 ? 'image' : 'document',
              documentFallback: action.revision > 1,
            },
          ],
        })
      : new Promise((_resolve, reject) => {
          rejectOld = reject;
        }),
  );
  await mount(undefined, true, wa, stored);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  await click('Send');
  expect(whatsappAction.mock.calls.filter(([action]) => action.action === 'accept')).toHaveLength(1);
  stored = { ...stored, revision: 2 };
  await act(async () => {
    listener({ sequence: 1, kind: 'drafts', accountIds: ['wa'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(host.textContent).toContain('portrait.jpg · Document fallback');
  await act(async () => rejectOld(new Error('whatsapp-send-preview-stale')));
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(host.textContent).toContain('portrait.jpg · Document fallback');
  expect(whatsappAction.mock.calls.filter(([action]) => action.action === 'preview')).toHaveLength(2);
  expect(whatsappAction.mock.calls.filter(([action]) => action.action === 'accept')).toHaveLength(1);
});

it('keeps WhatsApp provider controls unavailable when the capability is disabled', async () => {
  (CHAT_CAPABILITIES.whatsapp as { sending: boolean }).sending = false;
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Ready',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  await mount(undefined, true, wa, stored);
  expect(host.querySelector('button.chat-send')).toBeNull();
  expect(host.textContent).toContain('Sending is unavailable');
  await act(async () =>
    host
      .querySelector('textarea')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })),
  );
  expect(whatsappAction).not.toHaveBeenCalled();
});

it('keeps a removed Reply quote for a reachable Back visit and disposes its intent when evicted', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: 'peer@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  const quote: WhatsappQuoteRef = {
    accountId: 'wa',
    chatJid: wa.nativeConversationId!,
    recordId: 'record',
    messageId: 'native',
    senderJid: 'peer@s.whatsapp.net',
    recordRevision: 2,
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Keep my existing text',
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: wa.nativeConversationId,
      group: null,
      quote: null,
      mentions: [],
    },
  };
  let navigation!: ReturnType<typeof useNavigationHistory>;
  let visits!: ReturnType<typeof useNavigationVisitStore>;
  function VisitComposer(): JSX.Element {
    navigation = useNavigationHistory();
    visits = useNavigationVisitStore();
    const state = useLocation().state as { chatReplyFocus?: string; whatsappQuote?: WhatsappQuoteRef } | null;
    return React.createElement(ChatComposer, {
      key: navigation.visitId,
      initial: stored,
      target: wa,
      focusRequest: state?.chatReplyFocus,
      replyQuote: state?.whatsappQuote,
    });
  }
  router = createMemoryRouter(
    [
      {
        path: '/chat/conversation/wa/:nativeId',
        element: React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(ChatStateProvider, null, React.createElement(VisitComposer)),
        ),
      },
    ],
    {
      initialEntries: [
        {
          pathname: '/chat/conversation/wa/old',
          search: '?source=whatsapp',
          state: { chatReplyFocus: 'old-reply', whatsappQuote: quote },
        },
      ],
    },
  );
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  const oldVisit = navigation.visitId;
  expect(document.activeElement).toBe(host.querySelector('textarea'));
  await act(async () => vi.advanceTimersByTimeAsync(400));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove quote"]')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(stored.whatsappPreparation?.quote).toBeNull();
  expect(visits.get(oldVisit, 'chat:reply-quote-intent')).toBe('old-reply');
  let laterVisit = '';
  for (let index = 0; index < 33; index += 1) {
    await act(async () =>
      navigation.navigate(`/chat/conversation/wa/later-${index}?source=whatsapp`, {
        intent: 'drilldown',
        state: { chatReplyFocus: `later-reply-${index}`, whatsappQuote: quote },
      }),
    );
    if (index === 0) laterVisit = navigation.visitId;
    await act(async () => vi.advanceTimersByTimeAsync(400));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove quote"]')!.click());
    await act(async () => vi.advanceTimersByTimeAsync(400));
  }
  expect(visits.get(oldVisit, 'chat:reply-quote-intent')).toBe('old-reply');
  for (let index = 0; index < 33; index += 1) await act(async () => navigation.go(-1));
  expect(navigation.visitId).toBe(oldVisit);
  const savesBeforeBack = save.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(host.querySelector('button[aria-label="Remove quote"]')).toBeNull();
  expect(document.activeElement).not.toBe(host.querySelector('textarea'));
  expect(save).toHaveBeenCalledTimes(savesBeforeBack);
  expect(visits.get(oldVisit, 'chat:reply-focus-intent')).toBe('old-reply');
  expect(needsChatReplyFocus('old-reply', visits.get(oldVisit, 'chat:reply-focus-intent'))).toBe(false);
  await act(async () => navigation.navigate('/chat/conversation/wa/branch?source=whatsapp', { intent: 'drilldown' }));
  expect(visits.get(laterVisit, 'chat:reply-quote-intent')).toBeUndefined();
  for (let index = 0; index < 50; index += 1)
    await act(async () =>
      navigation.navigate(`/chat/conversation/wa/evict-${index}?source=whatsapp`, { intent: 'drilldown' }),
    );
  expect(visits.get(oldVisit, 'chat:reply-quote-intent')).toBeUndefined();
  expect(visits.get(oldVisit, 'chat:reply-focus-intent')).toBeUndefined();
});

it('without Send, says the draft saves on this Mac and Cmd/Ctrl Enter only saves', async () => {
  await mount(undefined, false);
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Send');
  expect(host.textContent).toContain('Saved on this Mac');
  expect(host.textContent).not.toContain('Sending is unavailable');
  await type('Kept here');
  await act(async () =>
    host
      .querySelector('textarea')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })),
  );
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Kept here' });
  expect(host.textContent).not.toContain('Sending is unavailable');
  expect(send).not.toHaveBeenCalled();
});

// improve-inbox-reply-composers: one icon layout, limited to what each source can send (composer-controls).
const formatRow = (label: string): Element | null => host.querySelector(`[role="toolbar"][aria-label="${label}"]`);
const labels = (scope: Element | null): string[] =>
  [...(scope?.querySelectorAll('button') ?? [])].map((button) => button.getAttribute('aria-label') ?? '');
const footer = (): Element => host.querySelector('.chat-composer__actions')!;
const iconButton = (label: string): HTMLButtonElement | null =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const whatsappTarget = (nativeConversationId: string): ChatDraftTarget => ({
  source: 'whatsapp',
  accountId: 'wa',
  nativeConversationId,
  parentId: null,
  recipients: [],
});
const whatsappDraft = (nativeConversationId: string, body = '', mentions: WhatsappMentionSpan[] = []): ChatDraft => ({
  ...draft,
  ...whatsappTarget(nativeConversationId),
  body,
  whatsappPreparation: {
    version: 1,
    recipientProofs: [],
    conversationJid: nativeConversationId,
    group: null,
    quote: null,
    mentions,
  },
});
it('Slack shows the icon format row above the field and no attach', async () => {
  await mount();
  const row = formatRow('Slack formatting');
  expect(row).not.toBeNull();
  expect(row!.compareDocumentPosition(host.querySelector('textarea')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(labels(row)).toEqual(['Bold', 'Italic', 'Strikethrough', 'Code', 'Code block', 'Quote', 'Link']);
  // Icon buttons: the text is the hidden icon ligature, never a text label.
  expect([...row!.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
    'format_bold',
    'format_italic',
    'strikethrough_s',
    'code',
    'data_object',
    'format_quote',
    'link',
  ]);
  expect(iconButton('Attach files')).toBeNull();
  expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Attach files')).toBe(false);
  expect(labels(footer())).toEqual(expect.arrayContaining(['Mention', 'Preview']));
  expect(footer().querySelector('button[aria-label="Mention"]')?.textContent).toBe('alternate_email');
});
it('Slack Preview toggles the local preview as a pressed icon', async () => {
  stored = { ...stored, body: '*ship it*' };
  await mount();
  expect(host.querySelector('[aria-label="Slack preview"]')).toBeNull();
  expect(iconButton('Preview')?.getAttribute('aria-pressed')).toBe('false');
  await click('Preview');
  expect(iconButton('Preview')?.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector('[aria-label="Slack preview"]')?.textContent).toContain('ship it');
  await click('Preview');
  expect(host.querySelector('[aria-label="Slack preview"]')).toBeNull();
});
it('Slack Mention types @ in the field and opens the people picker', async () => {
  mentionSuggestions.mockResolvedValue([{ userId: 'UADA', label: 'Ada', handle: 'ada' }]);
  stored = { ...stored, body: 'Hi' };
  await mount();
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(2, 2);
  await click('Mention');
  expect(area.value).toBe('Hi @');
  expect(host.querySelector('[role="listbox"][aria-label="Slack people"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[role=option]')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
    body: 'Hi @Ada',
    slackComposition: { mentions: [{ start: 3, end: 7, userId: 'UADA' }] },
  });
});
it('WhatsApp group shows bold, italic, strike, monospace and mention', async () => {
  stored = whatsappDraft('123@g.us');
  await mount(undefined, true, whatsappTarget('123@g.us'), stored);
  expect(labels(formatRow('WhatsApp formatting'))).toEqual(['Bold', 'Italic', 'Strikethrough', 'Monospace']);
  expect(labels(footer())).toEqual(expect.arrayContaining(['Attach files', 'Mention']));
  expect(iconButton('Preview')).toBeNull();
  expect(iconButton('Mention')?.getAttribute('aria-pressed')).toBe('false');
  await click('Mention');
  expect(iconButton('Mention')?.getAttribute('aria-pressed')).toBe('true');
  expect(host.querySelector('input[aria-label="Find a person to mention"]')).not.toBeNull();
  await click('Mention');
  expect(host.querySelector('input[aria-label="Find a person to mention"]')).toBeNull();
});
it('WhatsApp direct chat has no mention', async () => {
  stored = whatsappDraft('123@s.whatsapp.net');
  await mount(undefined, true, whatsappTarget('123@s.whatsapp.net'), stored);
  expect(labels(formatRow('WhatsApp formatting'))).toEqual(['Bold', 'Italic', 'Strikethrough', 'Monospace']);
  expect(iconButton('Mention')).toBeNull();
  expect(iconButton('Attach files')).not.toBeNull();
});
it('iMessage has no format row and an attach icon', async () => {
  stored = { ...draft, source: 'imessage', nativeConversationId: 'chat-guid' };
  await mount(undefined, true, stored, stored, null, null, 'imessage');
  expect(host.querySelector('[role="toolbar"]')).toBeNull();
  expect(iconButton('Attach files')?.textContent).toBe('attach_file');
  expect(iconButton('Mention')).toBeNull();
  expect(iconButton('Preview')).toBeNull();
});
it('bold wraps the selection and saves', async () => {
  stored = { ...stored, body: 'ship it now' };
  await mount();
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(0, 7);
  await click('Bold');
  expect(area.value).toBe('*ship it* now');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: '*ship it* now' });
});
it('formatting keeps Slack mention identity on its name', async () => {
  stored = {
    ...stored,
    body: 'Hi @Ada tonight',
    slackComposition: { version: 1, mentions: [{ start: 3, end: 7, userId: 'UADA', label: 'Ada' }] },
  };
  await mount();
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(0, 2);
  await click('Italic');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
    body: '_Hi_ @Ada tonight',
    slackComposition: { mentions: [{ start: 5, end: 9, userId: 'UADA' }] },
  });
});
it('WhatsApp bold keeps mention spans on their names', async () => {
  const span = { start: 3, end: 9, label: 'Alice', jid: '1@s.whatsapp.net' };
  stored = whatsappDraft('123@g.us', 'Hi @Alice tonight', [span]);
  await mount(undefined, true, whatsappTarget('123@g.us'), stored);
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(10, 17);
  await click('Bold');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0].body).toBe('Hi @Alice *tonight*');
  expect(save.mock.lastCall?.[0].whatsappPreparation.mentions).toEqual([span]);
  area.setSelectionRange(0, 2);
  await click('Monospace');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0].body).toBe('```Hi``` @Alice *tonight*');
  expect(save.mock.lastCall?.[0].whatsappPreparation.mentions).toEqual([{ ...span, start: 9, end: 15 }]);
});
it('file Remove and Show in Finder are icons', async () => {
  stored = whatsappDraft('123@s.whatsapp.net', 'Hi');
  stored = {
    ...stored,
    files: [{ id: 'f1', draftId: draft.id, filename: 'one.jpg', bytes: 10, state: 'ready', error: null }],
  };
  await mount(undefined, true, whatsappTarget('123@s.whatsapp.net'), stored);
  const list = host.querySelector('.chat-draft-files')!;
  const reveal = list.querySelector<HTMLButtonElement>(`button[aria-label="${rendererRevealLabel()}"]`);
  const remove = list.querySelector<HTMLButtonElement>('button[aria-label="Remove one.jpg"]');
  expect(reveal?.textContent).toBe('folder_open');
  expect(remove?.textContent).toBe('close');
  expect([...list.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['folder_open', 'close']);
});
it('a Slack draft that already holds files lists them with Remove and keeps Send refused', async () => {
  stored = {
    ...stored,
    body: 'Hi',
    files: [{ id: 'f1', draftId: draft.id, filename: 'old.pdf', bytes: 10, state: 'ready', error: null }],
  };
  await mount();
  expect(iconButton('Attach files')).toBeNull();
  expect(host.querySelector('.chat-draft-files button[aria-label="Remove old.pdf"]')).not.toBeNull();
  expect(host.textContent).toContain('Remove attached files before sending text to Slack.');
  expect([...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Send')?.disabled).toBe(
    true,
  );
});
it('Remove quote is an icon', async () => {
  const quote: WhatsappQuoteRef = {
    accountId: 'wa',
    chatJid: '123@s.whatsapp.net',
    recordId: 'r1',
    messageId: 'm1',
    senderJid: '1@s.whatsapp.net',
    recordRevision: 2,
  };
  stored = whatsappDraft('123@s.whatsapp.net', 'Hi');
  stored = { ...stored, whatsappPreparation: { ...stored.whatsappPreparation!, quote } };
  await mount(undefined, true, whatsappTarget('123@s.whatsapp.net'), stored);
  expect(iconButton('Remove quote')?.textContent).toBe('close');
  expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Remove quote')).toBe(false);
});

// add-emoji-reactions-and-picker group 3: the footer emoji control inserts ordinary draft text and sends nothing.
const emojiCell = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-emoji-cell]')].find(
    (cell) => cell.getAttribute('aria-label') === name,
  );
const emojiSearch = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]');
/** Opens the composer's emoji picker, finds `name` through the search field and chooses it. */
async function pickEmoji(query: string, name: string): Promise<void> {
  await click('Emoji');
  await vi.waitFor(() => expect(emojiSearch()).not.toBeNull());
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emojiSearch()!, query);
    emojiSearch()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // The standard emoji table loads with a dynamic import on the first open, which can take a moment in a cold run.
  await vi.waitFor(() => expect(emojiCell(name)).toBeDefined(), { timeout: 4_000 });
  await act(async () => emojiCell(name)!.click());
  // The popover returns focus after it closes, on a timer.
  await act(async () => vi.advanceTimersByTimeAsync(0));
}
/** The footer's action icons, without Send and the status. */
const footerActions = (): string[] => labels(footer().querySelector('.composer-actions'));
const expectNothingSent = (): void => {
  expect(send).not.toHaveBeenCalled();
  expect(slackAction).not.toHaveBeenCalled();
  expect(whatsappAction).not.toHaveBeenCalled();
  expect(imessageAction).not.toHaveBeenCalled();
};
it('Slack shows the emoji icon first in its footer and reads nothing until the picker opens', async () => {
  await mount();
  expect(footerActions()).toEqual(['Emoji', 'Mention', 'Preview']);
  expect(iconButton('Emoji')?.textContent).toBe('add_reaction');
  // The name is in the app tooltip, not the system one (composer-controls "Composer icons show the app tooltip").
  expect(iconButton('Emoji')?.title).toBe('');
  // The recent list and the catalog load when the picker first opens, not for every composer on a page.
  expect(recentEmoji).not.toHaveBeenCalled();
  expect(emojiCatalog).not.toHaveBeenCalled();
});
it('WhatsApp direct chat shows attach and emoji', async () => {
  stored = whatsappDraft('123@s.whatsapp.net');
  await mount(undefined, true, whatsappTarget('123@s.whatsapp.net'), stored);
  expect(footerActions()).toEqual(['Attach files', 'Emoji']);
});
it('the emoji control inserts at the cursor of a WhatsApp group draft and keeps the mention span', async () => {
  const span = { start: 0, end: 6, label: 'Alice', jid: '1@s.whatsapp.net' };
  stored = whatsappDraft('123@g.us', '@Alice See you tomorrow', [span]);
  await mount(undefined, true, whatsappTarget('123@g.us'), stored);
  expect(footerActions()).toEqual(['Attach files', 'Emoji', 'Mention']);
  const area = host.querySelector('textarea')!;
  area.focus();
  area.setSelectionRange(14, 14);
  await pickEmoji('waving', 'waving hand');
  expect(area.value).toBe('@Alice See you👋 tomorrow');
  // The caret is after the whole emoji (two UTF-16 code units), back in the field.
  expect(document.activeElement).toBe(area);
  expect([area.selectionStart, area.selectionEnd]).toEqual([16, 16]);
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0]).toMatchObject({ revision: 1, body: '@Alice See you👋 tomorrow' });
  expect(save.mock.lastCall?.[0].whatsappPreparation.mentions).toEqual([span]);
  expect(stored.revision).toBe(2);
  expect(addRecentEmoji).toHaveBeenCalledWith({ char: '👋' });
  expectNothingSent();
});
it('the emoji control moves a WhatsApp mention span that follows the cursor', async () => {
  const span = { start: 8, end: 14, label: 'Alice', jid: '1@s.whatsapp.net' };
  stored = whatsappDraft('123@g.us', 'See you @Alice', [span]);
  await mount(undefined, true, whatsappTarget('123@g.us'), stored);
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(7, 7);
  await pickEmoji('waving', 'waving hand');
  expect(area.value).toBe('See you👋 @Alice');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(save.mock.lastCall?.[0].whatsappPreparation.mentions).toEqual([{ ...span, start: 10, end: 16 }]);
  expectNothingSent();
});
it('a chosen emoji replaces the selection', async () => {
  stored = { ...stored, body: 'ship it now' };
  await mount();
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(0, 7);
  await pickEmoji('party popper', 'party popper');
  expect(area.value).toBe('🎉 now');
  expect(document.activeElement).toBe(area);
  expect([area.selectionStart, area.selectionEnd]).toEqual([2, 2]);
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.lastCall?.[0]).toMatchObject({ revision: 1, body: '🎉 now' });
  expectNothingSent();
});
it('a chosen emoji keeps Slack mention identity on its name', async () => {
  stored = {
    ...stored,
    body: 'Hi @Ada tonight',
    slackComposition: { version: 1, mentions: [{ start: 3, end: 7, userId: 'UADA', label: 'Ada' }] },
  };
  await mount();
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(2, 2);
  await pickEmoji('waving', 'waving hand');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.lastCall?.[0]).toMatchObject({
    body: 'Hi👋 @Ada tonight',
    slackComposition: { mentions: [{ start: 5, end: 9, userId: 'UADA', label: 'Ada' }] },
  });
  expectNothingSent();
});
it('an iMessage draft gets the emoji character and nothing is sent', async () => {
  stored = { ...draft, source: 'imessage', nativeConversationId: 'chat-guid' };
  await mount(undefined, true, stored, stored, null, null, 'imessage');
  expect(footerActions()).toEqual(['Attach files', 'Emoji']);
  await pickEmoji('grinning face', 'grinning face');
  expect(host.querySelector('textarea')!.value).toBe('😀');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.lastCall?.[0]).toMatchObject({ body: '😀' });
  expectNothingSent();
});
// The emoji control of a locked direct Messages draft is unavailable, and a picker that was already open when the lock
// began inserts nothing.
it('a direct Messages draft that locks while the picker is open takes no emoji', async () => {
  const address = '+14155550100';
  stored = {
    ...draft,
    source: 'imessage',
    nativeConversationId: null,
    recipients: [
      { source: 'imessage', accountId: 'account', nativeId: address, kind: 'phone', label: address, contactId: null },
    ],
    imessagePreparation: {
      version: 1,
      draftRevision: 1,
      target: { kind: 'direct', address },
      service: 'sms',
      directApproved: true,
    },
  };
  imessageAction.mockReturnValue(new Promise(() => undefined));
  await mount(undefined, true, stored, stored);
  await type('Hello');
  await click('Emoji');
  await vi.waitFor(() => expect(emojiSearch()).not.toBeNull());
  await vi.waitFor(() => expect(emojiCell('grinning face')).toBeDefined(), { timeout: 4_000 });
  await click('Send');
  const control = [...host.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Emoji')!;
  expect(control.getAttribute('aria-disabled')).toBe('true');
  // The picker stays open when the lock begins: its cell is there, and a click on it inserts nothing.
  const cell = emojiCell('grinning face');
  expect(cell).toBeDefined();
  await act(async () => cell!.click());
  expect(host.querySelector('textarea')!.value).toBe('Hello');
});
it('Contact compact reply stays expanded while the emoji picker holds focus, and the pick lands in the field', async () => {
  await mount(undefined, true, target, stored, null, null, null, null, true, { contactCompact: true });
  const composer = host.querySelector<HTMLElement>('.chat-composer')!;
  const area = composer.querySelector('textarea')!;
  await act(async () => area.focus());
  expect(composer.dataset.presentation).toBe('expanded');
  await click('Emoji');
  await vi.waitFor(() => expect(document.activeElement).toBe(emojiSearch()));
  // Focus is in the portalled picker, outside the region: the region must not collapse under its open trigger.
  expect(composer.dataset.presentation).toBe('expanded');
  expect(iconButton('Emoji')?.closest('[hidden]')).toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(emojiSearch()!, 'waving');
    emojiSearch()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await vi.waitFor(() => expect(emojiCell('waving hand')).toBeDefined(), { timeout: 4_000 });
  await act(async () => emojiCell('waving hand')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(area.value).toBe('👋');
  expect(document.activeElement).toBe(area);
  expectNothingSent();
});
const shipit = { name: 'shipit', image: 'a'.repeat(32), animated: false, aliasChar: null };
it('keeps the Slack timeline toolbar mounted while its emoji picker has focus', async () => {
  await mount(undefined, true, target, stored, null, null, null, null, true, { timeline: true });
  const area = host.querySelector('textarea')!;
  await act(async () => area.focus());
  await click('Emoji');
  await vi.waitFor(() => expect(document.activeElement).toBe(emojiSearch()));
  expect(iconButton('Emoji')).not.toBeUndefined();
  await vi.waitFor(() => expect(emojiCell('grinning face')).toBeDefined(), { timeout: 4_000 });
  await act(async () => emojiCell('grinning face')!.click());
  expect(area.value).toBe('😀');
  expectNothingSent();
});
it('a Slack composer offers its account’s custom emoji and inserts :name:', async () => {
  emojiCatalog.mockResolvedValue([shipit]);
  stored = { ...stored, body: 'Done ' };
  await mount();
  const area = host.querySelector('textarea')!;
  area.setSelectionRange(5, 5);
  await pickEmoji('shipit', 'shipit');
  expect(emojiCatalog.mock.calls).toEqual([[{ accountId: 'account' }]]);
  expect(area.value).toBe('Done :shipit:');
  expect([area.selectionStart, area.selectionEnd]).toEqual([13, 13]);
  // A custom choice is recent only for its own account.
  expect(addRecentEmoji).toHaveBeenCalledWith({ custom: 'shipit', accountId: 'account' });
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.lastCall?.[0]).toMatchObject({ body: 'Done :shipit:' });
  expectNothingSent();
});
it('a composer of workspace B requests only B’s catalog', async () => {
  const workspaceB: ChatDraftTarget = { ...target, accountId: 'workspace-b' };
  stored = { ...draft, ...workspaceB };
  await mount(undefined, true, workspaceB, stored);
  await click('Emoji');
  await vi.waitFor(() => expect(emojiCatalog).toHaveBeenCalled());
  expect(emojiCatalog.mock.calls).toEqual([[{ accountId: 'workspace-b' }]]);
  await vi.waitFor(() => expect(document.querySelector('[role="tab"][aria-label="Custom emoji"]')).not.toBeNull(), {
    timeout: 4_000,
  });
});
it.each([
  ['WhatsApp', () => whatsappTarget('123@g.us'), null],
  ['iMessage', () => ({ ...target, source: 'imessage' as const, nativeConversationId: 'chat-guid' }), 'imessage'],
] as const)('a %s composer passes no catalog', async (_name, makeTarget, service) => {
  emojiCatalog.mockResolvedValue([shipit]);
  const chatTarget = makeTarget();
  stored = chatTarget.source === 'whatsapp' ? whatsappDraft('123@g.us') : { ...draft, ...chatTarget };
  await mount(undefined, true, chatTarget, stored, null, null, service);
  await click('Emoji');
  await vi.waitFor(() => expect(document.querySelector('[role="tab"]')).not.toBeNull(), { timeout: 4_000 });
  expect(document.querySelector('[role="tab"][aria-label="Custom emoji"]')).toBeNull();
  expect(emojiCatalog).not.toHaveBeenCalled();
});
it('the Slack preview shows the draft workspace’s saved image and an unknown name as typed', async () => {
  emojiCatalog.mockResolvedValue([shipit]);
  stored = { ...stored, body: 'Done :shipit: and :unknown-one:' };
  await mount();
  await click('Preview');
  await vi.waitFor(() => expect(host.querySelector('[aria-label="Slack preview"] img')).not.toBeNull());
  expect(emojiCatalog.mock.calls).toEqual([[{ accountId: 'account' }]]);
  const image = host.querySelector<HTMLImageElement>('[aria-label="Slack preview"] img')!;
  expect(image.getAttribute('src')).toBe(`brief-emoji://e/${'a'.repeat(32)}`);
  expect(image.alt).toBe(':shipit:');
  expect(host.querySelector('[aria-label="Slack preview"]')!.textContent).toContain(':unknown-one:');
});
// A Contact's reply box (embedded) keeps the format row; only the send previews stay in Chat.
it('Contact compact reply expands the same field on focus and collapses after an empty whole-region blur', async () => {
  await mount(undefined, true, target, stored, null, null, null, null, true, { contactCompact: true });
  const composer = host.querySelector<HTMLElement>('.chat-composer')!;
  const area = composer.querySelector('textarea')!;
  expect(composer.dataset.presentation).toBe('compact');
  expect(composer.querySelector<HTMLButtonElement>('.chat-send')?.disabled).toBe(true);
  expect(composer.querySelector('[role="toolbar"]')?.closest('[hidden]')).not.toBeNull();
  expect(iconButton('Preview')?.closest('[hidden]')).not.toBeNull();

  await act(async () => area.focus());
  expect(composer.dataset.presentation).toBe('expanded');
  expect(composer.querySelector('textarea')).toBe(area);
  expect(composer.querySelector('[role="toolbar"]')?.closest('[hidden]')).toBeNull();
  expect(iconButton('Mention')?.closest('[hidden]')).toBeNull();
  expect(iconButton('Preview')?.closest('[hidden]')).toBeNull();
  expect(iconButton('Attach files')).toBeNull();
  await act(async () => iconButton('Preview')!.focus());
  expect(composer.dataset.presentation).toBe('expanded');
  await act(async () => (document.activeElement as HTMLElement).blur());
  expect(composer.dataset.presentation).toBe('compact');
  expect(composer.querySelector('textarea')).toBe(area);
  expect(save).not.toHaveBeenCalled();
});

it('Contact reply stays expanded while Preview is open or an input method is composing', async () => {
  await mount(undefined, true, target, stored, null, null, null, null, true, { contactCompact: true });
  const composer = host.querySelector<HTMLElement>('.chat-composer')!;
  const area = composer.querySelector('textarea')!;
  await act(async () => area.focus());
  await click('Preview');
  expect(composer.dataset.presentation).toBe('expanded');
  await act(async () => (document.activeElement as HTMLElement).blur());
  expect(composer.dataset.presentation).toBe('expanded');
  await click('Preview');
  expect(composer.dataset.presentation).toBe('compact');

  await act(async () => area.dispatchEvent(new Event('compositionstart', { bubbles: true })));
  expect(composer.dataset.presentation).toBe('expanded');
  await act(async () =>
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true })),
  );
  expect(slackAction).not.toHaveBeenCalled();
  await act(async () => area.dispatchEvent(new Event('compositionend', { bubbles: true })));
  expect(composer.dataset.presentation).toBe('compact');
  expect(composer.querySelector('textarea')).toBe(area);
});

it('Contact reply keeps the field and draft identity through Slack mention selection', async () => {
  mentionSuggestions.mockResolvedValue([{ userId: 'UADA', label: 'Ada', handle: 'ada' }]);
  await mount(undefined, true, target, stored, null, null, null, null, true, { contactCompact: true });
  const composer = host.querySelector<HTMLElement>('.chat-composer')!;
  const area = composer.querySelector('textarea')!;
  await act(async () => area.focus());
  await click('Mention');
  expect(composer.querySelector('textarea')).toBe(area);
  expect(composer.dataset.presentation).toBe('expanded');
  await act(async () => host.querySelector<HTMLButtonElement>('[role="option"]')!.click());
  expect(composer.querySelector('textarea')).toBe(area);
  expect(area.value).toBe('@Ada');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({
    id: draft.id,
    body: '@Ada',
    slackComposition: { mentions: [{ start: 0, end: 4, userId: 'UADA' }] },
  });
});

it('Contact reply keeps a pending save expanded after blur until the empty text is saved', async () => {
  stored = { ...stored, body: 'Clear me' };
  await mount(undefined, true, target, stored, null, null, null, null, true, { contactCompact: true });
  const composer = host.querySelector<HTMLElement>('.chat-composer')!;
  const area = composer.querySelector('textarea')!;
  await type('');
  expect(composer.dataset.presentation).toBe('expanded');
  await act(async () => area.blur());
  expect(composer.dataset.presentation).toBe('expanded');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0].body).toBe('');
  expect(composer.dataset.presentation).toBe('compact');
  expect(composer.querySelector('textarea')).toBe(area);
});

it('Contact reply keeps attached files and a quote in the expanded frame', async () => {
  stored = {
    ...whatsappDraft('123@s.whatsapp.net'),
    files: [{ id: 'f1', draftId: draft.id, filename: 'photo.jpg', bytes: 10, state: 'ready', error: null }],
  };
  await mount(undefined, true, whatsappTarget('123@s.whatsapp.net'), stored, null, null, null, null, true, {
    contactCompact: true,
  });
  expect(host.querySelector('.chat-composer')?.getAttribute('data-presentation')).toBe('expanded');
  expect(iconButton('Remove photo.jpg')).not.toBeNull();
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  const quote: WhatsappQuoteRef = {
    accountId: 'wa',
    chatJid: '123@s.whatsapp.net',
    recordId: 'r1',
    messageId: 'm1',
    senderJid: '1@s.whatsapp.net',
    recordRevision: 2,
  };
  stored = {
    ...whatsappDraft('123@s.whatsapp.net'),
    whatsappPreparation: { ...whatsappDraft('123@s.whatsapp.net').whatsappPreparation!, quote },
  };
  await mount(undefined, true, whatsappTarget('123@s.whatsapp.net'), stored, null, null, null, null, true, {
    contactCompact: true,
  });
  expect(host.querySelector('.chat-composer')?.getAttribute('data-presentation')).toBe('expanded');
  expect(iconButton('Remove quote')).not.toBeNull();
});

it('Contact reply keeps an existing draft and delivery recovery expanded without changing Chat defaults', async () => {
  stored = { ...stored, body: 'Kept text' };
  await mount(undefined, true, target, stored, null, null, null, null, true, { contactCompact: true });
  expect(host.querySelector('.chat-composer')?.getAttribute('data-presentation')).toBe('expanded');
  expect(host.querySelector('textarea')?.value).toBe('Kept text');
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  stored = { ...draft };
  slackAttempts.mockResolvedValue({ items: [uncertain], nextCursor: null });
  await mount(undefined, true, target, stored, null, null, null, null, true, { contactCompact: true });
  expect(host.querySelector('.chat-composer')?.getAttribute('data-presentation')).toBe('expanded');
  expect(host.textContent).toContain('Check delivery');
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  await mount();
  expect(host.querySelector('.chat-composer')?.hasAttribute('data-presentation')).toBe(false);
  expect(formatRow('Slack formatting')).not.toBeNull();
});

it('embedded keeps the format row', async () => {
  await mount(undefined, undefined, target, stored, null, null, null, null, true);
  expect(formatRow('Slack formatting')).not.toBeNull();
  await type('*ship it*');
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: '*ship it*' });
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  stored = whatsappDraft('123@g.us', 'Hello');
  await mount(undefined, true, whatsappTarget('123@g.us'), stored, null, null, null, null, true);
  expect(formatRow('WhatsApp formatting')).not.toBeNull();
  expect(host.querySelector('[aria-label="WhatsApp send preview"]')).toBeNull();
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  stored = { ...draft, source: 'imessage', nativeConversationId: 'chat-guid', body: 'Hello' };
  await mount(undefined, true, stored, stored, null, null, 'imessage', null, true);
  expect(host.querySelector('[aria-label="Messages send preview"]')).toBeNull();
  expect(iconButton('Attach files')).not.toBeNull();
});
it('embedded shows no WhatsApp send preview, while the file still gets its verified preview read', async () => {
  const wa: ChatDraftTarget = {
    source: 'whatsapp',
    accountId: 'wa',
    nativeConversationId: '123@g.us',
    parentId: null,
    recipients: [],
  };
  stored = {
    ...draft,
    ...wa,
    body: 'Hello',
    files: [{ id: 'f1', draftId: draft.id, filename: 'one.jpg', bytes: 10, state: 'ready', error: null }],
    whatsappPreparation: {
      version: 1,
      recipientProofs: [],
      conversationJid: '123@g.us',
      group: null,
      quote: null,
      mentions: [],
    },
  };
  whatsappAction.mockImplementation(async (action) => ({
    state: 'preview',
    draftId: action.draftId,
    revision: action.revision,
    previewId: `preview-${action.revision}`,
    files: [{ id: 'f1', presentation: 'image', documentFallback: false }],
  }));
  await mount(undefined, true, wa, stored, null, null, null, null, true);
  await act(async () => vi.advanceTimersByTimeAsync(500));
  expect(host.querySelector('[aria-label="WhatsApp send preview"]')).toBeNull();
  expect(host.querySelector('.chat-whatsapp-preview')).toBeNull();
  expect(whatsappAction).toHaveBeenCalledWith({ action: 'preview', draftId: draft.id, revision: 1 });
});
it('embedded shows no Messages send preview', async () => {
  stored = { ...draft, source: 'imessage', nativeConversationId: 'iMessage;-;alice@example.com' };
  const conversation = {
    source: 'imessage' as const,
    accountId: stored.accountId,
    nativeConversationId: 'iMessage;-;alice@example.com',
  };
  await mount(undefined, true, stored, stored, null, null, 'imessage', { conversation, label: 'Alice Chen' }, true);
  await type('Unsent review');
  await act(async () => vi.advanceTimersByTime(500));
  expect(host.querySelector('[aria-label="Messages send preview"]')).toBeNull();
  expect(host.querySelector('.chat-whatsapp-preview')).toBeNull();
});
it('embedded shows today’s save as the time alone, with no resize handle', async () => {
  const now = Date.now();
  stored = { ...stored, updatedAt: now };
  await mount(undefined, undefined, target, stored, null, null, null, null, true);
  expect(host.querySelector('.chat-composer__status')?.textContent).toBe(
    `Saved locally · ${formatListDate(now, false, now)}`,
  );
  expect(host.querySelector('textarea')?.classList.contains('chat-composer__field--embedded')).toBe(true);
});
it('embedded Slack still offers @mention suggestions and saves their identity', async () => {
  mentionSuggestions.mockResolvedValue([{ userId: 'UADA', label: 'Ada', handle: 'ada' }]);
  await mount(undefined, undefined, target, stored, null, null, null, null, true);
  await type('Hi @ad');
  await act(async () => host.querySelector<HTMLButtonElement>('[role=option]')!.click());
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ slackComposition: { mentions: [{ userId: 'UADA' }] } });
});

// align-contact-page-with-mocks D6a: a Contact's reply box carries the box's text across channels.
it('exchange saves the next text in place of the draft and returns what it held', async () => {
  const carryRef: TextCarryRef = { current: null };
  await mount(undefined, undefined, target, stored, null, null, null, null, true, { carryRef });
  await type('Thanks, see you Friday');
  expect(carryRef.current?.text()).toBe('Thanks, see you Friday');
  let taken: string | null = null;
  await act(async () => {
    taken = await carryRef.current!.exchange('Running late');
  });
  expect(taken).toBe('Thanks, see you Friday');
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Running late' });
  expect(host.querySelector('textarea')?.value).toBe('Running late');
});
it('exchange returns null and keeps the text when the save fails', async () => {
  const carryRef: TextCarryRef = { current: null };
  await mount(undefined, undefined, target, stored, null, null, null, null, true, { carryRef });
  await type('Keep me');
  save.mockRejectedValue(new Error('disk'));
  let taken: string | null = 'unset';
  await act(async () => {
    taken = await carryRef.current!.exchange('');
  });
  expect(taken).toBeNull();
});
it('carry replaces the loaded draft’s text and saves it', async () => {
  stored = { ...stored, body: 'Old line' };
  await mount(undefined, undefined, target, stored, null, null, null, null, true, { carry: 'Carried line' });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(host.querySelector('textarea')?.value).toBe('Carried line');
  expect(save.mock.calls.at(-1)?.[0]).toMatchObject({ body: 'Carried line' });
});

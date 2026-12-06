// @vitest-environment jsdom
/**
 * A Contact's reply box (add-contact-ask-and-reply D148, contact-reply spec): it lists the channels Brief can write
 * on, mounts that channel's existing composer, and says which step a channel needs before it can send.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { ChatStateProvider } from '../../lib/chatState';
import { setBriefForTests } from '../../lib/brief.js';
import { clearComposeSessionsForTests } from '../../lib/composeSessions';
import { CHAT_CAPABILITIES, type ChatDraft, type ChatLocalChange } from '../../../../shared/web/chat';
import type { ComposeSession, ComposeStatus } from '../../../../shared/web/emailCompose';
import type { ContactDetail, ContactReplyChannel } from '../../../../shared/web/types';
import type { InspectionSummary } from '../../../../shared/web/sourceInspection';
import { ContactReplyBox } from './ContactReplyBox';
import { formatListDate } from '../../lib/listDate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const contact = {
  id: 'contact-jonas',
  displayName: 'Jonas Weber',
  avatarUri: null,
  lastInteractionAt: null,
  contentCount: 3,
  identifiers: [],
  metadataJson: null,
  profile: null,
  detailsRevision: 'r1',
} satisfies ContactDetail;

const channel = (over: Partial<ContactReplyChannel> & Pick<ContactReplyChannel, 'source'>): ContactReplyChannel => ({
  accountId: `${over.source}-account`,
  accountLabel: `${over.source} account`,
  address: 'jonas@northwind.example',
  label: 'jonas@northwind.example',
  conversation: null,
  lastUsedAt: null,
  chosenAt: null,
  draftRef: null,
  ...over,
});
const slackDm = channel({
  source: 'slack',
  accountId: 'T1',
  accountLabel: 'Northwind',
  address: 'U9',
  label: '@jonas',
  conversation: { source: 'slack', accountId: 'T1', nativeConversationId: 'D1' },
});
const whatsappChat = channel({
  source: 'whatsapp',
  accountId: 'wa1',
  address: '+15550100',
  label: '+1 555 0100',
  conversation: { source: 'whatsapp', accountId: 'wa1', nativeConversationId: '15550100@s.whatsapp.net' },
});
const whatsappPhone = channel({ source: 'whatsapp', accountId: 'wa1', address: '+15550123', label: '+1 555 0123' });
const imessageSms = channel({
  source: 'imessage',
  accountId: 'im1',
  address: '+15550123',
  label: '+1 555 0123',
  imessageService: 'sms',
});
const gmail = channel({ source: 'gmail', accountId: 'g1', accountLabel: 'me@gmail.com' });

const chatDraft = (over: Partial<ChatDraft> & Pick<ChatDraft, 'source' | 'accountId'>): ChatDraft => ({
  id: '00000000-0000-4000-8000-000000000001',
  nativeConversationId: null,
  parentId: null,
  recipients: [],
  body: '',
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  files: [],
  ...over,
});
const session = (over: Partial<ComposeSession> = {}): ComposeSession => ({
  composeId: 'c1',
  accountId: 'g1',
  provider: 'gmail',
  from: 'me@gmail.com',
  kind: 'new',
  target: { kind: 'new', accountId: 'g1' },
  fields: { to: 'jonas@northwind.example', cc: '', bcc: '', subject: '', markdown: '' },
  revision: 1,
  localSavedRevision: 1,
  providerSavedRevision: 1,
  capabilities: {
    newMessage: true,
    reply: true,
    replyAll: true,
    forward: true,
    editDraft: true,
    unavailableReason: null,
  },
  attachments: [],
  reused: false,
  status: {
    composeId: 'c1',
    revision: 1,
    localSavedRevision: 1,
    providerSavedRevision: 1,
    operationId: 'o1',
    state: 'saved',
  },
  ...over,
});

let host: HTMLDivElement,
  root: Root,
  router: ReturnType<typeof createMemoryRouter>,
  channels: ContactReplyChannel[],
  summaries: InspectionSummary[],
  drafts: Map<string, ChatDraft>,
  conversationDrafts: Map<string, ChatDraft>,
  localListener: ((event: ChatLocalChange) => void) | null,
  statusListener: (() => void) | null;
const backgroundChannels = vi.fn(async () => channels);
const NativeRequest = Request;
const api = {
  contactReplyChannels: vi.fn(async () => channels),
  setContactReplyChannel: vi.fn(async () => undefined),
  clearContactReplyDraft: vi.fn(async () => undefined),
  composeAccounts: vi.fn(async () => [{ accountId: 'g1', address: 'me@gmail.com', provider: 'gmail' as const }]),
  inspectionSummaries: vi.fn(async () => summaries),
  chatDraftForConversation: vi.fn(
    async (conversation: { nativeConversationId: string }) =>
      conversationDrafts.get(conversation.nativeConversationId) ?? null,
  ),
  chatDraft: vi.fn(async (id: string) => drafts.get(id) ?? null),
  saveChatDraft: vi.fn(
    async (request: {
      id?: string;
      revision: number;
      target: Omit<ChatDraft, 'id' | 'body' | 'revision' | 'createdAt' | 'updatedAt' | 'files'>;
      body: string;
    }) => {
      const saved = chatDraft({
        ...request.target,
        id: request.id ?? '00000000-0000-4000-8000-0000000000aa',
        body: request.body,
        revision: request.revision + 1,
      });
      drafts.set(saved.id, saved);
      if (saved.nativeConversationId) conversationDrafts.set(saved.nativeConversationId, saved);
      return saved;
    },
  ),
  whatsappStartDraft: vi.fn(async () =>
    chatDraft({ id: '00000000-0000-4000-8000-0000000000b1', source: 'whatsapp', accountId: 'wa1' }),
  ),
  whatsappSavePendingDraft: vi.fn(async (request: { draftId: string; revision: number; body: string }) => {
    const saved = { ...drafts.get(request.draftId)!, body: request.body, revision: request.revision + 1 };
    drafts.set(saved.id, saved);
    return saved;
  }),
  imessageStartDraft: vi.fn(async (input: { accountId: string; address: string; service: 'imessage' | 'sms' }) =>
    chatDraft({
      id: '00000000-0000-4000-8000-0000000000c1',
      source: 'imessage',
      accountId: input.accountId,
      recipients: [
        {
          source: 'imessage',
          accountId: input.accountId,
          nativeId: input.address,
          kind: 'phone',
          label: input.address,
          contactId: null,
        },
      ],
      imessagePreparation: {
        version: 1,
        draftRevision: 1,
        target: { kind: 'direct', address: input.address },
        service: input.service,
        directApproved: true,
      },
    }),
  ),
  composeOpen: vi.fn(async (): Promise<ComposeSession> => session()),
  composeSave: vi.fn(async (_id: string, revision: number, fields: ComposeSession['fields']) =>
    session({ fields, revision: revision + 1 }),
  ),
  composeFlush: vi.fn(async () => session()),
  composeClose: vi.fn(async () => ({ kind: 'closed', localSavedRevision: 1, providerSavedRevision: 1 })),
  composeAbandon: vi.fn(async () => undefined),
  enableMailSending: vi.fn(async () => ({ allowed: false })),
};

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
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  channels = [];
  summaries = [];
  drafts = new Map();
  conversationDrafts = new Map();
  localListener = null;
  statusListener = null;
  backgroundChannels.mockClear();
  for (const fn of Object.values(api)) fn.mockClear();
  const none = async () => ({ items: [], nextCursor: null });
  setBriefForTests({
    ...api,
    chatNavigation: async () => ({ mode: 'brief', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: (fn: (event: ChatLocalChange) => void) => {
      localListener = fn;
      return () => {};
    },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: (fn: () => void) => {
      statusListener = fn;
      return () => {};
    },
    onComposeStatus: (_fn: (status: ComposeStatus) => void) => () => {},
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
    backgroundReads: {
      chatDraft: api.chatDraft,
      chatNavigation: async () => ({ mode: 'brief', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }),
      inspectionSummaries: api.inspectionSummaries,
      contactReplyChannels: backgroundChannels,
      listConnectorStatus: async () => [],
      whatsappBatches: async () => ({ rows: [], nextCursor: null }),
      imessageBatches: none,
    },
    slackSendAttempts: none,
    slackSendAction: vi.fn(),
    slackMentionSuggestions: async () => [],
    onSlackSendChanged: () => () => {},
    whatsappBatches: async () => ({ rows: [], nextCursor: null }),
    whatsappBatch: async () => null,
    whatsappSendAction: vi.fn(),
    onWhatsappSendChanged: () => () => {},
    imessageBatches: none,
    imessageBatch: async () => null,
    imessageSendAction: vi.fn(),
    onImessageSendChanged: () => () => {},
  });
});
afterEach(() => {
  act(() => root.unmount());
  router?.dispose();
  host.remove();
  clearComposeSessionsForTests();
  setBriefForTests(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Shows another Contact in the mounted box, as a merge redirect or regroup does. */
let showContact: (next: ContactDetail) => void = () => {};
function Shown(): React.JSX.Element {
  const [shown, setShown] = React.useState<ContactDetail>(contact);
  showContact = setShown;
  return React.createElement(ContactReplyBox, { contact: shown });
}
async function mount(): Promise<void> {
  router = createMemoryRouter(
    [
      {
        path: '/contacts/:id',
        element: React.createElement(ChatStateProvider, null, React.createElement(Shown)),
      },
      { path: '/settings/:section', element: React.createElement('p', null, 'Settings') },
    ],
    { initialEntries: ['/contacts/contact-jonas'] },
  );
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  await act(async () => vi.advanceTimersByTimeAsync(0));
}
async function remount(): Promise<void> {
  act(() => root.unmount());
  router.dispose();
  root = createRoot(host);
  await mount();
}
const buttons = (): HTMLButtonElement[] => [...document.body.querySelectorAll('button')];
const button = (text: string): HTMLButtonElement | undefined =>
  buttons().find((candidate) => {
    const label = candidate.cloneNode(true) as HTMLButtonElement;
    label.querySelectorAll('[aria-hidden="true"]').forEach((icon) => icon.remove());
    return label.textContent?.trim() === text;
  });
/** An icon button by its accessible name (composer-controls: no text label). */
const iconButton = (label: string): HTMLButtonElement | null =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const picker = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('.contact-reply-picker')!;
async function click(target: HTMLElement | undefined): Promise<void> {
  expect(target).toBeTruthy();
  await act(async () => {
    target!.click();
    await vi.advanceTimersByTimeAsync(0);
  });
}
async function choose(text: string): Promise<void> {
  await act(async () => {
    picker().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  const row = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) =>
    item.textContent?.includes(text),
  );
  await click(row);
}
async function type(body: string): Promise<void> {
  const input = visibleTextarea()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, body);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const visibleTextarea = (): HTMLTextAreaElement | undefined =>
  [...host.querySelectorAll<HTMLTextAreaElement>('textarea')].find((input) => !input.closest('[hidden]'));

it('no channels renders nothing', async () => {
  await mount();
  expect(host.innerHTML).toBe('');
  // A mail entry whose account cannot compose is not a channel either.
  channels = [channel({ source: 'gmail', accountId: 'g-other' })];
  await remount();
  expect(api.composeAccounts).toHaveBeenCalled();
  expect(host.innerHTML).toBe('');
});

it('opens on chosen channel', async () => {
  channels = [{ ...whatsappChat, chosenAt: 50 }, slackDm];
  await mount();
  expect(picker().textContent).toContain('WhatsApp');
  // The chip names the channel; its address is in its accessible name and the menu (align-contact-page-with-mocks #10).
  expect(picker().getAttribute('aria-label')).toContain('+1 555 0100');
  expect(api.chatDraftForConversation).toHaveBeenCalledWith(whatsappChat.conversation, null);
  expect(api.chatDraftForConversation).not.toHaveBeenCalledWith(slackDm.conversation, null);
  await act(async () => {
    picker().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  const menu = document.body.querySelector('[role="menu"]')!;
  expect(menu.textContent).toContain('Reply to Jonas on');
  const rows = [...menu.querySelectorAll('[role="menuitemradio"]')];
  expect(rows.map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'false']);
  expect(rows[1]!.textContent).toContain('Slack DM');
  expect(rows[1]!.querySelector('.contact-reply-menu__address')?.textContent).toBe('@jonas');
});

it('slack mounts conversation composer without Attach files', async () => {
  channels = [slackDm];
  conversationDrafts.set('D1', chatDraft({ source: 'slack', accountId: 'T1', nativeConversationId: 'D1', body: 'Hi' }));
  await mount();
  expect(visibleTextarea()?.value).toBe('Hi');
  expect(iconButton('Attach files')).toBeNull();
  expect(button('Send')).toBeDefined();
  // The composer's own saved state and note; the box draws no second copy of either.
  expect(host.querySelector('.chat-composer__status')?.textContent).toContain('Saved locally · ');
  expect(host.textContent?.match(/Local draft · Send only when ready/g)).toHaveLength(1);
  // composer-controls: the box shows the channel's format row; the saved time as a list date.
  expect(host.querySelector('[role="toolbar"][aria-label="Slack formatting"]')).not.toBeNull();
  const saved = conversationDrafts.get('D1')!.updatedAt;
  expect(host.querySelector('.chat-composer__status')?.textContent).toBe(
    `Saved locally · ${formatListDate(saved, false, Date.now())}`,
  );
  // The picker is a chip naming the channel, not its address (#10).
  expect(picker().querySelector('.contact-reply-picker__label')?.textContent).toBe('Slack DM');
});

it('empty held Slack reply uses the compact frame while its picker and disabled Send remain visible', async () => {
  channels = [slackDm];
  const held = chatDraft({ source: 'slack', accountId: 'T1', nativeConversationId: 'D1' });
  conversationDrafts.set('D1', held);
  drafts.set(held.id, held);
  await mount();
  const composer = host.querySelector<HTMLElement>('.chat-composer')!;
  expect(composer.dataset.presentation).toBe('compact');
  expect(picker().textContent).toContain('Slack DM');
  expect(picker().getAttribute('aria-label')).toContain('Northwind');
  expect(picker().getAttribute('aria-label')).toContain('@jonas');
  expect(button('Send')?.disabled).toBe(true);
  expect(visibleTextarea()).toBeDefined();
  expect(iconButton('Attach files')).toBeNull();
  await act(async () => visibleTextarea()!.focus());
  expect(composer.dataset.presentation).toBe('expanded');
  expect(host.querySelectorAll('.chat-composer')).toHaveLength(1);
});

it('the channel menu heads with the Contact and marks the chosen row', async () => {
  channels = [slackDm, gmail];
  conversationDrafts.set('D1', chatDraft({ source: 'slack', accountId: 'T1', nativeConversationId: 'D1', body: '' }));
  await mount();
  await act(async () => {
    picker().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  const menu = document.body.querySelector('.contact-reply-menu')!;
  expect(menu.querySelector('.contact-reply-menu__heading')?.textContent).toBe('Reply to Jonas on');
  const rows = [...menu.querySelectorAll('[role="menuitemradio"]')];
  expect(rows.map((row) => row.querySelector('.contact-reply-menu__address')?.textContent)).toEqual([
    '@jonas',
    'jonas@northwind.example',
  ]);
  expect(rows[0]!.getAttribute('aria-checked')).toBe('true');
});

it('a chat draft that cannot open says so and keeps the picker', async () => {
  channels = [
    slackDm,
    { ...slackDm, accountId: 'T2', accountLabel: 'Acme', conversation: { ...slackDm.conversation!, accountId: 'T2' } },
  ];
  api.chatDraftForConversation.mockRejectedValueOnce(new Error('unavailable'));
  await mount();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('The local draft could not be opened.');
  // Keyed on the conversation: the other workspace's DM opens its own draft.
  await choose('Acme');
  expect(api.chatDraftForConversation).toHaveBeenLastCalledWith({ ...slackDm.conversation!, accountId: 'T2' }, null);
  expect(visibleTextarea()).toBeDefined();
});

it('whatsapp phone starts one draft and reuses draftRef', async () => {
  channels = [whatsappPhone];
  await mount();
  // Opening the page starts nothing: the number is checked only once the user writes.
  expect(api.whatsappStartDraft).not.toHaveBeenCalled();
  expect(visibleTextarea()).toBeUndefined();
  await click(button('Write to Jonas…'));
  expect(api.whatsappStartDraft).toHaveBeenCalledTimes(1);
  expect(api.whatsappStartDraft).toHaveBeenCalledWith({
    mode: 'phone',
    accountId: 'wa1',
    phone: '+15550123',
    selectedIdentity: '+15550123',
  });
  expect(api.setContactReplyChannel).toHaveBeenLastCalledWith({
    contactId: 'contact-jonas',
    source: 'whatsapp',
    accountId: 'wa1',
    address: '+15550123',
    draftRef: '00000000-0000-4000-8000-0000000000b1',
  });
  expect(visibleTextarea()).toBeDefined();
  drafts.set(
    '00000000-0000-4000-8000-0000000000b1',
    chatDraft({ id: '00000000-0000-4000-8000-0000000000b1', source: 'whatsapp', accountId: 'wa1', body: 'Kept' }),
  );
  channels = [{ ...whatsappPhone, draftRef: '00000000-0000-4000-8000-0000000000b1' }];
  await remount();
  expect(api.chatDraft).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000b1');
  expect(visibleTextarea()?.value).toBe('Kept');
  expect(api.whatsappStartDraft).toHaveBeenCalledTimes(1);
});

it('stale chat draftRef falls back to a fresh draft', async () => {
  channels = [{ ...whatsappPhone, draftRef: '00000000-0000-4000-8000-0000000000dd' }];
  await mount();
  expect(api.chatDraft).toHaveBeenCalledWith('00000000-0000-4000-8000-0000000000dd');
  // A page view forgets the gone draft without choosing the channel again, so the channels keep their order.
  expect(api.setContactReplyChannel).not.toHaveBeenCalled();
  expect(api.clearContactReplyDraft).toHaveBeenCalledWith({
    contactId: 'contact-jonas',
    source: 'whatsapp',
    accountId: 'wa1',
    draftRef: '00000000-0000-4000-8000-0000000000dd',
  });
  await click(button('Write to Jonas…'));
  expect(api.whatsappStartDraft).toHaveBeenCalledTimes(1);
});

it('imessage address states service', async () => {
  channels = [imessageSms];
  await mount();
  expect(picker().textContent).toContain('SMS');
  expect(picker().getAttribute('aria-label')).toContain('+1 555 0123');
  await click(button('Write to Jonas…'));
  expect(api.imessageStartDraft).toHaveBeenCalledWith({ accountId: 'im1', address: '+15550123', service: 'sms' });
  expect(host.querySelector('.chat-imessage-destination')?.textContent).toContain('SMS/MMS · To +15550123');
  expect(iconButton('Attach files')).not.toBeNull();
});

it('mail new pre-fills To', async () => {
  channels = [gmail];
  await mount();
  expect(api.composeOpen).not.toHaveBeenCalled();
  await click(button('Write to Jonas…'));
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'new', accountId: 'g1', to: ['jonas@northwind.example'] });
  expect([...host.querySelectorAll('.recipient-field__chip-label')].map((chip) => chip.textContent)).toEqual([
    'jonas@northwind.example',
  ]);
  expect(api.setContactReplyChannel).toHaveBeenLastCalledWith({
    contactId: 'contact-jonas',
    source: 'gmail',
    accountId: 'g1',
    address: 'jonas@northwind.example',
    draftRef: 'c1',
  });
  expect(host.textContent).toContain('Local draft · Send only when ready');
  // Reopening the page offers the same private draft; the user's click resumes it instead of creating another.
  channels = [{ ...gmail, draftRef: 'c1' }];
  api.composeOpen.mockClear();
  await remount();
  expect(api.composeOpen).not.toHaveBeenCalled();
  await click(button('Continue your draft to Jonas…'));
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'resume', composeId: 'c1' });
});

it('a kept mail draft is not opened by a page view', async () => {
  // Opening it would hold the account's mail checks (the compose read hold) while the page is merely shown.
  channels = [{ ...gmail, draftRef: 'c1' }];
  await mount();
  expect(api.composeOpen).not.toHaveBeenCalled();
  expect(button('Write to Jonas…')).toBeUndefined();
  await act(async () => {
    void router.navigate('/settings/general');
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(router.state.location.pathname).toBe('/settings/general');
  expect(api.composeOpen).not.toHaveBeenCalled();
  expect(api.composeFlush).not.toHaveBeenCalled();
  expect(api.composeClose).not.toHaveBeenCalled();
  await act(async () => {
    void router.navigate('/contacts/contact-jonas');
    await vi.advanceTimersByTimeAsync(0);
  });
  await click(button('Continue your draft to Jonas…'));
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'resume', composeId: 'c1' });
});

it('stale mail draftRef falls back to new', async () => {
  channels = [{ ...gmail, draftRef: 'gone' }];
  api.composeOpen.mockRejectedValueOnce(new Error('email-compose-draft-gone'));
  await mount();
  await click(button('Continue your draft to Jonas…'));
  expect(api.composeOpen).toHaveBeenCalledWith({ kind: 'resume', composeId: 'gone' });
  expect(api.setContactReplyChannel).toHaveBeenCalledWith(expect.objectContaining({ draftRef: null }));
  expect(api.composeOpen).toHaveBeenLastCalledWith({
    kind: 'new',
    accountId: 'g1',
    to: ['jonas@northwind.example'],
  });
  // A resumed draft that was already sent is not reopened either.
  channels = [{ ...gmail, draftRef: 'c1' }];
  api.composeOpen.mockClear();
  api.setContactReplyChannel.mockClear();
  api.composeOpen.mockResolvedValueOnce(session({ status: { ...session().status, state: 'sent' } }));
  await remount();
  await click(button('Continue your draft to Jonas…'));
  expect(api.setContactReplyChannel).toHaveBeenCalledWith(expect.objectContaining({ draftRef: null }));
  expect(api.composeOpen).toHaveBeenLastCalledWith({
    kind: 'new',
    accountId: 'g1',
    to: ['jonas@northwind.example'],
  });
});

// With an empty box nothing is carried (D6a): each channel shows its own draft, and a pending edit is saved first.
it('switching with an empty box keeps each channel’s own draft', async () => {
  channels = [slackDm, { ...gmail, draftRef: 'c1' }];
  conversationDrafts.set(
    'D1',
    chatDraft({ source: 'slack', accountId: 'T1', nativeConversationId: 'D1', body: 'Old' }),
  );
  await mount();
  // Cleared inside ChatComposer's save delay: the switch saves the empty text before the composer leaves.
  await type('');
  expect(api.saveChatDraft).not.toHaveBeenCalled();
  await choose('Gmail');
  expect(api.saveChatDraft).toHaveBeenLastCalledWith(expect.objectContaining({ body: '' }));
  expect(api.setContactReplyChannel).toHaveBeenLastCalledWith(
    expect.objectContaining({ source: 'gmail', accountId: 'g1', draftRef: 'c1' }),
  );
  // Only the chosen channel's composer is mounted, and the kept mail draft waits behind its opener.
  expect(host.querySelectorAll('textarea')).toHaveLength(0);
  await click(button('Continue your draft to Jonas…'));
  expect([...host.querySelectorAll('.recipient-field__chip-label')].map((chip) => chip.textContent)).toEqual([
    'jonas@northwind.example',
  ]);
  expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'resume', composeId: 'c1' });
});

it('text typed just before the box changes Contact is saved', async () => {
  channels = [slackDm];
  await mount();
  // Inside ChatComposer's save delay, a merge redirect shows the surviving Contact: its channels load afresh.
  await type('Typed before the redirect');
  expect(api.saveChatDraft).not.toHaveBeenCalled();
  await act(async () => {
    showContact({ ...contact, id: 'contact-survivor' });
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(api.contactReplyChannels).toHaveBeenLastCalledWith('contact-survivor');
  expect(api.saveChatDraft).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Typed before the redirect' }));
});

it('a switch that cannot save stays on the channel and says why', async () => {
  channels = [slackDm, { ...gmail, draftRef: 'c1' }];
  await mount();
  api.saveChatDraft.mockRejectedValueOnce(new Error('offline'));
  await type('Not yet saved');
  await choose('Gmail');
  expect(host.querySelector('.contact-reply > [role="alert"]')?.textContent).toBe(
    'This draft is not saved yet. Save it or keep the saved version before changing channel.',
  );
  expect(picker().textContent).toContain('Slack DM');
  expect(visibleTextarea()?.value).toBe('Not yet saved');
  expect(api.composeOpen).not.toHaveBeenCalled();
});

it('leaving the page inside the save delay saves the draft first', async () => {
  // Another chat channel opened earlier registers no leave guard of its own: only the shown composer is mounted, so
  // the router consults its guard (it keeps one blocker, the last registered).
  channels = [slackDm, whatsappChat];
  await mount();
  await choose('WhatsApp');
  await choose('Slack DM');
  await type('Leaving now');
  await act(async () => {
    void router.navigate('/settings/general');
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(api.saveChatDraft).toHaveBeenLastCalledWith(expect.objectContaining({ body: 'Leaving now' }));
  expect(router.state.location.pathname).toBe('/settings/general');
});

it('a kept mail draft whose grant is gone waits behind the opener', async () => {
  channels = [{ ...gmail, draftRef: 'c1' }];
  await mount();
  // A page view never prompts: the draft is kept and the user opens it.
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(api.setContactReplyChannel).not.toHaveBeenCalled();
  api.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
  await click(button('Continue your draft to Jonas…'));
  expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'resume', composeId: 'c1' });
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
    'Sending from Brief needs permission for me@gmail.com.',
  );
});

it('a resumed mail draft gone at the provider drops the draftRef', async () => {
  channels = [{ ...gmail, draftRef: 'c1' }];
  api.composeOpen.mockResolvedValueOnce(session({ status: { ...session().status, state: 'draft-gone' } }));
  await mount();
  await click(button('Continue your draft to Jonas…'));
  expect(api.setContactReplyChannel).toHaveBeenCalledWith(expect.objectContaining({ draftRef: null }));
  // The user asked to write: a New message to the Contact opens in its place.
  expect(api.composeOpen).toHaveBeenLastCalledWith({
    kind: 'new',
    accountId: 'g1',
    to: ['jonas@northwind.example'],
  });
});

it('mail without grant shows Allow sending', async () => {
  channels = [gmail];
  api.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
  await mount();
  await click(button('Write to Jonas…'));
  // The existing email-compose grant dialog, for this account; no draft is written until it succeeds.
  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('Sending from Brief needs permission for me@gmail.com.');
  expect(api.composeSave).not.toHaveBeenCalled();
  await click(button('Cancel'));
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(api.composeOpen).toHaveBeenCalledTimes(1);
  expect(button('Write to Jonas…')).toBeDefined();
});

it('slack session lost shows Reconnect in Settings', async () => {
  channels = [{ ...slackDm, step: 'slack-session-lost' }];
  await mount();
  const link = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Reconnect in Settings');
  expect(link?.getAttribute('href')).toBe('/settings/slack');
  // The draft stays editable; nothing pretends to send.
  expect(visibleTextarea()).toBeDefined();
  expect(button('Send')).toBeUndefined();
  // The step comes with the channel: no coverage summary is read for it.
  expect(api.inspectionSummaries).not.toHaveBeenCalled();
});

it('whatsapp unlinked shows Link in Settings', async () => {
  channels = [{ ...whatsappPhone, step: 'whatsapp-link-lost' }];
  await mount();
  const link = [...host.querySelectorAll('a')].find((a) => a.textContent === 'Link in Settings');
  expect(link?.getAttribute('href')).toBe('/settings/whatsapp');
  expect(button('Write to Jonas…')).toBeUndefined();
  expect(button('Send')).toBeUndefined();
  expect(api.whatsappStartDraft).not.toHaveBeenCalled();
  expect(api.inspectionSummaries).not.toHaveBeenCalled();
});

it('a connector change re-reads the channels in the background and shows the new step', async () => {
  channels = [whatsappPhone];
  await mount();
  expect(button('Write to Jonas…')).toBeDefined();
  expect(api.contactReplyChannels).toHaveBeenCalledTimes(1);
  channels = [{ ...whatsappPhone, step: 'whatsapp-link-lost' }];
  await act(async () => {
    statusListener?.();
    await vi.runOnlyPendingTimersAsync();
  });
  expect(backgroundChannels).toHaveBeenCalledTimes(1);
  expect(api.contactReplyChannels).toHaveBeenCalledTimes(1);
  expect([...host.querySelectorAll('a')].some((a) => a.textContent === 'Link in Settings')).toBe(true);
  expect(api.inspectionSummaries).not.toHaveBeenCalled();
});

it('shared draft shows the conflict UI after an outside revision', async () => {
  channels = [whatsappChat];
  const held = chatDraft({
    source: 'whatsapp',
    accountId: 'wa1',
    nativeConversationId: '15550100@s.whatsapp.net',
    body: 'Typed in the box',
  });
  conversationDrafts.set(held.nativeConversationId!, held);
  drafts.set(held.id, held);
  await mount();
  await type('Typed in the box, then more');
  // Chat saved its own revision of the same draft.
  drafts.set(held.id, { ...held, body: 'Typed in Chat', revision: 2 });
  await act(async () => {
    localListener?.({ sequence: 1, kind: 'drafts', accountIds: ['wa1'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(host.textContent).toContain('The saved draft changed in another window. Choose which text to keep.');
  expect(host.querySelector('.chat-draft-conflict pre')?.textContent).toBe('Typed in Chat');
  expect(visibleTextarea()?.value).toBe('Typed in the box, then more');
  expect(button('Use saved version')).toBeDefined();
});

// contact-reply: Send is the box's one primary control; Attach files is a secondary one.
it('attach files is a secondary control beside the one primary Send', async () => {
  channels = [whatsappChat];
  conversationDrafts.set(
    '15550100@s.whatsapp.net',
    chatDraft({ source: 'whatsapp', accountId: 'wa1', nativeConversationId: '15550100@s.whatsapp.net', body: 'Hi' }),
  );
  await mount();
  const attach = iconButton('Attach files');
  expect(attach?.closest('.composer-actions')).not.toBeNull();
  expect(attach?.classList.contains('brief-ui-button--ghost')).toBe(true);
  expect(attach?.classList.contains('chat-send')).toBe(false);
});

// contact-reply "Slack formatting in the box": the format row edits the draft shared with Chat.
it('Slack formatting in the box', async () => {
  channels = [slackDm];
  conversationDrafts.set(
    'D1',
    chatDraft({ source: 'slack', accountId: 'T1', nativeConversationId: 'D1', body: 'ship it' }),
  );
  await mount();
  visibleTextarea()!.setSelectionRange(0, 7);
  await click(iconButton('Bold') ?? undefined);
  expect(visibleTextarea()?.value).toBe('*ship it*');
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(conversationDrafts.get('D1')?.body).toBe('*ship it*');
  // The box shows no send preview; the Slack preview stays a footer toggle.
  expect(host.querySelector('[aria-label="Slack preview"]')).toBeNull();
  expect(iconButton('Preview')).not.toBeNull();
});

it('iMessage in the box has no formatting row and offers the attach icon', async () => {
  channels = [imessageSms];
  await mount();
  await click(button('Write to Jonas…'));
  expect(host.querySelector('[role="toolbar"]')).toBeNull();
  expect(iconButton('Attach files')?.textContent).toBe('attach_file');
});

// align-contact-page-with-mocks D6a: the text in the box follows the user across channels.
describe('carrying text across channels', () => {
  const waJid = '15550100@s.whatsapp.net';
  it('moves typed text to the chosen chat and empties the channel left', async () => {
    channels = [slackDm, whatsappChat];
    await mount();
    await type('Thanks, see you Friday');
    await choose('WhatsApp');
    expect(visibleTextarea()?.value).toBe('Thanks, see you Friday');
    expect(conversationDrafts.get(waJid)?.body).toBe('Thanks, see you Friday');
    expect(conversationDrafts.get('D1')?.body ?? '').toBe('');
  });
  it('swaps two drafts so neither is lost', async () => {
    channels = [slackDm, whatsappChat];
    conversationDrafts.set(
      waJid,
      chatDraft({
        id: '00000000-0000-4000-8000-0000000000b2',
        source: 'whatsapp',
        accountId: 'wa1',
        nativeConversationId: waJid,
        body: 'Running late',
      }),
    );
    await mount();
    await type('See you Friday');
    await choose('WhatsApp');
    expect(visibleTextarea()?.value).toBe('See you Friday');
    expect(conversationDrafts.get('D1')?.body).toBe('Running late');
  });
  it('opens a new message with the text when moving to mail, leaving the kept mail draft alone', async () => {
    channels = [slackDm, { ...gmail, draftRef: 'c1' }];
    api.composeOpen.mockResolvedValue(session({ fields: { ...session().fields, markdown: '' } }));
    await mount();
    await type('Can we move it to Friday?');
    await choose('Gmail');
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(api.composeOpen).toHaveBeenLastCalledWith({ kind: 'new', accountId: 'g1', to: ['jonas@northwind.example'] });
    expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ markdown: 'Can we move it to Friday?' });
    expect(conversationDrafts.get('D1')?.body ?? '').toBe('');
  });
  it('carries a mail body to a chat, keeping the mail draft’s subject', async () => {
    channels = [gmail, slackDm];
    api.composeOpen.mockResolvedValue(
      session({ fields: { ...session().fields, subject: 'Lunch', markdown: 'Notes from mail' } }),
    );
    await mount();
    await click(button('Write to Jonas…'));
    await choose('Slack DM');
    expect(api.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ subject: 'Lunch', markdown: '' });
    expect(visibleTextarea()?.value).toBe('Notes from mail');
  });
  it('starts a number’s draft when text is carried to it', async () => {
    channels = [slackDm, whatsappPhone];
    // The started draft is held, as main holds it, so its later saves find it.
    api.whatsappStartDraft.mockImplementationOnce(async () => {
      const started = chatDraft({ id: '00000000-0000-4000-8000-0000000000b1', source: 'whatsapp', accountId: 'wa1' });
      drafts.set(started.id, started);
      return started;
    });
    await mount();
    await type('Hi from the box');
    await choose('WhatsApp');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(api.whatsappStartDraft).toHaveBeenCalledTimes(1);
    expect(visibleTextarea()?.value).toBe('Hi from the box');
  });
  it('stays on its channel with the text when the draft cannot be saved', async () => {
    channels = [slackDm, whatsappChat];
    await mount();
    await type('Keep me here');
    api.saveChatDraft.mockRejectedValueOnce(new Error('disk'));
    await choose('WhatsApp');
    expect(picker().getAttribute('aria-label')).toMatch(/^Reply on Slack DM/);
    expect(visibleTextarea()?.value).toBe('Keep me here');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('not saved');
  });
});

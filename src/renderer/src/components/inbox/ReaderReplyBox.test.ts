// @vitest-environment jsdom
/**
 * The reply box at the bottom of the shared live reader, chat sources (improve-inbox-reply-composers D4,
 * inbox-conversations "The conversation reader ends with a reply box").
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider, useSearchParams } from 'react-router-dom';
import { ChatStateProvider } from '../../lib/chatState';
import { setBriefForTests } from '../../lib/brief.js';
import type { ChatDraft, SourceConversation, SourceConversationRef } from '../../../../shared/web/chat';
import type { WhatsappQuoteRef } from '../../../../shared/web/whatsappSend';
import type {
  ComposeReplyPreview,
  ComposeReplyTarget,
  ComposeSession,
  ComposeTarget,
  EmailThreadReplyDraft,
} from '../../../../shared/web/emailCompose';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { claimComposer } from '../../lib/composeRegistry';
import { clearComposeSessionsForTests } from '../../lib/composeSessions';
import { ReaderReplyBox } from './ReaderReplyBox';
import { InboxReplyLayout } from './InboxReplyLayout';
import type { ReaderReply } from './readerReplyContext';

// The mail box's editor: a plain field with one formatting control, so typing and formatting are exact in jsdom.
vi.mock('../compose/EmailBodyEditor', async () => {
  const React = await import('react');
  return {
    EmailBodyEditor: React.forwardRef(function EmailBodyEditor(
      p: { markdown: string; externalVersion?: number; onChange(markdown: string): void; readOnly: boolean },
      ref: React.Ref<unknown>,
    ) {
      const field = React.useRef<HTMLTextAreaElement>(null);
      const [value, setValue] = React.useState(p.markdown);
      const applied = React.useRef(p.externalVersion ?? 0);
      React.useEffect(() => {
        if ((p.externalVersion ?? 0) === applied.current) return;
        applied.current = p.externalVersion ?? 0;
        setValue(p.markdown);
      }, [p.markdown, p.externalVersion]);
      React.useImperativeHandle(ref, () => ({ focus: () => field.current?.focus(), getMarkdown: () => value }));
      return React.createElement(
        'div',
        { className: 'email-body-editor' },
        React.createElement(
          'div',
          { role: 'toolbar' },
          React.createElement('button', { type: 'button', 'aria-label': 'Bold' }),
        ),
        React.createElement('textarea', {
          ref: field,
          'aria-label': 'Message body',
          value,
          readOnly: p.readOnly,
          onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
            setValue(event.target.value);
            p.onChange(event.target.value);
          },
        }),
      );
    }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const refs: Record<'slack' | 'whatsapp' | 'imessage', SourceConversationRef> = {
  slack: { source: 'slack', accountId: 'T1', nativeConversationId: 'C1' },
  whatsapp: { source: 'whatsapp', accountId: 'wa1', nativeConversationId: '15550100@s.whatsapp.net' },
  imessage: { source: 'imessage', accountId: 'im1', nativeConversationId: 'chat-guid' },
};
const conversationOf = (source: keyof typeof refs, over: Partial<SourceConversation> = {}): SourceConversation => ({
  ...refs[source],
  ...(source === 'imessage' ? { imessageService: 'imessage' as const } : {}),
  label: source === 'slack' ? '#general' : 'Jonas Weber',
  kind: source === 'slack' ? 'channel' : 'direct',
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
const quote: WhatsappQuoteRef = {
  accountId: 'wa1',
  chatJid: '15550100@s.whatsapp.net',
  recordId: 'wa-record',
  messageId: 'native-wa',
  senderJid: 'sender@s.whatsapp.net',
  recordRevision: 2,
};

let host: HTMLDivElement, root: Root, router: ReturnType<typeof createMemoryRouter> | undefined;
let conversationDrafts: Map<string, ChatDraft>;
const draftKey = (conversation: SourceConversationRef, parent: string | null) =>
  `${conversation.nativeConversationId}|${parent ?? ''}`;
const api = {
  chatDraftForConversation: vi.fn(
    async (conversation: SourceConversationRef, parent: string | null) =>
      conversationDrafts.get(draftKey(conversation, parent)) ?? null,
  ),
  chatDraft: vi.fn(async () => null),
  saveChatDraft: vi.fn(
    async (request: {
      id?: string;
      revision: number;
      target: Omit<ChatDraft, 'id' | 'body' | 'revision' | 'createdAt' | 'updatedAt' | 'files'>;
      body: string;
      slackComposition?: ChatDraft['slackComposition'];
      whatsappPreparation?: ChatDraft['whatsappPreparation'];
    }) => {
      const saved = chatDraft({
        ...request.target,
        ...(request.slackComposition !== undefined ? { slackComposition: request.slackComposition } : {}),
        ...(request.whatsappPreparation ? { whatsappPreparation: request.whatsappPreparation } : {}),
        id: request.id ?? '00000000-0000-4000-8000-0000000000aa',
        body: request.body,
        revision: request.revision + 1,
      });
      conversationDrafts.set(draftKey(saved as unknown as SourceConversationRef, saved.parentId), saved);
      return saved;
    },
  ),
  whatsappSendAction: vi.fn(),
  slackSendAction: vi.fn(),
  imessageSendAction: vi.fn(),
};
const none = async () => ({ items: [], nextCursor: null });

const NativeRequest = Request;
beforeEach(() => {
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
  conversationDrafts = new Map();
  for (const fn of Object.values(api)) (fn as Mock).mockClear();
  setBriefForTests({
    ...api,
    chatNavigation: async () => ({ mode: 'brief', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: () => () => {},
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
    backgroundReads: {
      chatDraft: api.chatDraft,
      chatNavigation: async () => ({ mode: 'brief', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }),
      listConnectorStatus: async () => [],
      whatsappBatches: async () => ({ rows: [], nextCursor: null }),
      imessageBatches: none,
    },
    slackSendAttempts: none,
    slackMentionSuggestions: async () => [],
    onSlackSendChanged: () => () => {},
    whatsappBatches: async () => ({ rows: [], nextCursor: null }),
    whatsappBatch: async () => null,
    onWhatsappSendChanged: () => () => {},
    imessageBatches: none,
    imessageBatch: async () => null,
    onImessageSendChanged: () => () => {},
  });
});
afterEach(() => {
  act(() => root.unmount());
  router?.dispose();
  router = undefined;
  host.remove();
  setBriefForTests(null);
  clearComposeSessionsForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const handleRef: { current: ReaderReply | null } = { current: null };
async function mount(props: Partial<Parameters<typeof ReaderReplyBox>[0]> & { source: keyof typeof refs }) {
  const element = React.createElement(ReaderReplyBox, {
    conversation: conversationOf(props.source),
    live: true,
    handleRef,
    ...props,
  });
  router = createMemoryRouter([{ path: '/inbox', element: React.createElement(ChatStateProvider, null, element) }], {
    initialEntries: ['/inbox'],
  });
  await act(async () => root.render(React.createElement(RouterProvider, { router: router! })));
  await act(async () => vi.advanceTimersByTimeAsync(0));
}
const textarea = () => host.querySelector<HTMLTextAreaElement>('textarea');
const iconButton = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
async function type(body: string): Promise<void> {
  const input = textarea()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, body);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const settle = () => act(async () => vi.advanceTimersByTimeAsync(500));

it.each(['slack', 'whatsapp', 'imessage'] as const)(
  'discloses %s without creating a draft and retains its editor on collapse',
  async (source) => {
    const onFirstEdit = vi.fn();
    await mount({ source, onFirstEdit });
    const opener = host.querySelector<HTMLButtonElement>('[data-testid="reader-reply-opener"]')!;
    expect(opener).not.toBeNull();
    expect(opener.getAttribute('aria-expanded')).toBe('false');
    const field = textarea();
    await act(async () => opener.click());
    await settle();
    await act(async () => iconButton('Collapse reply')!.click());
    expect(textarea()).toBe(field);
    expect(onFirstEdit).not.toHaveBeenCalled();
    expect(api.saveChatDraft).not.toHaveBeenCalled();
  },
);

it.each(['slack', 'whatsapp', 'imessage'] as const)(
  'renders the conversation composer for Slack, WhatsApp and iMessage: %s',
  async (source) => {
    await mount({ source });
    expect(api.chatDraftForConversation).toHaveBeenCalledWith(refs[source], null);
    expect(textarea()).not.toBeNull();
    expect(host.querySelector('.reader-reply')).not.toBeNull();
    // Slack composers show no attach control (composer-controls).
    expect(!!iconButton('Attach files')).toBe(source !== 'slack');
    expect(host.textContent).not.toContain('Replying in thread');
  },
);

// Value: protects=opening a conversation from Inbox costs nothing ("Opening creates nothing");
// fails_when=the box saves a draft on mount or on focus; why_new=improve-inbox-reply-composers 7.1;
// seam=saveChatDraft stub
it('creates no draft until the first edit', async () => {
  const onFirstEdit = vi.fn();
  await mount({ source: 'slack', onFirstEdit });
  await act(async () => handleRef.current!.focus());
  await settle();
  expect(document.activeElement).toBe(textarea());
  expect(api.saveChatDraft).not.toHaveBeenCalled();
  expect(onFirstEdit).not.toHaveBeenCalled();
  await type('Hi');
  expect(onFirstEdit).toHaveBeenCalledTimes(1);
  await settle();
  expect(api.saveChatDraft).toHaveBeenCalledTimes(1);
  expect(api.saveChatDraft).toHaveBeenCalledWith(
    expect.objectContaining({ body: 'Hi', target: expect.objectContaining({ parentId: null }) }),
  );
  await type('Hi there');
  expect(onFirstEdit).toHaveBeenCalledTimes(1);
});

it('Slack thread target shows Replying in thread and returns to the conversation', async () => {
  conversationDrafts.set(draftKey(refs.slack, null), chatDraft({ ...refs.slack, body: 'Channel text' }));
  await mount({ source: 'slack' });
  expect(textarea()!.value).toBe('Channel text');
  await act(async () => {
    handleRef.current!.setChatTarget({ parentId: '1700000000.000100' });
    handleRef.current!.focus();
  });
  await settle();
  expect(host.textContent).toContain('Replying in thread');
  expect(api.chatDraftForConversation).toHaveBeenLastCalledWith(refs.slack, '1700000000.000100');
  expect(textarea()!.value).toBe('');
  expect(textarea()!.getAttribute('aria-label')).toBe('Reply message');
  expect(document.activeElement).toBe(textarea());
  await type('Thread text');
  await settle();
  expect(api.saveChatDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      body: 'Thread text',
      target: expect.objectContaining({ parentId: '1700000000.000100' }),
    }),
  );
  await act(async () => iconButton('Reply to the conversation')!.click());
  await settle();
  expect(host.textContent).not.toContain('Replying in thread');
  expect(api.chatDraftForConversation).toHaveBeenLastCalledWith(refs.slack, null);
  expect(textarea()!.value).toBe('Channel text');
  expect(textarea()!.getAttribute('aria-label')).toBe('Message');
});

// inbox-conversations: a reply summary and the Thread's Back switch the Inbox box between channel and thread without
// taking focus, so Back returns focus to the summary. Only Reply on a message focuses the thread field.
it('Inbox Thread switches move the box without focus; message Reply asks for focus', async () => {
  const layout = {
    mailHost: document.createElement('div'),
    recordId: 'record',
    switchComposer: { current: null as ((parent: string | null, after: () => void, focus: boolean) => void) | null },
    openThread: { current: vi.fn() as (parent: string, recordId: string, focus: boolean) => void },
  };
  const element = React.createElement(
    InboxReplyLayout.Provider,
    { value: layout },
    React.createElement(ReaderReplyBox, {
      conversation: conversationOf('slack'),
      source: 'slack',
      live: true,
      handleRef,
    }),
  );
  router = createMemoryRouter([{ path: '/inbox', element: React.createElement(ChatStateProvider, null, element) }], {
    initialEntries: ['/inbox'],
  });
  await act(async () => root.render(React.createElement(RouterProvider, { router: router! })));
  await settle();
  const outside = document.createElement('button');
  document.body.append(outside);
  outside.focus();
  const after = vi.fn();
  await act(async () => layout.switchComposer.current!('1700000000.000100', after, false));
  await settle();
  expect(after).toHaveBeenCalledTimes(1);
  expect(api.chatDraftForConversation).toHaveBeenLastCalledWith(refs.slack, '1700000000.000100');
  expect(textarea()!.placeholder).toBe('Reply in thread…');
  expect(document.activeElement).toBe(outside);
  await act(async () => layout.switchComposer.current!(null, after, false));
  await settle();
  expect(after).toHaveBeenCalledTimes(2);
  expect(api.chatDraftForConversation).toHaveBeenLastCalledWith(refs.slack, null);
  expect(document.activeElement).toBe(outside);
  await act(async () => handleRef.current!.setChatTarget({ parentId: '1700000000.000100', recordId: 'reply' }));
  expect(layout.openThread.current).toHaveBeenCalledWith('1700000000.000100', 'reply', true);
  outside.remove();
});

// Value: protects=a row that targets a Slack thread reply writes to that thread by default ("Slack thread reply row");
// fails_when=the box starts on the channel; why_new=builder check 2026-10-30; seam=threadParent prop
it('a Slack thread-reply row starts the box on its thread', async () => {
  await mount({ source: 'slack', threadParent: '1700000000.000100' });
  expect(api.chatDraftForConversation).toHaveBeenCalledWith(refs.slack, '1700000000.000100');
  expect(api.chatDraftForConversation).not.toHaveBeenCalledWith(refs.slack, null);
  expect(host.textContent).toContain('Replying in thread');
  // The return control is one icon button away.
  const back = iconButton('Reply to the conversation')!;
  expect(back.querySelector('.brief-icon')).not.toBeNull();
  expect(back.textContent).not.toContain('Reply to the conversation');
  // Other sources never start in a thread.
  act(() => root.unmount());
  root = createRoot(host);
  api.chatDraftForConversation.mockClear();
  await mount({ source: 'whatsapp', threadParent: 'quoted' });
  expect(api.chatDraftForConversation).toHaveBeenCalledWith(refs.whatsapp, null);
  expect(host.textContent).not.toContain('Replying in thread');
});

it('WhatsApp quote target keeps saved text', async () => {
  conversationDrafts.set(
    draftKey(refs.whatsapp, null),
    chatDraft({
      ...refs.whatsapp,
      body: 'Saved text',
      whatsappPreparation: {
        version: 1,
        recipientProofs: [],
        conversationJid: refs.whatsapp.nativeConversationId,
        group: null,
        quote: null,
        mentions: [],
      },
    }),
  );
  await mount({ source: 'whatsapp' });
  expect(textarea()!.value).toBe('Saved text');
  await act(async () => {
    handleRef.current!.setChatTarget({ parentId: null, quote });
    handleRef.current!.focus();
  });
  await settle();
  expect(textarea()!.value).toBe('Saved text');
  expect(host.textContent).toContain('Replying to selected WhatsApp message');
  expect(iconButton('Remove quote')).not.toBeNull();
  expect(document.activeElement).toBe(textarea());
  // The quote saves into the same conversation draft with its text, never a thread draft; nothing is sent.
  expect(api.saveChatDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      body: 'Saved text',
      target: expect.objectContaining({ parentId: null }),
      whatsappPreparation: expect.objectContaining({ quote }),
    }),
  );
  expect(api.chatDraftForConversation).not.toHaveBeenCalledWith(refs.whatsapp, expect.anything());
  expect(api.whatsappSendAction).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'send' }));
});

it('no box for frozen or deleted conversations', async () => {
  await mount({ source: 'slack', live: false });
  expect(host.querySelector('.reader-reply')).toBeNull();
  expect(api.chatDraftForConversation).not.toHaveBeenCalled();
  act(() => root.unmount());
  root = createRoot(host);
  await mount({ source: 'whatsapp', conversation: conversationOf('whatsapp', { unavailable: true }) });
  expect(host.querySelector('.reader-reply')).toBeNull();
  act(() => root.unmount());
  root = createRoot(host);
  await mount({ source: 'imessage', conversation: null });
  expect(host.querySelector('.reader-reply')).toBeNull();
  expect(api.chatDraftForConversation).not.toHaveBeenCalled();
});

// Value: protects=a conversation that cannot send says why and draws no Send, as a Contact's reply box does
// (inbox-conversations "Unavailable conversation"); fails_when=the box offers Send for a disconnected source or shows
// no reason; why_new=task 7 fix round 1; seam=SourceConversation.enabled and coverage
it('a conversation that cannot send shows why and no Send', async () => {
  await mount({ source: 'whatsapp', conversation: conversationOf('whatsapp', { enabled: false }) });
  const step = host.querySelector('.contact-reply__step');
  expect(step?.textContent).toContain('WhatsApp is disconnected');
  expect(step?.querySelector('a')?.textContent).toBe('Reconnect in Settings');
  expect(step?.querySelector('a')?.getAttribute('href')).toBe('/settings/whatsapp');
  expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Send')).toBe(false);
  // The draft still saves locally.
  await type('Kept');
  await settle();
  expect(api.saveChatDraft).toHaveBeenCalledWith(expect.objectContaining({ body: 'Kept' }));
  expect(api.whatsappSendAction).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'send' }));
  act(() => root.unmount());
  root = createRoot(host);
  const coverage = {
    source: 'slack',
    accountId: 'T1',
    label: 'Northwind',
    count: 1,
    enabled: true,
    phase: 'complete',
    lastSuccess: 1,
    lowerBound: null,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
    slack: { selected: 1, importing: 0, pausedUntil: null, sessionLost: true, windowDays: 30 },
  } as SourceConversation['coverage'];
  await mount({ source: 'slack', conversation: conversationOf('slack', { coverage }) });
  expect(host.querySelector('.contact-reply__step')?.textContent).toContain('Slack ended Brief’s session');
  expect(host.querySelector('.contact-reply__step a')?.getAttribute('href')).toBe('/settings/slack');
  // A conversation that can send draws Send and no step.
  act(() => root.unmount());
  root = createRoot(host);
  await mount({ source: 'slack' });
  expect(host.querySelector('.contact-reply__step')).toBeNull();
  expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Send')).toBe(true);
});

it('keeps a disconnected Messages reply available behind a truthful status disclosure', async () => {
  await mount({ source: 'imessage', conversation: conversationOf('imessage', { enabled: false }) });
  const status = host.querySelector<HTMLDetailsElement>('.inbox-message-reply-status');
  expect(status?.querySelector('summary')?.getAttribute('title')).toBe('iMessage is disconnected');
  expect(status?.querySelector('summary .brief-icon')?.getAttribute('aria-hidden')).toBe('true');
  expect(status?.querySelector('.contact-reply__step')?.textContent).toContain('Your draft stays in Brief');
  expect(status?.querySelector('a')?.getAttribute('href')).toBe('/settings/apple');
  expect(host.querySelector('[data-testid="reader-reply-opener"]')).not.toBeNull();
  expect([...host.querySelectorAll('button')].some((button) => button.textContent?.trim() === 'Send')).toBe(false);
});

it('Reply to the conversation works without a reader host', async () => {
  await mount({ source: 'slack', threadParent: '1700000000.000100', handleRef: undefined });
  expect(host.textContent).toContain('Replying in thread');
  await act(async () => iconButton('Reply to the conversation')!.click());
  await settle();
  expect(host.textContent).not.toContain('Replying in thread');
  expect(api.chatDraftForConversation).toHaveBeenLastCalledWith(refs.slack, null);
});

/** Box props that change after mount, and the Inbox row in the URL search (`?record=`). */
let showConversation: (next: SourceConversation) => void = () => {};
function Routed(): React.JSX.Element {
  const [params] = useSearchParams();
  const [conversation, setConversation] = React.useState(conversationOf('whatsapp'));
  showConversation = setConversation;
  const record = params.get('record') ?? 'a';
  return React.createElement(ReaderReplyBox, {
    key: record,
    conversation: record === 'a' ? conversation : conversationOf('slack'),
    source: record === 'a' ? 'whatsapp' : 'slack',
    live: true,
  });
}
async function mountRouted(): Promise<void> {
  router = createMemoryRouter(
    [{ path: '/inbox', element: React.createElement(ChatStateProvider, null, React.createElement(Routed)) }],
    { initialEntries: ['/inbox?record=a'] },
  );
  await act(async () => root.render(React.createElement(RouterProvider, { router: router! })));
  await act(async () => vi.advanceTimersByTimeAsync(0));
}

// Value: protects=text typed just before the conversation becomes unavailable is saved before the box goes;
// fails_when=the composer unmounts with its 350 ms save pending; why_new=task 7 fix round 1; seam=prop change
it('saves pending text before an unavailable conversation hides the box', async () => {
  await mountRouted();
  await type('Last words');
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(api.saveChatDraft).not.toHaveBeenCalled();
  await act(async () => showConversation(conversationOf('whatsapp', { unavailable: true })));
  await settle();
  expect(api.saveChatDraft).toHaveBeenCalledWith(expect.objectContaining({ body: 'Last words' }));
  expect(host.querySelector('.reader-reply')).toBeNull();
});

// Value: protects=choosing another Inbox row right after typing keeps the text ("Draft survives another row"): the
// row choice changes the URL search, and ChatComposer's leave guard saves before it proceeds; fails_when=the 350 ms
// save is dropped on unmount; why_new=task 7 fix round 1; seam=memory data router and the saveChatDraft stub
it('a draft typed just before choosing another row returns with its conversation', async () => {
  await mountRouted();
  await type('Typed fast');
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(api.saveChatDraft).not.toHaveBeenCalled();
  await act(async () => {
    void router!.navigate('/inbox?record=b');
    await vi.advanceTimersByTimeAsync(0);
  });
  await settle();
  expect(router!.state.location.search).toBe('?record=b');
  expect(api.saveChatDraft).toHaveBeenCalledTimes(1);
  expect(api.saveChatDraft).toHaveBeenCalledWith(expect.objectContaining({ body: 'Typed fast' }));
  expect(api.chatDraftForConversation).toHaveBeenLastCalledWith(refs.slack, null);
  await act(async () => {
    void router!.navigate('/inbox?record=a');
    await vi.advanceTimersByTimeAsync(0);
  });
  await settle();
  expect(textarea()!.value).toBe('Typed fast');
});

// ---- Email threads (improve-inbox-reply-composers task 9, D4 "Mail") ----

const at = (day: number) => new Date(2026, 9, day, 9).getTime();
const mailRow = (id: string, day: number, name: string, me = false): InspectionItem => ({
  id,
  source: 'gmail',
  accountId: 'G',
  title: 'Budget',
  preview: id,
  timestamp: at(day),
  context: 'work',
  from: me ? 'Me' : name,
  who: { kind: me ? 'me' : 'person', name, to: false, more: 0, contact: null, identity: null },
});
// m4, the newest, is the user's own Gmail draft: the default target is m3, Ana's message.
const mailRows = [
  mailRow('m1', 20, 'Ben Ode'),
  mailRow('m2', 27, 'Me', true),
  mailRow('m3', 28, 'Ana Ruiz'),
  mailRow('m4', 29, 'Me', true),
];
const mailSession = (composeId: string, target: ComposeTarget, markdown = ''): ComposeSession => ({
  composeId,
  accountId: 'G',
  provider: 'gmail',
  from: 'me@example.com',
  kind: target.kind === 'resume' ? 'reply' : target.kind,
  target,
  fields: { to: 'ana@example.com', cc: '', bcc: '', subject: 'Re: Budget', markdown },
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
    composeId,
    revision: 1,
    localSavedRevision: 1,
    providerSavedRevision: 1,
    operationId: 'o1',
    state: 'saved',
  },
});
let savedBodies: Map<string, string>;
let opened: number;
/** Main's addressing rule for the thread, as composeReplyPreview answers it (edit-email-recipients D4). */
const NAMES = {
  'ana@example.com': 'Ana Ruiz',
  'ben@example.com': 'Ben Ode',
  'cara@example.com': 'Cara Diaz',
};
const previewOf = ({ kind }: ComposeReplyTarget): ComposeReplyPreview =>
  kind === 'forward'
    ? { to: '', cc: '', subject: 'Fwd: Budget', names: {} }
    : kind === 'reply-all'
      ? { to: 'ana@example.com, ben@example.com', cc: 'cara@example.com', subject: 'Re: Budget', names: NAMES }
      : { to: 'ana@example.com', cc: '', subject: 'Re: Budget', names: NAMES };
const mailApi = {
  emailThreadReplyDrafts: vi.fn(async (): Promise<EmailThreadReplyDraft[]> => []),
  composeReplyPreview: vi.fn(async (target: ComposeReplyTarget): Promise<ComposeReplyPreview> => previewOf(target)),
  composeAccounts: vi.fn(async () => [{ accountId: 'G', address: 'me@example.com', provider: 'gmail' as const }]),
  composeOpen: vi.fn(async (target: ComposeTarget): Promise<ComposeSession> => {
    if (target.kind === 'resume') return mailSession(target.composeId, target, savedBodies.get(target.composeId));
    opened += 1;
    return mailSession(`c${opened}`, target);
  }),
  composeSave: vi.fn(async (composeId: string, revision: number, fields: ComposeSession['fields']) => {
    savedBodies.set(composeId, fields.markdown);
    return { ...mailSession(composeId, { kind: 'resume', composeId }, fields.markdown), revision: revision + 1 };
  }),
  composeFlush: vi.fn(async (composeId: string) =>
    mailSession(composeId, { kind: 'resume', composeId }, savedBodies.get(composeId)),
  ),
  composeClose: vi.fn(async () => ({ kind: 'closed' as const, localSavedRevision: 1, providerSavedRevision: 1 })),
  composeAbandon: vi.fn(async () => undefined),
  composePickAttachments: vi.fn(),
};
const inspectMail = vi.fn(async (recordId: string) => ({
  id: recordId,
  source: 'gmail',
  labels: recordId === 'm4' ? ['DRAFT'] : ['INBOX'],
}));

async function mountMail(
  over: { source?: 'gmail' | 'apple-mail'; onFirstEdit?: () => void; strict?: boolean } = {},
): Promise<void> {
  savedBodies = new Map();
  opened = 0;
  setBriefForTests({
    ...mailApi,
    onComposeStatus: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  const source = over.source ?? 'gmail';
  const element = React.createElement(ReaderReplyBox, {
    conversation: null,
    source,
    live: true,
    handleRef,
    onFirstEdit: over.onFirstEdit,
    thread: {
      accountId: 'G',
      rows: mailRows.map((row) => ({ ...row, source })),
      inspect: inspectMail as never,
    },
  });
  router = createMemoryRouter([{ path: '/inbox', element }], { initialEntries: ['/inbox'] });
  const app = React.createElement(RouterProvider, { router: router! });
  await act(async () => root.render(over.strict ? React.createElement(React.StrictMode, null, app) : app));
  await act(async () => vi.advanceTimersByTimeAsync(0));
}
const mailBody = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message body"]');
async function typeMail(body: string): Promise<void> {
  const input = mailBody()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, body);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const targetLabel = () => host.querySelector('.reader-reply__label')?.textContent;
const choice = () => host.querySelector<HTMLButtonElement>('.reader-reply__choice')!;
async function chooseKind(text: string): Promise<void> {
  await act(async () => {
    choice().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  });
  const row = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (item) => item.textContent?.trim() === text,
  );
  await act(async () => {
    row!.click();
    await vi.advanceTimersByTimeAsync(0);
  });
}
const mailOpenCalls = () => mailApi.composeOpen.mock.calls.map(([target]) => target);
const recipientInput = (name: 'to' | 'cc') => host.querySelector<HTMLInputElement>(`input[name="${name}"]`);
const chipsOf = (name: 'to' | 'cc') =>
  [...(recipientInput(name)?.closest('.recipient-field')?.querySelectorAll('.recipient-field__chip-label') ?? [])].map(
    (chip) => chip.textContent,
  );
async function addRecipient(name: 'to' | 'cc', value: string): Promise<void> {
  const input = recipientInput(name)!;
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
}

it('queues opener focus while the chat draft is still loading', async () => {
  let release!: (draft: ChatDraft | null) => void;
  api.chatDraftForConversation.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await mount({ source: 'slack' });
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="reader-reply-opener"]')!.click());
  await act(async () => release(null));
  expect(document.activeElement).toBe(host.querySelector('textarea'));
  expect(api.saveChatDraft).not.toHaveBeenCalled();
});

describe('email threads', () => {
  it('opens the mail tray into its source-owned message body without changing recipients or creating a draft', async () => {
    await mountMail();
    const before = recipientInput('to')!.value;
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="reader-reply-opener"]')!.click());
    expect(document.activeElement).toBe(mailBody());
    expect(recipientInput('to')!.value).toBe(before);
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.setSystemTime(new Date(2026, 9, 30, 12));
    for (const fn of Object.values(mailApi)) (fn as Mock).mockClear();
    mailApi.emailThreadReplyDrafts.mockImplementation(async () => []);
    mailApi.composeReplyPreview.mockImplementation(async (target) => previewOf(target));
    inspectMail.mockClear();
    inspectMail.mockImplementation(async (recordId: string) => ({
      id: recordId,
      source: 'gmail',
      labels: recordId === 'm4' ? ['DRAFT'] : ['INBOX'],
    }));
  });

  // Value: protects=the box names its target and defaults to Reply to the newest held message that is not a draft
  // (inbox-conversations "Email"); fails_when=the user's own Gmail draft is the target, or the label or chip differs;
  // why_new=task 9.1; seam=thread rows and the reader's inspect
  it('defaults to Reply to the newest non-draft message', async () => {
    await mountMail();
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(choice().textContent).toContain('Reply');
    expect(mailApi.emailThreadReplyDrafts).toHaveBeenCalledWith({
      source: 'gmail',
      accountId: 'G',
      recordIds: ['m1', 'm2', 'm3', 'm4'],
    });
    // Only the user's own messages can be drafts: only they are inspected.
    expect(inspectMail.mock.calls.map(([id]) => id)).toEqual(['m4']);
    expect(mailBody()).not.toBeNull();
  });

  // Value: protects="Opening creates nothing": mounting, focusing and relabelling an untouched box start no compose
  // session; fails_when=composeOpen runs on mount, focus or a chip change; why_new=task 9.1; seam=composeOpen stub
  it('no composeOpen until the first edit', async () => {
    const onFirstEdit = vi.fn();
    await mountMail({ onFirstEdit });
    await act(async () => handleRef.current!.focus());
    expect(document.activeElement).toBe(mailBody());
    await chooseKind('Reply all');
    expect(targetLabel()).toBe('Reply all to Ana Ruiz · Oct 28');
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
    expect(mailApi.composeSave).not.toHaveBeenCalled();
    await typeMail('H');
    expect(mailOpenCalls()).toEqual([{ kind: 'reply-all', recordId: 'm3' }]);
    expect(onFirstEdit).toHaveBeenCalled();
  });

  // Value: protects=typing fast while the deferred composeOpen is in flight loses or doubles no character (review focus
  // 1); fails_when=main's empty body replaces the typed text, or the first save holds only "Th"; why_new=task 9.1;
  // seam=a late composeOpen
  it('saves the whole typed text once the session opens', async () => {
    await mountMail();
    let release!: (session: ComposeSession) => void;
    mailApi.composeOpen.mockImplementationOnce(
      () =>
        new Promise<ComposeSession>((resolve) => {
          release = resolve;
        }),
    );
    await typeMail('Th');
    await typeMail('Thanks!');
    expect(mailApi.composeOpen).toHaveBeenCalledTimes(1);
    await act(async () => release(mailSession('c1', { kind: 'reply', recordId: 'm3' })));
    expect(mailBody()!.value).toBe('Thanks!');
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls[0]?.[0]).toBe('c1');
    expect(mailApi.composeSave.mock.calls[0]?.[2].markdown).toBe('Thanks!');
    expect(mailApi.composeOpen).toHaveBeenCalledTimes(1);
  });

  // Value: protects=a formatting control is a first edit (inbox-conversations: "a formatting control"); fails_when=bold
  // on an empty box starts nothing, or starts two sessions; why_new=task 9.1; seam=the editor's toolbar
  it('a formatting command is a first edit', async () => {
    await mountMail();
    const bold = host.querySelector<HTMLButtonElement>('[role="toolbar"] button[aria-label="Bold"]')!;
    await act(async () => bold.click());
    await act(async () => bold.click());
    expect(mailOpenCalls()).toEqual([{ kind: 'reply', recordId: 'm3' }]);
  });

  // Value: protects="Toolbar Reply in the shared reader": the message becomes the target with Reply chosen and the box
  // takes focus; fails_when=the label stays on the old target or focus stays put; why_new=task 9.1; seam=ReaderReply
  it('toolbar Reply retargets and focuses', async () => {
    await mountMail();
    await chooseKind('Forward');
    await act(async () => {
      handleRef.current!.setMailTarget('m1', 'reply');
      handleRef.current!.focus();
    });
    expect(targetLabel()).toBe('Reply to Ben Ode · Oct 20');
    expect(document.activeElement).toBe(mailBody());
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  // Value: protects="Change the box target with text" and review focus 4: a pending save goes to the old target, the
  // new target starts empty, and returning shows the text; fails_when=the text moves to the new target or is lost;
  // why_new=task 9.1; seam=composeSave and composeOpen stubs
  it('keeps typed text with its own target when the target changes', async () => {
    await mountMail();
    await typeMail('Thanks!');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(mailOpenCalls()).toEqual([{ kind: 'reply', recordId: 'm3' }]);
    // The 2 s save is still pending when the target changes.
    await act(async () => {
      handleRef.current!.setMailTarget('m1', 'reply');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(savedBodies.get('c1')).toBe('Thanks!');
    expect(mailApi.composeSave.mock.calls.every(([id]) => id === 'c1')).toBe(true);
    expect(targetLabel()).toBe('Reply to Ben Ode · Oct 20');
    expect(mailBody()!.value).toBe('');
    expect(mailApi.composeOpen).toHaveBeenCalledTimes(1);
    await act(async () => {
      handleRef.current!.setMailTarget('m3', 'reply');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mailOpenCalls().at(-1)).toEqual({ kind: 'resume', composeId: 'c1' });
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailBody()!.value).toBe('Thanks!');
  });

  // Value: protects="Email reply draft after a restart": the newest saved reply draft of the thread opens with its own
  // target and choice, through resume; fails_when=the box starts on the default target or opens a second draft;
  // why_new=task 9.1; seam=emailThreadReplyDrafts stub
  it('opens the most recently saved reply draft of the thread through resume', async () => {
    mailApi.emailThreadReplyDrafts.mockImplementation(async () => [
      { draftId: 'd2', kind: 'reply-all', parentRecordId: 'm1', updatedAt: 200 },
      { draftId: 'd1', kind: 'reply', parentRecordId: 'm3', updatedAt: 100 },
    ]);
    await mountMail();
    expect(mailOpenCalls()).toEqual([{ kind: 'resume', composeId: 'd2' }]);
    expect(targetLabel()).toBe('Reply all to Ben Ode · Oct 20');
    expect(choice().textContent).toContain('Reply all');
  });

  it('starts on the default target when the thread has no saved draft', async () => {
    await mountMail();
    expect(mailApi.emailThreadReplyDrafts).toHaveBeenCalledTimes(1);
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  // Value: protects=one active composer per draft across hosts (review focus 5), and opening a thread moves no focus
  // to another host's composer (fix 2, 9); fails_when=the box opens a second session, focuses the holder on mount, or
  // Show it does nothing; why_new=task 9.1, fix round 1; seam=composeRegistry
  it('yields to a composer already open elsewhere', async () => {
    const elsewhere = {
      focus: vi.fn(),
      composeId: () => 'c9',
      close: async () => 'closed' as const,
      abandon: () => {},
    };
    const release = claimComposer('reply:m3', elsewhere);
    const before = document.activeElement;
    await mountMail();
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
    expect(host.textContent).toContain('This reply is open in another composer.');
    expect(mailBody()).toBeNull();
    expect(elsewhere.focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(before);
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show it')!.click());
    expect(elsewhere.focus).toHaveBeenCalledTimes(1);
    // The toolbar Reply on the held target is an explicit choice: it focuses the holder.
    await act(async () => handleRef.current!.focus());
    expect(elsewhere.focus).toHaveBeenCalledTimes(2);
    if (release) release();
  });

  // Value: protects=a saved draft another host holds under its reply key (the box resumes it by draft id) yields with
  // no focus at open, and Show it finds the holder by its session (fix 2, 6, 9); fails_when=the resume open focuses the
  // holder, or Show it misses it because the keys differ; why_new=task 9 fix round 1; seam=composeRegistry
  it('yields to the holder of its resumed draft without focusing it, and Show it finds it by session', async () => {
    mailApi.emailThreadReplyDrafts.mockImplementation(async () => [
      { draftId: 'd1', kind: 'reply', parentRecordId: 'm3', updatedAt: 100 },
    ]);
    const elsewhere = {
      focus: vi.fn(),
      composeId: () => 'd1',
      close: async () => 'closed' as const,
      abandon: () => {},
    };
    const release = claimComposer('reply:m3', elsewhere);
    await mountMail();
    expect(mailOpenCalls()).toEqual([{ kind: 'resume', composeId: 'd1' }]);
    expect(host.textContent).toContain('This reply is open in another composer.');
    expect(elsewhere.focus).not.toHaveBeenCalled();
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Show it')!.click());
    expect(elsewhere.focus).toHaveBeenCalledTimes(1);
    if (release) release();
  });

  // Value: protects=a draft the name test missed (a localized Drafts folder) moves the box to the next older message
  // and keeps the typed text (fix 5); fails_when=the text is lost or the box stays on the refused draft;
  // why_new=task 9 fix round 1; seam=composeOpen refusing email-compose-draft-parent
  it('moves to the next older message when main refuses a draft parent, keeping the typed text', async () => {
    inspectMail.mockImplementation(async (recordId: string) => ({ id: recordId, source: 'gmail', labels: ['INBOX'] }));
    await mountMail();
    expect(targetLabel()).toBe('Reply to Me · Yesterday');
    mailApi.composeOpen.mockRejectedValueOnce(new Error('Error invoking remote method: email-compose-draft-parent'));
    await typeMail('Hi Ana');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailOpenCalls()).toEqual([
      { kind: 'reply', recordId: 'm4' },
      { kind: 'reply', recordId: 'm3' },
    ]);
    expect(mailBody()!.value).toBe('Hi Ana');
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2].markdown).toBe('Hi Ana');
  });

  // ---- Final review fixes ----

  // Value: protects=text typed in a box whose session never opened (a declined grant) survives a target change and
  // comes back with its target (final review item 1); fails_when=the text is gone on return, or returning asks for the
  // grant again; why_new=final review item 1; seam=composeOpen refusing compose-not-allowed
  it('keeps text typed before a declined grant when the target changes and comes back', async () => {
    await mountMail();
    mailApi.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
    await typeMail('Thanks!');
    const cancel = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cancel');
    await act(async () => cancel!.click());
    expect(mailBody()!.value).toBe('Thanks!');
    await act(async () => {
      handleRef.current!.setMailTarget('m1', 'reply');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mailBody()!.value).toBe('');
    await act(async () => {
      handleRef.current!.setMailTarget('m3', 'reply');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailBody()!.value).toBe('Thanks!');
    // Coming back asks nothing: the next edit opens the session.
    expect(mailApi.composeOpen).toHaveBeenCalledTimes(1);
    await typeMail('Thanks!!');
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2].markdown).toBe('Thanks!!');
  });

  // Value: protects=text carried from a refused draft parent reaches a next older message that already has a saved draft
  // (final review item 3); fails_when=the resumed draft's body replaces the carried text; why_new=final review item 3;
  // seam=emailThreadReplyDrafts and composeOpen refusing email-compose-draft-parent
  it('carries text from a refused draft parent into the older message’s saved draft', async () => {
    inspectMail.mockImplementation(async (recordId: string) => ({ id: recordId, source: 'gmail', labels: ['INBOX'] }));
    mailApi.emailThreadReplyDrafts.mockImplementation(async () => {
      savedBodies.set('d1', 'Saved reply');
      return [{ draftId: 'd1', kind: 'reply', parentRecordId: 'm3', updatedAt: 100 }];
    });
    await mountMail();
    expect(mailBody()!.value).toBe('Saved reply');
    expect(mailOpenCalls()).toEqual([{ kind: 'resume', composeId: 'd1' }]);
    await act(async () => {
      handleRef.current!.setMailTarget('m4', 'reply');
      await vi.advanceTimersByTimeAsync(0);
    });
    mailApi.composeOpen.mockRejectedValueOnce(new Error('Error invoking remote method: email-compose-draft-parent'));
    await typeMail('Hi Ana');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailOpenCalls().at(-1)).toEqual({ kind: 'resume', composeId: 'd1' });
    expect(mailBody()!.value).toBe('Hi Ana\n\nSaved reply');
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2].markdown).toBe('Hi Ana\n\nSaved reply');
  });

  // Value: protects=the carried body survives React.StrictMode's double render (final review item 4: main.tsx renders
  // in StrictMode); fails_when=the second render finds the carried text gone; why_new=final review item 4;
  // seam=React.StrictMode
  it('carries text from a refused draft parent under StrictMode', async () => {
    inspectMail.mockImplementation(async (recordId: string) => ({ id: recordId, source: 'gmail', labels: ['INBOX'] }));
    await mountMail({ strict: true });
    expect(targetLabel()).toBe('Reply to Me · Yesterday');
    mailApi.composeOpen.mockRejectedValueOnce(new Error('Error invoking remote method: email-compose-draft-parent'));
    await typeMail('Hi Ana');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailBody()!.value).toBe('Hi Ana');
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2].markdown).toBe('Hi Ana');
  });

  // Value: protects="a draft survives choosing another row and returns with its conversation" for box text no session
  // took (final review 2, item 1): the reader remounts on another Inbox row; fails_when=the text is gone when the
  // thread opens again, or reopening asks for the grant; why_new=final review 2 item 1; seam=reader remount
  it.each([
    ['a declined grant', 'compose-not-allowed'],
    ['a failed open', 'compose-unavailable'],
  ])('keeps box text after %s when another row is chosen and the thread opens again', async (_case, code) => {
    await mountMail();
    mailApi.composeOpen.mockRejectedValueOnce(new Error(code));
    await typeMail('Thanks!');
    const cancel = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cancel');
    if (cancel) await act(async () => cancel.click());
    expect(mailBody()!.value).toBe('Thanks!');
    // Another Inbox row: the reader and its box remount.
    act(() => root.unmount());
    router?.dispose();
    root = createRoot(host);
    await mountMail();
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailBody()!.value).toBe('Thanks!');
    expect(mailApi.composeOpen).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).not.toContain('Enable sending');
    await typeMail('Thanks!!');
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2].markdown).toBe('Thanks!!');
  });

  // Value: protects=a Forward's To changed before main refused its message as a draft parent goes with the text to the
  // next older message (final review 2, item 2); fails_when=only the body moves; why_new=final review 2 item 2;
  // seam=composeOpen refusing email-compose-draft-parent
  it('carries changed fields from a refused draft parent', async () => {
    inspectMail.mockImplementation(async (recordId: string) => ({ id: recordId, source: 'gmail', labels: ['INBOX'] }));
    await mountMail();
    await chooseKind('Forward');
    mailApi.composeOpen.mockRejectedValueOnce(new Error('Error invoking remote method: email-compose-draft-parent'));
    await addRecipient('to', 'ben@example.com');
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(targetLabel()).toBe('Forward the email from Ana Ruiz · Oct 28');
    expect(mailOpenCalls().at(-1)).toEqual({ kind: 'forward', recordId: 'm3' });
    expect(chipsOf('to')).toEqual(['ben@example.com']);
    // This save answers with the fields it was given (the shared stub keeps only the body).
    mailApi.composeSave.mockImplementationOnce(async (composeId, revision, fields) => ({
      ...mailSession(composeId, { kind: 'resume', composeId }),
      fields,
      revision: revision + 1,
    }));
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2].to).toBe('ben@example.com');
  });

  // ---- Recipient preview (edit-email-recipients task 4) ----

  // Value: protects="Reply all shows everyone before typing": the box shows the draft's real To and Cc, with names,
  // and creates nothing; fails_when=To is the sender guess, Cc is missing, or composeOpen runs; why_new=edit-email-
  // recipients 4.1; seam=composeReplyPreview stub
  it('Reply all preview fills To and Cc before typing', async () => {
    await mountMail();
    expect(mailApi.composeReplyPreview).toHaveBeenLastCalledWith({ kind: 'reply', recordId: 'm3' });
    expect(chipsOf('to')).toEqual(['Ana Ruiz']);
    await chooseKind('Reply all');
    expect(mailApi.composeReplyPreview).toHaveBeenLastCalledWith({ kind: 'reply-all', recordId: 'm3' });
    expect(chipsOf('to')).toEqual(['Ana Ruiz', 'Ben Ode']);
    expect(chipsOf('cc')).toEqual(['Cara Diaz']);
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
    expect(mailApi.composeSave).not.toHaveBeenCalled();
  });

  // Value: protects="Remove a recipient before writing": a chip removal is a first edit that opens the draft, and the
  // removed address does not come back with main's fields; fails_when=nothing opens, or Ben returns; why_new=edit-email-
  // recipients 4.1; seam=composeOpen and composeSave stubs
  it('a chip change opens the draft', async () => {
    const onFirstEdit = vi.fn();
    await mountMail({ onFirstEdit });
    await chooseKind('Reply all');
    mailApi.composeOpen.mockImplementationOnce(async (target: ComposeTarget) => ({
      ...mailSession('c1', target),
      fields: {
        to: 'ana@example.com, ben@example.com',
        cc: 'cara@example.com',
        bcc: '',
        subject: 'Re: Budget',
        markdown: '',
      },
    }));
    mailApi.composeSave.mockImplementationOnce(async (composeId, revision, fields) => ({
      ...mailSession(composeId, { kind: 'resume', composeId }),
      fields,
      revision: revision + 1,
    }));
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Remove Ben Ode (ben@example.com)"]')!.click(),
    );
    expect(onFirstEdit).toHaveBeenCalled();
    expect(mailOpenCalls()).toEqual([{ kind: 'reply-all', recordId: 'm3' }]);
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(chipsOf('to')).toEqual(['Ana Ruiz']);
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2]).toMatchObject({ to: 'ana@example.com', cc: 'cara@example.com' });
  });

  // Value: protects=changing the kind on an untouched box shows that kind's recipients (D4); fails_when=the earlier
  // kind's recipients stay, or the change opens a draft; why_new=edit-email-recipients 4.1; seam=composeReplyPreview
  it("chip kind change on an untouched box shows that kind's preview", async () => {
    await mountMail();
    await chooseKind('Reply all');
    expect(chipsOf('to')).toEqual(['Ana Ruiz', 'Ben Ode']);
    await chooseKind('Forward');
    expect(chipsOf('to')).toEqual([]);
    expect(recipientInput('cc')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe('Fwd: Budget');
    await chooseKind('Reply');
    expect(chipsOf('to')).toEqual(['Ana Ruiz']);
    expect(host.querySelector('input[name="subject"]')).toBeNull();
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  // Value: protects="Preview unavailable": a refused preview shows its reason and invents no recipients; fails_when=the
  // box guesses the sender, shows no reason, or opens a draft; why_new=edit-email-recipients 4.1; seam=composeReplyPreview
  it('preview refusal shows its reason and no recipients', async () => {
    mailApi.composeReplyPreview.mockRejectedValue(
      new Error('Error invoking remote method: email-compose-account-changed'),
    );
    await mountMail();
    expect(host.querySelector('.reader-reply [role="alert"]')?.textContent).toBe(
      'This account is no longer connected.',
    );
    expect(chipsOf('to')).toEqual([]);
    expect(recipientInput('to')?.readOnly).toBe(false);
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  // Value: protects="Newest message is a draft": a preview that refuses a draft parent moves the box to the next
  // older message and shows its recipients; fails_when=the box stays on the draft or shows no recipients;
  // why_new=edit-email-recipients 4.1 and ruling 7; seam=composeReplyPreview refusing email-compose-draft-parent
  it('a draft-parent preview moves the box to the next older message', async () => {
    inspectMail.mockImplementation(async (recordId: string) => ({ id: recordId, source: 'gmail', labels: ['INBOX'] }));
    mailApi.composeReplyPreview.mockImplementation(async (target) => {
      if (target.recordId === 'm4') throw new Error('Error invoking remote method: email-compose-draft-parent');
      return previewOf(target);
    });
    await mountMail();
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailApi.composeReplyPreview.mock.calls.map(([target]) => target)).toEqual([
      { kind: 'reply', recordId: 'm4' },
      { kind: 'reply', recordId: 'm3' },
    ]);
    expect(chipsOf('to')).toEqual(['Ana Ruiz']);
    expect(host.querySelector('.reader-reply [role="alert"]')).toBeNull();
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  // Value: protects=a box whose every older message is refused does not wait forever; fails_when=To stays loading;
  // why_new=edit-email-recipients task 4 (builder check); seam=composeReplyPreview refusing every message
  it('a draft-parent preview with no older message left shows the refusal', async () => {
    mailApi.composeReplyPreview.mockRejectedValue(
      new Error('Error invoking remote method: email-compose-draft-parent'),
    );
    await mountMail();
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(targetLabel()).toBe('Reply to Ben Ode · Oct 20');
    expect(host.querySelector('.reader-reply [role="alert"]')).not.toBeNull();
    expect(recipientInput('to')?.readOnly).toBe(false);
    expect(chipsOf('to')).toEqual([]);
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  // Value: protects=body text typed while the preview is pending moves with the box when main refuses the message as
  // a draft parent (final review 3); fails_when=the preview's hop leaves the text on the refused message;
  // why_new=edit-email-recipients final review 3; seam=a late composeReplyPreview and composeOpen
  it('text typed while a draft-parent preview is pending moves with the open', async () => {
    inspectMail.mockImplementation(async (recordId: string) => ({ id: recordId, source: 'gmail', labels: ['INBOX'] }));
    let refusePreview!: (error: Error) => void;
    mailApi.composeReplyPreview.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (refusePreview = reject)),
    );
    let refuseOpen!: (error: Error) => void;
    mailApi.composeOpen.mockImplementationOnce(() => new Promise((_resolve, reject) => (refuseOpen = reject)));
    await mountMail();
    expect(targetLabel()).toBe('Reply to Me · Yesterday');
    await typeMail('Hi Ana');
    expect(mailOpenCalls()).toEqual([{ kind: 'reply', recordId: 'm4' }]);
    await act(async () => refusePreview(new Error('Error invoking remote method: email-compose-draft-parent')));
    // The box holds an edit: the open, not the preview, moves it.
    expect(targetLabel()).toBe('Reply to Me · Yesterday');
    expect(mailBody()!.value).toBe('Hi Ana');
    await act(async () => refuseOpen(new Error('Error invoking remote method: email-compose-draft-parent')));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(targetLabel()).toBe('Reply to Ana Ruiz · Oct 28');
    expect(mailBody()!.value).toBe('Hi Ana');
    expect(mailOpenCalls().at(-1)).toEqual({ kind: 'reply', recordId: 'm3' });
    await act(async () => vi.advanceTimersByTimeAsync(2_500));
    expect(mailApi.composeSave.mock.calls.at(-1)?.[2].markdown).toBe('Hi Ana');
  });

  // Value: the same rule when the open waits on the grant dialog: the box shows the refusal and keeps the text, as
  // there is no open answer to carry it (final review 3).
  it('a draft-parent preview after an edit that waits on the grant shows the refusal', async () => {
    inspectMail.mockImplementation(async (recordId: string) => ({ id: recordId, source: 'gmail', labels: ['INBOX'] }));
    let refusePreview!: (error: Error) => void;
    mailApi.composeReplyPreview.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (refusePreview = reject)),
    );
    mailApi.composeOpen.mockRejectedValueOnce(new Error('compose-not-allowed'));
    await mountMail();
    await typeMail('Hi Ana');
    expect(document.body.textContent).toContain('Enable sending');
    await act(async () => refusePreview(new Error('Error invoking remote method: email-compose-draft-parent')));
    expect(targetLabel()).toBe('Reply to Me · Yesterday');
    expect(host.querySelector('.reader-reply [role="alert"]')).not.toBeNull();
    expect(mailBody()!.value).toBe('Hi Ana');
    expect(recipientInput('to')?.readOnly).toBe(false);
  });

  // Value: protects=no early edit can drop computed recipients (D4); fails_when=To accepts edits or shows recipients
  // before the preview answers; why_new=edit-email-recipients 4.1; seam=a late composeReplyPreview
  it('To and Cc are read-only until the preview answers', async () => {
    let answer!: (preview: ComposeReplyPreview) => void;
    mailApi.composeReplyPreview.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await mountMail();
    expect(recipientInput('to')?.readOnly).toBe(true);
    expect(recipientInput('to')?.closest('.recipient-field')?.getAttribute('aria-busy')).toBe('true');
    expect(chipsOf('to')).toEqual([]);
    await act(async () => answer(previewOf({ kind: 'reply', recordId: 'm3' })));
    expect(recipientInput('to')?.readOnly).toBe(false);
    expect(chipsOf('to')).toEqual(['Ana Ruiz']);
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
  });

  // Value: protects="a message field that grows to a bounded height" and the history's reading position (final review
  // item 2); fails_when=the box or its field loses its bound, or the field's 160 px minimum comes back; why_new=final
  // review item 2; seam=the stylesheets (jsdom has no layout; the e2e check measures the pane)
  it('bounds the email box and its message field in the stylesheets', () => {
    const css = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\s+/g, ' ');
    const inbox = css('../../styles/inbox.css'),
      composer = css('../compose/MailComposer.css'),
      readers = css('../../styles/source-readers.css');
    expect(inbox).toMatch(/\.reader-reply--mail \{[^}]*max-height: min\(40vh, 320px\)/);
    expect(inbox).toMatch(/\.reader-reply--mail > \.reader-reply__frame \{[^}]*overflow-y: auto/);
    expect(composer).toMatch(
      /\.mail-composer--box \.email-body-editor__mdx \.email-body-editor__content,[^{]*\{[^}]*min-height: calc\(3 \* 1\.55em\);[^}]*max-height: min\(20vh, 160px\)/,
    );
    expect(composer).toMatch(/\.mail-composer--box \.email-body-editor__label \{[^}]*clip-path: inset\(50%\)/);
    expect(readers).toMatch(/> \.inbox-email-history \{[^}]*min-height: min\(160px, 25vh\)/);
  });

  // Value: protects="Apple Mail toolbar Reply": the Apple Mail box is visible, disabled with its reason, and makes no
  // compose or draft request; fails_when=a field or Send is offered or composeOpen/emailThreadReplyDrafts run;
  // why_new=task 9.1; seam=composeAccounts without the Apple Mail account
  it('Apple Mail box is disabled with its reason', async () => {
    mailApi.composeAccounts.mockImplementationOnce(async () => []);
    await mountMail({ source: 'apple-mail' });
    expect(host.querySelector('.reader-reply-tray')).toBeNull();
    expect(host.querySelector('.reader-reply-unavailable')).not.toBeNull();
    expect(host.textContent).toContain(
      'Apple Mail composition is unavailable until formatting and attachment validation passes.',
    );
    expect(host.querySelector('[data-testid="reader-reply-opener"]')).toBeNull();
    expect(mailBody()).toBeNull();
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Send')).toBe(false);
    expect(mailApi.composeOpen).not.toHaveBeenCalled();
    expect(mailApi.emailThreadReplyDrafts).not.toHaveBeenCalled();
  });
});

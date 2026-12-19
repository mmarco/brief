// @vitest-environment jsdom
/**
 * "Ask about <first name>" on a Contact's page (contact-ask, D145): the pane holds the Contact's latest linked chat,
 * a first send links a new chat and stays on the page, a missing key or a pending decision sends nothing, and a merge
 * re-reads the linked chats through the redirect while the turns and the unsent question stay.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type {
  ChatDeltaEvent,
  ChatMessage,
  ChatSummary,
  ChatView,
  ContactDetail,
  ContextItem,
} from '../../../../shared/web/types.js';
import { ASK_KEY_MISSING_TEXT } from '../../../../shared/web/askBackends.js';
import { setBriefForTests } from '../../lib/brief.js';
import { resetAskReadinessForTests } from '../../lib/useAskReadiness.js';
import {
  NavigationHistoryProvider,
  useNavigationHistory,
  useNavigationNavigate,
} from '../../lib/navigationHistoryContext.js';
import { CONTACT_ASK_COPY, ContactAskPane } from './ContactAskPane.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Date.UTC(2026, 9, 20, 12, 0);
let host: HTMLDivElement, root: Root;
let routeText: string;

beforeEach(() => {
  resetAskReadinessForTests();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  routeText = '';
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
  vi.unstubAllGlobals();
});

/** The turns the pane shows: none on a new question. */
const turnCount = (): number => document.querySelectorAll('[data-testid="contact-ask-turns"] .ask-thread > *').length;
const jonas = (id = 'jonas'): ContactDetail =>
  ({ id, displayName: 'Jonas Berg', nameKnown: true, identifiers: [] }) as unknown as ContactDetail;

const msg = (id: string, role: 'user' | 'assistant', content: string, chatId = 'c1'): ChatMessage => ({
  id,
  chatId,
  parentId: role === 'assistant' ? 'u1' : null,
  siblingIndex: 0,
  siblingCount: 1,
  role,
  content,
  status: 'complete',
  finish: null,
  error: null,
  provider: null,
  modelId: null,
  tier: null,
  downgradeReason: null,
  inputTokens: null,
  outputTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  citationsRemoved: false,
  notice: null,
  createdAt: NOW,
  updatedAt: NOW,
});

const view = (id: string, question: string, answer: string): ChatView => ({
  chat: {
    id,
    title: question,
    titleIsCustom: false,
    lastActiveAt: NOW,
    messageCount: 2,
    hasRemovedSources: false,
    streaming: false,
    draft: '',
    viewAnchorMessageId: null,
    headMessageId: 'a1',
  },
  messages: [msg('u1', 'user', question, id), msg('a1', 'assistant', answer, id)],
  items: [],
  toolCalls: [],
});

const summary = (id: string, lastActiveAt: number): ChatSummary => ({
  id,
  title: id,
  titleIsCustom: false,
  lastActiveAt,
  messageCount: 2,
  hasRemovedSources: false,
  streaming: false,
  contactId: 'jonas',
  contactName: 'Jonas Berg',
});

const settingsFor = (backend: 'anthropic' | 'llmapi' | 'ollama') => ({
  ask: {
    backend,
    models: { openrouter: null, anthropic: null, openai: null, ollama: null, llmapi: null },
    efforts: { llmapi: null },
    systemPrompt: '',
  },
});

let chatsChanged: (() => void) | undefined;
function install(
  linked: (contactId: string) => ChatSummary[],
  chats: Record<string, ChatView>,
  extra: Record<string, unknown> = {},
) {
  chatsChanged = undefined;
  const api = {
    contactAskChats: vi.fn(async (contactId: string) => linked(contactId)),
    getChat: vi.fn(async (id: string) => chats[id] ?? null),
    askSend: vi.fn(async () => ({ chatId: 'c-new', userMessageId: 'u1', assistantMessageId: 'a1' })),
    askCancel: vi.fn(async () => undefined),
    askRegenerate: vi.fn(),
    switchBranch: vi.fn(),
    getLlmSettings: async () => settingsFor('anthropic'),
    getAskBackendReadiness: async () => ({ anthropic: true, llmapi: true }),
    onChatDelta: () => () => undefined,
    onChatTool: () => () => undefined,
    onChatState: () => () => undefined,
    onChatsChanged: (callback: () => void) => {
      chatsChanged = callback;
      return () => undefined;
    },
    ...extra,
  };
  setBriefForTests(api);
  return api;
}

function RouteText(): null {
  const location = useLocation();
  routeText = location.pathname + location.search;
  return null;
}

let history: ReturnType<typeof useNavigationHistory> | null = null;
let drilldown: ((to: string) => void) | null = null;
function HistoryControl(): null {
  history = useNavigationHistory();
  const navigate = useNavigationNavigate('drilldown');
  drilldown = (to) => navigate(to);
  return null;
}

async function render(
  contact: ContactDetail,
  held = false,
  withHistory = false,
  show = true,
  shownInRail = true,
): Promise<void> {
  await act(async () => {
    const routes = React.createElement(
      React.Fragment,
      null,
      React.createElement(RouteText),
      withHistory ? React.createElement(HistoryControl) : null,
      React.createElement(
        Routes,
        null,
        React.createElement(Route, {
          path: '/contact/:id',
          element: show ? React.createElement(ContactAskPane, { contact, held, shownInRail }) : null,
        }),
        React.createElement(Route, { path: '/ask/:chatId', element: React.createElement('p', null, 'Ask page') }),
      ),
    );
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contact/jonas'] },
        withHistory ? React.createElement(NavigationHistoryProvider, null, routes) : routes,
      ),
    );
  });
  await settle();
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`);
const input = () => byId('ask-question') as HTMLTextAreaElement;
async function typeQuestion(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function pressEnter(): Promise<void> {
  await act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await settle();
}

// align-contact-page-with-mocks: the empty pane is the heading and the question box, with no explanatory lines.
it('empty pane shows only the heading and the composer', async () => {
  const api = install(() => [], {});
  await render(jonas());
  expect(byId('contact-ask-heading')?.textContent).toBe('Ask about Jonas');
  expect(byId('contact-ask-scope')).toBeNull();
  expect(byId('contact-ask-empty')).toBeNull();
  expect(turnCount()).toBe(0);
  expect(input().placeholder).toBe('Ask about Jonas Berg…');
  expect(api.contactAskChats).toHaveBeenCalledWith('jonas');
  expect(api.getChat).not.toHaveBeenCalled();
  expect(byId('contact-ask-open')).toBeNull();
  const newQuestion = byId('contact-ask-new') as HTMLButtonElement;
  expect(newQuestion?.getAttribute('aria-label')).toBe('New question');
  expect(newQuestion?.querySelector('.brief-icon')).not.toBeNull();
  await act(async () => newQuestion.click());
  expect(turnCount()).toBe(0);
  expect(byId('contact-ask-open')).toBeNull();
});

it('opens the latest linked chat', async () => {
  const api = install(() => [summary('c2', NOW), summary('c1', NOW - 1000)], {
    c1: view('c1', 'Older question', 'Older answer'),
    c2: view('c2', 'Designer loop?', 'You agreed to pair on it.'),
  });
  await render(jonas());
  expect(api.getChat).toHaveBeenCalledWith('c2');
  expect(api.getChat).not.toHaveBeenCalledWith('c1');
  expect(host.querySelector('.ask-question')?.textContent).toBe('Designer loop?');
  expect(host.textContent).toContain('You agreed to pair on it.');
  expect(byId('contact-ask-open')?.getAttribute('href')).toBe('/ask/c2');
  expect(byId('contact-ask-open')?.getAttribute('aria-label')).toBe('Open in Ask');
  expect(byId('contact-ask-open')?.querySelector('.brief-icon')).not.toBeNull();
});

it('first send links and stays on the page', async () => {
  const created = view('c-new', 'What did Jonas and I agree about the designer loop?', 'Pairing on Thursdays.');
  const api = install(() => [], { 'c-new': created });
  await render(jonas());
  await typeQuestion('What did Jonas and I agree about the designer loop?');
  await pressEnter();
  expect(api.askSend).toHaveBeenCalledWith({
    chatId: null,
    parentMessageId: null,
    question: 'What did Jonas and I agree about the designer loop?',
    contactId: 'jonas',
  });
  expect(routeText).toBe('/contact/jonas');
  expect(api.getChat).toHaveBeenCalledWith('c-new');
  expect(host.querySelector('.ask-question')?.textContent).toBe('What did Jonas and I agree about the designer loop?');
  expect(input().value).toBe('');
  expect(byId('contact-ask-open')?.getAttribute('href')).toBe('/ask/c-new');
  // A chats-changed re-read naming the new chat keeps it shown.
  api.contactAskChats.mockImplementation(async () => [summary('c-new', NOW)]);
  await act(async () => chatsChanged?.());
  await settle();
  expect(host.querySelector('.ask-question')?.textContent).toContain('designer loop');
});

it('New question starts an empty linked session and Open in Ask links to the shown chat', async () => {
  const api = install(() => [summary('c1', NOW)], { c1: view('c1', 'Earlier question', 'Earlier answer') });
  await render(jonas());
  expect(byId('contact-ask-open')?.getAttribute('href')).toBe('/ask/c1');
  await act(async () => (byId('contact-ask-new') as HTMLButtonElement).click());
  await settle();
  expect(host.querySelector('.ask-question')).toBeNull();
  expect(turnCount()).toBe(0);
  // A re-read does not bring the earlier chat back while the new question is unsent.
  await act(async () => chatsChanged?.());
  await settle();
  expect(host.querySelector('.ask-question')).toBeNull();
  await typeQuestion('Something new');
  await pressEnter();
  expect(api.askSend).toHaveBeenCalledWith({
    chatId: null,
    parentMessageId: null,
    question: 'Something new',
    contactId: 'jonas',
  });
});

it('key missing shows guidance and does not send', async () => {
  const api = install(() => [], {}, { getAskBackendReadiness: async () => ({ anthropic: false, llmapi: true }) });
  await render(jonas());
  expect(byId('ask-caption')?.textContent).toBe(`${ASK_KEY_MISSING_TEXT.anthropic} Settings`);
  await typeQuestion('What changed?');
  await pressEnter();
  await act(async () => (host.querySelector('form.ask-composer') as HTMLFormElement).requestSubmit());
  expect(api.askSend).not.toHaveBeenCalled();
  expect(input().value).toBe('What changed?');
});

it('held holds send', async () => {
  const api = install(() => [], {});
  await render(jonas(), true);
  expect(byId('contact-ask-held')?.textContent).toBe(CONTACT_ASK_COPY.held);
  await typeQuestion('Wait for the merge');
  await pressEnter();
  expect(api.askSend).not.toHaveBeenCalled();
  expect(input().value).toBe('Wait for the merge');
  // The decision settles: nothing sends by itself, and a further Enter sends.
  await render(jonas(), false);
  expect(api.askSend).not.toHaveBeenCalled();
  expect(byId('contact-ask-held')).toBeNull();
  await pressEnter();
  expect(api.askSend).toHaveBeenCalledTimes(1);
});

it('merged contactId re-reads and keeps turns', async () => {
  const chat = view('c1', 'Asked about Jonas (Slack)', 'Slack answer');
  const api = install(() => [summary('c1', NOW)], {
    c1: chat,
  });
  await render(jonas('jonas-slack'), false, true);
  expect(host.querySelector('.ask-question')?.textContent).toBe('Asked about Jonas (Slack)');
  await typeQuestion('Unsent follow-up');
  const reads = api.getChat.mock.calls.length;
  // The merge: the page now shows the surviving Contact in the same visit.
  await render(jonas('jonas'), false, true);
  expect(api.contactAskChats).toHaveBeenLastCalledWith('jonas');
  expect(host.querySelector('.ask-question')?.textContent).toBe('Asked about Jonas (Slack)');
  expect(api.getChat.mock.calls.length).toBe(reads);
  expect(input().value).toBe('Unsent follow-up');
  await pressEnter();
  // A follow-up continues the shown chat.
  expect(api.askSend).toHaveBeenCalledWith({ chatId: 'c1', parentMessageId: 'a1', question: 'Unsent follow-up' });
});

it('a citation opens the thread in place of the turns, and Close returns to them', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const chat = view('c1', 'Question', 'Evidence {{cite:content:record}}');
  chat.items = [
    {
      id: 'copy',
      chatId: 'c1',
      messageId: 'a1',
      contentId: 'record',
      sentAs: 'snippet',
      sourceRemoved: false,
      origin: 'retrieval',
      attachedAt: NOW,
      toolCallId: null,
      entry: {
        source: 'gmail',
        contentId: 'record',
        title: 'Frozen evidence',
        threadId: null,
        deepLink: null,
        topics: [],
        metadataLines: [],
        bodyMd: 'Frozen body',
        bodyStatus: 'ok',
        timestamp: 1,
        participants: [],
        context: 'work',
      },
    } as ContextItem,
  ];
  install(
    () => [summary('c1', NOW)],
    { c1: chat },
    {
      resolveAskThreadTarget: async () => ({ kind: 'unavailable', reason: 'record-unavailable' }),
    },
  );
  await render(jonas());
  const scroll = byId('contact-ask-turns') as HTMLElement;
  scroll.scrollTop = 120;
  await act(async () => host.querySelector<HTMLAnchorElement>('.citation-chip')!.click());
  await settle();
  expect(host.querySelector('[data-testid="conversation-reader-frame"]')).toBeTruthy();
  expect(scroll.hidden).toBe(true);
  expect(routeText).toBe('/contact/jonas');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-close-reader"]')!.click());
  expect(host.querySelector('[data-testid="conversation-reader-frame"]')).toBeNull();
  expect(scroll.hidden).toBe(false);
  expect(scroll.scrollTop).toBe(120);
});

it('a chat deleted elsewhere gives way to the newest remaining one, then to a new linked session', async () => {
  let linked = [summary('c2', NOW), summary('c1', NOW - 1000)];
  const api = install(() => linked, {
    c1: view('c1', 'Older question', 'Older answer'),
    c2: view('c2', 'Newest question', 'Newest answer'),
  });
  await render(jonas());
  expect(host.querySelector('.ask-question')?.textContent).toBe('Newest question');
  // c2 is deleted from the Brief rail.
  linked = [summary('c1', NOW - 1000)];
  await act(async () => chatsChanged?.());
  await settle();
  expect(host.querySelector('.ask-question')?.textContent).toBe('Older question');
  expect(byId('contact-ask-open')?.getAttribute('href')).toBe('/ask/c1');
  // c1 too: the pane is empty and the next question starts a new linked session.
  linked = [];
  await act(async () => chatsChanged?.());
  await settle();
  expect(host.querySelector('.ask-question')).toBeNull();
  expect(turnCount()).toBe(0);
  await typeQuestion('A fresh start');
  await pressEnter();
  expect(api.askSend).toHaveBeenLastCalledWith({
    chatId: null,
    parentMessageId: null,
    question: 'A fresh start',
    contactId: 'jonas',
  });
});

it('New question, Send, then a merge before the reply still shows the new linked chat', async () => {
  let linked = [summary('c1', NOW)];
  let reply!: (value: { chatId: string; userMessageId: string; assistantMessageId: string }) => void;
  const api = install(
    () => linked,
    {
      c1: view('c1', 'Earlier question', 'Earlier answer'),
      'c-new': view('c-new', 'Second question', 'Second answer'),
    },
    {
      askSend: vi.fn(
        () =>
          new Promise((resolve) => {
            reply = resolve;
          }),
      ),
    },
  );
  await render(jonas('jonas-slack'), false, true);
  await act(async () => (byId('contact-ask-new') as HTMLButtonElement).click());
  await typeQuestion('Second question');
  await pressEnter();
  expect(api.askSend).toHaveBeenCalledWith({
    chatId: null,
    parentMessageId: null,
    question: 'Second question',
    contactId: 'jonas-slack',
  });
  // The merge moves the page to the surviving Contact before the reply; main has not linked the chat yet.
  await render(jonas('jonas'), false, true);
  expect(api.contactAskChats).toHaveBeenLastCalledWith('jonas');
  expect(host.querySelector('.ask-question')).toBeNull();
  // The reply lands for the old Contact id, so the session hands the pane nothing; main's link is announced.
  await act(async () => reply({ chatId: 'c-new', userMessageId: 'u1', assistantMessageId: 'a1' }));
  await settle();
  linked = [summary('c-new', Date.now() + 60_000), summary('c1', NOW)];
  await act(async () => chatsChanged?.());
  await settle();
  expect(api.getChat).toHaveBeenCalledWith('c-new');
  expect(host.querySelector('.ask-question')?.textContent).toBe('Second question');
});

it('held holds Regenerate too', async () => {
  const api = install(() => [summary('c1', NOW)], { c1: view('c1', 'Question', 'Answer') });
  await render(jonas(), true);
  const regenerate = byId('ask-regenerate') as HTMLButtonElement;
  expect(regenerate.disabled).toBe(true);
  await act(async () => regenerate.click());
  expect(api.askRegenerate).not.toHaveBeenCalled();
  expect(byId('contact-ask-held')?.textContent).toBe(CONTACT_ASK_COPY.held);
  await render(jonas(), false);
  expect((byId('ask-regenerate') as HTMLButtonElement).disabled).toBe(false);
});

it('a stored chat deleted while the pane was away is let go on opening', async () => {
  let linked = [summary('c2', NOW), summary('c1', NOW - 1000)];
  const api = install(() => linked, {
    c1: view('c1', 'Older question', 'Older answer'),
    c2: view('c2', 'Newest question', 'Newest answer'),
  });
  await render(jonas(), false, true);
  expect(host.querySelector('.ask-question')?.textContent).toBe('Newest question');
  // Open in Ask, delete c2 there, then Back: the visit's stored choice still names c2.
  await render(jonas(), false, true, false);
  linked = [summary('c1', NOW - 1000)];
  await render(jonas(), false, true, true);
  expect(host.querySelector('.ask-question')?.textContent).toBe('Older question');
  expect(byId('contact-ask-open')?.getAttribute('href')).toBe('/ask/c1');
  // Again with nothing left: the empty pane, and the next question is a new linked session.
  await render(jonas(), false, true, false);
  linked = [];
  await render(jonas(), false, true, true);
  expect(host.querySelector('.ask-question')).toBeNull();
  expect(turnCount()).toBe(0);
  await typeQuestion('Start over');
  await pressEnter();
  expect(api.askSend).toHaveBeenLastCalledWith({
    chatId: null,
    parentMessageId: null,
    question: 'Start over',
    contactId: 'jonas',
  });
});

describe('reading position', () => {
  // Turns are 200px tall in a 300px reading area at y=100; the area's content is 1000px tall.
  let geometry: { mockRestore(): void }[] = [];
  beforeEach(() => {
    const turnsOf = (node: Element) => node.closest<HTMLElement>('[data-testid="contact-ask-turns"]');
    geometry = [
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === 'contact-ask-turns') return new DOMRect(0, 100, 300, 300);
        const scroll = turnsOf(this);
        if (this.dataset.askMessageId && scroll) {
          const index = [...scroll.querySelectorAll('[data-ask-message-id]')].indexOf(this);
          return new DOMRect(0, 100 + index * 200 - scroll.scrollTop, 300, 200);
        }
        return new DOMRect(0, 0, 0, 0);
      }),
      vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
        return (this as HTMLElement).dataset?.testid === 'contact-ask-turns' ? 1000 : 0;
      }),
      vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
        return (this as HTMLElement).dataset?.testid === 'contact-ask-turns' ? 300 : 0;
      }),
    ];
  });
  afterEach(() => {
    for (const spy of geometry) spy.mockRestore();
    history = null;
    drilldown = null;
  });
  const turns = () => byId('contact-ask-turns') as HTMLElement;
  async function scrollTo(top: number): Promise<void> {
    await act(async () => {
      turns().scrollTop = top;
      turns().dispatchEvent(new Event('scroll'));
    });
  }

  it('Back to a visit restores where the reader was; a fresh visit opens at the newest turn', async () => {
    install(() => [summary('c1', NOW)], { c1: view('c1', 'Question', 'Answer') });
    await render(jonas(), false, true);
    expect(turns().scrollTop).toBe(1000);
    await scrollTo(250);
    // Unmounted and mounted again in the same visit (the page re-rendered without the pane).
    await render(jonas(), false, true, false);
    expect(turns()).toBeNull();
    await render(jonas(), false, true, true);
    expect(turns().scrollTop).toBe(250);
    // A new visit (another Contact page entry) opens at the newest turn.
    await act(async () => drilldown!('/contact/jonas-again'));
    await settle();
    expect(turns().scrollTop).toBe(1000);
    // Back restores the first visit's place.
    await act(async () => history!.go(-1));
    await settle();
    expect(routeText).toBe('/contact/jonas');
    expect(turns().scrollTop).toBe(250);
  });

  it('a visit left at the newest turn returns to the newest turn', async () => {
    install(() => [summary('c1', NOW)], { c1: view('c1', 'Question', 'Answer') });
    await render(jonas(), false, true);
    await scrollTo(250);
    await scrollTo(700);
    await render(jonas(), false, true, false);
    await render(jonas(), false, true, true);
    expect(turns().scrollTop).toBe(1000);
  });
});

it('a restored reading place stays put when a streamed delta arrives before its scroll event', async () => {
  const geometry = [
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'contact-ask-turns') return new DOMRect(0, 100, 300, 300);
      const scroll = this.closest<HTMLElement>('[data-testid="contact-ask-turns"]');
      if (this.dataset.askMessageId && scroll) {
        const index = [...scroll.querySelectorAll('[data-ask-message-id]')].indexOf(this);
        return new DOMRect(0, 100 + index * 200 - scroll.scrollTop, 300, 200);
      }
      return new DOMRect(0, 0, 0, 0);
    }),
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return (this as HTMLElement).dataset?.testid === 'contact-ask-turns' ? 1000 : 0;
    }),
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return (this as HTMLElement).dataset?.testid === 'contact-ask-turns' ? 300 : 0;
    }),
  ];
  try {
    let delta: ((event: ChatDeltaEvent) => void) | undefined;
    const streaming = view('c1', 'Question', 'Answer');
    streaming.messages[1] = { ...streaming.messages[1]!, status: 'streaming' };
    install(
      () => [summary('c1', NOW)],
      { c1: streaming },
      {
        onChatDelta: (callback: (event: ChatDeltaEvent) => void) => {
          delta = callback;
          return () => undefined;
        },
      },
    );
    await render(jonas(), false, true);
    const turns = () => byId('contact-ask-turns') as HTMLElement;
    await act(async () => {
      turns().scrollTop = 250;
      turns().dispatchEvent(new Event('scroll'));
    });
    // Leave during the stream, then return: the place is restored, and the next delta lands before any scroll event.
    await render(jonas(), false, true, false);
    await render(jonas(), false, true, true);
    expect(turns().scrollTop).toBe(250);
    await act(async () => delta!({ chatId: 'c1', messageId: 'a1', text: ' more', seq: 1, offset: 6 }));
    expect(host.textContent).toContain('Answer more');
    expect(turns().scrollTop).toBe(250);
  } finally {
    for (const spy of geometry) spy.mockRestore();
  }
});

it('a restored reading place that lands at the newest turn keeps following the stream', async () => {
  // The thread's content shrinks while the pane is away (a shorter regenerated answer), so the restored place is the
  // bottom: the next delta follows it rather than leaving the reader behind.
  let contentHeight = 1000;
  const geometry = [
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === 'contact-ask-turns') return new DOMRect(0, 100, 300, 300);
      const scroll = this.closest<HTMLElement>('[data-testid="contact-ask-turns"]');
      if (this.dataset.askMessageId && scroll) {
        const index = [...scroll.querySelectorAll('[data-ask-message-id]')].indexOf(this);
        return new DOMRect(0, 100 + index * 200 - scroll.scrollTop, 300, 200);
      }
      return new DOMRect(0, 0, 0, 0);
    }),
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return (this as HTMLElement).dataset?.testid === 'contact-ask-turns' ? contentHeight : 0;
    }),
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
      return (this as HTMLElement).dataset?.testid === 'contact-ask-turns' ? 300 : 0;
    }),
  ];
  try {
    let delta: ((event: ChatDeltaEvent) => void) | undefined;
    const streaming = view('c1', 'Question', 'Answer');
    streaming.messages[1] = { ...streaming.messages[1]!, status: 'streaming' };
    install(
      () => [summary('c1', NOW)],
      { c1: streaming },
      {
        onChatDelta: (callback: (event: ChatDeltaEvent) => void) => {
          delta = callback;
          return () => undefined;
        },
      },
    );
    await render(jonas(), false, true);
    const turns = () => byId('contact-ask-turns') as HTMLElement;
    await act(async () => {
      turns().scrollTop = 250;
      turns().dispatchEvent(new Event('scroll'));
    });
    await render(jonas(), false, true, false);
    contentHeight = 550;
    await render(jonas(), false, true, true);
    expect(turns().scrollTop).toBe(250);
    contentHeight = 700;
    await act(async () => delta!({ chatId: 'c1', messageId: 'a1', text: ' more', seq: 1, offset: 6 }));
    expect(turns().scrollTop).toBe(700);
  } finally {
    for (const spy of geometry) spy.mockRestore();
  }
});

it('keeps an active answer stream and the unsent question mounted while Thread occupies the rail', async () => {
  let delta: ((event: ChatDeltaEvent) => void) | undefined;
  const streaming = view('c1', 'Question', 'Answer');
  streaming.messages[1] = { ...streaming.messages[1]!, status: 'streaming' };
  install(
    () => [summary('c1', NOW)],
    { c1: streaming },
    {
      onChatDelta: (callback: (event: ChatDeltaEvent) => void) => {
        delta = callback;
        return () => undefined;
      },
    },
  );
  await render(jonas(), false, true);
  await typeQuestion('An unsent follow-up');
  const editor = input();
  await render(jonas(), false, true, true, false);
  await act(async () => delta!({ chatId: 'c1', messageId: 'a1', text: ' continues', seq: 1, offset: 6 }));
  await render(jonas(), false, true);
  expect(input()).toBe(editor);
  expect(input().value).toBe('An unsent follow-up');
  expect(host.textContent).toContain('Answer continues');
});

it('an unnamed Contact is asked about by its identifier', async () => {
  install(() => [], {});
  await render({ ...jonas(), displayName: 'jonas@northwind.example', nameKnown: false } as ContactDetail);
  expect(byId('contact-ask-heading')?.textContent).toBe('Ask about this contact');
  expect(input().placeholder).toBe('Ask about jonas@northwind.example…');
});

// refine-contact-ask-presentation: pane answers carry no "Brief" label, first and later answers alike.
it('answers in the pane carry no Brief label, for a named and an unnamed Contact', async () => {
  const twoAnswers = (): ChatView => {
    const base = view('c1', 'Designer loop?', 'You agreed to pair on it.');
    return {
      ...base,
      messages: [...base.messages, msg('u2', 'user', 'And the fallback?'), msg('a2', 'assistant', 'Keep it a week.')],
    };
  };
  for (const contact of [
    jonas(),
    { ...jonas(), displayName: 'jonas@northwind.example', nameKnown: false } as ContactDetail,
  ]) {
    install(() => [summary('c1', NOW)], { c1: twoAnswers() });
    await render(contact);
    expect(host.querySelectorAll('.ask-answer')).toHaveLength(2);
    expect(host.querySelectorAll('.brief-mark')).toHaveLength(0);
    expect(host.querySelectorAll('[data-testid="ask-copy"]')).toHaveLength(2);
    expect(host.querySelectorAll('[data-testid="ask-regenerate"]')).toHaveLength(2);
  }
});

// refine-contact-ask-presentation D4: the pane's box is the shared one: the model name and About this model.
it("the pane's question box names the model with About this model", async () => {
  install(() => [], {});
  await render(jonas());
  expect(byId('ask-model')?.textContent).toBe('claude-sonnet-5');
  expect(byId('ask-model-info')?.getAttribute('aria-label')).toBe('About this model');
  expect(byId('ask-caption')?.textContent).not.toMatch(/records it reads|sent to|stay on this Mac|Change the model/);
});

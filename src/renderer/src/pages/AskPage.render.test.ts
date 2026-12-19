// @vitest-environment jsdom
/**
 * The Ask page as it runs (mcp-tool-ask): Send goes straight to main, tool
 * calls appear live as blocks, text streams in by offset, a chat reopened
 * mid-answer shows its tool calls and text so far, and Stop reaches main.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import type {
  ChatDeltaEvent,
  ChatMessage,
  ChatStateEvent,
  ChatToolCall,
  ChatToolEvent,
  ChatView,
  ContextItem,
} from '../../../shared/web/types.js';
import { ASK_COPY, AskPage, copyText } from './AskPage.js';
import { refreshOllamaCatalog, resetAskReadinessForTests } from '../lib/useAskReadiness.js';
import { ASK_KEY_MISSING_TEXT } from '../../../shared/web/askBackends.js';
import { OLLAMA_ASK_BLOCKED_TEXT, type OllamaCatalog } from '../../../shared/web/ollama.js';
import { setBriefForTests } from '../lib/brief.js';
import {
  NavigationHistoryProvider,
  useNavigationHistory,
  useNavigationVisitStore,
} from '../lib/navigationHistoryContext.js';
import { ASK_VISIT_SLOT, type AskNavigationSnapshot } from '../lib/askNavigationState.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = Date.UTC(2026, 8, 22, 12, 0);
let host: HTMLDivElement, root: Root;
let listeners: {
  delta?: (e: ChatDeltaEvent) => void;
  tool?: (e: ChatToolEvent) => void;
  state?: (e: ChatStateEvent) => void;
};
let navigate: NavigateFunction | null;
let routeText: string;
let visitHistory: ReturnType<typeof useNavigationHistory> | null;
let visitStore: ReturnType<typeof useNavigationVisitStore> | null;
beforeEach(() => {
  resetAskReadinessForTests();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  listeners = {};
  navigate = null;
  routeText = '';
  visitHistory = null;
  visitStore = null;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const msg = (
  id: string,
  role: 'user' | 'assistant',
  content: string,
  over: Partial<ChatMessage> = {},
): ChatMessage => ({
  id,
  chatId: 'c1',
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
  ...over,
});
const call = (id: string, status: ChatToolCall['status'], over: Partial<ChatToolCall> = {}): ChatToolCall => ({
  id,
  messageId: 'a1',
  seq: 0,
  name: 'search',
  arguments: { query: 'Lisbon' },
  status,
  error: null,
  resultText: null,
  recordIds: [],
  startedAt: NOW,
  finishedAt: null,
  ...over,
});
const view = (messages: ChatMessage[], toolCalls: ChatToolCall[] = []): ChatView => ({
  chat: {
    id: 'c1',
    title: 'Where?',
    titleIsCustom: false,
    lastActiveAt: NOW,
    messageCount: messages.length,
    hasRemovedSources: false,
    streaming: messages.some((m) => m.status === 'streaming'),
    draft: '',
    viewAnchorMessageId: null,
    headMessageId: messages.at(-1)?.id ?? null,
  },
  messages,
  items: [],
  toolCalls,
});

function RouteControl(): null {
  navigate = useNavigate();
  const location = useLocation();
  routeText = location.pathname + location.search;
  return null;
}

function HistoryControl(): null {
  visitHistory = useNavigationHistory();
  visitStore = useNavigationVisitStore();
  return null;
}

function install(getChat: () => Promise<ChatView | null>, extra: Record<string, unknown> = {}) {
  const brief = {
    getChat: vi.fn(getChat),
    listChats: async () => ({ rows: [], nextCursor: null }),
    onChatsChanged: () => () => {},
    askSend: vi.fn(async () => ({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' })),
    askCancel: vi.fn(async () => undefined),
    askRegenerate: vi.fn(),
    switchBranch: vi.fn(),
    onChatDelta: (cb: (e: ChatDeltaEvent) => void) => {
      listeners.delta = cb;
      return () => undefined;
    },
    onChatTool: (cb: (e: ChatToolEvent) => void) => {
      listeners.tool = cb;
      return () => undefined;
    },
    onChatState: (cb: (e: ChatStateEvent) => void) => {
      listeners.state = cb;
      return () => undefined;
    },
    ...extra,
  };
  setBriefForTests(brief);
  return brief;
}
it('saved Ask opens in foreground and completed tool reloads through background facade', async () => {
  const first = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Answer')]);
  const background = vi.fn(async () => first);
  const api = install(async () => first, { backgroundReads: { getChat: background } });
  await render('/ask/c1');
  expect(api.getChat).toHaveBeenCalledTimes(1);
  expect(background).not.toHaveBeenCalled();
  await act(async () => listeners.tool!({ chatId: 'c1', messageId: 'a1', seq: 1, toolCall: call('tool', 'ok') }));
  expect(background).toHaveBeenCalledTimes(1);
});

async function render(path: string | { pathname: string; search: string; state: unknown }, withHistory = false) {
  await act(async () => {
    const routes = React.createElement(
      React.Fragment,
      null,
      React.createElement(RouteControl),
      withHistory ? React.createElement(HistoryControl) : null,
      React.createElement(
        Routes,
        null,
        React.createElement(Route, { path: '/ask', element: React.createElement(AskPage) }),
        React.createElement(Route, { path: '/ask/:chatId', element: React.createElement(AskPage) }),
        React.createElement(Route, { path: '/content/:id', element: React.createElement('p', null, 'Record') }),
      ),
    );
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        withHistory ? React.createElement(NavigationHistoryProvider, null, routes) : routes,
      ),
    );
  });
}
const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`);
async function typeQuestion(value: string): Promise<void> {
  const input = byId('ask-question') as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function go(path: string): Promise<void> {
  await act(async () => {
    navigate!(path);
  });
}

it('collapses and reopens a saved conversation without leaving its visit or losing its draft', async () => {
  const saved = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Answer')]);
  const other = { ...saved.chat, id: 'c2', title: 'Other conversation' };
  const api = install(async () => saved, {
    listChats: async () => ({ rows: [saved.chat, other], nextCursor: null }),
  });
  await render('/ask/c1', true);
  const id = visitHistory?.visitId;
  const collapse = host.querySelector<HTMLButtonElement>('button[aria-label="Collapse conversation"]')!;
  const pane = host.querySelector<HTMLElement>('.brief-ask__primary')!;
  const row = (id: string) => byId(`chat-row-${id}`)!.querySelector<HTMLAnchorElement>('a')!;
  await typeQuestion('Keep this draft');
  await act(async () => collapse.click());
  expect(pane.hidden).toBe(true);
  expect(routeText).toBe('/ask/c1');
  expect(visitHistory?.visitId).toBe(id);
  expect(row('c1').getAttribute('aria-current')).toBe('page');
  expect(document.activeElement).toBe(row('c1'));

  await act(async () => row('c1').click());
  expect(pane.hidden).toBe(false);
  expect(document.activeElement).toBe(collapse);
  expect((byId('ask-question') as HTMLTextAreaElement).value).toBe('Keep this draft');
  expect(api.getChat).toHaveBeenCalledTimes(1);

  await act(async () => collapse.click());
  await act(async () => row('c2').click());
  expect(routeText).toBe('/ask/c2');
  expect(pane.hidden).toBe(false);
});

it('observes the loaded Ask reading surface after the loading surface is replaced', async () => {
  const observed = new Set<Element>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private target: Element | undefined;
      observe(target: Element) {
        this.target = target;
        observed.add(target);
      }
      disconnect() {
        if (this.target) observed.delete(this.target);
      }
    },
  );
  let finish!: (value: ChatView) => void;
  install(
    () =>
      new Promise<ChatView>((resolve) => {
        finish = resolve;
      }),
  );
  try {
    await render('/ask/c1');
    const loading = byId('ask-thread-scroll')!;
    await act(async () => finish(view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Answer')])));
    const loaded = byId('ask-thread-scroll')!;
    expect(loaded).not.toBe(loading);
    expect(observed.has(loaded)).toBe(true);
    expect(observed.has(loading)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('preserves Ask through query-only reader navigation', async () => {
  const saved = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Live answer', { status: 'streaming' })]);
  const subscribe = vi.fn();
  const bridge = install(async () => saved, {
    onChatDelta: (cb: (e: ChatDeltaEvent) => void) => {
      subscribe();
      listeners.delta = cb;
      return () => {};
    },
    resolveAskThreadTarget: async () => ({ kind: 'unavailable', reason: 'record-unavailable' }),
  });
  await render('/ask/c1?q=question&in=mail');
  await typeQuestion('Keep this follow-up');
  const composer = byId('ask-question');
  await go('/ask/c1?q=question&in=mail&thread=copy');
  expect(host.querySelector('[data-testid="conversation-reader-frame"]')).toBeTruthy();
  expect(byId('ask-question')).toBe(composer);
  expect((composer as HTMLTextAreaElement).value).toBe('Keep this follow-up');
  await act(async () => listeners.delta!({ chatId: 'c1', messageId: 'a1', text: ' more', seq: 1, offset: 11 }));
  expect(host.textContent).toContain('Live answer more');
  await go('/ask/c1?q=question&in=mail&thread=other');
  await go('/ask/c1?q=question&in=mail');
  expect(byId('ask-question')).toBe(composer);
  expect(subscribe).toHaveBeenCalledOnce();
  expect(bridge.askSend).not.toHaveBeenCalled();
  expect(host.querySelector('.brief-ask__rail')).toBeNull();
});

it('keeps reader A and B as visits, and Close coalesces without losing Forward', async () => {
  const saved = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Answer', { status: 'streaming' })]);
  const subscribe = vi.fn();
  const bridge = install(async () => saved, {
    onChatDelta: (cb: (e: ChatDeltaEvent) => void) => {
      subscribe();
      listeners.delta = cb;
      return () => undefined;
    },
    resolveAskThreadTarget: async () => ({ kind: 'unavailable', reason: 'record-unavailable' }),
  });
  await render('/ask/c1', true);
  await act(async () => visitHistory!.navigate('/ask/c1?thread=copy', { intent: 'drilldown' }));
  expect(routeText).toBe('/ask/c1?thread=copy');
  expect(visitHistory!.back?.label).toBe('Ask: Question');
  await act(async () => visitHistory!.navigate('/ask/c1?thread=other', { intent: 'drilldown' }));
  expect(routeText).toBe('/ask/c1?thread=other');
  await act(async () => visitHistory!.go(-1));
  expect(routeText).toBe('/ask/c1?thread=copy');
  await act(async () => listeners.delta!({ chatId: 'c1', messageId: 'a1', text: ' more', seq: 1, offset: 6 }));
  expect(host.textContent).toContain('Answer more');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-close-reader"]')!.click());
  expect(routeText).toBe('/ask/c1');
  expect(visitHistory!.forward?.href).toBe('/ask/c1?thread=other');
  await act(async () => visitHistory!.go(1));
  expect(routeText).toBe('/ask/c1?thread=other');
  expect(bridge.askSend).not.toHaveBeenCalled();
  expect(subscribe).toHaveBeenCalledOnce();
  expect(bridge.getChat).toHaveBeenCalledOnce();
});

it('restores an answer block after unmount and drops a stale branch anchor without replaying a branch action', async () => {
  let saved = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'First answer paragraph.')]);
  const bridge = install(async () => saved);
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.testid === 'ask-thread-scroll') return new DOMRect(0, 0, 300, 200);
    const scroll = this.closest<HTMLElement>('[data-testid="ask-thread-scroll"]');
    if (this.matches('.ask-question')) return new DOMRect(0, -100, 300, 20);
    if (scroll && this.matches('.markdown-viewer p')) return new DOMRect(0, 120 - scroll.scrollTop, 300, 20);
    return new DOMRect(0, 0, 300, 20);
  });
  try {
    await render('/ask/c1', true);
    const origin = visitHistory!.visitId;
    const scroll = byId('ask-thread-scroll') as HTMLElement;
    await act(async () => {
      scroll.scrollTop = 50;
      scroll.dispatchEvent(new Event('scroll'));
    });
    expect(visitStore!.get<AskNavigationSnapshot>(origin, ASK_VISIT_SLOT)?.anchor).toMatchObject({
      messageId: 'a1',
      blockIndex: 0,
      viewportTop: 70,
    });
    await act(async () => visitHistory!.navigate('/content/one', { intent: 'drilldown' }));
    await act(async () => visitHistory!.go(-1));
    expect(byId('ask-thread-scroll')).not.toBe(scroll);
    expect((byId('ask-thread-scroll') as HTMLElement).scrollTop).toBe(50);
    expect(bridge.askSend).not.toHaveBeenCalled();
    expect(bridge.switchBranch).not.toHaveBeenCalled();
    await act(async () => visitHistory!.navigate('/content/one', { intent: 'drilldown' }));
    saved = view([msg('u1', 'user', 'Question'), msg('a2', 'assistant', 'Different branch answer.')]);
    await act(async () => visitHistory!.go(-1));
    expect(visitStore!.get<AskNavigationSnapshot>(origin, ASK_VISIT_SLOT)?.anchor).toBeNull();
    expect(bridge.switchBranch).not.toHaveBeenCalled();
  } finally {
    geometry.mockRestore();
  }
});

it('merges citation activation into Search parameters and restores its surviving focus', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const saved = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Evidence {{cite:content:record}}')]);
  saved.items = [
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
  const bridge = install(async () => saved, {
    resolveAskThreadTarget: async () => ({ kind: 'unavailable', reason: 'record-unavailable' }),
  });
  await render('/ask/c1?q=question&in=mail');
  const chip = host.querySelector<HTMLAnchorElement>('.citation-chip')!;
  await act(async () => chip.click());
  const params = new URLSearchParams(routeText.split('?')[1]);
  expect(params.get('q')).toBe('question');
  expect(params.get('in')).toBe('mail');
  expect(params.get('thread')).toBe('copy');
  expect(bridge.askSend).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-close-reader"]')!.click());
  expect(document.activeElement).toBe(chip);
});

it('keeps the clicked answer paragraph fixed when opening a citation visit', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const saved = view([
    msg('u1', 'user', 'Question'),
    msg('a1', 'assistant', 'Answer paragraph {{cite:content:record}}'),
  ]);
  saved.items = [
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
  install(async () => saved, {
    resolveAskThreadTarget: async () => ({ kind: 'unavailable', reason: 'record-unavailable' }),
  });
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.testid === 'ask-thread-scroll') return new DOMRect(0, 100, 300, 300);
    if (this.matches('.ask-question')) return new DOMRect(0, 0, 300, 20);
    if (this.matches('.markdown-viewer p')) {
      const scrollTop = this.closest<HTMLElement>('[data-testid="ask-thread-scroll"]')?.scrollTop ?? 0;
      const shifted = this.closest('.brief-ask--thread-open') ? 148 : 0;
      return new DOMRect(0, 400 + shifted - scrollTop, 300, 20);
    }
    return new DOMRect(0, 0, 300, 20);
  });
  try {
    await render('/ask/c1', true);
    const scroll = byId('ask-thread-scroll') as HTMLElement;
    scroll.scrollTop = 150;
    const paragraph = host.querySelector<HTMLElement>('.markdown-viewer p')!;
    const before = paragraph.getBoundingClientRect().top;
    await act(async () => host.querySelector<HTMLAnchorElement>('.citation-chip')!.click());
    expect(routeText).toBe('/ask/c1?thread=copy');
    expect(visitHistory!.back?.href).toBe('/ask/c1');
    expect(paragraph.getBoundingClientRect().top).toBe(before);
    await act(async () => {
      scroll.scrollTop += 30;
      scroll.dispatchEvent(new Event('scroll'));
    });
    await act(async () => visitHistory!.go(-1));
    expect(routeText).toBe('/ask/c1');
    expect(paragraph.getBoundingClientRect().top).toBe(before);
  } finally {
    geometry.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('sends the question straight to main, with no review step, and shows tool calls and text as they arrive', async () => {
  const streaming = view([
    msg('u1', 'user', 'Where is the offsite?'),
    msg('a1', 'assistant', '', { status: 'streaming' }),
  ]);
  const brief = install(async () => streaming);
  await render('/ask');
  expect(byId('ask-find')).toBeNull();
  const input = byId('ask-question') as HTMLTextAreaElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(input, 'Where is the offsite?');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    (byId('ask-send') as HTMLButtonElement).click();
  });
  expect(brief.askSend).toHaveBeenCalledWith({
    chatId: null,
    parentMessageId: null,
    question: 'Where is the offsite?',
  });
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    listeners.tool!({ chatId: 'c1', messageId: 'a1', toolCall: call('t1', 'running'), seq: 1 });
  });
  expect(byId('ask-tool-0')?.getAttribute('data-status')).toBe('running');
  expect(byId('ask-tool-0')?.textContent).toContain('Running…');
  await act(async () => {
    listeners.delta!({ chatId: 'c1', messageId: 'a1', offset: 0, text: 'Lisbon', seq: 2 });
  });
  expect(host.textContent).toContain('Lisbon');
  expect(byId('ask-stop')).not.toBeNull();
});

it('reopens a chat mid-answer with its tool calls and text so far, and Stop reaches main', async () => {
  const brief = install(async () =>
    view(
      [msg('u1', 'user', 'Where?'), msg('a1', 'assistant', 'Looking', { status: 'streaming' })],
      [call('t1', 'ok', { recordIds: ['gmail:1'], resultText: '{"records":[{"id":"gmail:1"}]}' })],
    ),
  );
  await render('/ask/c1');
  expect(byId('ask-tool-0')?.textContent).toContain('1 record');
  expect(host.textContent).toContain('Looking');
  // While answering, the question box offers Stop instead of Ask (search-ask-together).
  expect(byId('ask-send')).toBeNull();
  await act(async () => {
    (byId('ask-stop') as HTMLButtonElement).click();
  });
  expect(brief.askCancel).toHaveBeenCalledWith({ assistantMessageId: 'a1' });
  await act(async () => {
    (byId('ask-composer-stop') as HTMLButtonElement).click();
  });
  expect(brief.askCancel).toHaveBeenCalledTimes(2);
});

it('Enter sends a follow-up on the displayed branch, Shift+Enter does not, and typing while answering sends nothing (search-ask-together)', async () => {
  let current = view([msg('u1', 'user', 'offsite budget'), msg('a1', 'assistant', 'v3', { status: 'complete' })]);
  const brief = install(async () => current);
  await render('/ask/c1');
  await typeQuestion('Has Dev approved it?');
  const input = byId('ask-question') as HTMLTextAreaElement;
  expect(input.placeholder).toBe('Ask a follow-up...');
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }),
    );
  });
  expect(brief.askSend).not.toHaveBeenCalled();
  // After a send the page reloads the chat, which is then answering.
  current = view([
    msg('u1', 'user', 'offsite budget'),
    msg('a1', 'assistant', 'v3'),
    msg('u2', 'user', 'Has Dev approved it?', { parentId: 'a1' }),
    msg('a2', 'assistant', '', { status: 'streaming', parentId: 'u2' }),
  ]);
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(brief.askSend).toHaveBeenCalledWith({ chatId: 'c1', parentMessageId: 'a1', question: 'Has Dev approved it?' });
  expect(byId('ask-composer-stop')).not.toBeNull();
  await typeQuestion('And the venue?');
  await act(async () => {
    (byId('ask-question') as HTMLTextAreaElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
  });
  expect(brief.askSend).toHaveBeenCalledTimes(1);
  expect((byId('ask-question') as HTMLTextAreaElement).value).toBe('And the venue?');
});

// Value: protects=the question box shows the configured model with an "About this model" tooltip that names where
// records go and points to Settings (refine-contact-ask-presentation D4); fails_when=the long sentence returns, the
// model is replaced by a fixed name, the tooltip is missing on keyboard focus, or the info button loses its name;
// seam=AskComposer footer
it('names the model under the question box, with About this model on focus', async () => {
  install(async () => null, {
    getLlmSettings: async () => ({
      ask: {
        backend: 'llmapi',
        models: { openrouter: null, anthropic: null, openai: null, ollama: null, llmapi: null },
        efforts: { llmapi: null },
        systemPrompt: '',
      },
    }),
  });
  await render('/ask');
  await act(async () => {
    await Promise.resolve();
  });
  expect(byId('ask-model')?.textContent).toBe('gpt-6-sol');
  expect(byId('ask-caption')?.textContent).not.toMatch(/records it reads|sent to|stay on this Mac|Change the model/);
  const info = byId('ask-model-info') as HTMLButtonElement;
  expect(info.getAttribute('aria-label')).toBe('About this model');
  expect(info.getAttribute('type')).toBe('button');
  expect(info.hasAttribute('title')).toBe(false);
  expect(byId('ask-settings-link')).toBeNull();
  act(() => info.focus());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  const tooltip = document.querySelector('[role="tooltip"]');
  expect(tooltip?.textContent).toBe(
    "Records the model reads are sent to llmapi.ai and the model's provider. Change the model in Settings.",
  );
  expect(info.getAttribute('aria-describedby')).toBe(tooltip?.id);
});

// Value: protects=a failed settings read leaves the box usable with no model notice (the caption is a courtesy);
// fails_when=a rejected getLlmSettings blocks Send or draws an empty info button; seam=AskComposer settings read
it('shows no model notice when the settings read fails, and Send still sends', async () => {
  const api = install(async () => null, { getLlmSettings: async () => Promise.reject(new Error('no settings')) });
  await render('/ask');
  await act(async () => {
    await Promise.resolve();
  });
  expect(byId('ask-model-info')).toBeNull();
  expect(byId('ask-model')).toBeNull();
  await typeQuestion('What changed?');
  await act(async () => (byId('ask-send') as HTMLButtonElement).click());
  expect(api.askSend).toHaveBeenCalledTimes(1);
});

// Value: protects=REV-24 in the question box, a selected cloud backend without its key offers guidance and no Send while typing, Stop and reading stay; fails_when=Enter or the button reaches askSend, Stop disappears, or a backend change needs a reload; why_new=GAP-11; seam=composerCaption + useAskReadiness
const settingsFor = (backend: 'anthropic' | 'llmapi' | 'ollama') => ({
  ask: {
    backend,
    models: { openrouter: null, anthropic: null, openai: null, ollama: null, llmapi: null },
    efforts: { llmapi: null },
    systemPrompt: '',
  },
});
const settle = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
const ollamaCatalog = (state: OllamaCatalog['state'], ask: readonly string[] = []): OllamaCatalog => ({
  state,
  version: state === 'not-running' ? null : '0.13.0',
  installed: ask.length,
  ask: ask.map((name, i) => ({
    name,
    digest: `d${i}`,
    modifiedAt: `2026-12-0${i + 1}T00:00:00Z`,
    tools: true,
    completion: true,
  })),
  matching: [],
});
const OLLAMA_RUNNING = ollamaCatalog('running', ['gemma3:4b', 'qwen3:14b']);

// Value: protects=ask-backends "Ollama not running" and D10: an Ollama that cannot answer blocks Send before the
// question with the Settings link, and the window never sends while it says so; fails_when=the box offers Send for a
// stopped Ollama, the link is missing, or the state only shows at answer time; seam=AskComposer over getOllamaCatalog
it('ollama not running blocks send with settings link', async () => {
  const api = install(async () => null, {
    getLlmSettings: async () => settingsFor('ollama'),
    getAskBackendReadiness: async () => ({ anthropic: false, llmapi: false, openrouter: false, openai: false }),
    getOllamaCatalog: vi.fn(async () => ollamaCatalog('not-running')),
  });
  await render('/ask');
  await settle();
  await settle();
  expect(byId('ask-caption')?.textContent).toBe(`${OLLAMA_ASK_BLOCKED_TEXT['not-running']} Settings`);
  expect(byId('ask-caption')?.getAttribute('data-blocked')).toBe('true');
  expect(byId('ask-settings-link')?.getAttribute('href')).toBe('/settings/search-and-assistant?tab=ai-provider');
  expect(byId('ask-model-info')).toBeNull();
  await typeQuestion('What changed?');
  expect((byId('ask-send') as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    (byId('ask-question') as HTMLTextAreaElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
  });
  expect(api.askSend).not.toHaveBeenCalled();
});

// Value: protects=ask-backends "Choosing another backend" and the Ollama tooltip (D10): a running Ollama names the
// model that will answer (the newest tool model when none is saved) and says records stay on this Mac; fails_when=the
// box shows a vendor name, a cloud destination, or blocks a ready Ollama; seam=AskComposer over getOllamaCatalog
it('ollama ready names the model and tooltip says records stay on this Mac', async () => {
  const getOllamaCatalog = vi.fn(async (_refresh: boolean) => OLLAMA_RUNNING);
  const api = install(async () => null, {
    getLlmSettings: async () => settingsFor('ollama'),
    getAskBackendReadiness: async () => ({ anthropic: false, llmapi: false, openrouter: false, openai: false }),
    getOllamaCatalog,
  });
  await render('/ask');
  await settle();
  await settle();
  expect(byId('ask-model')?.textContent).toBe('qwen3:14b');
  expect(byId('ask-caption')?.getAttribute('data-blocked')).toBeNull();
  const info = byId('ask-model-info') as HTMLButtonElement;
  act(() => info.focus());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  const tooltip = document.querySelector('[role="tooltip"]')?.textContent ?? '';
  expect(tooltip).toBe('Records the model reads stay on this Mac. Change the model in Settings.');
  expect(tooltip).not.toMatch(/Anthropic|OpenRouter|OpenAI|llmapi|sent to/);
  await typeQuestion('What changed?');
  await act(async () => (byId('ask-send') as HTMLButtonElement).click());
  expect(api.askSend).toHaveBeenCalledTimes(1);
  // The composer reads main's cached catalog; it does not force a fresh read of its own.
  expect(getOllamaCatalog).toHaveBeenCalledWith(false);
});

// Value: protects=ask-backends "Ollama too old" and "No usable model" before Send: the box says the update or model
// guidance with the Settings link instead of failing at answer time; fails_when=a too-old or model-less Ollama offers
// Send, or the too-old state shows the no-model text; seam=AskComposer over getOllamaCatalog
it('too old shows update text', async () => {
  let catalog = ollamaCatalog('too-old');
  install(async () => null, {
    getLlmSettings: async () => settingsFor('ollama'),
    getAskBackendReadiness: async () => ({ anthropic: false, llmapi: false, openrouter: false, openai: false }),
    getOllamaCatalog: async () => catalog,
  });
  await render('/ask');
  await settle();
  await settle();
  expect(byId('ask-caption')?.textContent).toBe(`${OLLAMA_ASK_BLOCKED_TEXT['too-old']} Settings`);
  expect(byId('ask-caption')?.textContent).toContain('update');
  expect((byId('ask-send') as HTMLButtonElement).disabled).toBe(true);
  catalog = ollamaCatalog('no-model');
  await act(async () => {
    await refreshOllamaCatalog();
  });
  expect(byId('ask-caption')?.textContent).toBe(`${OLLAMA_ASK_BLOCKED_TEXT['no-model']} Settings`);
});

// Value: protects=the carried finding that "Check again" in Settings updates Ask without a restart: the question box
// and Settings share one catalog, so a refresh reaches every mounted box; fails_when=Ask keeps the old state until it
// remounts or Brief restarts; seam=refreshOllamaCatalog (what Check again calls)
it('a catalog refresh after Check again unblocks the question box without a restart', async () => {
  let catalog = ollamaCatalog('not-running');
  const read = vi.fn(async (_refresh: boolean) => catalog);
  install(async () => null, {
    getLlmSettings: async () => settingsFor('ollama'),
    getAskBackendReadiness: async () => ({ anthropic: false, llmapi: false, openrouter: false, openai: false }),
    getOllamaCatalog: read,
  });
  await render('/ask');
  await settle();
  await settle();
  expect(byId('ask-caption')?.getAttribute('data-blocked')).toBe('true');
  catalog = OLLAMA_RUNNING;
  await act(async () => {
    await refreshOllamaCatalog();
  });
  expect(read).toHaveBeenLastCalledWith(true);
  expect(byId('ask-caption')?.getAttribute('data-blocked')).toBeNull();
  expect(byId('ask-model')?.textContent).toBe('qwen3:14b');
});

it('Send is unavailable and Enter or ⌘↵ calls no askSend when blocked', async () => {
  const api = install(async () => null, {
    getLlmSettings: async () => settingsFor('anthropic'),
    getAskBackendReadiness: vi.fn(async () => ({ anthropic: false, llmapi: true })),
  });
  await render('/ask');
  await settle();
  expect(byId('ask-caption')?.textContent).toBe(`${ASK_KEY_MISSING_TEXT.anthropic} Settings`);
  expect(byId('ask-settings-link')?.getAttribute('href')).toBe('/settings/search-and-assistant?tab=ai-provider');
  expect(byId('ask-model-info')).toBeNull();
  await typeQuestion('What changed?');
  expect((byId('ask-send') as HTMLButtonElement).disabled).toBe(true);
  const input = byId('ask-question') as HTMLTextAreaElement;
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    (host.querySelector('form.ask-composer') as HTMLFormElement).requestSubmit();
  });
  expect(api.askSend).not.toHaveBeenCalled();
  expect(input.value).toBe('What changed?');
});

it('Stop stays available for a running answer when blocked', async () => {
  const api = install(
    async () => view([msg('u1', 'user', 'Q'), { ...msg('a1', 'assistant', 'partial'), status: 'streaming' }]),
    {
      getLlmSettings: async () => settingsFor('llmapi'),
      getAskBackendReadiness: async () => ({ anthropic: true, llmapi: false }),
    },
  );
  await render('/ask/c1');
  await settle();
  expect(byId('ask-caption')?.textContent).toContain(ASK_KEY_MISSING_TEXT.llmapi);
  await act(async () => (byId('ask-composer-stop') as HTMLButtonElement).click());
  expect(api.askCancel).toHaveBeenCalledWith({ assistantMessageId: 'a1' });
});

it('the scope line shows on new and saved sessions whatever the Chat selection', async () => {
  install(async () => view([msg('u1', 'user', 'Q'), msg('a1', 'assistant', 'A')]), {
    getLlmSettings: async () => settingsFor('ollama'),
    getAskBackendReadiness: async () => ({ anthropic: true, llmapi: true }),
    getOllamaCatalog: async () => OLLAMA_RUNNING,
  });
  await render('/ask');
  expect(byId('ask-scope')?.textContent).toBe(
    "Ask reads every connected source; the Chat source and account you pick don't limit it.",
  );
  await go('/ask/c1');
  expect(byId('ask-scope')?.textContent).toBe(ASK_COPY.scope);
});

it('backend change re-enables Send without a new readiness read', async () => {
  let settings = settingsFor('llmapi');
  const readiness = vi.fn(async () => ({ anthropic: true, llmapi: false }));
  install(async () => null, {
    getLlmSettings: async () => settings,
    getAskBackendReadiness: readiness,
    getOllamaCatalog: async () => OLLAMA_RUNNING,
  });
  await render('/ask');
  await settle();
  expect(byId('ask-caption')?.getAttribute('data-blocked')).toBe('true');
  await go('/content/x');
  settings = settingsFor('ollama');
  await go('/ask');
  await settle();
  await typeQuestion('Now?');
  expect(byId('ask-caption')?.getAttribute('data-blocked')).toBeNull();
  expect((byId('ask-send') as HTMLButtonElement).disabled).toBe(false);
  expect(readiness).toHaveBeenCalledTimes(1);
});

it('shows Search provenance without a Search toggle on a chat reached from Search', async () => {
  const brief = install(async () => view([msg('u1', 'user', 'offsite budget'), msg('a1', 'assistant', 'v3')]));
  await render('/ask/c1?q=offsite%20budget');
  expect(byId('ask-from-search')?.textContent).toBe('Asked from Search');
  expect(byId('search-ask-toggle')).toBeNull();
  // Ask has one layout: no Topic view or Files view switch (polish-manuscript-red-screens).
  expect([...host.querySelectorAll('a')].some((a) => /Topic view|Files view/.test(a.textContent ?? ''))).toBe(false);
  expect(brief.askSend).not.toHaveBeenCalled();
});

it('keeps the Search page tab in the Ask address while dropping a retired Files view', async () => {
  install(async () => view([msg('u1', 'user', 'offsite budget'), msg('a1', 'assistant', 'v3')]));
  await render('/ask/c1?q=offsite%20budget&in=mail&view=files');
  expect(routeText).toBe('/ask/c1?q=offsite%20budget&in=mail');
  expect(byId('search-ask-toggle')).toBeNull();
});

it('shows the ordinary header on a chat not reached from Search', async () => {
  install(async () => view([msg('u1', 'user', 'Where?'), msg('a1', 'assistant', 'Lisbon')]));
  await render('/ask/c1');
  expect(byId('search-ask-toggle')).toBeNull();
  expect(byId('ask-from-search')).toBeNull();
  // The thread scrolls above a pinned question box (search-ask-together).
  const scroll = byId('ask-thread-scroll')!;
  expect(scroll.querySelector('.ask-thread')).not.toBeNull();
  expect(scroll.contains(byId('ask-question'))).toBe(false);
  expect(scroll.nextElementSibling?.querySelector('.ask-composer')).not.toBeNull();
});

it('ignores a tool event for an answer this branch does not show', async () => {
  install(async () => view([msg('u1', 'user', 'Where?'), msg('a1', 'assistant', 'done', { status: 'complete' })]));
  await render('/ask/c1');
  await act(async () => {
    listeners.tool!({
      chatId: 'c1',
      messageId: 'other',
      toolCall: call('t9', 'running', { messageId: 'other' }),
      seq: 1,
    });
  });
  expect(byId('ask-tools')).toBeNull();
});

it('keeps one subscription set across route changes and masks the prior chat while loading', async () => {
  let finishC2: (value: ChatView) => void = () => undefined;
  const pendingC2 = new Promise<ChatView>((resolve) => {
    finishC2 = resolve;
  });
  const initial = view([msg('u1', 'user', 'First'), msg('a1', 'assistant', 'Old answer')]);
  const second = {
    ...view([
      msg('u2', 'user', 'Second', { chatId: 'c2' }),
      msg('a2', 'assistant', 'New answer', { chatId: 'c2', parentId: 'u2' }),
    ]),
    chat: { ...initial.chat, id: 'c2' },
  };
  const subscribed = { delta: vi.fn(), tool: vi.fn(), state: vi.fn() };
  install(async () => initial, {
    getChat: vi.fn((id: string) => (id === 'c2' ? pendingC2 : Promise.resolve(initial))),
    onChatDelta: (cb: (e: ChatDeltaEvent) => void) => {
      subscribed.delta();
      listeners.delta = cb;
      return () => undefined;
    },
    onChatTool: (cb: (e: ChatToolEvent) => void) => {
      subscribed.tool();
      listeners.tool = cb;
      return () => undefined;
    },
    onChatState: (cb: (e: ChatStateEvent) => void) => {
      subscribed.state();
      listeners.state = cb;
      return () => undefined;
    },
  });
  await render('/ask/c1');
  expect(host.textContent).toContain('Old answer');
  await go('/ask/c2');
  expect(host.textContent).not.toContain('Old answer');
  await act(async () => {
    listeners.delta!({ chatId: 'c1', messageId: 'a1', offset: 10, text: ' stale', seq: 1 });
  });
  expect(host.textContent).not.toContain('stale');
  await act(async () => {
    finishC2(second);
    await pendingC2;
  });
  expect(host.textContent).toContain('New answer');
  expect(Object.values(subscribed).map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1]);
});

it('guards a rapid duplicate Send and ignores its late result after leaving the route', async () => {
  let finishSend: (value: { chatId: string; userMessageId: string; assistantMessageId: string }) => void = () =>
    undefined;
  const pendingSend = new Promise<{ chatId: string; userMessageId: string; assistantMessageId: string }>((resolve) => {
    finishSend = resolve;
  });
  const current = { ...view([msg('u2', 'user', 'Other', { chatId: 'c2' })]), chat: { ...view([]).chat, id: 'c2' } };
  const brief = install(async () => current, { askSend: vi.fn(() => pendingSend) });
  await render('/ask');
  await typeQuestion('Where?');
  await act(async () => {
    (byId('ask-send') as HTMLButtonElement).click();
    (byId('ask-send') as HTMLButtonElement).click();
  });
  expect(brief.askSend).toHaveBeenCalledTimes(1);
  await go('/ask/c2');
  await act(async () => {
    finishSend({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' });
    await pendingSend;
  });
  expect(host.textContent).toContain('Other');
  expect(host.textContent).not.toContain('Where?');
});

it('lets a pending branch switch finish despite a delta on the old branch', async () => {
  let finishSwitch: (value: ChatView) => void = () => undefined;
  let finishBackground: (value: ChatView) => void = () => undefined;
  const pendingSwitch = new Promise<ChatView>((resolve) => {
    finishSwitch = resolve;
  });
  const pendingBackground = new Promise<ChatView>((resolve) => {
    finishBackground = resolve;
  });
  const first = view([
    msg('u1', 'user', 'Question'),
    msg('a1', 'assistant', 'Older', { siblingCount: 2, siblingIndex: 0 }),
  ]);
  const background = vi.fn(() => pendingBackground);
  const brief = install(async () => first, {
    switchBranch: vi.fn(() => pendingSwitch),
    backgroundReads: { getChat: background },
  });
  await render('/ask/c1');
  await act(async () => {
    (host.querySelector('[aria-label="Next answer"]') as HTMLButtonElement).click();
  });
  expect(brief.switchBranch).toHaveBeenCalledTimes(1);
  await act(async () => listeners.tool!({ chatId: 'c1', messageId: 'a1', seq: 1, toolCall: call('tool', 'ok') }));
  expect(background).toHaveBeenCalledTimes(1);
  await act(async () => {
    listeners.delta!({ chatId: 'c1', messageId: 'a1', offset: 5, text: ' delta', seq: 2 });
  });
  await act(async () => {
    finishSwitch(view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Switched')]));
    await pendingSwitch;
  });
  expect(host.textContent).toContain('Switched');
  expect(host.textContent).not.toContain('Older delta');
  await act(async () => finishBackground(first));
  expect(host.textContent).toContain('Switched');
  expect(host.textContent).not.toContain('Older delta');
});

it('reports Stop failure on the current chat and blocks duplicate Regenerate requests', async () => {
  const streaming = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Part', { status: 'streaming' })]);
  const stopFailure = vi.fn(async () => {
    throw new Error('Could not stop');
  });
  const brief = install(async () => streaming, { askCancel: stopFailure });
  await render('/ask/c1');
  await act(async () => {
    (byId('ask-stop') as HTMLButtonElement).click();
    await Promise.resolve();
  });
  expect(byId('ask-error')?.textContent).toContain('Could not stop');

  let finishRegenerate: (value: unknown) => void = () => undefined;
  const pendingRegenerate = new Promise((resolve) => {
    finishRegenerate = resolve;
  });
  await act(async () => {
    listeners.state!({ chatId: 'c1', message: msg('a1', 'assistant', 'Done'), seq: 2 });
  });
  brief.askRegenerate = vi.fn(() => pendingRegenerate);
  await act(async () => {
    (byId('ask-regenerate') as HTMLButtonElement).click();
    (byId('ask-regenerate') as HTMLButtonElement).click();
  });
  expect(brief.askRegenerate).toHaveBeenCalledTimes(1);
  await act(async () => {
    finishRegenerate(undefined);
    await pendingRegenerate;
  });
});

it('reconciles a delta received while the initial live chat read is pending', async () => {
  let finishRead: (value: ChatView) => void = () => undefined;
  const pendingRead = new Promise<ChatView>((resolve) => {
    finishRead = resolve;
  });
  install(() => pendingRead);
  await render('/ask/c1');
  await act(async () => {
    listeners.delta!({ chatId: 'c1', messageId: 'a1', offset: 0, text: 'Live text', seq: 1 });
  });
  await act(async () => {
    finishRead(view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', '', { status: 'streaming' })]));
    await pendingRead;
  });
  expect(host.textContent).toContain('Live text');
});

it('refetches finished tool copies after deltas invalidate the first post-tool read', async () => {
  let finishRead: (value: ChatView) => void = () => undefined;
  const pendingRead = new Promise<ChatView>((resolve) => {
    finishRead = resolve;
  });
  const streaming = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Part', { status: 'streaming' })]);
  const copy: ContextItem = {
    id: 'copy-1',
    chatId: 'c1',
    messageId: 'a1',
    contentId: 'gmail:1',
    origin: 'retrieval',
    attachedAt: NOW,
    sourceRemoved: false,
    toolCallId: 't1',
    sentAs: 'snippet',
    entry: {
      contentId: 'gmail:1',
      source: 'gmail',
      context: 'personal',
      timestamp: NOW,
      title: 'Saved tool source',
      threadId: null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: 'Evidence',
    },
  };
  const completed = {
    ...view(
      [msg('u1', 'user', 'Question'), msg('a1', 'assistant', 'Part more', { status: 'complete' })],
      [call('t1', 'ok')],
    ),
    items: [copy],
  };
  const getChat = vi
    .fn()
    .mockResolvedValueOnce(streaming)
    .mockImplementationOnce(() => pendingRead)
    .mockResolvedValue(completed);
  install(() => Promise.resolve(streaming), { getChat });
  await render('/ask/c1');
  await act(async () => {
    listeners.tool!({ chatId: 'c1', messageId: 'a1', toolCall: call('t1', 'ok'), seq: 1 });
  });
  await act(async () => {
    listeners.delta!({ chatId: 'c1', messageId: 'a1', offset: 4, text: ' more', seq: 2 });
  });
  await act(async () => {
    listeners.state!({ chatId: 'c1', message: msg('a1', 'assistant', 'Part more', { status: 'complete' }), seq: 3 });
    await Promise.resolve();
  });
  expect(getChat).toHaveBeenCalledTimes(3);
  await act(async () => {
    finishRead(streaming);
    await pendingRead;
  });
  expect(host.textContent).toContain('Part more');
  expect(host.querySelector('.brief-ask__answer-details')?.textContent).toContain('Read 1 record across Gmail');
});

it('prefills a draft carried with a retired Files view without sending, and opens the chat on Send', async () => {
  const brief = install(async () =>
    view([msg('u1', 'user', 'Find it'), msg('a1', 'assistant', '', { status: 'streaming' })]),
  );
  await render({ pathname: '/ask', search: '?view=files', state: { draft: 'Find the current file' } });
  expect((byId('ask-question') as HTMLTextAreaElement).value).toBe('Find the current file');
  expect(routeText).toBe('/ask');
  expect(brief.askSend).not.toHaveBeenCalled();
  await act(async () => {
    (byId('ask-send') as HTMLButtonElement).click();
    await Promise.resolve();
  });
  expect(brief.askSend).toHaveBeenCalledTimes(1);
  expect(routeText).toBe('/ask/c1');
});

it('opens a retired Files view address as the same chat, sending nothing and subscribing once', async () => {
  const subscribed = { delta: vi.fn(), tool: vi.fn(), state: vi.fn() };
  const saved = view([msg('u1', 'user', 'Existing question'), msg('a1', 'assistant', 'Saved answer')]);
  const brief = install(async () => saved, {
    onChatDelta: (cb: (e: ChatDeltaEvent) => void) => {
      subscribed.delta();
      listeners.delta = cb;
      return () => undefined;
    },
    onChatTool: (cb: (e: ChatToolEvent) => void) => {
      subscribed.tool();
      listeners.tool = cb;
      return () => undefined;
    },
    onChatState: (cb: (e: ChatStateEvent) => void) => {
      subscribed.state();
      listeners.state = cb;
      return () => undefined;
    },
  });
  await render('/ask/c1?view=files');
  expect(routeText).toBe('/ask/c1');
  expect(host.querySelector('h1')?.textContent).toBe('Existing question');
  expect(host.textContent).toContain('Saved answer');
  expect(host.textContent).not.toContain('File analysis');
  expect(host.textContent).not.toContain('Not in Brief yet');
  expect(brief.askSend).not.toHaveBeenCalled();
  expect(Object.values(subscribed).map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1]);
});

it('uses the actual saved question and evidence in the Topic composition without sending a draft', async () => {
  const saved = {
    ...view([msg('u1', 'user', 'What changed with Anna?'), msg('a1', 'assistant', 'Anna sent a revised note.')]),
    items: [
      {
        id: 'copy-1',
        chatId: 'c1',
        messageId: 'a1',
        contentId: 'gmail:1',
        origin: 'retrieval',
        attachedAt: NOW,
        sourceRemoved: false,
        toolCallId: 't1',
        sentAs: 'snippet',
        entry: {
          contentId: 'gmail:1',
          source: 'gmail',
          context: 'personal',
          timestamp: NOW,
          title: 'Revised note',
          threadId: null,
          bodyStatus: 'ok',
          deepLink: null,
          participants: [],
          metadataLines: [],
          topics: [],
          bodyMd: 'The revised terms arrived yesterday.',
        },
      } satisfies ContextItem,
    ],
  };
  const brief = install(async () => saved);
  await render('/ask/c1');
  expect(host.querySelector('.brief-ask__header h1')?.textContent).toBe('What changed with Anna?');
  // The scope line names what the model read and when it was asked (polish-manuscript-red-screens).
  expect(host.querySelector('.brief-ask__header p')?.textContent).toBe(ASK_COPY.scope);
  expect(host.querySelector('.brief-ask__rail')).toBeNull();
  // The send control is an ink square named by its action.
  expect(host.querySelector('[data-testid="ask-send"]')?.getAttribute('aria-label')).toBe('Ask');
  expect(host.querySelectorAll('.ask-question')).toHaveLength(0);
  const detail = host.querySelector<HTMLDetailsElement>('.brief-ask__answer-details')!;
  await act(async () => {
    detail.querySelector('summary')!.click();
  });
  expect(detail.open).toBe(true);
  expect(detail.textContent).toContain('Read 1 record across Gmail');
  expect(detail.textContent).toContain('1 source copy is retained');
  // The Reply draft section is gone from Ask.
  expect(host.querySelector('[aria-label="Reply drafts"]')).toBeNull();
  expect(brief.askSend).not.toHaveBeenCalled();
});

it('formats sequential Markdown/citation deltas, late maps and saved replay without new sends or subscriptions', async () => {
  const initial = view([msg('u1', 'user', 'Question'), msg('a1', 'assistant', '', { status: 'streaming' })]);
  const copy: ContextItem = {
    id: 'copy',
    chatId: 'c1',
    messageId: 'a1',
    contentId: 'gmail:1',
    origin: 'retrieval',
    attachedAt: NOW,
    sourceRemoved: false,
    toolCallId: 't1',
    sentAs: 'whole',
    entry: {
      contentId: 'gmail:1',
      source: 'gmail',
      context: 'work',
      timestamp: NOW,
      title: 'Frozen evidence',
      threadId: null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: '# Evidence',
    },
  };
  let current = initial;
  const subscriptions = { delta: vi.fn(), tool: vi.fn(), state: vi.fn() };
  const brief = install(async () => current, {
    onChatDelta: (cb: (e: ChatDeltaEvent) => void) => {
      subscriptions.delta();
      listeners.delta = cb;
      return () => undefined;
    },
    onChatTool: (cb: (e: ChatToolEvent) => void) => {
      subscriptions.tool();
      listeners.tool = cb;
      return () => undefined;
    },
    onChatState: (cb: (e: ChatStateEvent) => void) => {
      subscriptions.state();
      listeners.state = cb;
      return () => undefined;
    },
  });
  await render('/ask/c1');
  let content = '';
  let seq = 0;
  for (const delta of ['## Ready\n\n**bo', 'ld**\n\n| A | B |\n| --- | --- |\n| x | {{ci', 'te:content:gmail:1}} |']) {
    const offset = content.length;
    content += delta;
    await act(async () => listeners.delta!({ chatId: 'c1', messageId: 'a1', offset, text: delta, seq: ++seq }));
    expect(host.querySelector('.ask-answer__text h2')?.textContent).toBe('Ready');
    expect(byId('ask-stop')).toBeTruthy();
  }
  expect(host.querySelector('table')?.textContent).toContain('{{cite:content:gmail:1}}');
  current = {
    ...view(
      [msg('u1', 'user', 'Question'), msg('a1', 'assistant', content, { status: 'streaming' })],
      [call('t1', 'ok')],
    ),
    items: [copy],
  };
  await act(async () => listeners.tool!({ chatId: 'c1', messageId: 'a1', toolCall: call('t1', 'ok'), seq: ++seq }));
  expect(host.querySelector('td .citation-chip')?.getAttribute('href')).toBe('/ask/c1?thread=copy');
  const complete = msg('a1', 'assistant', content);
  current = {
    ...current,
    messages: [msg('u1', 'user', 'Question'), complete],
    chat: { ...current.chat, streaming: false },
  };
  await act(async () => listeners.state!({ chatId: 'c1', message: complete, seq: ++seq }));
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  await act(async () => {
    (byId('ask-copy') as HTMLButtonElement).click();
  });
  expect(writeText).toHaveBeenCalledWith(copyText(complete, new Map([['content:gmail:1', 'Frozen evidence']])));
  expect(writeText.mock.calls[0]?.[0]).toContain('**bold**');
  await go('/ask/c1?view=files');
  expect(routeText).toBe('/ask/c1');
  expect(host.querySelector('td .citation-chip')).toBeTruthy();
  expect(brief.askSend).not.toHaveBeenCalled();
  expect(Object.values(subscriptions).map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1]);
  await go('/ask');
  await go('/ask/c1');
  expect(host.querySelector('.ask-answer__text h2')?.textContent).toBe('Ready');
  expect(host.querySelector('td .citation-chip')).toBeTruthy();
  expect(brief.askSend).not.toHaveBeenCalled();
});

// Value: protects=UAT-K03 IME variant, Enter that confirms an input-method composition never sends; fails_when=the composer drops its isComposing check; why_new=complete-uat-ws06-ask-sessions characterization (no test pinned it); seam=AskPage composer keydown
it('Enter during IME composition sends nothing', async () => {
  const api = install(async () => null, {
    getLlmSettings: async () => settingsFor('ollama'),
    getAskBackendReadiness: async () => ({ anthropic: true, llmapi: true }),
    getOllamaCatalog: async () => OLLAMA_RUNNING,
  });
  await render('/ask');
  await settle();
  await typeQuestion('にほん');
  const input = byId('ask-question') as HTMLTextAreaElement;
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }));
  });
  expect(api.askSend).not.toHaveBeenCalled();
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(api.askSend).toHaveBeenCalledTimes(1);
});

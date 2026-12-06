// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from './brief.js';
import {
  NavigationHistoryProvider,
  useNavigationHistory,
  useNavigationVisitStore,
} from './navigationHistoryContext.js';
import { useAskSession } from './useAskSession.js';
import { ASK_VISIT_SLOT, type AskNavigationSnapshot } from './askNavigationState.js';
import { ASK_KEY_MISSING_TEXT } from '../../../shared/web/askBackends.js';

let host: HTMLDivElement;
let root: Root;
let session: ReturnType<typeof useAskSession>;
let history: ReturnType<typeof useNavigationHistory>;
let store: ReturnType<typeof useNavigationVisitStore>;
let pathname = '';
let routeState: unknown;

function NavigationProbe(): null {
  history = useNavigationHistory();
  store = useNavigationVisitStore();
  pathname = useLocation().pathname;
  routeState = useLocation().state;
  return null;
}

function AskProbe(): null {
  session = useAskSession();
  return null;
}

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

function install(send = vi.fn(async () => ({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' }))) {
  const api = {
    getChat: vi.fn(async () => null),
    askSend: send,
    onChatDelta: () => () => undefined,
    onChatTool: () => () => undefined,
    onChatState: () => () => undefined,
  };
  setBriefForTests(api);
  return api;
}

async function render(entry: string | { pathname: string; state: Record<string, unknown> } = '/ask'): Promise<void> {
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [entry] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(NavigationProbe),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/ask', element: React.createElement(AskProbe) }),
            React.createElement(Route, { path: '/ask/:chatId', element: React.createElement(AskProbe) }),
            React.createElement(Route, { path: '/content/:id', element: React.createElement('p', null, 'Record') }),
          ),
        ),
      ),
    );
  });
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

it('restores an unsent draft through full Ask unmount, Back and Forward without sending', async () => {
  const api = install();
  await render();
  await act(async () => session.setQuestion('Unsent follow-up'));
  await act(async () => history.navigate('/content/one', { intent: 'drilldown' }));
  expect(pathname).toBe('/content/one');
  await act(async () => history.go(-1));
  expect(session.question).toBe('Unsent follow-up');
  await act(async () => history.go(1));
  await act(async () => history.go(-1));
  expect(session.question).toBe('Unsent follow-up');
  expect(api.askSend).not.toHaveBeenCalled();
});

it('consumes a route draft once while keeping unrelated route state', async () => {
  const api = install();
  await render({ pathname: '/ask', state: { draft: 'From Search', searchGroup: 'mail' } });
  expect(session.question).toBe('From Search');
  expect(routeState).toMatchObject({ searchGroup: 'mail' });
  expect(routeState).not.toHaveProperty('draft');
  await act(async () => history.navigate('/content/one', { intent: 'drilldown' }));
  await act(async () => history.go(-1));
  expect(session.question).toBe('From Search');
  expect(api.askSend).not.toHaveBeenCalled();
});

it('canonicalizes an accepted first send on its held visit after departure without stealing the active record', async () => {
  const pending = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  const api = install(vi.fn(() => pending.promise));
  await render();
  const origin = history.visitId;
  await act(async () => session.setQuestion('Where?'));
  await act(async () => session.send());
  expect(api.askSend).toHaveBeenCalledTimes(1);
  await act(async () => history.navigate('/content/one', { intent: 'drilldown' }));
  await act(async () => pending.resolve({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' }));
  expect(pathname).toBe('/content/one');
  expect(store.get<AskNavigationSnapshot>(origin, ASK_VISIT_SLOT)?.draft).toBe('');
  await act(async () => history.go(-1));
  expect(pathname).toBe('/ask/c1');
  expect(session.question).toBe('');
  expect(api.askSend).toHaveBeenCalledTimes(1);
});

it('canonicalizes the same active visit if the user returns before acknowledgement', async () => {
  const pending = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  const api = install(vi.fn(() => pending.promise));
  await render();
  const origin = history.visitId;
  await act(async () => session.setQuestion('Where?'));
  await act(async () => session.send());
  await act(async () => history.navigate('/content/one', { intent: 'drilldown' }));
  await act(async () => history.go(-1));
  expect(session.question).toBe('Where?');
  await act(async () => pending.resolve({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' }));
  expect(pathname).toBe('/ask/c1');
  expect(history.visitId).toBe(origin);
  expect(api.askSend).toHaveBeenCalledTimes(1);
});

it('retains a rejected draft and a newer revision with identical text after an old acknowledgement', async () => {
  const pending = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  install(vi.fn(() => pending.promise));
  await render();
  await act(async () => session.setQuestion('Where?'));
  await act(async () => session.send());
  await act(async () => session.setQuestion('Where?'));
  await act(async () => pending.resolve({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' }));
  expect(session.question).toBe('Where?');

  await act(async () => history.navigate('/ask', { intent: 'root' }));
  const rejected = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  install(vi.fn(() => rejected.promise));
  await act(async () => session.setQuestion('Keep this'));
  await act(async () => session.send());
  await act(async () => rejected.reject(new Error('offline')));
  expect(session.question).toBe('Keep this');
});

// Value: protects=REV-24 in the session owner, a missing-key refusal keeps the typed draft and shows the guidance, not the raw code; fails_when=the draft is cleared or the error reads ask-key-missing-*; why_new=GAP-11; seam=useAskSession.send catch
it('a missing-key refusal keeps the draft and exposes the guidance', async () => {
  install(
    vi.fn(async () => {
      throw new Error(
        "Error invoking remote method 'brief:askSend': AskBackendUnconfiguredError: ask-key-missing-anthropic",
      );
    }),
  );
  await render();
  await act(async () => session.setQuestion('Keep me'));
  await act(async () => session.send());
  expect(session.question).toBe('Keep me');
  expect(session.error).toBe(ASK_KEY_MISSING_TEXT.anthropic);
});

it('does not resurrect a visit removed by a root switch when its send completes', async () => {
  const pending = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  install(vi.fn(() => pending.promise));
  await render();
  const origin = history.visitId;
  await act(async () => session.setQuestion('Where?'));
  await act(async () => session.send());
  await act(async () => history.navigate('/content/one', { intent: 'root' }));
  await act(async () => pending.resolve({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' }));
  expect(pathname).toBe('/content/one');
  expect(store.get(origin, ASK_VISIT_SLOT)).toBeUndefined();
  expect(history.back).toBeNull();
});

// Value: protects=an Ask view open in another window drops purged evidence at once and no older read restores it,
// while generated answers stay byte-identical; fails_when=the session waits for its next read, or a late getChat reply
// overwrites the dropped copy; seam=bridge fake with a captured onSourceEvidencePurged listener and deferred reads.
it('drops evidence deleted from Brief in another window at once, keeps the answer text, and ignores a late older read', async () => {
  const view = (purged: boolean) =>
    ({
      chat: { id: 'c1', title: 'Q', titleIsCustom: false, draft: '', viewAnchorMessageId: null, headMessageId: 'a1' },
      messages: [
        { id: 'u1', role: 'user', content: 'What did Ana say?' },
        { id: 'a1', role: 'assistant', content: 'Ana said “quokka plans” [1].', status: 'complete' },
      ],
      items: [
        {
          id: 'i1',
          chatId: 'c1',
          messageId: 'u1',
          contentId: 'gmail:r1',
          reference: { kind: 'source', source: 'gmail', accountId: 'acc', recordId: 'gmail:r1' },
          entry: {
            contentId: 'gmail:r1',
            source: 'gmail',
            context: 'work',
            timestamp: purged ? null : 5,
            title: purged ? null : 'Retained subject',
            threadId: null,
            bodyStatus: 'ok',
            deepLink: null,
            participants: [],
            metadataLines: [],
            topics: [],
            bodyMd: purged ? '' : 'quokka plans in full',
          },
          origin: 'retrieval',
          attachedAt: 1,
          sourceRemoved: false,
          toolCallId: 't1',
          sentAs: 'whole',
          ...(purged ? { lifecycle: 'deleted-from-brief' } : {}),
        },
      ],
      toolCalls: [
        {
          id: 't1',
          messageId: 'a1',
          seq: 0,
          name: 'get_record',
          arguments: {},
          status: 'ok',
          error: null,
          resultText: purged ? '{"id":"gmail:r1","deletedFromBrief":true}' : '{"id":"gmail:r1","body":"quokka plans"}',
          recordIds: ['gmail:r1'],
          ...(purged ? { purgedRecordIds: ['gmail:r1'] } : {}),
          startedAt: 0,
          finishedAt: 1,
        },
      ],
    }) as never;
  let purge!: (change: { recordIds: string[]; accountIds: string[] }) => void;
  let tool!: (event: unknown) => void;
  const late = deferred<unknown>();
  const reread = deferred<unknown>();
  const reads = [Promise.resolve(view(false)), late.promise, reread.promise];
  const getChat = vi.fn(() => reads.shift()!);
  setBriefForTests({
    getChat,
    backgroundReads: { getChat },
    onChatDelta: () => () => undefined,
    onChatTool: (cb: typeof tool) => {
      tool = cb;
      return () => undefined;
    },
    onChatState: () => () => undefined,
    onSourceEvidencePurged: (cb: typeof purge) => {
      purge = cb;
      return () => undefined;
    },
  });
  await render('/ask/c1');
  expect(session.chat?.items[0]?.entry.bodyMd).toBe('quokka plans in full');
  const answer = session.chat!.messages[1]!.content;
  // A completed tool event asks for a read before the purge is accepted; its reply will arrive late.
  await act(async () =>
    tool({
      chatId: 'c1',
      messageId: 'a1',
      seq: 9,
      toolCall: { ...(view(false) as { toolCalls: object[] }).toolCalls[0], status: 'ok' },
    }),
  );
  expect(getChat).toHaveBeenCalledTimes(2);
  await act(async () => purge({ recordIds: ['gmail:r1'], accountIds: [] }));
  // At once, before any read: the copy is identity-only and the activity carries no source text.
  const item = session.chat!.items[0]!;
  expect(item.lifecycle).toBe('deleted-from-brief');
  expect(JSON.stringify(item.entry)).not.toContain('quokka');
  expect(item.entry.title).toBeNull();
  expect(session.chat!.toolCalls[0]).toMatchObject({ resultText: null, purgedRecordIds: ['gmail:r1'] });
  expect(session.chat!.messages[1]!.content).toBe(answer);
  // The re-read lands; then an older read issued before the purge resolves late and must not restore anything.
  await act(async () => reread.resolve(view(true)));
  await act(async () => late.resolve(view(false)));
  expect(JSON.stringify(session.chat)).not.toContain('quokka plans in full');
  expect(session.chat!.messages[1]!.content).toBe(answer);
});

// Value: protects=BUG-013 (complete-uat-ws06-ask-sessions, found by e2e/ask-branches), events for an answer the loaded
// view does not hold yet are kept for the re-read instead of being dropped as another branch; fails_when=a regenerated
// or follow-up answer stays empty and streaming after it completed in main; why_new=the e2e race reproduced 1 in 6; seam=useAskSession event handling + loadChat
it('a regenerated answer that finishes before its re-read lands is shown complete, not stuck streaming', async () => {
  const listeners: {
    delta?: (event: unknown) => void;
    state?: (event: unknown) => void;
  } = {};
  const message = (
    id: string,
    role: 'user' | 'assistant',
    content: string,
    status = 'complete',
    parentId: string | null = null,
  ) => ({
    id,
    chatId: 'c1',
    parentId,
    role,
    content,
    status,
    createdAt: 1,
    siblingIndex: id === 'a2' ? 1 : 0,
    siblingCount: id === 'a1' || id === 'a2' ? 2 : 1,
    provider: null,
    modelId: null,
    tier: null,
    downgradeReason: null,
    finish: null,
    notice: null,
    error: null,
    citationsRemoved: false,
    usage: null,
  });
  const viewWith = (answer: ReturnType<typeof message>) => ({
    chat: { id: 'c1', title: 'Q', createdAt: 1, lastActiveAt: 1, headMessageId: answer.id },
    messages: [message('u1', 'user', 'Q'), answer],
    items: [],
    toolCalls: [],
  });
  const reread = deferred<ReturnType<typeof viewWith>>();
  const getChat = vi
    .fn()
    // Any read after main finished the answer sees it complete.
    .mockResolvedValue(viewWith(message('a2', 'assistant', 'Second', 'complete', 'u1')))
    .mockResolvedValueOnce(viewWith(message('a1', 'assistant', 'First', 'complete', 'u1')))
    .mockImplementationOnce(() => reread.promise);
  setBriefForTests({
    getChat,
    askSend: vi.fn(),
    askRegenerate: vi.fn(async () => ({ assistantMessageId: 'a2' })),
    onChatDelta: (cb: (event: unknown) => void) => {
      listeners.delta = cb;
      return () => undefined;
    },
    onChatTool: () => () => undefined,
    onChatState: (cb: (event: unknown) => void) => {
      listeners.state = cb;
      return () => undefined;
    },
  });
  await render('/ask/c1');
  expect(session.chat?.messages.at(-1)?.content).toBe('First');
  await act(async () => session.regenerate('u1'));
  // Main streams and finishes the new answer while the re-read is still on its way.
  await act(async () => {
    listeners.delta!({ chatId: 'c1', messageId: 'a2', offset: 0, text: 'Second', seq: 1 });
    listeners.state!({ chatId: 'c1', message: message('a2', 'assistant', 'Second', 'complete', 'u1'), seq: 2 });
  });
  // The re-read was taken before the answer finished.
  await act(async () => reread.resolve(viewWith(message('a2', 'assistant', '', 'streaming', 'u1'))));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  const shown = session.chat?.messages.find((m) => m.id === 'a2');
  expect(shown).toMatchObject({ status: 'complete', content: 'Second' });
});

let embedded: ReturnType<typeof useAskSession>;
let created: string[] = [];

/** A host that owns its chat, as the Contact pane does (D145). */
function EmbeddedProbe(): null {
  const { id = '' } = useParams<{ id: string }>();
  const [chatId, setChatId] = React.useState<string | undefined>(undefined);
  embedded = useAskSession({
    chatId,
    slot: `contact-ask:${id}`,
    contactId: id,
    onCreated: (id) => {
      created.push(id);
      setChatId(id);
    },
  });
  return null;
}

async function renderEmbedded(withAsk = false): Promise<void> {
  created = [];
  const page = (): React.ReactElement =>
    React.createElement(
      React.Fragment,
      null,
      React.createElement(EmbeddedProbe),
      withAsk ? React.createElement(AskProbe) : null,
    );
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contacts/p1'] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(NavigationProbe),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/contacts/:id', element: React.createElement(page) }),
            React.createElement(Route, { path: '/content/:id', element: React.createElement('p', null, 'Record') }),
          ),
        ),
      ),
    );
  });
}

// Value: protects=D145, the Contact pane's first send stays on the Contact page and hands the new chat to its host;
// fails_when=the hook renames the visit to /ask/:chatId or navigates; seam=useAskSession options.onCreated
it('embedded first send calls onCreated and does not navigate', async () => {
  const api = install();
  await renderEmbedded();
  const origin = history.visitId;
  await act(async () => embedded.setQuestion('What did Jonas say?'));
  await act(async () => embedded.send());
  expect(api.askSend).toHaveBeenCalledTimes(1);
  expect(created).toEqual(['c1']);
  expect(pathname).toBe('/contacts/p1');
  expect(history.visitId).toBe(origin);
  expect(embedded.question).toBe('');
});

// Value: protects=D146, only a first send carries the Contact id (main refuses it with a chat id); fails_when=the
// first send omits contactId or a follow-up repeats it; seam=useAskSession.send askSend arguments
it('embedded first send passes contactId', async () => {
  const api = install();
  await renderEmbedded();
  await act(async () => embedded.setQuestion('First'));
  await act(async () => embedded.send());
  expect(api.askSend).toHaveBeenLastCalledWith({
    chatId: null,
    parentMessageId: null,
    question: 'First',
    contactId: 'p1',
  });
  await act(async () => embedded.setQuestion('Follow-up'));
  await act(async () => embedded.send());
  expect(api.askSend).toHaveBeenCalledTimes(2);
  expect(api.askSend).toHaveBeenLastCalledWith({ chatId: 'c1', parentMessageId: null, question: 'Follow-up' });
});

// Value: protects=CLAUDE.md "a delayed first-send acknowledgement cannot move the active screen" for an embedded host;
// fails_when=a first send on one Contact resolves after a drill-down to another Contact on the same mounted page and
// hands its chat to that pane; seam=useAskSession.send acknowledgement ownership checks
it('a late embedded first send after a drill-down to another Contact does not reach the new pane', async () => {
  const pending = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  const api = install(vi.fn(() => pending.promise));
  await renderEmbedded();
  const origin = history.visitId;
  await act(async () => embedded.setQuestion('About Jonas'));
  await act(async () => embedded.send());
  await act(async () => history.navigate('/contacts/p2', { intent: 'drilldown' }));
  expect(history.visitId).not.toBe(origin);
  await act(async () => pending.resolve({ chatId: 'c1', userMessageId: 'u1', assistantMessageId: 'a1' }));
  expect(created).toEqual([]);
  expect(pathname).toBe('/contacts/p2');
  expect(embedded.question).toBe('');
  expect(store.get<AskNavigationSnapshot>(origin, 'contact-ask:p1')).toMatchObject({ chatId: 'c1', draft: '' });
  expect(store.get<AskNavigationSnapshot>(history.visitId, 'contact-ask:p2')?.chatId).toBeNull();
  expect(api.askSend).toHaveBeenCalledTimes(1);
});

// Value: protects=one send in flight per pane, a send left behind on another Contact settles alone; fails_when=p1's
// late reply clears p2's busy state (a second send could create a second chat) or shows p1's error in p2's pane;
// seam=useAskSession routeEpoch on a slot change
it("another Contact's late send neither frees nor fails the new pane's send", async () => {
  const first = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  const second = deferred<{ chatId: string; userMessageId: string; assistantMessageId: string }>();
  const api = install(
    vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise),
  );
  await renderEmbedded();
  await act(async () => embedded.setQuestion('About Jonas'));
  await act(async () => embedded.send());
  await act(async () => history.navigate('/contacts/p2', { intent: 'drilldown' }));
  await act(async () => embedded.setQuestion('About Ana'));
  await act(async () => embedded.send());
  expect(api.askSend).toHaveBeenCalledTimes(2);
  expect(api.askSend).toHaveBeenLastCalledWith(expect.objectContaining({ contactId: 'p2', chatId: null }));
  await act(async () => first.reject(new Error('offline')));
  expect(embedded.busy).toBe(true);
  expect(embedded.error).toBeNull();
  await act(async () => embedded.send());
  expect(api.askSend).toHaveBeenCalledTimes(2);
  await act(async () => second.resolve({ chatId: 'c2', userMessageId: 'u2', assistantMessageId: 'a2' }));
  expect(embedded.busy).toBe(false);
  expect(created).toEqual(['c2']);
});

// Value: protects=the spec's "Navigation keeps the pane's work", a pane draft lives in its own visit slot and comes
// back through Back without touching Ask's; fails_when=slots collide or the pane draft is lost; seam=visit store slots
it('separate slots keep separate drafts', async () => {
  const api = install();
  await renderEmbedded(true);
  const origin = history.visitId;
  await act(async () => embedded.setQuestion('About Jonas'));
  await act(async () => session.setQuestion('About everything'));
  expect(store.get<AskNavigationSnapshot>(origin, 'contact-ask:p1')?.draft).toBe('About Jonas');
  expect(store.get<AskNavigationSnapshot>(origin, ASK_VISIT_SLOT)?.draft).toBe('About everything');
  await act(async () => history.navigate('/content/one', { intent: 'drilldown' }));
  await act(async () => history.go(-1));
  expect(embedded.question).toBe('About Jonas');
  expect(session.question).toBe('About everything');
  expect(api.askSend).not.toHaveBeenCalled();
});

// Value: protects=BUG-013 follow-up (review), a buffered streaming state replayed onto a fresher read never takes a
// finished answer back to streaming; fails_when=replay overwrites a complete row with an older streaming snapshot;
// why_new=the reader's reply can land before main's final state event; seam=applyEvent state branch
it('a buffered streaming state never takes a finished answer back to streaming', async () => {
  const listeners: { state?: (event: unknown) => void } = {};
  const message = (id: string, content: string, status: string) => ({
    id,
    chatId: 'c1',
    parentId: id === 'u1' ? null : 'u1',
    role: id === 'u1' ? 'user' : 'assistant',
    content,
    status,
    createdAt: 1,
    siblingIndex: 0,
    siblingCount: 1,
    provider: null,
    modelId: null,
    tier: null,
    downgradeReason: null,
    finish: null,
    notice: null,
    error: null,
    citationsRemoved: false,
    usage: null,
  });
  const viewWith = (answer: ReturnType<typeof message>) => ({
    chat: { id: 'c1', title: 'Q', createdAt: 1, lastActiveAt: 1, headMessageId: answer.id },
    messages: [message('u1', 'Q', 'complete'), answer],
    items: [],
    toolCalls: [],
  });
  const reread = deferred<ReturnType<typeof viewWith>>();
  setBriefForTests({
    getChat: vi
      .fn()
      .mockResolvedValue(viewWith(message('a2', 'Done', 'complete')))
      .mockResolvedValueOnce(viewWith(message('a1', 'First', 'complete')))
      .mockImplementationOnce(() => reread.promise),
    askSend: vi.fn(),
    askRegenerate: vi.fn(async () => ({ assistantMessageId: 'a2' })),
    onChatDelta: () => () => undefined,
    onChatTool: () => () => undefined,
    onChatState: (cb: (event: unknown) => void) => {
      listeners.state = cb;
      return () => undefined;
    },
  });
  await render('/ask/c1');
  await act(async () => session.regenerate('u1'));
  await act(async () => listeners.state!({ chatId: 'c1', message: message('a2', 'Do', 'streaming'), seq: 1 }));
  // The read lands first, already complete; main's final state event has not arrived yet.
  await act(async () => reread.resolve(viewWith(message('a2', 'Done', 'complete'))));
  expect(session.chat?.messages.find((m) => m.id === 'a2')).toMatchObject({ status: 'complete', content: 'Done' });
});

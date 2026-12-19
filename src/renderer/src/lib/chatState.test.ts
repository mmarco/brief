// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Link } from 'react-router-dom';
import { ChatStateProvider, chatRouteMode, useChatState } from './chatState';
import type { ChatLocalChange } from '../../../shared/web/chat';
import { brief, setBriefForTests } from './brief.js';
let root: Root | undefined, container: HTMLDivElement | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  container?.remove();
  vi.useRealTimers();
});
it('forces only Chat/Ask routes, leaving shared routes on the remembered lower mode', () => {
  expect(chatRouteMode('/chat/conversation/account/C1')).toBe('chat');
  expect(chatRouteMode('/ask/session/sources/record')).toBe('brief');
  expect(chatRouteMode('/search')).toBeNull();
  expect(chatRouteMode('/contacts')).toBeNull();
});
it('owns one local subscription, rejects stale sequences and coalesces catch-up reload hints', async () => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let listener: (change: ChatLocalChange) => void = () => {},
    active = 0;
  const summaries = vi.fn(async () => []);
  setBriefForTests({
    chatNavigation: async () => ({ mode: 'brief', sources: ['whatsapp'], accountIds: [], hiddenAccountIds: [] }),
    setChatNavigation: async (state: object) => ({ ...state, accountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: (fn: typeof listener) => {
      listener = fn;
      active++;
      return () => {
        active--;
      };
    },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    inspectionSummaries: summaries,
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  function Probe() {
    const state = useChatState();
    return React.createElement(
      React.Fragment,
      null,
      React.createElement('p', null, `${state.mode}:${state.revision}:${state.navigation.sources.join(',')}`),
      React.createElement(Link, { to: '/chat' }, 'Chat'),
    );
  }
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/search?q=app-wide'] },
        React.createElement(ChatStateProvider, null, React.createElement(Probe)),
      ),
    );
  });
  expect(active).toBe(1);
  expect(container.querySelector('p')!.textContent).toBe('brief:0:whatsapp');
  expect(summaries).not.toHaveBeenCalled();
  await act(async () => {
    listener({ sequence: 3, kind: 'drafts', accountIds: [] });
    listener({ sequence: 3, kind: 'drafts', accountIds: [] });
    listener({ sequence: 2, kind: 'read', accountIds: [] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(container.querySelector('p')!.textContent).toBe('brief:1:whatsapp');
  expect(summaries).not.toHaveBeenCalled();
  await act(async () => container!.querySelector<HTMLAnchorElement>('a')!.click());
  expect(summaries).toHaveBeenCalledTimes(1);
  expect(active).toBe(1);
  act(() => root!.unmount());
  root = undefined;
  expect(active).toBe(0);
});

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
async function mountState(
  path: string,
  read: () => Promise<import('../../../shared/web/chat').ChatNavigationState>,
  onConnector: (fn: () => void) => void = () => {},
) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // Main answers a choice with the derived read scope (fix-chat-hidden-accounts D2).
  const save = vi.fn(async (choice: import('../../../shared/web/chat').ChatNavigationChoice) => ({
    ...choice,
    accountIds: [] as string[],
  }));
  setBriefForTests({
    chatNavigation: read,
    setChatNavigation: save,
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: () => () => {},
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: (fn: () => void) => {
      onConnector(fn);
      return () => {};
    },
    inspectionSummaries: async () => [],
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  function Probe() {
    const s = useChatState();
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(
        'p',
        {
          'data-error': s.error,
          'data-navigation-mode': s.navigation.mode,
          'data-hidden': s.navigation.hiddenAccountIds.join(','),
        },
        `${s.mode}:${s.ready}:${s.navigation.sources.join(',')}:${s.navigation.accountIds.join(',')}`,
      ),
      React.createElement(
        'button',
        { onClick: () => void s.choose({ mode: 'chat', sources: ['slack'], hiddenAccountIds: ['chosen'] }) },
        'Choose',
      ),
      ...(['chat', 'brief'] as const).map((mode) =>
        React.createElement('button', { key: mode, 'data-select': mode, onClick: () => s.selectMode(mode) }, mode),
      ),
      ...['/chat', '/ask', '/', '/contacts'].map((to) => React.createElement(Link, { to, key: to }, to)),
    );
  }
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        React.createElement(ChatStateProvider, null, React.createElement(Probe)),
      ),
    );
  });
  return save;
}
// complete-uat-ws10-navigation-recovery D4 (REV-23): a launch restores the mode the previous run last showed.
it('the first navigation read adopts the saved mode on a shared route, and later shared routes keep the session mode', async () => {
  const pending = deferred<import('../../../shared/web/chat').ChatNavigationState>();
  const save = await mountState('/', () => pending.promise);
  expect(container!.querySelector('p')!.textContent).toBe('brief:false:slack,teams,whatsapp,imessage:');
  await act(async () =>
    pending.resolve({ mode: 'chat', sources: ['whatsapp'], accountIds: ['saved'], hiddenAccountIds: [] }),
  );
  expect(container!.querySelector('p')!.textContent).toBe('chat:true:whatsapp:saved');
  expect(save).not.toHaveBeenCalled();
  await act(async () => container!.querySelector<HTMLAnchorElement>('a[href="/contacts"]')!.click());
  expect(container!.querySelector('p')!.textContent).toBe('chat:true:whatsapp:saved');
  await act(async () => container!.querySelector<HTMLAnchorElement>('a[href="/ask"]')!.click());
  await act(async () => container!.querySelector<HTMLAnchorElement>('a[href="/"]')!.click());
  expect(container!.querySelector('p')!.textContent).toBe('brief:true:whatsapp:saved');
  // The Ask address left Brief selected, so that is what the next launch restores.
  expect(save).not.toHaveBeenCalled();
});
it('later reads keep the session mode', async () => {
  let local: (change: ChatLocalChange) => void = () => {};
  const read = vi
    .fn()
    .mockResolvedValueOnce({ mode: 'chat', sources: ['whatsapp'], accountIds: [], hiddenAccountIds: [] })
    .mockResolvedValue({ mode: 'brief', sources: ['imessage'], accountIds: [], hiddenAccountIds: [] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setBriefForTests({
    chatNavigation: read,
    setChatNavigation: async (state: object) => ({ ...state, accountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: (fn: typeof local) => {
      local = fn;
      return () => {};
    },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    inspectionSummaries: async () => [],
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  let mode = '';
  function Probe() {
    mode = useChatState().mode;
    return null;
  }
  await act(async () =>
    root!.render(
      React.createElement(MemoryRouter, null, React.createElement(ChatStateProvider, null, React.createElement(Probe))),
    ),
  );
  expect(mode).toBe('chat');
  await act(async () => local({ sequence: 1, kind: 'navigation', accountIds: [] }));
  expect(read).toHaveBeenCalledTimes(2);
  expect(mode).toBe('chat');
});
it('honors explicit Chat during delayed hydration and leaves a pre-hydration scope choice intact', async () => {
  const pending = deferred<import('../../../shared/web/chat').ChatNavigationState>();
  await mountState('/chat/conversation/a/C1', () => pending.promise);
  expect(container!.querySelector('p')!.textContent).toMatch(/^chat:false:/);
  await act(async () => container!.querySelector<HTMLAnchorElement>('a[href="/contacts"]')!.click());
  expect(container!.querySelector('p')!.textContent).toMatch(/^chat:false:/);
  await act(async () => container!.querySelector('button')!.click());
  await act(async () =>
    pending.resolve({ mode: 'brief', sources: ['whatsapp'], accountIds: ['old'], hiddenAccountIds: [] }),
  );
  expect(container!.querySelector('p')!.textContent).toBe('chat:true:slack:');
  expect(container!.querySelector('p')!.getAttribute('data-hidden')).toBe('chosen');
});
it('keeps Brief with unavailable preferences and honors an explicit Ask route even when saved mode is Chat', async () => {
  await mountState('/', async () => {
    throw new Error('unavailable');
  });
  expect(container!.querySelector('p')!.textContent).toMatch(/^brief:true:/);
  act(() => root!.unmount());
  root = undefined;
  container!.remove();
  const save = await mountState('/ask/saved', async () => ({
    mode: 'chat',
    sources: [],
    accountIds: [],
    hiddenAccountIds: [],
  }));
  // an /ask or /chat route keeps its own mode, and that is the mode the next launch restores
  expect(container!.querySelector('p')!.textContent).toBe('brief:true::');
  expect(save).not.toHaveBeenCalled();
});
it.each([false, true])(
  'restores a confirmed scope after a rejected save, retaining session mode and error (readback unavailable: %s)',
  async (unavailable) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce({ mode: 'brief', sources: ['whatsapp'], accountIds: ['saved'], hiddenAccountIds: [] });
    if (unavailable) read.mockRejectedValueOnce(new Error('unavailable'));
    else read.mockResolvedValueOnce({ mode: 'brief', sources: ['imessage'], accountIds: [], hiddenAccountIds: [] });
    const save = await mountState('/', read);
    save.mockRejectedValueOnce(new Error('chat-account-removing'));
    await act(async () => container!.querySelector('button')!.click());
    expect(container!.querySelector('p')!.textContent).toBe(
      unavailable ? 'chat:true:whatsapp:saved' : 'chat:true:imessage:',
    );
    expect(container!.querySelector('p')!.getAttribute('data-error')).toBe('Could not save Chat preferences.');
    expect(read).toHaveBeenCalledTimes(2);
  },
);
it('ignores a rejected-save readback after a newer choice succeeds', async () => {
  const pending = deferred<import('../../../shared/web/chat').ChatNavigationState>();
  const read = vi
    .fn()
    .mockResolvedValueOnce({ mode: 'brief', sources: ['whatsapp'], accountIds: [], hiddenAccountIds: [] })
    .mockReturnValueOnce(pending.promise);
  const save = await mountState('/', read);
  save.mockRejectedValueOnce(new Error('rejected'));
  await act(async () => container!.querySelector('button')!.click());
  await act(async () => container!.querySelector('button')!.click());
  await act(async () =>
    pending.resolve({ mode: 'brief', sources: ['imessage'], accountIds: [], hiddenAccountIds: [] }),
  );
  expect(container!.querySelector('p')!.textContent).toBe('chat:true:slack:');
  expect(container!.querySelector('p')!.getAttribute('data-hidden')).toBe('chosen');
  expect(container!.querySelector('p')!.getAttribute('data-error')).toBe('');
});

it('routes hidden source/catalog/local changes to affected cache entries without navigation/file-progress reloads', async () => {
  let local: (change: ChatLocalChange) => void = () => {},
    catalog: (change: import('../../../shared/web/chat').ChatCatalogChange) => void = () => {};
  await mountState('/', async () => ({ mode: 'brief', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }));
  // The state test's bridge owns real subscriptions; remount with captured callbacks.
  act(() => root!.unmount());
  root = undefined;
  const original = brief();
  setBriefForTests({
    ...original,
    onChatLocalChanged: (fn: typeof local) => {
      local = fn;
      return () => {};
    },
    onChatCatalogChanged: (fn: typeof catalog) => {
      catalog = fn;
      return () => {};
    },
  });
  let cache: import('./chatNavigationCache').ChatNavigationCache | undefined;
  function Probe() {
    cache = useChatState().cache;
    return null;
  }
  root = createRoot(container!);
  await act(async () =>
    root!.render(
      React.createElement(MemoryRouter, null, React.createElement(ChatStateProvider, null, React.createElement(Probe))),
    ),
  );
  const invalidate = vi.spyOn(cache!, 'invalidate');
  const favoritesChanged = vi.spyOn(cache!, 'favoritesChanged');
  await act(async () => {
    local({ sequence: 1, kind: 'navigation', accountIds: [] });
    local({ sequence: 2, kind: 'files', accountIds: ['a'] });
  });
  expect(invalidate).not.toHaveBeenCalled();
  await act(async () => catalog({ sequence: 1, kind: 'catalog', accountIds: ['a'] }));
  expect(invalidate).toHaveBeenLastCalledWith(['a'], ['recent', 'favorites']);
  expect(favoritesChanged).not.toHaveBeenCalled();
  await act(async () => local({ sequence: 3, kind: 'favorites', accountIds: ['a'] }));
  expect(invalidate).toHaveBeenLastCalledWith(['a'], ['favorites']);
  // A committed favorite refreshes the rail at once on the foreground lane.
  expect(favoritesChanged).toHaveBeenCalledTimes(1);
  expect(favoritesChanged).toHaveBeenLastCalledWith(['a']);
});

it('a switch before the first read is not overridden, and is saved with the loaded scope', async () => {
  const pending = deferred<import('../../../shared/web/chat').ChatNavigationState>();
  const save = await mountState('/contacts', () => pending.promise);
  await act(async () => container!.querySelector<HTMLButtonElement>('[data-select="chat"]')!.click());
  expect(container!.querySelector('p')!.textContent).toMatch(/^chat:false:/);
  // Nothing is saved before the saved scope is known, so the switch never overwrites it with the defaults.
  expect(save).not.toHaveBeenCalled();
  await act(async () =>
    pending.resolve({ mode: 'brief', sources: ['whatsapp'], accountIds: ['saved'], hiddenAccountIds: [] }),
  );
  const p = container!.querySelector('p')!;
  expect(p.textContent).toBe('chat:true:whatsapp:saved');
  // A Chat rail scope pick spreads the navigation it is given, so it reports the session mode.
  expect(p.getAttribute('data-navigation-mode')).toBe('chat');
  expect(save).not.toHaveBeenCalled();
});

it('a scope choice saves its own mode once', async () => {
  const save = await mountState('/contacts', async () => ({
    mode: 'brief',
    sources: ['slack'],
    accountIds: [],
    hiddenAccountIds: [],
  }));
  await act(async () => container!.querySelector('button')!.click());
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({
    mode: 'chat',
    sources: ['slack'],
    hiddenAccountIds: ['chosen'],
  });
});

it('an Inbox star change re-reads the rail Favorites once; other Inbox changes leave them', async () => {
  vi.useFakeTimers();
  let inbox: (change: import('../../../shared/web/inboxConversations').InboxLocalChange) => void = () => {},
    active = 0;
  await mountState('/', async () => ({ mode: 'brief', sources: ['whatsapp'], accountIds: [], hiddenAccountIds: [] }));
  act(() => root!.unmount());
  root = undefined;
  setBriefForTests({
    ...brief(),
    onInboxLocalChanged: (fn: typeof inbox) => {
      inbox = fn;
      active++;
      return () => {
        active--;
      };
    },
  });
  let state: ReturnType<typeof useChatState> | undefined;
  function Probe() {
    state = useChatState();
    return null;
  }
  root = createRoot(container!);
  await act(async () =>
    root!.render(
      React.createElement(MemoryRouter, null, React.createElement(ChatStateProvider, null, React.createElement(Probe))),
    ),
  );
  expect(active).toBe(1);
  const invalidate = vi.spyOn(state!.cache, 'invalidate');
  const favoritesChanged = vi.spyOn(state!.cache, 'favoritesChanged');
  const before = state!.revision;
  await act(async () => {
    inbox({ sequence: 1, kind: 'inbox-navigation', accountIds: [] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(invalidate).not.toHaveBeenCalled();
  expect(state!.revision).toBe(before);
  await act(async () => {
    inbox({ sequence: 2, kind: 'stars', accountIds: ['W'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(invalidate).toHaveBeenCalledTimes(1);
  expect(invalidate).toHaveBeenCalledWith(['W'], ['favorites']);
  expect(favoritesChanged).toHaveBeenCalledWith(['W']);
  expect(state!.revision).toBe(before + 1);
  act(() => root!.unmount());
  root = undefined;
  expect(active).toBe(0);
});

// fix-chat-hidden-accounts (D4, D5).
it('a scope choice that cannot be saved returns to the saved selection and says so', async () => {
  const save = await mountState('/contacts', async () => ({
    mode: 'brief',
    sources: ['whatsapp'],
    accountIds: [],
    hiddenAccountIds: [],
  }));
  save.mockRejectedValueOnce(new Error('busy'));
  await act(async () => container!.querySelector('button')!.click());
  const p = container!.querySelector('p')!;
  expect(p.textContent).toBe('chat:true:whatsapp:');
  expect(p.getAttribute('data-hidden')).toBe('');
  expect(p.getAttribute('data-error')).toBe('Could not save Chat preferences.');
});
it('shows a choice at once and then the read scope main derived for it', async () => {
  const save = await mountState('/contacts', async () => ({
    mode: 'brief',
    sources: ['slack'],
    accountIds: [],
    hiddenAccountIds: [],
  }));
  save.mockResolvedValueOnce({ mode: 'chat', sources: ['slack'], accountIds: ['shown'], hiddenAccountIds: ['chosen'] });
  await act(async () => container!.querySelector('button')!.click());
  const p = container!.querySelector('p')!;
  expect(p.textContent).toBe('chat:true:slack:shown');
  expect(p.getAttribute('data-hidden')).toBe('chosen');
});
it('reads the scope again whenever the accounts change', async () => {
  let connector: () => void = () => {};
  const read = vi.fn(async () => ({
    mode: 'chat' as const,
    sources: ['slack' as const],
    accountIds: ['a'],
    hiddenAccountIds: ['h'],
  }));
  await mountState('/chat', read, (fn) => (connector = fn));
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce({ mode: 'chat', sources: ['slack'], accountIds: ['a', 'new'], hiddenAccountIds: ['h'] });
  await act(async () => connector());
  expect(read).toHaveBeenCalledTimes(2);
  expect(container!.querySelector('p')!.textContent).toBe('chat:true:slack:a,new');
  // Nothing hidden any more (a removing account can empty the answer): the next change is still read.
  read.mockResolvedValue({ mode: 'chat', sources: ['slack'], accountIds: [], hiddenAccountIds: [] });
  await act(async () => connector());
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => connector());
  expect(read).toHaveBeenCalledTimes(4);
});

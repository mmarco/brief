// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  MemoryRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
  type NavigateFunction,
} from 'react-router-dom';
import { setBriefForTests } from './brief.js';
import {
  InboxChoiceNotice,
  InboxChoiceProvider,
  useInboxChoice,
  useInboxUrlChoice,
  useInboxUrlChoiceState,
} from './inboxChoice';
import { inboxChoiceFromParams, type InboxNavigationState } from '../../../shared/web/inboxConversations';
import type { ContextItem } from '../../../shared/web/types';
import { citationDestinationHref } from './askCitationInbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
let saved: InboxNavigationState, nav: ReturnType<typeof vi.fn>, save: ReturnType<typeof vi.fn>;
let local: ((change: { sequence: number; kind: string; accountIds: string[] }) => void) | undefined;
let status: (() => void) | undefined;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  saved = {
    choice: { kind: 'source', source: 'gmail', accountId: 'G' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  };
  nav = vi.fn(async () => saved);
  save = vi.fn(async (next: InboxNavigationState) => (saved = next));
  setBriefForTests({
    inboxNavigation: nav,
    setInboxNavigation: save,
    onInboxLocalChanged: (cb: typeof local) => ((local = cb), () => (local = undefined)),
    onConnectorStatusChanged: (cb: () => void) => ((status = cb), () => (status = undefined)),
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve());
};
let seen: ReturnType<typeof useInboxChoice>, go: NavigateFunction;
function Where(): JSX.Element {
  const location = useLocation();
  return React.createElement('p', { 'data-testid': 'where' }, `${location.pathname}${location.search}`);
}
function Probe(): JSX.Element {
  seen = useInboxChoice();
  go = useNavigate();
  return React.createElement(Where);
}
let urlState: ReturnType<typeof useInboxUrlChoiceState>;
function Page(): JSX.Element {
  const choice = useInboxUrlChoice();
  urlState = useInboxUrlChoiceState();
  return React.createElement('p', { 'data-testid': 'page-choice' }, JSON.stringify(choice));
}
/** InboxPage's shape for an address naming a source that cannot be an Inbox choice: the hook runs, then Content opens. */
function RedirectingPage(): JSX.Element {
  const [params] = useSearchParams();
  urlState = useInboxUrlChoiceState();
  const record = params.get('record');
  if (params.get('source') === 'apple-notes')
    return React.createElement(Navigate, {
      replace: true,
      to: record ? `/content/${record}` : '/content?source=apple-notes',
    });
  return React.createElement('p', { 'data-testid': 'page-choice' }, JSON.stringify(urlState.choice));
}
async function mount(path: string, page: () => JSX.Element = Page): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path], future: { v7_startTransition: true, v7_relativeSplatPath: true } },
        React.createElement(
          InboxChoiceProvider,
          null,
          React.createElement(Probe),
          React.createElement(InboxChoiceNotice),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/inbox/*', element: React.createElement(page) }),
            React.createElement(Route, { path: '*', element: null }),
          ),
        ),
      ),
    ),
  );
  await flush();
}
const where = () => host.querySelector('[data-testid="where"]')!.textContent;
const pageChoice = () => JSON.parse(host.querySelector('[data-testid="page-choice"]')!.textContent!) as unknown;
const notice = () => host.querySelector('[role="status"]')?.textContent ?? null;

it('reads choices from only/source/account and never from the conversation group parameter', () => {
  const p = (s: string) => inboxChoiceFromParams(new URLSearchParams(s));
  expect(p('only=email')).toEqual({ kind: 'group', group: 'email' });
  expect(p('only=messaging')).toEqual({ kind: 'group', group: 'messaging' });
  expect(p('source=whatsapp&group=%7B%22source%22%3A%22whatsapp%22%7D&record=r')).toEqual({
    kind: 'source',
    source: 'whatsapp',
    accountId: null,
  });
  expect(p('source=slack&account=S')).toEqual({ kind: 'source', source: 'slack', accountId: 'S' });
  expect(p('source=all')).toEqual({ kind: 'all' });
  expect(p('group=email')).toBeNull();
  expect(p('only=mail')).toBeNull();
  expect(p('source=obsidian')).toBeNull();
});

it('opens /inbox on the saved choice, replacing the address', async () => {
  await mount('/inbox');
  expect(seen.loaded).toBe(true);
  expect(where()).toBe('/inbox?source=gmail&account=G');
  expect(pageChoice()).toEqual({ kind: 'source', source: 'gmail', accountId: 'G' });
  expect(save).not.toHaveBeenCalled();
});

it('a URL that names a scope wins and becomes the saved choice', async () => {
  await mount('/inbox/starred?source=whatsapp&record=r1');
  expect(pageChoice()).toEqual({ kind: 'source', source: 'whatsapp', accountId: null });
  expect(save).toHaveBeenCalledWith({
    choice: { kind: 'source', source: 'whatsapp', accountId: null },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(where()).toBe('/inbox/starred?source=whatsapp&record=r1');
});

// Value: protects=inbox-filters "Ask citation leaves the choice": a WhatsApp citation opened from Ask under Email only
// leaves the saved Inbox choice as it was, and Inbox opens under Email only afterwards; fails_when=a citation's address
// names an Inbox source again (as before #181) or Ask writes the Inbox choice; why_new=merge of #181 into
// consolidate-inbox-filters; seam=the citation's real destination address through InboxChoiceProvider
it('an Ask citation leaves the saved choice, and Inbox opens on it afterwards', async () => {
  saved = { choice: { kind: 'group', group: 'email' }, filtersShown: true, filtersRowShown: true, sort: 'newest' };
  const citation = {
    id: 'copy-1',
    chatId: 'chat-1',
    reference: { kind: 'source', source: 'whatsapp', accountId: 'W', recordId: 'wa-1' },
    entry: { source: 'whatsapp' },
  } as unknown as ContextItem; // Only the fields citationDestinationHref reads.
  const href = citationDestinationHref(citation);
  expect(href).toBe('/ask/chat-1?thread=copy-1');
  await mount(href);
  expect(where()).toBe(href);
  await act(async () => go('/inbox'));
  await flush();
  expect(save).not.toHaveBeenCalled();
  expect(seen.choice).toEqual({ kind: 'group', group: 'email' });
  expect(pageChoice()).toEqual({ kind: 'group', group: 'email' });
  expect(where()).toBe('/inbox?only=email');
});

it('a URL scope opened before the saved read keeps the saved filter disclosure', async () => {
  saved = { choice: { kind: 'all' }, filtersShown: false, filtersRowShown: true, sort: 'newest' };
  await mount('/inbox/unread?only=messaging');
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({
    choice: { kind: 'group', group: 'messaging' },
    filtersShown: false,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(seen).toMatchObject({ choice: { kind: 'group', group: 'messaging' }, loaded: true });
});

it('falls back to All sources when main reports the saved account gone', async () => {
  await mount('/inbox');
  saved = { choice: { kind: 'all' }, filtersShown: true, filtersRowShown: true, sort: 'newest' };
  await act(async () => status?.());
  await flush();
  expect(seen.choice).toEqual({ kind: 'all' });
  // The unchanged address follows the fallback rather than writing the gone account back.
  expect(pageChoice()).toEqual({ kind: 'all' });
  expect(where()).toBe('/inbox');
  expect(save).not.toHaveBeenCalled();
});

it('a later address change applies and writes through', async () => {
  await mount('/inbox');
  saved = { choice: { kind: 'all' }, filtersShown: true, filtersRowShown: true, sort: 'newest' };
  await act(async () => status?.());
  await flush();
  expect(where()).toBe('/inbox');
  await act(async () => void go('/inbox/sent?source=slack&account=S'));
  await flush();
  expect(save).toHaveBeenLastCalledWith({
    choice: { kind: 'source', source: 'slack', accountId: 'S' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(pageChoice()).toEqual({ kind: 'source', source: 'slack', accountId: 'S' });
});

it('a failed read shows All sources with a visible notice', async () => {
  nav.mockRejectedValueOnce(new Error('reader-unavailable'));
  await mount('/inbox/unread');
  expect(seen).toMatchObject({ choice: { kind: 'all' }, loaded: true });
  expect(seen.error).toBe('Saved Inbox source unavailable. Showing All sources.');
  expect(notice()).toBe('Saved Inbox source unavailable. Showing All sources.');
  expect(where()).toBe('/inbox/unread');
});

it('an unreadable saved row shows the notice on every launch until the user picks a source', async () => {
  saved = { choice: { kind: 'all' }, filtersShown: true, filtersRowShown: true, sort: 'newest', notice: 'unreadable' };
  await mount('/inbox');
  expect(seen).toMatchObject({ choice: { kind: 'all' }, loaded: true });
  expect(notice()).toBe('Saved Inbox source unavailable. Showing All sources.');
  expect(save).not.toHaveBeenCalled();
  act(() => root.unmount());
  root = createRoot(host);
  await mount('/inbox');
  expect(notice()).toBe('Saved Inbox source unavailable. Showing All sources.');
  expect(save).not.toHaveBeenCalled();
  await act(async () => seen.setChoice({ kind: 'group', group: 'email' }));
  await flush();
  expect(save).toHaveBeenCalledWith({
    choice: { kind: 'group', group: 'email' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(seen.error).toBeNull();
  expect(notice()).toBeNull();
});

it('a late read never overrides a newer choice', async () => {
  let reply!: (value: InboxNavigationState) => void;
  nav.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
  await mount('/');
  await act(async () => seen.setChoice({ kind: 'group', group: 'email' }));
  await act(async () => reply({ choice: { kind: 'all' }, filtersShown: true, filtersRowShown: true, sort: 'newest' }));
  await flush();
  expect(seen.choice).toEqual({ kind: 'group', group: 'email' });
});

it('a read answered while a save is in flight never overrides it', async () => {
  await mount('/');
  let confirm!: (value: InboxNavigationState) => void;
  save.mockImplementationOnce(
    (next: InboxNavigationState) => new Promise((resolve) => (confirm = () => resolve((saved = next)))),
  );
  await act(async () => seen.setChoice({ kind: 'group', group: 'messaging' }));
  await act(async () => local?.({ sequence: 1, kind: 'inbox-navigation', accountIds: [] }));
  await flush();
  expect(seen.choice).toEqual({ kind: 'group', group: 'messaging' });
  await act(async () => confirm(saved));
  await flush();
  expect(seen.choice).toEqual({ kind: 'group', group: 'messaging' });
});

it('rereads on an inbox-navigation change from another window, ignoring stale sequences', async () => {
  await mount('/');
  expect(nav).toHaveBeenCalledTimes(1);
  saved = { choice: { kind: 'group', group: 'email' }, filtersShown: false, filtersRowShown: true, sort: 'newest' };
  await act(async () => local?.({ sequence: 2, kind: 'inbox-navigation', accountIds: [] }));
  await act(async () => local?.({ sequence: 2, kind: 'inbox-navigation', accountIds: [] }));
  await act(async () => local?.({ sequence: 3, kind: 'stars', accountIds: [] }));
  await flush();
  expect(nav).toHaveBeenCalledTimes(2);
  expect(seen).toMatchObject({ choice: { kind: 'group', group: 'email' } });
});

it('a refused save restores the confirmed choice and says so', async () => {
  await mount('/');
  save.mockRejectedValueOnce(new Error('owned-test-refusal'));
  await act(async () => seen.setChoice({ kind: 'group', group: 'messaging' }));
  await flush();
  expect(seen.choice).toEqual({ kind: 'source', source: 'gmail', accountId: 'G' });
  expect(seen.error).toBe('Could not save the Inbox source.');
  expect(notice()).toBe('Could not save the Inbox source.');
});

it('a refused save under an address puts the address back on the confirmed choice', async () => {
  await mount('/inbox');
  let refuse!: () => void;
  save.mockImplementationOnce(
    () => new Promise((_resolve, reject) => (refuse = () => reject(new Error('owned-test-refusal')))),
  );
  await act(async () => seen.setChoice({ kind: 'group', group: 'messaging' }));
  await flush();
  // The address follows the pending choice, then the refusal puts it back.
  expect(where()).toBe('/inbox?only=messaging');
  await act(async () => refuse());
  await flush();
  expect(where()).toBe('/inbox?source=gmail&account=G');
  expect(pageChoice()).toEqual({ kind: 'source', source: 'gmail', accountId: 'G' });
  // The hook's own rewrite back to the confirmed choice is not a pick, so it saves nothing more.
  expect(save).toHaveBeenCalledTimes(1);
});

it('re-picking the confirmed choice after a refused save saves it and clears the notice', async () => {
  await mount('/');
  save.mockRejectedValueOnce(new Error('owned-test-refusal'));
  await act(async () => seen.setChoice({ kind: 'group', group: 'messaging' }));
  await flush();
  expect(notice()).toBe('Could not save the Inbox source.');
  await act(async () => seen.setChoice({ kind: 'source', source: 'gmail', accountId: 'G' }));
  await flush();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith({
    choice: { kind: 'source', source: 'gmail', accountId: 'G' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(notice()).toBeNull();
});

it('a later read keeps the refused-save notice until the next save attempt', async () => {
  await mount('/');
  save.mockRejectedValueOnce(new Error('owned-test-refusal'));
  await act(async () => seen.setChoice({ kind: 'group', group: 'messaging' }));
  await flush();
  await act(async () => status?.());
  await flush();
  expect(nav).toHaveBeenCalledTimes(2);
  expect(notice()).toBe('Could not save the Inbox source.');
  await act(async () => seen.setChoice({ kind: 'group', group: 'email' }));
  await flush();
  expect(notice()).toBeNull();
});

it('picking All sources under an unreadable row saves it, and the next launch shows no notice', async () => {
  saved = { choice: { kind: 'all' }, filtersShown: false, filtersRowShown: true, sort: 'newest', notice: 'unreadable' };
  await mount('/');
  expect(notice()).toBe('Saved Inbox source unavailable. Showing All sources.');
  await act(async () => seen.setChoice({ kind: 'all' }));
  await flush();
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({
    choice: { kind: 'all' },
    filtersShown: false,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(notice()).toBeNull();
  act(() => root.unmount());
  root = createRoot(host);
  await mount('/');
  expect(seen).toMatchObject({ choice: { kind: 'all' }, error: null, loaded: true });
  expect(notice()).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it('a launch address naming All sources under an unreadable row saves it', async () => {
  saved = { choice: { kind: 'all' }, filtersShown: true, filtersRowShown: true, sort: 'newest', notice: 'unreadable' };
  await mount('/inbox?source=all');
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith({
    choice: { kind: 'all' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(notice()).toBeNull();
});

it('the URL choice reports loaded only once the choice is known', async () => {
  let reply!: (value: InboxNavigationState) => void;
  nav.mockImplementationOnce(() => new Promise((resolve) => (reply = resolve)));
  await mount('/inbox');
  expect(urlState).toEqual({ choice: { kind: 'all' }, loaded: false });
  await act(async () => reply(saved));
  await flush();
  expect(urlState).toEqual({ choice: { kind: 'source', source: 'gmail', accountId: 'G' }, loaded: true });
});

it('an address that names a choice is loaded before the saved read answers', async () => {
  nav.mockImplementationOnce(() => new Promise(() => {}));
  await mount('/inbox/unread?only=email');
  expect(urlState).toEqual({ choice: { kind: 'group', group: 'email' }, loaded: true });
  expect(seen.loaded).toBe(false);
});

// Value: protects=the hook no longer offers the removed sidebar disclosure, and a save sends back the saved
// `filtersShown` unchanged, so the strict IPC schema still accepts it (compact-inbox-density-and-controls D2);
// fails_when=the hook exposes the flag again or a save changes or drops it; why_new=compact-inbox-density 1.3
it('keeps the saved filtersShown value unchanged and does not expose it', async () => {
  saved = { ...saved, filtersShown: false };
  await mount('/');
  expect('filtersShown' in seen).toBe(false);
  expect('setFiltersShown' in seen).toBe(false);
  await act(async () => seen.setSort('oldest'));
  await flush();
  expect(save).toHaveBeenLastCalledWith({
    choice: { kind: 'source', source: 'gmail', accountId: 'G' },
    filtersShown: false,
    filtersRowShown: true,
    sort: 'oldest',
    explicitSort: true,
  });
});

it('unsubscribes on unmount', async () => {
  await mount('/');
  expect(local).toBeTypeOf('function');
  expect(status).toBeTypeOf('function');
  act(() => root.unmount());
  root = createRoot(host);
  expect(local).toBeUndefined();
  expect(status).toBeUndefined();
});

// Value: protects=inbox-filters "A non-Inbox source in an Inbox address opens Content": an Inbox address naming Apple Notes
// and a record opens that record in Content, as on main; fails_when=the URL hook rewrites the address to the saved choice
// (or saves) before InboxPage's redirect lands; why_new=e2e/markdown-viewers.spec.ts stayed on /inbox?source=imessage;
// seam=the hook under a page that redirects like InboxPage, with the saved choice already loaded
it('an Inbox address naming a non-Inbox source and a record opens Content, saving and rewriting nothing', async () => {
  await mount('/inbox', RedirectingPage);
  expect(where()).toBe('/inbox?source=gmail&account=G');
  await act(async () => void go('/inbox?source=apple-notes&record=n1'));
  await flush();
  expect(where()).toBe('/content/n1');
  expect(save).not.toHaveBeenCalled();
  expect(seen.choice).toEqual({ kind: 'source', source: 'gmail', accountId: 'G' });
});

it('the URL hook leaves an address naming a non-Inbox source as it is', async () => {
  await mount('/inbox');
  await act(async () => void go('/inbox?source=apple-notes&record=n1'));
  await flush();
  expect(where()).toBe('/inbox?source=apple-notes&record=n1');
  expect(save).not.toHaveBeenCalled();
});

it('an Inbox address naming an unknown source still takes the saved choice', async () => {
  await mount('/inbox?source=bogus');
  expect(where()).toBe('/inbox?source=gmail&account=G');
  expect(save).not.toHaveBeenCalled();
});

it('reads, exposes and saves the Filters row disclosure and the sort with the choice (harmonize-inbox-view-controls D2, D3)', async () => {
  saved = { ...saved, filtersRowShown: false, sort: 'oldest' };
  await mount('/inbox');
  expect(seen.filtersRowShown).toBe(false);
  expect(seen.sort).toBe('oldest');
  await act(async () => seen.setFiltersRowShown(true));
  await flush();
  expect(save).toHaveBeenLastCalledWith({
    choice: { kind: 'source', source: 'gmail', accountId: 'G' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'oldest',
  });
  await act(async () => seen.setSort('unread'));
  await flush();
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ filtersRowShown: true, sort: 'unread' }));
  expect(seen.sort).toBe('unread');
});

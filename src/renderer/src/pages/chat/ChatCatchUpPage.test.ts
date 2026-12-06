// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { ChatLocalChange } from '../../../../shared/web/chat';
import { setBriefForTests } from '../../lib/brief.js';
import { ChatStateProvider } from '../../lib/chatState';
import { ChatFavoritesPage } from './ChatCatchUpPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.useRealTimers();
});

it('keeps a held Favorites page while quiet revision fails', async () => {
  vi.useFakeTimers();
  let changed: (change: ChatLocalChange) => void = () => undefined;
  let releaseQuiet: (page: Awaited<ReturnType<typeof foreground>>) => void = () => undefined;
  let rejectQuiet: (error: Error) => void = () => undefined;
  const foreground = vi.fn(async () => ({ items: [], nextCursor: null, total: 0 }));
  const background = vi.fn(
    () =>
      new Promise<Awaited<ReturnType<typeof foreground>>>((resolve, reject) => {
        releaseQuiet = resolve;
        rejectQuiet = reject;
      }),
  );
  setBriefForTests({
    chatNavigation: async () => ({ mode: 'chat', sources: ['imessage'], accountIds: [], hiddenAccountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: (callback: typeof changed) => {
      changed = callback;
      return () => {};
    },
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    inspectionSummaries: async () => [],
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
    chatFavorites: foreground,
    // The saved Chat mode is adopted at launch (REV-23), so the rail also re-reads its source summaries and statuses quietly.
    backgroundReads: {
      chatFavorites: background,
      inspectionSummaries: async () => [],
      listConnectorStatus: async () => [],
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatStateProvider, null, React.createElement(ChatFavoritesPage)),
      ),
    ),
  );
  expect(host.textContent).toContain('No favorites yet');
  foreground.mockClear();
  await act(async () => {
    changed({ sequence: 1, kind: 'read', accountIds: ['account'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(foreground).not.toHaveBeenCalled();
  expect(background).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('No favorites yet');
  await act(async () => rejectQuiet(new Error('reader unavailable')));
  expect(host.textContent).toContain('No favorites yet');
  expect(host.textContent).toContain('This list is unavailable');
  await act(async () => {
    changed({ sequence: 2, kind: 'read', accountIds: ['account'] });
    await vi.advanceTimersByTimeAsync(80);
  });
  await act(async () => releaseQuiet({ items: [], nextCursor: null, total: 1 }));
  expect(host.textContent).not.toContain('No favorites yet');
  expect(host.textContent).not.toContain('This list is unavailable');
});

// Value: protects=a favorite that only Slack starred can be removed in Brief, and Remove favorite on a conversation
// removes both origins (chat-favorites "Favorites never change upstream metadata"); fails_when=a provider-only Slack
// favorite has no Remove button, or the button still says "Remove local favorite"; why_new=unify-inbox-stars group 4;
// seam=none
it('offers Remove favorite on every conversation favorite, also one that only Slack starred', async () => {
  const conversation = (id: string) => ({
    kind: 'conversation' as const,
    conversation: { source: 'slack' as const, accountId: 'S', nativeConversationId: id },
  });
  const items = [
    {
      id: 'p',
      target: conversation('C1'),
      label: '#provider',
      available: true,
      createdAt: null,
      origins: ['provider'] as Array<'local' | 'provider'>,
    },
    {
      id: 'b',
      target: conversation('C2'),
      label: '#both',
      available: true,
      createdAt: 1,
      origins: ['local', 'provider'] as Array<'local' | 'provider'>,
      localId: 'fav-b',
    },
    {
      id: 's',
      target: { kind: 'search' as const, query: 'fixture' },
      label: 'fixture',
      available: true,
      createdAt: 1,
      origins: ['local'] as Array<'local' | 'provider'>,
      localId: 'fav-s',
    },
  ];
  const setChatFavorite = vi.fn(async () => undefined),
    removeChatFavorite = vi.fn(async () => undefined);
  const favorites = vi.fn(async () => ({ items, nextCursor: null, total: items.length }));
  setBriefForTests({
    chatNavigation: async () => ({ mode: 'chat', sources: ['slack'], accountIds: [], hiddenAccountIds: [] }),
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: () => () => {},
    onSourceDataChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    inspectionSummaries: async () => [],
    chatReadJobs: async () => [],
    listConnectorStatus: async () => [],
    chatFavorites: favorites,
    setChatFavorite,
    removeChatFavorite,
    backgroundReads: {
      chatFavorites: favorites,
      inspectionSummaries: async () => [],
      listConnectorStatus: async () => [],
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ChatStateProvider, null, React.createElement(ChatFavoritesPage)),
      ),
    ),
  );
  const cards = [...host.querySelectorAll('.chat-list-card')];
  expect(cards.map((card) => card.querySelector('button')?.textContent)).toEqual([
    'Remove favorite',
    'Remove favorite',
    'Remove favorite',
  ]);
  // The provider-only favorite does not claim that Slack manages it: Brief removes it, and Slack keeps its star.
  expect(host.textContent).not.toContain('managed in Slack');
  expect(host.textContent).not.toContain('Remove local favorite');
  await act(async () => cards[0]!.querySelector('button')!.click());
  expect(setChatFavorite).toHaveBeenCalledWith(items[0]!.target, false);
  expect(removeChatFavorite).not.toHaveBeenCalled();
  await act(async () => cards[1]!.querySelector('button')!.click());
  expect(removeChatFavorite).toHaveBeenCalledWith('fav-b');
});

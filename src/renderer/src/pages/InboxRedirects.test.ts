// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const chat = vi.hoisted(() => ({ selectMode: vi.fn() }));
vi.mock('../lib/chatState', () => ({ useChatState: () => chat }));
const { RetiredChatRoute, inboxAddressRedirect } = await import('./InboxRedirects');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function Where(): JSX.Element {
  const { pathname, search } = useLocation();
  return React.createElement('output', { 'data-testid': 'where' }, `${pathname}${search}`);
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => {});
};
async function open(path: string): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        React.createElement(
          Routes,
          null,
          ...(['unread', 'threads', 'drafts'] as const).map((view) =>
            React.createElement(Route, {
              key: view,
              path: `/chat/${view}`,
              element: React.createElement(RetiredChatRoute, { view }),
            }),
          ),
          React.createElement(Route, {
            key: 'chat',
            path: '/chat',
            element: React.createElement(RetiredChatRoute, { view: 'unread' }),
          }),
          React.createElement(Route, { key: 'inbox', path: '/inbox/*', element: React.createElement(Where) }),
        ),
      ),
    ),
  );
  await flush();
}

it.each([
  ['/chat', '/inbox/unread'],
  ['/chat/unread?source=slack&account=S&record=r1', '/inbox/unread?source=slack&account=S&record=r1'],
  ['/chat/threads', '/inbox/threads'],
  ['/chat/drafts?source=whatsapp', '/inbox/drafts?source=whatsapp'],
  [
    '/chat/unread?source=whatsapp&group=%7B%22source%22%3A%22whatsapp%22%7D&only=messaging',
    '/inbox/unread?source=whatsapp&group=%7B%22source%22%3A%22whatsapp%22%7D&only=messaging',
  ],
])('%s opens %s with the Chat rail selected', async (from, to) => {
  chat.selectMode.mockClear();
  await open(from);
  expect(host.querySelector('[data-testid="where"]')!.textContent).toBe(to);
  expect(chat.selectMode).toHaveBeenCalledWith('chat');
});

// Value: protects=the address of Unread and Starred on together (move-unread-starred-to-filters D1) survives the Inbox
// address check, while a stray `unread` still leaves every other named view and the old `/inbox?unread=1` still opens
// Unread; fails_when=`/inbox/starred?unread=1` loses its flag, Threads keeps it, or the old Unread address opens All;
// why_new=move-unread-starred-to-filters 3.1
it.each([
  ['/inbox/starred', '?unread=1', null],
  ['/inbox/starred', '?unread=1&source=gmail&record=r1', null],
  ['/inbox/starred', '?unread=0', '/inbox/starred'],
  ['/inbox/threads', '?unread=1&source=slack', '/inbox/threads?source=slack'],
  ['/inbox/unread', '?unread=1', '/inbox/unread'],
  ['/inbox/drafts', '?unread=1', '/inbox/drafts'],
  ['/inbox', '?unread=1&source=gmail', '/inbox/unread?source=gmail'],
  ['/inbox', '?unread=0', '/inbox'],
  ['/inbox/all', '', '/inbox'],
  ['/inbox/later', '?unread=1', '/inbox/unread'],
  ['/inbox', '?source=gmail', null],
  ['/inbox/starred', '', null],
])('%s%s resolves to %s', (pathname, search, to) => {
  const param = pathname === '/inbox' ? undefined : pathname.slice('/inbox/'.length);
  const redirect = inboxAddressRedirect(param, new URLSearchParams(search));
  expect(redirect ? `${redirect.pathname}${redirect.search}` : null).toBe(to);
});

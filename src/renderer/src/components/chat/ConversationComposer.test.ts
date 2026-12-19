// @vitest-environment jsdom
/**
 * The Teams conversation composer takes a message's Reply focus request as the shared composer does: it focuses its
 * field once and consumes the request, so the Chat page gives focus back to the history after that.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { brief, setBriefForTests } from '../../lib/brief.js';
import {
  NavigationHistoryProvider,
  useNavigationHistory,
  useNavigationVisitStore,
} from '../../lib/navigationHistoryContext';
import { CHAT_REPLY_FOCUS_VISIT_SLOT } from './ChatComposer';
import { ConversationComposer } from './ConversationComposer';
import { TeamsChatProvider, TeamsConversationScope } from './teamsChat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setBriefForTests({
    readTeamsView: async () => ({
      accounts: [{ key: 'tenant:alex', address: 'alex@example.org' }],
      conversations: [{ id: '19:chat', kind: 'direct', teamId: null, name: 'Mina Torres' }],
      messages: [],
      older: false,
      more: false,
      permissions: { send: true, owned: [] },
    }),
    teamsMessagePermissions: async () => ({ send: true, owned: [] }),
    getTeamsDraft: async (target: { account: string; conversation: string; root: string | null }) => ({
      ...target,
      body: '',
      version: 0,
      generation: 1,
    }),
    teamsAction: vi.fn(),
  } as never);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

it('focuses the Teams field for a Reply request and consumes the request', async () => {
  let visitId = '';
  let visits!: ReturnType<typeof useNavigationVisitStore>;
  function Page(): JSX.Element {
    visitId = useNavigationHistory().visitId;
    visits = useNavigationVisitStore();
    return React.createElement(
      TeamsChatProvider,
      { accountKey: 'tenant:alex', conversation: '19:chat', revision: 0 },
      React.createElement(ConversationComposer, {
        conversation: { source: 'teams', accountId: 'teams', nativeConversationId: '19:chat' },
        parent: null,
        focusRequest: 'reply-1',
        replyQuote: null,
        imessageService: null,
      }),
    );
  }
  const router = createMemoryRouter(
    [{ path: '/chat', element: React.createElement(NavigationHistoryProvider, null, React.createElement(Page)) }],
    { initialEntries: ['/chat'] },
  );
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const field = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Mina Torres"]');
  expect(field).not.toBeNull();
  expect(document.activeElement).toBe(field);
  expect(visits.get(visitId, CHAT_REPLY_FOCUS_VISIT_SLOT)).toBe('reply-1');
});

// A failed Teams read ends in an error with Retry, as the shared composer's draft read does, never in an endless
// "Opening local draft…": the conversation facts (readTeamsView) and the Microsoft key (chatTeamsLink).
it.each(['readTeamsView', 'chatTeamsLink'] as const)(
  'shows Retry when %s fails and opens the Teams draft on Retry',
  async (failing) => {
    const mocks = brief() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const real = mocks[failing === 'chatTeamsLink' ? 'readTeamsView' : failing]!;
    const link = async (value: { accountId: string; nativeConversationId: string }) => ({
      conversation: { source: 'teams', ...value },
      messageId: null,
      accountKey: 'tenant:alex',
    });
    const read = vi
      .fn()
      .mockRejectedValueOnce(Error('reader-busy'))
      .mockImplementation(failing === 'chatTeamsLink' ? link : real);
    Object.assign(mocks, { chatTeamsLink: link, [failing]: read });
    const conversation = { source: 'teams', accountId: 'teams', nativeConversationId: '19:chat' };
    const router = createMemoryRouter(
      [
        {
          path: '/chat',
          element: React.createElement(
            TeamsConversationScope,
            { conversation, revision: 0 },
            React.createElement(ConversationComposer, {
              conversation: conversation as never,
              parent: null,
              replyQuote: null,
              imessageService: null,
            }),
          ),
        },
      ],
      { initialEntries: ['/chat'] },
    );
    await act(async () => root.render(React.createElement(RouterProvider, { router })));
    for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('The local draft could not be opened.');
    await act(async () => [...alert!.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!.click());
    for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('textarea[aria-label="Message Mina Torres"]')).not.toBeNull();
  },
);

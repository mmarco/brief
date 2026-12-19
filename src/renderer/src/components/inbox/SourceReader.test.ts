// @vitest-environment jsdom
/**
 * SourceReader for Microsoft Teams (unify-teams-shared-surfaces 5.6): the Inbox reader of a Teams conversation is the
 * shared chat reader, inside the Teams facts of its conversation, so the history's Teams actions, the reply box's Teams
 * composer and the conversation controls read one scope. Opening it writes nothing to Teams.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InboxTargetRequest } from '../../../../shared/web/inboxConversations';
import type { SourceConversation } from '../../../../shared/web/chat';
import { setBriefForTests } from '../../lib/brief.js';
import { useTeamsChat } from '../chat/teamsChat';

vi.mock('../../lib/chatState', () => ({ useOptionalChatState: () => ({ revision: 0 }) }));
const opened = (source: 'teams' | 'slack'): SourceConversation => ({
  source,
  accountId: source === 'teams' ? 'T' : 'S',
  nativeConversationId: 'design',
  label: 'Design',
  kind: 'channel',
  newest: 1,
  count: 1,
  unread: 0,
  archived: false,
  selected: true,
  unavailable: false,
  enabled: true,
  coverage: null,
});
/** The history reports its conversation, as InboxChatReader does, and shows which Teams scope it reads. */
vi.mock('./InboxChatReader', async () => {
  const React = await import('react');
  return {
    InboxChatReader: (props: { request: InboxTargetRequest; onConversation(value: unknown): void }) => {
      const chat = useTeamsChat();
      React.useEffect(() => {
        props.onConversation({
          conversation: opened(props.request.conversation!.source as 'teams'),
          threadParent: null,
        });
      }, []);
      return React.createElement('div', { 'data-testid': 'history', 'data-teams-key': chat?.accountKey ?? '' });
    },
  };
});
vi.mock('./ReaderReplyBox', async () => {
  const React = await import('react');
  return {
    ReaderReplyBox: () =>
      React.createElement('div', { 'data-testid': 'reply-box', 'data-teams-key': useTeamsChat()?.accountKey ?? '' }),
  };
});
vi.mock('../chat/TeamsConversationControls', async () => {
  const React = await import('react');
  return {
    TeamsConversationControls: ({ conversation }: { conversation: SourceConversation }) =>
      React.createElement('div', {
        'data-testid': 'teams-controls',
        'data-conversation': conversation.nativeConversationId,
        'data-teams-key': useTeamsChat()?.accountKey ?? '',
      }),
  };
});
const { SourceReader } = await import('./SourceReader');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const calls = { teamsAction: vi.fn(), markTeamsRead: vi.fn() };
const chatTeamsLink = vi.fn(async (link: { accountId: string; nativeConversationId: string }) => ({
  conversation: { source: 'teams', accountId: link.accountId, nativeConversationId: link.nativeConversationId },
  messageId: null,
  accountKey: 'tenant:alex@example.org',
}));
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  chatTeamsLink.mockClear();
  setBriefForTests({
    ...calls,
    chatTeamsLink,
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], older: false, more: false }),
  } as never);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
const render = async (source: 'teams' | 'slack') => {
  const request: InboxTargetRequest = {
    scope: {},
    recordId: 'r1',
    conversation: { source, accountId: source === 'teams' ? 'T' : 'S', identity: { kind: 'native', id: 'design' } },
  };
  await act(async () =>
    root.render(
      React.createElement(SourceReader, {
        request,
        sessionKey: 'k',
        onRecord: vi.fn(),
        onDisplayed: vi.fn(),
        onReadChoice: vi.fn(),
      }),
    ),
  );
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};

it('reads a Teams conversation inside one Teams scope and shows its conversation controls', async () => {
  await render('teams');
  expect(chatTeamsLink).toHaveBeenCalledWith({ accountId: 'T', nativeConversationId: 'design', message: null });
  for (const id of ['history', 'reply-box', 'teams-controls'])
    expect(host.querySelector(`[data-testid="${id}"]`)?.getAttribute('data-teams-key'), id).toBe(
      'tenant:alex@example.org',
    );
  expect(host.querySelector('[data-testid="teams-controls"]')?.getAttribute('data-conversation')).toBe('design');
  for (const call of Object.values(calls)) expect(call).not.toHaveBeenCalled();
});

it('gives another source no Teams scope and no Teams controls', async () => {
  await render('slack');
  expect(chatTeamsLink).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="history"]')?.getAttribute('data-teams-key')).toBe('');
  expect(host.querySelector('[data-testid="teams-controls"]')).toBeNull();
});

// @vitest-environment jsdom
/**
 * The Inbox reader's reply box for Microsoft Teams (unify-teams-shared-surfaces 5.6), with the real reply box: a Teams
 * conversation gets the Teams conversation composer in the reader, and Reply stays in the Inbox, as for Slack. Opening
 * the reader and focusing the box send nothing to Teams.
 */
import React, { act, useContext } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { InboxTargetRequest } from '../../../../shared/web/inboxConversations';
import type { SourceConversation } from '../../../../shared/web/chat';
import { setBriefForTests } from '../../lib/brief.js';
import { ReaderReplyContext } from './readerReplyContext';

vi.mock('../../lib/chatState', () => ({ useOptionalChatState: () => ({ revision: 0 }) }));
const opened: SourceConversation = {
  source: 'teams',
  accountId: 'T',
  nativeConversationId: '19:chat',
  label: 'Mina Torres',
  kind: 'direct',
  newest: 1,
  count: 1,
  unread: 0,
  archived: false,
  selected: true,
  unavailable: false,
  enabled: true,
  coverage: null,
};
let replyAvailable: boolean | undefined;
/** The history reports its conversation, as InboxChatReader does, and offers one message's Reply. */
vi.mock('./InboxChatReader', async () => {
  const React = await import('react');
  return {
    InboxChatReader: (props: { onConversation(value: unknown): void }) => {
      const reply = useContext(ReaderReplyContext);
      React.useEffect(() => {
        props.onConversation({ conversation: opened, threadParent: null });
      }, []);
      return React.createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            replyAvailable = reply?.available?.();
            reply?.setChatTarget({ parentId: null });
            reply?.focus();
          },
        },
        'Reply',
      );
    },
  };
});
vi.mock('../chat/TeamsConversationControls', () => ({ TeamsConversationControls: () => null }));
const { SourceReader } = await import('./SourceReader');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const sends = { teamsAction: vi.fn(), saveTeamsDraft: vi.fn(), markTeamsRead: vi.fn() };
beforeEach(() => {
  replyAvailable = undefined;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const call of Object.values(sends)) call.mockClear();
  setBriefForTests({
    ...sends,
    chatTeamsLink: async (link: { accountId: string; nativeConversationId: string }) => ({
      conversation: { source: 'teams', accountId: link.accountId, nativeConversationId: link.nativeConversationId },
      messageId: null,
      accountKey: 'tenant:alex@example.org',
    }),
    readTeamsView: async () => ({
      accounts: [{ key: 'tenant:alex@example.org', address: 'alex@example.org' }],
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
  } as never);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

it('mounts the Teams composer in the Inbox reader and keeps Reply in the reader', async () => {
  const request: InboxTargetRequest = {
    scope: {},
    recordId: 'r1',
    conversation: { source: 'teams', accountId: 'T', identity: { kind: 'native', id: '19:chat' } },
  };
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SourceReader, {
          request,
          sessionKey: 'k',
          onRecord: vi.fn(),
          onDisplayed: vi.fn(),
          onReadChoice: vi.fn(),
        }),
      ),
    ),
  );
  for (let i = 0; i < 5; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  const box = host.querySelector('section[aria-label="Reply box"]');
  const field = box?.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Mina Torres"]');
  expect(field).toBeTruthy();
  expect(box?.querySelector('button.teams-draft__send')).not.toBeNull();
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reply')!.click());
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  // The box registered its reply handle, so the message's Reply stays in the Inbox reader and focuses the box.
  expect(replyAvailable).toBe(true);
  expect(document.activeElement).toBe(field);
  for (const call of Object.values(sends)) expect(call).not.toHaveBeenCalled();
});

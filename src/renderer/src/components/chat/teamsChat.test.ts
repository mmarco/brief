// @vitest-environment jsdom
/**
 * The Teams facts around the shared readers and composers (unify-teams-shared-surfaces D5): one stable scope, and
 * held grants that stay until a newer read replaces them.
 */
import React, { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief.js';
import { TeamsChatProvider, TeamsConversationScope, useTeamsChat, useTeamsGrant, type TeamsGrant } from './teamsChat';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const view = {
  accounts: [{ key: 'tenant:alex', address: 'alex@example.org' }],
  conversations: [{ id: '19:chat', kind: 'direct', teamId: null, name: 'Mina Torres' }],
  messages: [],
  older: false,
  more: false,
};
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
const settle = async (times = 5) => {
  for (let i = 0; i < times; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};

// The scope resolves the Microsoft key after it opens. Its children keep their identity across that resolve, so the
// reader and the reply box mount once: one history read, no flicker and no lost focus.
it('mounts its children once while the Teams key resolves', async () => {
  let resolveLink!: (value: unknown) => void;
  setBriefForTests({
    chatTeamsLink: () => new Promise((resolve) => (resolveLink = resolve)),
    readTeamsView: async () => view,
  } as never);
  let mounts = 0;
  const keys: Array<string | null> = [];
  function Child(): JSX.Element {
    const chat = useTeamsChat();
    keys.push(chat?.accountKey ?? null);
    useEffect(() => {
      mounts++;
    }, []);
    return React.createElement('div', { 'data-testid': 'child' });
  }
  await act(async () =>
    root.render(
      React.createElement(
        TeamsConversationScope,
        { conversation: { source: 'teams', accountId: 'T', nativeConversationId: '19:chat' }, revision: 0 },
        React.createElement(Child),
      ),
    ),
  );
  expect(mounts).toBe(1);
  await act(async () =>
    resolveLink({
      conversation: { source: 'teams', accountId: 'T', nativeConversationId: '19:chat' },
      messageId: null,
      accountKey: 'tenant:alex',
    }),
  );
  await settle();
  expect(keys.at(-1)).toBe('tenant:alex');
  expect(mounts).toBe(1);
});

// A chat-state revision reads the grants again. Until the new read arrives the open menu keeps the grants it has, and a
// late reply asked before the revision never replaces a newer one.
it('keeps the held grants across a revision and ignores a reply from an older revision', async () => {
  const replies: Array<(edit: boolean) => void> = [];
  const teamsMessagePermissions = vi.fn(
    (_a: string, _c: string, _r: string | null, ids: { id: string; revision: number }[]) =>
      new Promise((resolve) =>
        replies.push((edit) =>
          resolve({ send: true, owned: ids.map((m) => ({ id: m.id, revision: m.revision, edit, delete: edit })) }),
        ),
      ),
  );
  setBriefForTests({ readTeamsView: async () => view, teamsMessagePermissions } as never);
  const seen: Array<TeamsGrant | undefined> = [];
  function Row(): JSX.Element {
    const grant = useTeamsGrant(useTeamsChat(), null, 'm', 1);
    seen.push(grant);
    return React.createElement('div');
  }
  const show = (revision: number) =>
    act(async () =>
      root.render(
        React.createElement(
          TeamsChatProvider,
          { accountKey: 'tenant:alex', conversation: '19:chat', revision },
          React.createElement(Row),
        ),
      ),
    );
  await show(0);
  await settle();
  expect(replies).toHaveLength(1);
  await act(async () => replies[0]!(true));
  await settle();
  expect(seen.at(-1)?.edit).toBe(true);
  // Revision 1 asks again. The grants stay while that read is in flight.
  await show(1);
  await settle();
  expect(replies).toHaveLength(2);
  expect(seen.at(-1)?.edit).toBe(true);
  // Revision 2 asks again before the reply of revision 1 arrives.
  await show(2);
  await settle();
  expect(replies).toHaveLength(3);
  // The newest read answers first: no grant now.
  await act(async () => replies[2]!(false));
  await settle();
  expect(seen.at(-1)?.edit).toBe(false);
  // The late reply of revision 1 arrives with a grant. It is ignored.
  await act(async () => replies[1]!(true));
  await settle();
  expect(seen.at(-1)?.edit).toBe(false);
});

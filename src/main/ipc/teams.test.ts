import { connectTeamsAccount, pauseTeamsAccount } from '../../db/teams/teamsSourceAccounts';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getNewTeamsChatDraft, getTeamsDraft, saveNewTeamsChatDraft, saveTeamsDraft } from '../../db/teams/teamsDrafts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installOrdinaryLiveGuard, installTestLiveGuard } from '../testing/liveTestGuard';
import { liveTestGuardState } from '../liveTestGuard';
import { open } from '../../db';
import { TeamsStore } from '../../db/teams/store';
import { createTeamsIpc } from './teams';
import { requestConversationImport } from '../conversationImport';
import { teamsAccountId, teamsSourceState } from '../../db/teams/teamsSourceAccounts';

vi.mock('../conversationImport', () => ({ requestConversationImport: vi.fn() }));

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const accountKey = `${tenant}:ada@example.org`;
function fixture(path = ':memory:') {
  const db = open(path);
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(accountKey, 'ada@example.org', tenant);
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
  connectTeamsAccount(db, accountKey);
  const store = new TeamsStore(db, accountKey);
  store.commit({
    accountKey,
    stream: 'direct:c',
    previous: null,
    next: '1',
    conversations: [{ id: 'c', kind: 'direct', name: 'Ada' }],
    messages: [
      {
        id: 'm',
        conversation: 'c',
        author: 'me',
        body: 'old',
        sentAt: 1,
        revision: 2,
        parent: null,
        deleted: false,
        mentions: [],
        files: [],
        reactions: [],
      },
    ],
  });
  const dispatch = vi.fn(async () => 'confirmed' as const);
  const port = {
    accountKey,
    current: () => true,
    identity: async () => ({ tenant, address: 'ada@example.org', url: 'https://teams.cloud.microsoft/', guest: false }),
    now: () => 5,
    inspect: async () => ({
      kind: 'direct' as const,
      allowed: true,
      conversation: 'c',
      root: null,
      message: 'm',
      revision: 2,
      own: true,
      recipients: [],
      body: 'old',
      mentions: [],
      files: [],
    }),
    dispatch,
  };
  const request = {
    accountKey,
    attempt: 'attempt',
    action: { kind: 'delete' as const, conversation: 'c', message: 'm', revision: 2, confirmed: true as const },
  };
  return { db, store, port, dispatch, request };
}

it('keeps the Teams action route unavailable without a main-owned capability', async () => {
  const f = fixture();
  try {
    const ipc = createTeamsIpc({ db: () => f.db });
    await expect(ipc.teamsAction(null, f.request)).rejects.toThrow('teams-action-unavailable');
    expect(f.store.pending()).toEqual([]);
  } finally {
    f.db.close();
  }
});
it('returns exact start evidence only from an authorized adapter', async () => {
  const f = fixture();
  try {
    const dispatch = vi.fn(async () => ({
      state: 'confirmed' as const,
      attempt: 'start-1',
      conversationId: 'new-chat',
      messageId: 'first-message',
    }));
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: () => true,
        recipients: () => [{ id: 'person', name: 'Person' }],
        port: () => ({
          ...f.port,
          dispatch,
          inspect: async () => ({
            kind: 'direct' as const,
            allowed: true,
            conversation: null,
            root: null,
            message: null,
            revision: null,
            own: true,
            recipients: ['person'],
            body: 'Hello',
            mentions: [],
            files: [],
          }),
        }),
      },
    });
    // A new chat sends only from its saved draft (unify-teams-shared-surfaces 5.11).
    const draft = saveNewTeamsChatDraft(f.db, {
      account: accountKey,
      id: null,
      revision: 0,
      body: 'Hello',
      recipients: [{ id: 'person', name: 'Person' }],
    });
    await expect(
      ipc.teamsAction(null, {
        accountKey,
        attempt: 'start-1',
        newChat: { id: draft.id!, revision: draft.revision },
        action: { kind: 'start', recipients: ['person'], body: 'Hello', mentions: [], files: [] },
      }),
    ).resolves.toEqual({
      state: 'confirmed',
      attempt: 'start-1',
      conversationId: 'new-chat',
      messageId: 'first-message',
    });
    expect(dispatch).toHaveBeenCalledOnce();
    expect(f.store.pending()).toEqual([]);
    // The confirmed evidence also removes the saved draft, as a plain confirmed outcome does.
    expect(getNewTeamsChatDraft(f.db, { id: draft.id! })).toBeNull();
  } finally {
    f.db.close();
  }
});

it('requires main authorization and deletion confirmation before native dispatch', async () => {
  const f = fixture();
  try {
    const authorize = vi.fn(async () => false);
    const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize, port: () => f.port } });
    await expect(ipc.teamsAction(null, f.request)).rejects.toThrow('teams-action-not-authorized');
    await expect(
      ipc.teamsAction(null, { ...f.request, action: { ...f.request.action, confirmed: false as never } }),
    ).rejects.toThrow();
    expect(f.dispatch).not.toHaveBeenCalled();
    expect(f.store.pending()).toEqual([]);
  } finally {
    f.db.close();
  }
});

it('journals and dispatches only against the connected work account held by main', async () => {
  const f = fixture();
  try {
    const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize: async () => true, port: () => f.port } });
    expect(await ipc.teamsAction(null, f.request)).toBe('confirmed');
    expect(f.dispatch).toHaveBeenCalledOnce();
    expect(f.store.pending()).toEqual([]);
    f.db
      .prepare("UPDATE browser_accounts SET state='sign-in-needed' WHERE provider='microsoft' AND account_key=?")
      .run(accountKey);
    await expect(ipc.teamsAction(null, { ...f.request, attempt: 'later' })).rejects.toThrow(
      'teams-account-unavailable',
    );
    expect(f.dispatch).toHaveBeenCalledOnce();
  } finally {
    f.db.close();
  }
});
it('refuses a renewed browser generation during async authorization', async () => {
  const f = fixture();
  try {
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: async () => {
          f.db
            .prepare("UPDATE browser_accounts SET updated_at=6 WHERE provider='microsoft' AND account_key=?")
            .run(accountKey);
          return true;
        },
        port: () => f.port,
      },
    });
    await expect(ipc.teamsAction(null, f.request)).rejects.toThrow('teams-account-unavailable');
    expect(f.dispatch).not.toHaveBeenCalled();
    expect(f.store.pending()).toEqual([]);
  } finally {
    f.db.close();
  }
});
it('leaves an effect uncertain when the browser generation changes during dispatch', async () => {
  const f = fixture();
  try {
    f.port.dispatch = vi.fn(async () => {
      f.db
        .prepare("UPDATE browser_accounts SET updated_at=7 WHERE provider='microsoft' AND account_key=?")
        .run(accountKey);
      return 'confirmed' as const;
    });
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: { authorize: async () => true, port: () => f.port },
    });
    expect(await ipc.teamsAction(null, f.request)).toBe('uncertain');
    expect(f.port.dispatch).toHaveBeenCalledOnce();
    expect(f.store.pending()).toMatchObject([{ id: 'attempt', operation: 'delete' }]);
  } finally {
    f.db.close();
  }
});

it('refuses a stale held chat revision even if the remote inspector returns the old snapshot', async () => {
  const f = fixture();
  try {
    const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize: () => true, port: () => f.port } });
    f.db.exec('UPDATE teams_messages SET revision=3');
    await expect(ipc.teamsAction(null, f.request)).rejects.toThrow('teams-target-mismatch');
    expect(f.dispatch).not.toHaveBeenCalled();
  } finally {
    f.db.close();
  }
});

it('blocks an old draft version before a provider operation', async () => {
  const f = fixture();
  try {
    const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize: () => true, port: () => f.port } });
    await expect(
      ipc.teamsAction(null, {
        accountKey,
        attempt: 'outdated',
        draft: { version: 2, generation: 0 },
        action: { kind: 'send', conversation: 'c', root: null, body: 'unexpected', mentions: [], files: [] },
      }),
    ).rejects.toThrow('teams-draft-stale');
    expect(f.dispatch).not.toHaveBeenCalled();
  } finally {
    f.db.close();
  }
});

it('refuses a file reference without a verified upload grant', async () => {
  const f = fixture();
  try {
    const authorize = vi.fn(() => true);
    const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize, port: () => f.port } });
    await expect(
      ipc.teamsAction(null, {
        accountKey,
        attempt: 'upload',
        action: { kind: 'start', recipients: ['person'], body: '', files: ['stored'], mentions: [] },
      }),
    ).rejects.toThrow('teams-file-unavailable');
    expect(authorize).not.toHaveBeenCalled();
    expect(f.dispatch).not.toHaveBeenCalled();
  } finally {
    f.db.close();
  }
});

it('settles the exact frozen send before renderer cleanup and refuses a replay after restart', async () => {
  const f = fixture();
  try {
    const target = { account: accountKey, conversation: 'c', root: null };
    const inspect = async () => ({ ...(await f.port.inspect()), message: null, revision: null });
    const draft = saveTeamsDraft(f.db, { ...getTeamsDraft(f.db, target), body: 'old' });
    const request = {
      accountKey,
      attempt: 'confirmed',
      draft,
      action: { kind: 'send' as const, conversation: 'c', root: null, body: 'old', files: [], mentions: [] },
    };
    const ipc = () =>
      createTeamsIpc({ db: () => f.db, capability: { authorize: () => true, port: () => ({ ...f.port, inspect }) } });
    expect(await ipc().teamsAction(null, request)).toBe('confirmed');
    expect(getTeamsDraft(f.db, target)).toMatchObject({ body: '', version: 2 });
    await expect(ipc().teamsAction(null, { ...request, attempt: 'repeat' })).rejects.toThrow('teams-draft-stale');
    expect(f.dispatch).toHaveBeenCalledOnce();
  } finally {
    f.db.close();
  }
});
// Value: protects=a confirmed Teams send imports at once through the ordinary check (messaging-polish D6);
// fails_when=the send owner never asks, asks for an edit or delete, or names another account, generation or chat;
// why_new=task 4.4; seam=requestConversationImport
it('asks for an import of the conversation after a confirmed send, and none for a delete', async () => {
  const f = fixture();
  try {
    vi.mocked(requestConversationImport).mockClear();
    const target = { account: accountKey, conversation: 'c', root: null };
    const inspect = async () => ({ ...(await f.port.inspect()), message: null, revision: null });
    const draft = saveTeamsDraft(f.db, { ...getTeamsDraft(f.db, target), body: 'old' });
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: { authorize: () => true, port: () => ({ ...f.port, inspect }) },
    });
    await ipc.teamsAction(null, {
      accountKey,
      attempt: 'sent',
      draft,
      action: { kind: 'send' as const, conversation: 'c', root: null, body: 'old', files: [], mentions: [] },
    });
    expect(requestConversationImport).toHaveBeenCalledTimes(1);
    expect(requestConversationImport).toHaveBeenCalledWith({
      accountId: teamsAccountId(f.db, accountKey),
      generation: teamsSourceState(f.db, accountKey).generation,
      source: 'teams',
      nativeConversationId: 'c',
    });
    vi.mocked(requestConversationImport).mockClear();
    await createTeamsIpc({ db: () => f.db, capability: { authorize: () => true, port: () => f.port } }).teamsAction(
      null,
      f.request,
    );
    expect(requestConversationImport).not.toHaveBeenCalled();
  } finally {
    f.db.close();
  }
});
it('retains a refused draft for explicit retry and locks an uncertain send across restart', async () => {
  const owned = mkdtempSync(join(tmpdir(), 'teams-outbox-'));
  const path = join(owned, 'attempt.db');
  const f = fixture(path);
  try {
    const target = { account: accountKey, conversation: 'c', root: null };
    const inspect = async () => ({ ...(await f.port.inspect()), message: null, revision: null });
    const draft = saveTeamsDraft(f.db, { ...getTeamsDraft(f.db, target), body: 'old' });
    const request = {
      accountKey,
      attempt: 'retry',
      draft,
      action: { kind: 'send' as const, conversation: 'c', root: null, body: 'old', files: [], mentions: [] },
    };
    const dispatch = vi.fn().mockRejectedValueOnce(Error('interrupted'));
    const inspectFirst = vi.fn().mockRejectedValueOnce(Error('no control')).mockImplementation(inspect);
    const ipc = () =>
      createTeamsIpc({
        db: () => f.db,
        capability: { authorize: () => true, port: () => ({ ...f.port, dispatch, inspect: inspectFirst }) },
      });
    expect(await ipc().teamsAction(null, request)).toBe('refused');
    expect(getTeamsDraft(f.db, target)).toEqual(draft);
    expect(await ipc().teamsAction(null, { ...request, attempt: 'second' })).toBe('uncertain');
    f.db.close();
    f.db = open(path);
    expect(getTeamsDraft(f.db, target)).toMatchObject({ pending: true, body: 'old' });
    expect(() => saveTeamsDraft(f.db, { ...draft, body: '' })).toThrow('teams-send-pending');
    await expect(ipc().teamsAction(null, { ...request, attempt: 'duplicate' })).rejects.toThrow('teams-send-pending');
    expect(dispatch).toHaveBeenCalledOnce();
    new TeamsStore(f.db, accountKey).settle('second', 'confirmed', 7);
    expect(getTeamsDraft(f.db, target)).toMatchObject({ body: '', version: 2 });
  } finally {
    f.db.close();
    rmSync(owned, { recursive: true, force: true });
  }
});

it('cancels authorization after Teams pauses and resumes on the same Outlook session', async () => {
  const f = fixture();
  try {
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: () => {
          pauseTeamsAccount(f.db, accountKey);
          connectTeamsAccount(f.db, accountKey);
          return true;
        },
        port: () => f.port,
      },
    });
    await expect(ipc.teamsAction(null, f.request)).rejects.toThrow('teams-account-unavailable');
    expect(f.dispatch).not.toHaveBeenCalled();
  } finally {
    f.db.close();
  }
});

it('holds the Microsoft page lease across inspection, dispatch and settlement', async () => {
  const f = fixture();
  const events: string[] = [];
  try {
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: () => true,
        withPort: async (key, action, current, run) => {
          expect(key).toBe(accountKey);
          expect(action).toEqual(f.request.action);
          expect(current()).toBe(true);
          events.push('leased');
          try {
            return await run({
              ...f.port,
              dispatch: async () => {
                events.push('dispatched');
                return 'confirmed' as const;
              },
            });
          } finally {
            events.push('released');
            expect(f.store.pending()).toEqual([]);
          }
        },
      },
    });
    await expect(ipc.teamsAction(null, f.request)).resolves.toBe('confirmed');
    expect(events).toEqual(['leased', 'dispatched', 'released']);
  } finally {
    f.db.close();
  }
});
it('refuses a stale account while waiting on a Microsoft page', async () => {
  const f = fixture();
  try {
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: () => true,
        withPort: async (_key, _action, current, run) => {
          pauseTeamsAccount(f.db, accountKey);
          expect(current()).toBe(false);
          return run(f.port);
        },
      },
    });
    await expect(ipc.teamsAction(null, f.request)).rejects.toThrow('teams-account-unavailable');
    expect(f.dispatch).not.toHaveBeenCalled();
    expect(f.store.pending()).toEqual([]);
  } finally {
    f.db.close();
  }
});
it('exposes native send only for a verified accessible selected chat, without opening a page', async () => {
  const f = fixture();
  try {
    const { teamsBrowserCapability } = await import('../sources/microsoft/teamsAccess');
    const { setTeamsImportChoice } = await import('../../db/teams/teamsImportSettings');
    const withAccountPage = vi.fn();
    const capability = teamsBrowserCapability(() => f.db, { state: () => 'connected', withAccountPage });
    const send = { kind: 'send', conversation: 'c', root: null, body: 'Hello', mentions: [], files: [] } as const;
    const action = { ...send, files: [], mentions: [] };
    expect(capability.authorize(accountKey, action)).toBe(false);
    setTeamsImportChoice(f.db, accountKey, 'c', true);
    expect(capability.permissions?.(accountKey, 'c', null)?.send).toBe(true);
    expect(capability.authorize(accountKey, action)).toBe(true);
    expect(capability.authorize(accountKey, { ...action, files: ['fake'] })).toBe(false);
    expect(capability.authorize(accountKey, { ...action, teamId: 'foreign' })).toBe(false);
    expect(capability.permissions?.(accountKey, 'c', 'root')).toBeUndefined();
    pauseTeamsAccount(f.db, accountKey);
    expect(capability.authorize(accountKey, action)).toBe(false);
    expect(withAccountPage).not.toHaveBeenCalled();
  } finally {
    f.db.close();
  }
});

it('requires the exact held own revision for native self edits and removals', async () => {
  const f = fixture();
  try {
    const { teamsBrowserCapability } = await import('../sources/microsoft/teamsAccess');
    const { setTeamsImportChoice } = await import('../../db/teams/teamsImportSettings');
    const conversation = '48:notes';
    setTeamsImportChoice(f.db, accountKey, conversation, true);
    const row = {
      conversation,
      body: 'Held text',
      id: 'm',
      revision: 7,
      author: 'self',
      own: true,
      sentAt: 10,
      parent: null,
      deleted: false,
      mentions: [],
      files: [],
      reactions: [],
    };
    f.store.commit({
      accountKey,
      stream: conversation,
      previous: null,
      next: 'one',
      conversations: [],
      messages: [row, { ...row, id: 'foreign', own: false }],
    });
    const capability = teamsBrowserCapability(() => f.db, { state: () => 'connected', withAccountPage: vi.fn() });
    const action = { kind: 'delete' as const, conversation, message: 'm', revision: 7, confirmed: true as const };
    expect(capability.authorize(accountKey, action)).toBe(true);
    expect(capability.authorize(accountKey, { ...action, revision: 6 })).toBe(false);
    expect(capability.authorize(accountKey, { ...action, message: 'foreign' })).toBe(false);
    expect(
      capability.permissions?.(accountKey, conversation, null, [
        { id: 'm', revision: 7 },
        { id: 'foreign', revision: 7 },
      ])?.owned,
    ).toEqual([{ id: 'm', revision: 7, edit: true, delete: true }]);
  } finally {
    f.db.close();
  }
});

it('limits native post and reply grants to the selected channel, verified root and own revision', async () => {
  const f = fixture();
  try {
    const { teamsBrowserCapability } = await import('../sources/microsoft/teamsAccess');
    const { setTeamsImportChoice } = await import('../../db/teams/teamsImportSettings');
    const row = {
      conversation: 'chan',
      id: 'post',
      parent: null,
      revision: 2,
      author: 'me',
      own: true,
      body: 'original',
      sentAt: 1,
      deleted: false,
      files: [],
      mentions: [],
      reactions: [],
    };
    f.store.commit({
      accountKey,
      stream: 'chan',
      previous: null,
      next: '1',
      conversations: [{ id: 'chan', kind: 'channel', name: 'Channel', teamId: 'team' }],
      messages: [row, { ...row, id: 'reply', parent: 'post' }],
    });
    const cap = teamsBrowserCapability(() => f.db, { state: () => 'connected', withAccountPage: vi.fn() });
    const action = {
      kind: 'send' as const,
      conversation: 'chan',
      teamId: 'team',
      root: 'post',
      body: 'text',
      mentions: [],
      files: [],
    };
    expect(cap.authorize(accountKey, action)).toBe(false);
    setTeamsImportChoice(f.db, accountKey, 'chan', true);
    expect(cap.authorize(accountKey, action)).toBe(true);
    expect(cap.authorize(accountKey, { ...action, root: null })).toBe(true);
    expect(cap.authorize(accountKey, { ...action, root: 'reply' })).toBe(false);
    expect(cap.authorize(accountKey, { ...action, teamId: 'other' })).toBe(false);
    expect(
      cap.permissions?.(accountKey, 'chan', 'post', [
        { id: 'reply', revision: 2 },
        { id: 'post', revision: 2 },
      ]),
    ).toEqual({ send: true, owned: [{ id: 'reply', revision: 2, edit: true, delete: true }] });
  } finally {
    f.db.close();
  }
});

// unify-teams-shared-surfaces task 4.5: the shared toolbar asks for the held grants of the shown messages only.
it('answers the held grants of the shown Teams messages, and none for an unknown account', () => {
  const f = fixture();
  try {
    const permissions = vi.fn(() => ({ send: true, owned: [{ id: 'm', revision: 2, edit: true, delete: true }] }));
    const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize: async () => true, permissions } });
    const shown = [{ id: 'm', revision: 2 }];
    expect(ipc.teamsMessagePermissions(null, accountKey, 'c', null, shown)).toEqual({
      send: true,
      owned: [{ id: 'm', revision: 2, edit: true, delete: true }],
    });
    expect(permissions).toHaveBeenCalledWith(accountKey, 'c', null, shown);
    expect(ipc.teamsMessagePermissions(null, `${tenant}:other@example.org`, 'c', null, shown)).toEqual({
      send: false,
      owned: [],
    });
    expect(f.dispatch).not.toHaveBeenCalled();
  } finally {
    f.db.close();
  }
});

// unify-teams-shared-surfaces 5.11: a new chat's first send is fenced by its saved chat_drafts row, and the row stays
// until Teams confirms the send.
it('fences a new chat on its saved draft and removes the draft only after a confirmed send', async () => {
  const f = fixture();
  try {
    const inspect = async () => ({
      ...(await f.port.inspect()),
      kind: 'direct' as const,
      conversation: null,
      message: null,
      revision: null,
      recipients: ['mina'],
      body: 'Hello',
    });
    const dispatch = vi
      .fn()
      .mockResolvedValueOnce('confirmed' as const)
      .mockResolvedValue('confirmed' as const);
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: () => true,
        recipients: () => [{ id: 'mina', name: 'Mina Torres' }],
        port: () => ({ ...f.port, inspect, dispatch }),
      },
    });
    const action = { kind: 'start' as const, recipients: ['mina'], body: 'Hello', mentions: [], files: [] };
    const draft = saveNewTeamsChatDraft(f.db, {
      account: accountKey,
      id: null,
      revision: 0,
      body: 'Hello',
      recipients: [{ id: 'mina', name: 'Mina Torres' }],
    });
    // No draft, an older revision or other text: refused before any provider operation.
    await expect(ipc.teamsAction(null, { accountKey, attempt: 'none', action })).rejects.toThrow('teams-draft-stale');
    await expect(
      ipc.teamsAction(null, { accountKey, attempt: 'old', newChat: { id: draft.id!, revision: 0 }, action }),
    ).rejects.toThrow('teams-draft-stale');
    await expect(
      ipc.teamsAction(null, {
        accountKey,
        attempt: 'other',
        newChat: { id: draft.id!, revision: draft.revision },
        action: { ...action, body: 'Other' },
      }),
    ).rejects.toThrow('teams-draft-stale');
    expect(dispatch).not.toHaveBeenCalled();
    expect(
      await ipc.teamsAction(null, {
        accountKey,
        attempt: 'first',
        newChat: { id: draft.id!, revision: draft.revision },
        action,
      }),
    ).toBe('confirmed');
    expect(getNewTeamsChatDraft(f.db, { id: draft.id! })).toBeNull();
  } finally {
    f.db.close();
  }
});

it('keeps a new chat draft when its first send is uncertain', async () => {
  const f = fixture();
  try {
    const inspect = async () => ({
      ...(await f.port.inspect()),
      kind: 'direct' as const,
      conversation: null,
      message: null,
      revision: null,
      recipients: ['mina'],
      body: 'Hello',
    });
    const dispatch = vi.fn().mockRejectedValue(Error('timeout'));
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: () => true,
        recipients: () => [{ id: 'mina', name: 'Mina Torres' }],
        port: () => ({ ...f.port, inspect, dispatch }),
      },
    });
    const draft = saveNewTeamsChatDraft(f.db, {
      account: accountKey,
      id: null,
      revision: 0,
      body: 'Hello',
      recipients: [{ id: 'mina', name: 'Mina Torres' }],
    });
    const request = {
      accountKey,
      attempt: 'unknown',
      newChat: { id: draft.id!, revision: draft.revision },
      action: { kind: 'start' as const, recipients: ['mina'], body: 'Hello', mentions: [], files: [] },
    };
    expect(await ipc.teamsAction(null, request)).toBe('uncertain');
    expect(getNewTeamsChatDraft(f.db, { id: draft.id! })).toMatchObject({ body: 'Hello' });
  } finally {
    f.db.close();
  }
});

it('refuses a second start of a new chat draft while its first send is uncertain', async () => {
  const f = fixture();
  try {
    const inspect = async () => ({
      ...(await f.port.inspect()),
      kind: 'direct' as const,
      conversation: null,
      message: null,
      revision: null,
      recipients: ['mina'],
      body: 'Hello',
    });
    const dispatch = vi.fn().mockRejectedValue(Error('timeout'));
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: {
        authorize: () => true,
        recipients: () => [{ id: 'mina', name: 'Mina Torres' }],
        port: () => ({ ...f.port, inspect, dispatch }),
      },
    });
    const draft = saveNewTeamsChatDraft(f.db, {
      account: accountKey,
      id: null,
      revision: 0,
      body: 'Hello',
      recipients: [{ id: 'mina', name: 'Mina Torres' }],
    });
    const request = {
      accountKey,
      newChat: { id: draft.id!, revision: draft.revision },
      action: { kind: 'start' as const, recipients: ['mina'], body: 'Hello', mentions: [], files: [] },
    };
    expect(await ipc.teamsAction(null, { ...request, attempt: 'first' })).toBe('uncertain');
    // The reopened draft reports the uncertain attempt, so the composer opens locked.
    expect(getNewTeamsChatDraft(f.db, { id: draft.id! })).toMatchObject({ body: 'Hello', pending: true });
    // The same draft, at the same revision, from a fresh composer: main refuses before any provider operation.
    await expect(ipc.teamsAction(null, { ...request, attempt: 'second' })).rejects.toThrow('teams-send-pending');
    expect(dispatch).toHaveBeenCalledOnce();
    // The locked draft cannot change its text or people either.
    expect(() =>
      saveNewTeamsChatDraft(f.db, {
        account: accountKey,
        id: draft.id,
        revision: draft.revision,
        body: 'Hello again',
        recipients: [{ id: 'mina', name: 'Mina Torres' }],
      }),
    ).toThrow('teams-send-pending');
    expect(f.store.pending().map((row) => row.id)).toEqual(['first']);
  } finally {
    f.db.close();
  }
});

// An uncertain edit, delete or reaction is never offered or sent again until it settles: the held grants of that
// message report it pending, with no edit, delete or reaction grant, and main refuses a second change.
it('offers no change and refuses a second one for a message with an uncertain attempt', async () => {
  const f = fixture();
  try {
    f.port.dispatch = vi.fn(async () => {
      throw Error('timeout');
    });
    const permissions = vi.fn(() => ({
      send: true,
      owned: [{ id: 'm', revision: 2, edit: true, delete: true }],
      reactions: [{ id: 'm', revision: 2, choices: ['like'], current: null }],
    }));
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: { authorize: async () => true, permissions, port: () => f.port },
    });
    const shown = [{ id: 'm', revision: 2 }];
    expect(ipc.teamsMessagePermissions(null, accountKey, 'c', null, shown).owned).toHaveLength(1);
    expect(await ipc.teamsAction(null, f.request)).toBe('uncertain');
    expect(ipc.teamsMessagePermissions(null, accountKey, 'c', null, shown)).toEqual({
      send: true,
      owned: [],
      reactions: [],
      pending: ['m'],
    });
    await expect(
      ipc.teamsAction(null, {
        accountKey,
        attempt: 'second',
        action: { kind: 'reaction', conversation: 'c', message: 'm', revision: 2, emoji: 'like' },
      }),
    ).rejects.toThrow('teams-action-pending');
    expect(f.port.dispatch).toHaveBeenCalledOnce();
    expect(f.store.pending().map((row) => row.id)).toEqual(['attempt']);
  } finally {
    f.db.close();
  }
});

describe('the live test send guard (add-personal-test-profiles task 7.3)', () => {
  let remove = (): void => {};
  afterEach(() => remove());
  /** Stores the account and `8:orgid:friend` (or `stored`) as the members of the direct chat `c`. */
  function members(
    f: ReturnType<typeof fixture>,
    stored = [
      { id: '8:orgid:me', name: 'Me' },
      { id: '8:orgid:friend', name: 'Ada' },
    ],
  ) {
    f.store.commit({
      accountKey,
      stream: 'direct:c',
      previous: '1',
      next: '2',
      conversations: [
        {
          id: 'c',
          kind: 'direct',
          name: 'Ada',
          members: stored,
        },
      ],
      messages: [],
    });
  }
  /** A send to chat `c`, whose stored members are the account and `8:orgid:friend`. */
  async function send(f: ReturnType<typeof fixture>, attempt = 'guarded', stored = false) {
    if (!stored) members(f);
    const target = { account: accountKey, conversation: 'c', root: null };
    const inspect = vi.fn(async () => ({ ...(await f.port.inspect()), message: null, revision: null }));
    const draft = saveTeamsDraft(f.db, { ...getTeamsDraft(f.db, target), body: 'old' });
    const ipc = createTeamsIpc({
      db: () => f.db,
      capability: { authorize: () => true, port: () => ({ ...f.port, inspect }) },
    });
    const result = ipc.teamsAction(null, {
      accountKey,
      attempt,
      draft,
      action: { kind: 'send' as const, conversation: 'c', root: null, body: 'old', files: [], mentions: [] },
    });
    return { result, inspect, target };
  }

  it('refuses a member outside the allowlist before the Teams page is touched, and keeps the draft', async () => {
    const f = fixture();
    remove = installTestLiveGuard([
      { role: 'teams-self', sourceKind: 'teams', value: 'self', providerId: '8:orgid:me' },
    ]);
    try {
      const s = await send(f);
      await expect(s.result).rejects.toThrow('live-test-recipient-refused');
      expect(s.inspect).not.toHaveBeenCalled();
      expect(f.dispatch).not.toHaveBeenCalled();
      expect(f.store.pending()).toEqual([]);
      expect(getTeamsDraft(f.db, s.target)).toMatchObject({ body: 'old' });
    } finally {
      f.db.close();
    }
  });

  it('dispatches when every member other than the account is allowlisted by provider id', async () => {
    const f = fixture();
    remove = installTestLiveGuard([
      { role: 'teams-self', sourceKind: 'teams', value: 'self', providerId: '8:orgid:me' },
      { role: 'teams-friend', sourceKind: 'teams', value: 'Ada', providerId: '8:orgid:friend' },
    ]);
    try {
      const s = await send(f);
      expect(await s.result).toBe('confirmed');
      expect(f.dispatch).toHaveBeenCalledOnce();
    } finally {
      f.db.close();
    }
  });

  it('refuses a direct chat whose stored members are not the account and one other member', async () => {
    const self = { role: 'teams-self', sourceKind: 'teams' as const, value: 'self', providerId: '8:orgid:me' };
    const friend = { role: 'teams-friend', sourceKind: 'teams' as const, value: 'Ada', providerId: '8:orgid:friend' };
    const extra = { role: 'teams-extra', sourceKind: 'teams' as const, value: 'Eve', providerId: '8:orgid:extra' };
    remove = installTestLiveGuard([self, friend, extra], { sendLimit: 10 });
    // The account alone would look like the account's own conversation; three members are more than one other.
    for (const stored of [
      [{ id: '8:orgid:me', name: 'Me' }],
      [
        { id: '8:orgid:me', name: 'Me' },
        { id: '8:orgid:friend', name: 'Ada' },
        { id: '8:orgid:extra', name: 'Eve' },
      ],
    ]) {
      const f = fixture();
      try {
        members(f, stored);
        const s = await send(f, `stored-${stored.length}`, true);
        await expect(s.result, String(stored.length)).rejects.toThrow('live-test-recipient-refused');
        expect(f.dispatch).not.toHaveBeenCalled();
      } finally {
        f.db.close();
      }
    }
  });

  it('dispatches as before under the guard of an ordinary profile', async () => {
    const f = fixture();
    const ordinary = installOrdinaryLiveGuard();
    remove = ordinary.remove;
    try {
      const s = await send(f);
      expect(await s.result).toBe('confirmed');
      expect(f.dispatch).toHaveBeenCalledOnce();
      expect(ordinary.lines).toEqual([]);
    } finally {
      f.db.close();
    }
  });

  it('dispatches the same draft once the member is allowlisted after a refusal', async () => {
    const f = fixture();
    const self = { role: 'teams-self', sourceKind: 'teams' as const, value: 'self', providerId: '8:orgid:me' };
    remove = installTestLiveGuard([self]);
    try {
      await expect((await send(f, 'first')).result).rejects.toThrow('live-test-recipient-refused');
      remove();
      remove = installTestLiveGuard([
        self,
        { role: 'teams-friend', sourceKind: 'teams', value: 'Ada', providerId: '8:orgid:friend' },
      ]);
      expect(await (await send(f, 'second', true)).result).toBe('confirmed');
      expect(f.dispatch).toHaveBeenCalledOnce();
    } finally {
      f.db.close();
    }
  });

  it('refuses a delete in a conversation with a member outside the allowlist, before the page is touched', async () => {
    const f = fixture();
    members(f);
    remove = installTestLiveGuard([
      { role: 'teams-self', sourceKind: 'teams', value: 'self', providerId: '8:orgid:me' },
    ]);
    try {
      const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize: async () => true, port: () => f.port } });
      await expect(ipc.teamsAction(null, f.request)).rejects.toThrow('live-test-recipient-refused');
      expect(f.dispatch).not.toHaveBeenCalled();
      expect(f.store.pending()).toEqual([]);
    } finally {
      f.db.close();
    }
  });

  it('runs a delete in an allowlisted conversation without counting it against the send limit', async () => {
    const f = fixture();
    members(f);
    remove = installTestLiveGuard(
      [
        { role: 'teams-self', sourceKind: 'teams', value: 'self', providerId: '8:orgid:me' },
        { role: 'teams-friend', sourceKind: 'teams', value: 'Ada', providerId: '8:orgid:friend' },
      ],
      { sendLimit: 1 },
    );
    try {
      const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize: async () => true, port: () => f.port } });
      expect(await ipc.teamsAction(null, f.request)).toBe('confirmed');
      expect(f.dispatch).toHaveBeenCalledOnce();
      expect(liveTestGuardState().dispatched).toBe(0);
    } finally {
      f.db.close();
    }
  });

  it('runs a delete as before under the guard of an ordinary profile', async () => {
    const f = fixture();
    members(f);
    const ordinary = installOrdinaryLiveGuard();
    remove = ordinary.remove;
    try {
      const ipc = createTeamsIpc({ db: () => f.db, capability: { authorize: async () => true, port: () => f.port } });
      expect(await ipc.teamsAction(null, f.request)).toBe('confirmed');
      expect(ordinary.lines).toEqual([]);
    } finally {
      f.db.close();
    }
  });
});

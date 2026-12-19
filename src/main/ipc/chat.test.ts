import { insertTeamsConversation, TEAMS_ACCOUNT_OF_KEY } from '../../db/testing/teams';
import { TeamsStore } from '../../db/teams/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { createChatIpc, type ChatIpcDeps } from './chat';
import { answerRead, type ReaderPort } from '../workers/reader-protocol';
import { REQUESTS } from '../../shared/web/ipc/contract';
import { CHAT_SCHEMA } from '../../shared/web/ipc/chatSchema';
import {
  beginSourceDisconnect,
  removeSourceRecords,
  finishSourceAccountDeletion,
} from '../../db/source/sourceRetention';
import { getChatReadJob, snapshotChatReadJob } from '../../db/chat/chatReadJobs';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
function harness(reader?: ReaderPort, over: Partial<ChatIpcDeps> = {}) {
  const send = vi.fn(),
    announceSourceChange = vi.fn();
  const port: ReaderPort = reader ?? {
    read: async (name, ...args) => {
      const reply = answerRead(db, { id: 1, type: 'read', name, args });
      if (reply.type === 'error') throw new Error(reply.code);
      return reply.value as never;
    },
  };
  return {
    ipc: createChatIpc({
      db: () => db,
      reader: () => port,
      send,
      announceSourceChange,
      now: () => 100,
      backfill: () => ({
        chatMarkRead: async () => {
          throw new Error('not-used');
        },
      }),
      ...over,
    }),
    send,
    announceSourceChange,
  };
}
it('declares bounded, strictly structured Chat requests and rejects unsupported sources, paths, extra keys and oversized windows', () => {
  expect(REQUESTS.setTeamsImportWindow.args.safeParse(['work', 1]).success).toBe(false);
  expect(REQUESTS.setTeamsImportChoice.args.safeParse(['work', 'chat', true, 'extra']).success).toBe(false);
  expect(REQUESTS.chatConversations.args.safeParse([{ scope: { sources: ['msteams'], accountIds: [] } }]).success).toBe(
    false,
  );
  expect(
    REQUESTS.chatHistory.args.safeParse([
      { conversation: { source: 'slack', accountId: 'a', nativeConversationId: '../path' }, limit: 51 },
    ]).success,
  ).toBe(false);
  expect(
    REQUESTS.saveChatDraft.args.safeParse([
      {
        revision: 0,
        body: 'x',
        target: { source: 'slack', accountId: 'a', nativeConversationId: 'C1', parentId: null, recipients: [] },
        path: '/private',
      },
    ]).success,
  ).toBe(false);
  expect(REQUESTS.markChatRecords.args.safeParse([Array.from({ length: 51 }, (_, i) => String(i)), true]).success).toBe(
    false,
  );
});

it('saves Teams-only choices without starting a source action', async () => {
  const key = '11111111-1111-1111-1111-111111111111:ada@contoso.test';
  db.prepare(
    "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
  ).run(key, 'ada@contoso.test', key.split(':')[0]);
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(key);
  insertTeamsConversation(db, key, 'chat-1', 'direct', null, 'Ada');
  const { ipc, send, announceSourceChange } = harness();
  expect(await ipc.getTeamsImportSettings({} as never, key)).toEqual({ windowDays: 365, selected: [] });
  await ipc.setTeamsImportWindow({} as never, key, 180);
  await ipc.setTeamsImportChoice({} as never, key, 'chat-1', true);
  expect(await ipc.getTeamsImportSettings({} as never, key)).toEqual({ windowDays: 180, selected: ['chat-1'] });
  expect(send).not.toHaveBeenCalled();
  expect(announceSourceChange).not.toHaveBeenCalled();
});
it('reads in a consistent readonly transaction, persists local choices, refuses stale saves and emits ordered local/read refresh events', async () => {
  const record = seedRecord(db, 'imessage', 'm');
  const { ipc, send, announceSourceChange } = harness();
  const conversation = { source: 'imessage' as const, accountId: record.account_id, nativeConversationId: 'chat' };
  const result = await ipc.chatHistory({} as never, { conversation });
  expect(result.messages[0]?.id).toBe(record.id);
  expect(JSON.stringify(result)).not.toMatch(/original_path|relative_path|temp_path|store_id|token|cookie/);
  const target = { ...conversation, parentId: null, recipients: [] };
  const draft = await ipc.saveChatDraft({} as never, { revision: 0, body: 'Local preparation', target });
  await expect(ipc.saveChatDraft({} as never, { id: draft.id, revision: 0, body: 'Stale', target })).rejects.toThrow(
    'chat-draft-conflict',
  );
  await ipc.markChatRecords({} as never, [record.id], false);
  expect(announceSourceChange).toHaveBeenCalledWith(record.account_id);
  expect(send.mock.calls.map((c) => c[1].sequence)).toEqual([1, 2]);
  expect(send.mock.calls[1]?.[1].kind).toBe('read');
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
  await expect(ipc.saveChatDraft({} as never, { id: draft.id, revision: 1, body: 'Late', target })).rejects.toThrow(
    'chat-account-removing',
  );
  await expect(ipc.markChatRecords({} as never, [record.id], true)).rejects.toThrow('chat-account-removing');
});
it('refuses a late reader result after deletion begins and reduces unknown errors without leaking their text', async () => {
  const record = seedRecord(db, 'imessage', 'm');
  const port: ReaderPort = {
    read: async (name, ...args) => {
      const reply = answerRead(db, { id: 1, type: 'read', name, args });
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
      if (reply.type === 'error') throw new Error(reply.code);
      return reply.value as never;
    },
  };
  await expect(
    harness(port).ipc.chatHistory({} as never, {
      conversation: { source: 'imessage', accountId: record.account_id, nativeConversationId: 'chat' },
    }),
  ).rejects.toThrow('chat-account-removing');
  const failed: ReaderPort = {
    read: async () => {
      throw new Error('private locator /Users/secret/token');
    },
  };
  await expect(
    harness(failed).ipc.chatConversations({} as never, { scope: { sources: [], accountIds: [] } }),
  ).rejects.toThrow('reader-unavailable');
});
it('refuses old message bodies after Delete has completed and reset the account phase to idle', async () => {
  const record = seedRecord(db, 'imessage', 'm');
  const conversation = { source: 'imessage' as const, accountId: record.account_id, nativeConversationId: 'chat' };
  const port: ReaderPort = {
    read: async (name, ...args) => {
      const reply = answerRead(db, { id: 1, type: 'read', name, args });
      beginSourceDisconnect(db, 'imessage', 'delete', record.account_id);
      removeSourceRecords(db, 'imessage', record.account_id);
      finishSourceAccountDeletion(db, 'imessage', record.account_id);
      if (reply.type === 'error') throw new Error(reply.code);
      return reply.value as never;
    },
  };
  await expect(harness(port).ipc.chatSelectedMessages({} as never, conversation, [record.id])).rejects.toThrow(
    'chat-account-removing',
  );
  expect(db.prepare('SELECT phase FROM source_connections WHERE account_id=?').pluck().get(record.account_id)).toBe(
    'idle',
  );
});
it('fences list totals even when a delayed page returns no items', async () => {
  const record = seedRecord(db, 'imessage', 'm');
  const port: ReaderPort = {
    read: async () => {
      beginSourceDisconnect(db, 'imessage', 'delete', record.account_id);
      removeSourceRecords(db, 'imessage', record.account_id);
      finishSourceAccountDeletion(db, 'imessage', record.account_id);
      return { items: [], total: 9, nextCursor: null } as never;
    },
  };
  await expect(
    harness(port).ipc.chatConversations({} as never, { scope: { sources: ['imessage'], accountIds: [] } }),
  ).rejects.toThrow('chat-account-removing');
});
it('reports read-worker failures before acceptance and pauses an accepted job after a later failure', async () => {
  const record = seedRecord(db, 'imessage', 'read-job', {
    edit: (payload) => {
      payload.timestamp = 100;
    },
  });
  const scope = { sources: ['imessage' as const], accountIds: [record.account_id] },
    ref = { source: 'imessage' as const, accountId: record.account_id, nativeConversationId: 'chat' };
  const port: ReaderPort = {
    read: async () => {
      throw new Error('unused');
    },
  };
  const send = vi.fn(),
    announceSourceChange = vi.fn();
  const rejected = createChatIpc({
    db: () => db,
    reader: () => port,
    send,
    announceSourceChange,
    now: () => 100,
    backfill: () => ({
      chatMarkRead: async () => {
        throw new Error('private worker path');
      },
    }),
  });
  await expect(rejected.markChatConversationRead({} as never, ref)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();

  const job = snapshotChatReadJob(db, scope, 100);
  expect(job.state).toBe('running');
  const accepted = createChatIpc({
    db: () => db,
    reader: () => port,
    send,
    announceSourceChange,
    now: () => 100,
    backfill: () => ({
      chatMarkRead: async (_action, progress) => {
        progress(job);
        throw new Error('private worker path');
      },
    }),
  });
  await expect(accepted.markChatConversationRead({} as never, ref)).resolves.toMatchObject({
    id: job.id,
    state: 'running',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(getChatReadJob(db, job.id)?.state).toBe('paused');
  expect(send.mock.calls.map((call) => call[1].readJob?.state)).toEqual(['running', 'paused']);
  expect(announceSourceChange).toHaveBeenCalledWith(record.account_id);
});
it('declares scope-only recent reads, filtered catalogs and fences readonly recent results without acquisition', async () => {
  const scope = { sources: ['imessage' as const], accountIds: [] };
  const r = seedRecord(db, 'imessage', 'recent');
  expect(REQUESTS.chatRecentDirects.args.safeParse([scope]).success).toBe(true);
  expect(REQUESTS.chatRecentDirects.args.safeParse([{ ...scope, limit: 16 }]).success).toBe(false);
  expect(REQUESTS.chatConversations.args.safeParse([{ scope, kinds: ['channel', 'private'] }]).success).toBe(true);
  expect(REQUESTS.chatConversations.args.safeParse([{ scope, kinds: ['im'] }]).success).toBe(false);
  const { ipc, send, announceSourceChange } = harness();
  const rows = await ipc.chatRecentDirects({} as never, scope);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.accountId).toBe(r.account_id);
  expect(send).not.toHaveBeenCalled();
  expect(announceSourceChange).not.toHaveBeenCalled();
  const failed: ReaderPort = {
    read: async () => {
      throw new Error('private provider path');
    },
  };
  await expect(harness(failed).ipc.chatRecentDirects({} as never, scope)).rejects.toThrow('reader-unavailable');
  const stale: ReaderPort = {
    read: async () => {
      beginSourceDisconnect(db, 'imessage', 'delete', r.account_id);
      removeSourceRecords(db, 'imessage', r.account_id);
      finishSourceAccountDeletion(db, 'imessage', r.account_id);
      return [] as never;
    },
  };
  await expect(harness(stale).ipc.chatRecentDirects({} as never, scope)).rejects.toThrow('chat-account-removing');
});

it('validates section kinds, order and bounded limits/cursors before a reader request', () => {
  const scope = { sources: ['slack'], accountIds: [] };
  for (const extra of [
    { order: 'shuffle' },
    { kinds: ['im'] },
    { limit: 0 },
    { limit: 51 },
    { cursor: 'x'.repeat(4097) },
    { scope: { ...scope, mode: 'chat' } },
  ])
    expect(REQUESTS.chatConversations.args.safeParse([{ scope, ...extra }]).success).toBe(false);
  expect(
    REQUESTS.chatConversations.args.safeParse([{ scope, kinds: ['channel', 'private'], order: 'recent' }]).success,
  ).toBe(true);
});

it('strictly bounds excerpt/reply targets and fences a deleting account during an excerpt read', async () => {
  const r = seedRecord(db, 'imessage', 'original'),
    scope = { sources: ['imessage' as const], accountIds: [r.account_id] },
    discussion = {
      source: 'imessage' as const,
      accountId: r.account_id,
      nativeConversationId: 'chat',
      parentId: 'original',
    },
    request = { scope, discussions: [discussion] };
  expect(REQUESTS.chatThreadExcerpts.args.safeParse([request]).success).toBe(true);
  for (const discussions of [
    [],
    [discussion, discussion],
    Array.from({ length: 17 }, (_, i) => ({ ...discussion, parentId: String(i) })),
    [{ ...discussion, source: 'whatsapp' }],
  ])
    expect(REQUESTS.chatThreadExcerpts.args.safeParse([{ scope, discussions }]).success).toBe(false);
  expect(REQUESTS.chatThreads.args.safeParse([{ scope, limit: 20 }]).success).toBe(true);
  expect(REQUESTS.chatThreads.args.safeParse([{ scope, limit: 21 }]).success).toBe(false);
  expect(REQUESTS.chatThreads.args.safeParse([{ scope, followed: true }]).success).toBe(false);
  expect(
    REQUESTS.chatThreadReplies.args.safeParse([{ scope, discussion, excerptGeneration: 'witness', limit: 51 }]).success,
  ).toBe(false);
  const port: ReaderPort = {
    read: async () => {
      beginSourceDisconnect(db, 'imessage', 'delete', r.account_id);
      return [] as never;
    },
  };
  await expect(harness(port).ipc.chatThreadExcerpts({} as never, request)).rejects.toThrow('chat-account-removing');
});

// Value: protects=the local Chat writes that now wait for the write lock off the window's thread (writeRetry.ts) still answer with what they wrote and announce what they changed: navigation returns the saved state, removing a Contact favorite refreshes Contacts, discarding a draft names its account; fails_when=a handler drops writeWithoutHolding's result or reads the favorite's kind or the draft's account after the delete (so nothing is announced); why_new=these handlers were restructured into retried transactions (refactoring-roadmap-2026-10 D8) and had no IPC-level test; seam=the Chat IPC handlers over an in-memory database
it('local Chat writes answer what they saved and announce what they removed', async () => {
  const record = seedRecord(db, 'imessage', 'm');
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('anna','Anna',1,1)").run();
  const { ipc, send, announceSourceChange } = harness();
  // fix-chat-hidden-accounts: the choice names hidden accounts; main answers it with the derived read scope.
  const navigation = { mode: 'chat' as const, sources: ['imessage' as const], hiddenAccountIds: [] };
  await expect(ipc.setChatNavigation({} as never, navigation)).resolves.toEqual({ ...navigation, accountIds: [] });
  expect(CHAT_SCHEMA.navigation.safeParse(navigation).success).toBe(true);
  expect(CHAT_SCHEMA.navigation.safeParse({ ...navigation, accountIds: [record.account_id] }).success).toBe(false);
  expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'navigation' });

  await ipc.setChatFavorite({} as never, { kind: 'contact', contactId: 'anna' }, true);
  await ipc.setChatFavorite({} as never, { kind: 'search', query: 'budget' }, true);
  const favorite = (kind: string) =>
    db.prepare('SELECT id FROM chat_favorites WHERE kind=?').pluck().get(kind) as string | undefined;
  const contact = favorite('contact')!,
    search = favorite('search')!;
  announceSourceChange.mockClear();
  await ipc.removeChatFavorite({} as never, contact);
  expect(favorite('contact')).toBeUndefined();
  expect(announceSourceChange).toHaveBeenCalledWith('contacts');
  announceSourceChange.mockClear();
  await ipc.removeChatFavorite({} as never, search);
  expect(favorite('search')).toBeUndefined();
  expect(announceSourceChange).not.toHaveBeenCalled();

  const target = {
    source: 'imessage' as const,
    accountId: record.account_id,
    nativeConversationId: 'chat',
    parentId: null,
    recipients: [],
  };
  const draft = await ipc.saveChatDraft({} as never, { revision: 0, body: 'Local preparation', target });
  await ipc.discardChatDraft({} as never, draft.id, 1);
  expect(db.prepare('SELECT count(*) FROM chat_drafts').pluck().get()).toBe(0);
  expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'drafts', accountIds: [record.account_id] });
});

// Value: protects=add-emoji-reactions-and-picker D2 (a live Chat message carries whether the user can react, from main's
// writer registry); fails_when=a Chat read returns a message detail that main's live-detail overlay did not see;
// seam=createChatIpc's `detail` dependency
it('passes each message detail of the Chat reads through the live-detail overlay', async () => {
  const record = seedRecord(db, 'whatsapp', 'm');
  const detail = vi.fn((d: object) => ({ ...d, canReact: { ok: false, reason: 'helper-unavailable' } }) as never);
  const { ipc } = harness(undefined, { detail });
  const conversation = {
    source: 'whatsapp' as const,
    accountId: record.account_id,
    nativeConversationId: '14155552671@s.whatsapp.net',
  };
  const canReact = { ok: false, reason: 'helper-unavailable' };
  const history = await ipc.chatHistory({} as never, { conversation });
  expect(history.messages[0]?.detail).toMatchObject({ id: record.id, canReact });
  const selected = await ipc.chatSelectedMessages({} as never, conversation, [record.id]);
  expect(selected[0]?.detail).toMatchObject({ id: record.id, canReact });
  expect(detail).toHaveBeenCalledTimes(2);
});

it('isolates identical Teams conversations by work tenant and drops a stale reader result', async () => {
  const { ipc } = harness();
  for (const tenant of ['first', 'second']) {
    const account = tenant + ':a@example.org';
    db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(account, 'a@example.org', tenant);
    db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
    insertTeamsConversation(db, account, 'same', 'direct', null, tenant);
  }
  const query = { direct: true, account: 'first:a@example.org', conversation: 'same' };
  const view = await ipc.readTeamsView({} as never, query);
  expect(view.conversations.map((c) => c.name)).toEqual(['first']);
  db.prepare(`UPDATE teams_conversations SET accessible=0 WHERE account_id=${TEAMS_ACCOUNT_OF_KEY}`).run(query.account);
  expect((await ipc.readTeamsView({} as never, query)).conversations).toEqual([]);
  const stale: ReaderPort = {
    read: async () => {
      db.prepare('UPDATE browser_accounts SET updated_at=1 WHERE account_key=?').run(query.account);
      return view as never;
    },
  };
  await expect(harness(stale).ipc.readTeamsView({} as never, query)).rejects.toThrow();
});

// Value: protects=unify-teams-shared-surfaces (an uncertain Teams change is never offered again); fails_when=the
// Teams view passes a held grant to change a message that has a pending or uncertain change; seam=createChatIpc's
// `teamsPermissions` dependency and the pending-change filter that teamsMessagePermissions also applies
it('gives the Teams view no grant to change a message with a pending change', async () => {
  const account = 'tenant:a@example.org';
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(account, 'a@example.org', 'tenant');
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
  insertTeamsConversation(db, account, 'chat', 'direct', null, 'Ada');
  new TeamsStore(db, account).begin(
    'edit-1',
    'edit',
    'digest',
    1,
    JSON.stringify({ conversation: 'chat', message: 'm' }),
  );
  const teamsPermissions = vi.fn(() => ({
    send: true,
    owned: [
      { id: 'm', revision: 2, edit: true, delete: true },
      { id: 'n', revision: 1, edit: true, delete: true },
    ],
    reactions: [{ id: 'm', revision: 2, choices: ['like'], current: null }],
  }));
  const { ipc } = harness(undefined, { teamsPermissions });
  const view = await ipc.readTeamsView({} as never, { direct: true, account, conversation: 'chat' });
  expect(view.permissions).toEqual({
    send: true,
    owned: [{ id: 'n', revision: 1, edit: true, delete: true }],
    reactions: [],
    pending: ['m'],
  });
});

it('Dismiss writes only the dismissal row, through bounded requests', async () => {
  expect(REQUESTS.dismissChatSend.args.safeParse([{ source: 'teams', operationId: 'op' }]).success).toBe(false);
  expect(REQUESTS.dismissChatSend.args.safeParse([{ source: 'whatsapp', operationId: '' }]).success).toBe(false);
  expect(REQUESTS.dismissChatSend.args.safeParse([{ source: 'slack', operationId: 'op', draftId: 'd' }]).success).toBe(
    false,
  );
  expect(
    REQUESTS.dismissedChatSends.args.safeParse([{ source: 'imessage', operationIds: Array(1001).fill('op') }]).success,
  ).toBe(false);
  const { ipc, send, announceSourceChange } = harness();
  await ipc.dismissChatSend({} as never, { source: 'whatsapp', operationId: 'op' });
  await ipc.dismissChatSend({} as never, { source: 'whatsapp', operationId: 'op' });
  expect(db.prepare('SELECT source, operation_id, reason FROM chat_send_dismissals').all()).toEqual([
    { source: 'whatsapp', operation_id: 'op', reason: 'user' },
  ]);
  expect(send).not.toHaveBeenCalled();
  expect(announceSourceChange).not.toHaveBeenCalled();
});

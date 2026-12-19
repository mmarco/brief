import { it, expect, vi } from 'vitest';
import { performTeamsAction, reconcileTeamsAttempt, type TeamsAction, type TeamsActionPort } from './teamsActions';
const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const address = 'ada@example.org';
const accountKey = tenant + ':' + address;
const edit: TeamsAction = { kind: 'edit', conversation: 'c', message: 'm', revision: 2, body: 'new' };
const page = {
  kind: 'direct' as const,
  conversation: 'c',
  root: null,
  message: 'm',
  revision: 2,
  own: true,
  body: 'new',
  recipients: [],
  mentions: [],
  files: [],
  allowed: true,
};
function fixture() {
  const dispatch = vi.fn(async () => 'confirmed' as const);
  const journal = {
    accountKey,
    begin: vi.fn(),
    settle: vi.fn(),
    writableChat: vi.fn(() => 'direct' as const),
    channelTarget: vi.fn(() => true),
  };
  const port: TeamsActionPort = {
    accountKey,
    current: () => true,
    identity: async () => ({ tenant, address, url: 'https://teams.cloud.microsoft/', guest: false }),
    inspect: async () => page,
    dispatch,
    journal,
    now: () => 5,
  };
  return { dispatch, journal, port };
}
const channel = { teamId: 'team', conversation: 'c' };
const reply = { ...channel, kind: 'send' as const, root: 'post', body: 'new', mentions: [], files: [] };
const native = { ...page, ...channel, kind: 'channel' as const, root: 'post', message: null };
it('returns exact attempt-bound start evidence only after settling the durable attempt', async () => {
  const { port, journal } = fixture();
  const action: TeamsAction = { kind: 'start', recipients: ['person'], body: 'Hello', mentions: [], files: [] };
  port.inspect = async () => ({
    ...page,
    conversation: null,
    message: null,
    revision: null,
    recipients: ['person'],
    body: 'Hello',
  });
  port.dispatch = async () => ({
    state: 'confirmed',
    attempt: 'start-1',
    conversationId: 'chat-1',
    messageId: 'post-1',
  });
  await expect(performTeamsAction(port, 'start-1', action)).resolves.toEqual({
    state: 'confirmed',
    attempt: 'start-1',
    conversationId: 'chat-1',
    messageId: 'post-1',
  });
  expect(journal.settle).toHaveBeenCalledWith('start-1', 'confirmed', 5);
});
it('leaves a start uncertain when exact evidence belongs to another attempt', async () => {
  const { port, journal } = fixture();
  const action: TeamsAction = { kind: 'start', recipients: ['person'], body: 'Hello', mentions: [], files: [] };
  port.inspect = async () => ({
    ...page,
    conversation: null,
    message: null,
    revision: null,
    recipients: ['person'],
    body: 'Hello',
  });
  port.dispatch = async () => ({ state: 'confirmed', attempt: 'other', conversationId: 'chat-1', messageId: 'post-1' });
  await expect(performTeamsAction(port, 'start-1', action)).resolves.toBe('uncertain');
  expect(journal.settle).not.toHaveBeenCalled();
});
it.each([null, 'post'])('sends, edits and deletes messages under root %s', async (root) => {
  const { port, dispatch, journal } = fixture();
  port.journal.writableChat = () => null;
  port.inspect = async (action) => ({ ...native, root, message: action.kind === 'send' ? null : 'm' });
  const target = { ...channel, root, message: 'm', revision: 2 };
  const actions: TeamsAction[] = [
    { ...reply, root },
    { ...target, kind: 'edit', body: 'new' },
    { ...target, kind: 'delete', confirmed: true },
  ];
  for (const action of actions) expect(await performTeamsAction(port, action.kind, action)).toBe('confirmed');
  expect(dispatch).toHaveBeenCalledTimes(3);
  expect(journal.channelTarget).toHaveBeenCalledTimes(6);
});
it.each([
  { root: null },
  { root: 'other' },
  { teamId: 'other' },
  { conversation: 'other' },
  { allowed: false },
  { kind: 'direct' as const },
])('never redirects a reply when the target changes %o', async (change) => {
  const { port, dispatch } = fixture();
  port.inspect = async () => ({ ...native, ...change });
  await expect(performTeamsAction(port, 'attempt', reply)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it.each([
  { own: false },
  { revision: 3 },
  { message: 'other' },
  { teamId: 'other' },
  { root: null },
  { allowed: false },
])('refuses a channel edit or deletion on mismatched evidence %o', async (change) => {
  const { port, dispatch } = fixture();
  port.inspect = async () => ({ ...native, message: 'm', ...change });
  const target = { ...channel, root: 'post', message: 'm', revision: 2 };
  await expect(performTeamsAction(port, 'edit', { kind: 'edit', ...target, body: 'new' })).rejects.toThrow();
  await expect(performTeamsAction(port, 'delete', { kind: 'delete', ...target, confirmed: true })).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it('refuses a store from a different account before browser inspection', async () => {
  const { port, dispatch } = fixture();
  port.accountKey = tenant + ':other@example.org';
  port.identity = async () => ({
    tenant,
    address: 'other@example.org',
    url: 'https://teams.cloud.microsoft/',
    guest: false,
  });
  port.inspect = vi.fn(async () => native);
  await expect(performTeamsAction(port, 'attempt', reply)).rejects.toThrow();
  expect(port.inspect).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});
it('rechecks the channel after inspection', async () => {
  const { port, dispatch } = fixture();
  port.inspect = async () => {
    port.journal.channelTarget = () => false;
    return native;
  };
  await expect(performTeamsAction(port, 'attempt', reply)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it.each(['createChannel', 'updateChannel', 'deleteChannel'])('rejects administration request %s', async (kind) => {
  const { port, dispatch } = fixture();
  await expect(performTeamsAction(port, 'attempt', { ...reply, kind } as TeamsAction)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it.each<TeamsAction>([
  edit,
  { kind: 'send', conversation: 'c', root: null, body: 'new', mentions: [], files: [] },
  { kind: 'delete', conversation: 'c', message: 'm', revision: 2, confirmed: true },
  { kind: 'read', conversation: 'c', read: true },
  { kind: 'reaction', conversation: 'c', message: 'm', revision: 2, emoji: 'like' },
])('refuses a chat-only $kind request that points to a channel', async (action) => {
  const { port, dispatch, journal } = fixture();
  port.journal.writableChat = () => null;
  const inspect = vi.fn(async () => ({
    ...page,
    kind: 'channel' as const,
    message: action.kind === 'send' ? null : 'm',
  }));
  port.inspect = inspect;
  await expect(performTeamsAction(port, 'attempt', action)).rejects.toThrow();
  expect(inspect).not.toHaveBeenCalled();
  port.journal.writableChat = () => 'direct';
  await expect(performTeamsAction(port, 'attempt', action)).rejects.toThrow();
  expect(inspect).toHaveBeenCalledOnce();
  expect(dispatch).not.toHaveBeenCalled();
  expect(journal.begin).not.toHaveBeenCalled();
});
it('blocks access lost during inspection', async () => {
  const { port, dispatch } = fixture();
  port.inspect = async () => {
    port.journal.writableChat = () => null;
    return page;
  };
  await expect(performTeamsAction(port, 'attempt', edit)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it('durably binds a verified edit before dispatch', async () => {
  const { dispatch, journal, port } = fixture();
  expect(await performTeamsAction(port, 'attempt', edit)).toBe('confirmed');
  expect(journal.begin.mock.invocationCallOrder[0]).toBeLessThan(dispatch.mock.invocationCallOrder[0]!);
  expect(journal.settle).toHaveBeenCalledWith('attempt', 'confirmed', 5);
});
it('does not let a page adapter change the user request during inspection', async () => {
  const { port, dispatch } = fixture();
  port.inspect = async (action) => {
    if (action.kind === 'edit') action.body = 'unexpected';
    return { ...page, body: 'unexpected' };
  };
  await expect(performTeamsAction(port, 'attempt', edit)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it.each(['direct', 'group', 'meeting'] as const)('allows a verified %s chat send', async (kind) => {
  const { port, dispatch } = fixture();
  port.journal.writableChat = () => kind;
  port.inspect = async () => ({ ...page, kind, message: null });
  await expect(
    performTeamsAction(port, 'attempt', {
      kind: 'send',
      conversation: 'c',
      root: null,
      body: 'new',
      mentions: [],
      files: [],
    }),
  ).resolves.toBe('confirmed');
  expect(dispatch).toHaveBeenCalledOnce();
});
it('rejects a channel disguised as a new chat', async () => {
  const { port, dispatch } = fixture();
  port.inspect = async () => ({ ...page, kind: 'channel', conversation: null, recipients: ['a'], message: null });
  await expect(
    performTeamsAction(port, 'attempt', { kind: 'start', recipients: ['a'], body: 'new', mentions: [], files: [] }),
  ).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it('rejects a send to a thread and a send in an active editor', async () => {
  const { port, dispatch } = fixture();
  port.inspect = async () => ({ ...page, message: null, root: 'other' });
  await expect(
    performTeamsAction(port, 'attempt', {
      kind: 'send',
      conversation: 'c',
      root: null,
      body: 'new',
      files: [],
      mentions: [],
    }),
  ).rejects.toThrow();
  port.inspect = async () => page;
  await expect(
    performTeamsAction(port, 'attempt', {
      kind: 'send',
      conversation: 'c',
      root: null,
      body: 'new',
      files: [],
      mentions: [],
    }),
  ).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it.each([
  { revision: 3 },
  { own: false },
  { message: 'other' },
  { conversation: 'other' },
  { allowed: false },
  { body: 'different' },
])('rejects stale or unauthorized targets %o', async (change) => {
  const { dispatch, port } = fixture();
  port.inspect = async () => ({ ...page, ...change });
  await expect(performTeamsAction(port, 'attempt', edit)).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it('refuses a different group even with the same number of people', async () => {
  const { dispatch, port } = fixture();
  port.inspect = async () => ({ ...page, kind: 'group', conversation: null, message: null, recipients: ['a', 'c'] });
  await expect(
    performTeamsAction(port, 'attempt', {
      kind: 'start',
      recipients: ['a', 'b'],
      body: 'new',
      files: [],
      mentions: [],
    }),
  ).rejects.toThrow();
  expect(dispatch).not.toHaveBeenCalled();
});
it('does not repeat an effect after a timeout or accept evidence after a tenant change', async () => {
  for (const timeout of [true, false]) {
    const { journal, port } = fixture();
    let valid = true;
    port.current = () => valid;
    port.dispatch = vi.fn(async () => {
      valid = false;
      if (timeout) throw new Error('timeout');
      return 'confirmed' as const;
    });
    expect(await performTeamsAction(port, 'attempt', edit)).toBe('uncertain');
    expect(port.dispatch).toHaveBeenCalledOnce();
    expect(journal.settle).not.toHaveBeenCalled();
  }
});
it('keeps a redacted action proof and reconciles an exact edit after restart without dispatch', async () => {
  const { port, journal, dispatch } = fixture();
  port.dispatch = async () => {
    throw new Error('timeout');
  };
  expect(await performTeamsAction(port, 'attempt', edit)).toBe('uncertain');
  const proof = journal.begin.mock.calls[0]?.[4] as string;
  expect(proof).toBeTypeOf('string');
  expect(proof).not.toContain('"body":"new"');
  const restarted = {
    ...port,
    journal: {
      ...journal,
      pending: () => [
        { id: 'attempt', operation: 'edit', digest: journal.begin.mock.calls[0]![2], proof, updatedAt: 5 },
      ],
    },
  };
  const observe = vi.fn(async () => [{ ...page, accountKey, effect: 'edit' as const, revision: 3, sentAt: 6 }]);
  expect(await reconcileTeamsAttempt(restarted, 'attempt', observe)).toBe('confirmed');
  expect(observe).toHaveBeenCalledOnce();
  expect(journal.settle).toHaveBeenCalledWith('attempt', 'confirmed', 5);
  expect(dispatch).not.toHaveBeenCalled();
});
it('leaves an uncertain send pending without correlated native evidence', async () => {
  const { port, journal } = fixture();
  const request: TeamsAction = { kind: 'send', conversation: 'c', root: null, body: 'new', mentions: [], files: [] };
  port.inspect = async () => ({ ...page, message: null });
  port.dispatch = async () => {
    throw new Error('timeout');
  };
  expect(await performTeamsAction(port, 'attempt', request)).toBe('uncertain');
  const proof = journal.begin.mock.calls[0]?.[4] as string;
  const restarted = {
    ...port,
    journal: {
      ...journal,
      pending: () => [
        { id: 'attempt', operation: 'send', digest: journal.begin.mock.calls[0]![2], proof, updatedAt: 5 },
      ],
    },
  };
  const observed = [{ ...page, accountKey, effect: 'send' as const, message: 'native', revision: 1, sentAt: 6 }];
  expect(await reconcileTeamsAttempt(restarted, 'attempt', async () => observed)).toBe('uncertain');
  expect(journal.settle).not.toHaveBeenCalled();
});
it('keeps ambiguous matching provider results pending after restart', async () => {
  const { port, journal } = fixture();
  port.dispatch = async () => {
    throw new Error('timeout');
  };
  expect(await performTeamsAction(port, 'attempt', edit)).toBe('uncertain');
  const proof = journal.begin.mock.calls[0]?.[4] as string;
  const restarted = {
    ...port,
    journal: {
      ...journal,
      pending: () => [
        { id: 'attempt', operation: 'edit', digest: journal.begin.mock.calls[0]![2], proof, updatedAt: 5 },
      ],
    },
  };
  const effect = { ...page, accountKey, effect: 'edit' as const, revision: 3 };
  expect(await reconcileTeamsAttempt(restarted, 'attempt', async () => [effect, effect])).toBe('uncertain');
  expect(journal.settle).not.toHaveBeenCalled();
});
it.each([
  { accountKey: 'other' },
  { conversation: 'other' },
  { message: 'other' },
  { revision: 2 },
  { body: 'other' },
  { own: false },
])('does not settle an uncertain edit from mismatched evidence %o', async (change) => {
  const { port, journal } = fixture();
  port.dispatch = async () => {
    throw new Error('timeout');
  };
  expect(await performTeamsAction(port, 'attempt', edit)).toBe('uncertain');
  const proof = journal.begin.mock.calls[0]?.[4] as string;
  const restarted = {
    ...port,
    journal: {
      ...journal,
      pending: () => [
        { id: 'attempt', operation: 'edit', digest: journal.begin.mock.calls[0]![2], proof, updatedAt: 5 },
      ],
    },
  };
  expect(
    await reconcileTeamsAttempt(restarted, 'attempt', async () => [
      { ...page, accountKey, effect: 'edit' as const, revision: 3, ...change },
    ]),
  ).toBe('uncertain');
  expect(journal.settle).not.toHaveBeenCalled();
});

it('checks the original own message before the native editor opens', async () => {
  const { port, dispatch } = fixture();
  port.inspectsOriginal = true;
  port.journal.ownedChatMessage = () => ({ body: 'original' });
  port.inspect = async () => ({ ...page, body: 'original' });
  expect(await performTeamsAction(port, 'safe-edit', edit)).toBe('confirmed');
  port.inspect = async () => page;
  await expect(performTeamsAction(port, 'changed-edit', edit)).rejects.toThrow('teams-target-mismatch');
  expect(dispatch).toHaveBeenCalledOnce();
});

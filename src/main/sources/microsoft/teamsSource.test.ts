import { afterEach, expect, test, vi } from 'vitest';
import { open, type Db } from '../../../db/index';
import { setTeamsImportChoice } from '../../../db/teams/teamsImportSettings';
import { failTeamsAccount } from '../../../db/teams/teamsSourceAccounts';
import { createTeamsSourceRuntime } from './teamsSource';
import { insertTeamsConversation } from '../../../db/testing/teams';

let db: Db;
afterEach(() => db?.close());
const key = 'tenant:ada@contoso.test';
function fixture() {
  db = open(':memory:');
  db.prepare(
    "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
  ).run(key, 'ada@contoso.test', 'tenant');
  const runHistory = vi.fn(async () => ({ complete: true }));
  const browser = {
    state: () => 'connected' as const,
    spec: async () => ({
      endpoint: 'test',
      account: { provider: 'microsoft' as const, accountKey: key },
      origins: {} as never,
    }),
  };
  const runtime = createTeamsSourceRuntime({ db: () => db, browser, runHistory, statusChanged: () => {} });
  return { runtime, runHistory };
}

test('a rejected history pass leaves a safe reason after the next successful import', async () => {
  const { runtime, runHistory } = fixture();
  insertTeamsConversation(db, key, 'chat', 'direct', null, 'Chat');
  setTeamsImportChoice(db, key, 'chat', true);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    runHistory.mockRejectedValueOnce(new Error(key));
    await runtime.connect(key);
    await vi.waitFor(() => expect(runtime.state(key).state).toBe('interrupted'));
    await runtime.connect(key);
    await vi.waitFor(() => expect(runtime.state(key).state).toBe('connected'));
    expect(warn.mock.calls).toEqual([['[source-import] source=teams stage=history code=teams-import-stopped']]);
  } finally {
    warn.mockRestore();
  }
});

test('Connect only runs selected history and pause fences its result', async () => {
  const { runtime, runHistory } = fixture();
  await expect(runtime.connect(key)).rejects.toThrow('teams-selection-required');
  insertTeamsConversation(db, key, 'chat', 'direct', null, 'Chat');
  setTeamsImportChoice(db, key, 'chat', true);
  const started = await runtime.connect(key);
  expect(started.enabled).toBe(true);
  expect(runHistory).toHaveBeenCalledWith(
    expect.objectContaining({ accountKey: key, generation: started.generation, selected: ['chat'] }),
    expect.any(AbortSignal),
  );
  await runtime.pause(key);
  expect(runtime.state(key).enabled).toBe(false);
});

test('Reconnect refuses a different signed-in Microsoft identity', async () => {
  const { runtime, runHistory } = fixture();
  insertTeamsConversation(db, key, 'chat', 'direct', null, 'Chat');
  setTeamsImportChoice(db, key, 'chat', true);
  const wrong = createTeamsSourceRuntime({
    db: () => db,
    browser: {
      state: () => 'sign-in-needed',
      spec: async () => {
        throw Error('must-not-run');
      },
      signIn: async () => ({ kind: 'signed-in', identity: { accountKey: 'other:ada@contoso.test' } }) as never,
    },
    runHistory,
    statusChanged: () => {},
  });
  await expect(wrong.connect(key)).rejects.toThrow('teams-identity-changed');
  expect(runHistory).not.toHaveBeenCalled();
  expect(runtime.state(key).state).toBe('off');
});

test('Closing or cancelling Teams sign-in leaves history off and ready to try again', async () => {
  const { runHistory } = fixture();
  const signIn = vi.fn(async () => ({ kind: 'closed' as const }));
  const runtime = createTeamsSourceRuntime({
    db: () => db,
    browser: {
      state: () => 'sign-in-needed',
      spec: async () => {
        throw Error('must-not-run');
      },
      signIn,
    },
    browserCatalog: true,
    runHistory,
    statusChanged: () => {},
  });
  expect(runtime.state(key)).toMatchObject({ browserSignInNeeded: true });
  await expect(runtime.connect(key)).resolves.toMatchObject({
    state: 'off',
    enabled: false,
    browserSignInNeeded: true,
  });
  expect(signIn).toHaveBeenCalledWith(expect.objectContaining({ mode: 'reconnect', provider: 'microsoft' }));
  expect(runHistory).not.toHaveBeenCalled();
});

test('boot resume refuses provider access until safe history reads are verified', async () => {
  const { runtime } = fixture();
  insertTeamsConversation(db, key, 'chat', 'direct', null, 'Chat');
  setTeamsImportChoice(db, key, 'chat', true);
  await runtime.connect(key);
  const spec = vi.fn(async () => {
    throw Error('must-not-open');
  });
  const guarded = createTeamsSourceRuntime({
    db: () => db,
    browser: { state: () => 'connected', spec },
    runHistory: vi.fn(async () => ({ complete: true })),
    statusChanged: () => {},
    historyReady: () => false,
  });
  await guarded.resume();
  expect(spec).not.toHaveBeenCalled();
  expect(guarded.state(key).state).toBe('interrupted');
  expect(guarded.state(key).errorCode).toBe('teams-read-safety-unverified');
});

test('imports a catalog on explicit connect and accepts a shared selection', async () => {
  const { runHistory } = fixture();
  const spec = vi.fn(async () => ({
    endpoint: 'test',
    account: { provider: 'microsoft' as const, accountKey: key },
    origins: {} as never,
  }));
  const runtime = createTeamsSourceRuntime({
    db: () => db,
    browser: { state: () => 'connected', spec },
    runHistory,
    statusChanged: () => {},
    browserCatalog: true,
  });
  await runtime.connect(key);
  expect(runHistory).toHaveBeenCalledWith(
    expect.objectContaining({ importAll: true, selected: [] }),
    expect.anything(),
  );
  await runtime.pause(key);
  setTeamsImportChoice(db, key, '48:notes', true);
  expect(runtime.state(key).selectedCount).toBe(1);
  await runtime.connect(key);
  expect(runHistory).toHaveBeenCalledWith(expect.objectContaining({ selected: ['48:notes'] }), expect.anything());
  await runtime.pause(key);
  insertTeamsConversation(db, key, 'other', 'direct', null, 'Other');
  setTeamsImportChoice(db, key, 'other', true);
  await runtime.connect(key);
  expect(runHistory).toHaveBeenLastCalledWith(
    expect.objectContaining({ selected: ['48:notes', 'other'] }),
    expect.anything(),
  );
  expect(spec).toHaveBeenCalledTimes(3);
});

test('a running retry hides the previous interruption and ignores a stale selection result', async () => {
  const { runtime } = fixture();
  insertTeamsConversation(db, key, 'chat', 'direct', null, 'Chat');
  setTeamsImportChoice(db, key, 'chat', true);
  await runtime.connect(key);
  await vi.waitFor(() => expect(runtime.state(key).state).toBe('connected'));
  const priorSuccess = runtime.state(key).lastSuccessAt;
  failTeamsAccount(db, key, runtime.state(key).generation, 'teams-import-stopped');
  const pending: Array<(result: { complete: boolean; errorCode?: string }) => void> = [];
  const retry = createTeamsSourceRuntime({
    db: () => db,
    browser: {
      state: () => 'connected',
      spec: async () => ({
        endpoint: 'test',
        account: { provider: 'microsoft', accountKey: key },
        origins: {} as never,
      }),
    },
    runHistory: () => new Promise((resolve) => pending.push(resolve)),
    statusChanged: () => {},
    browserCatalog: true,
  });
  retry.refresh(key);
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  expect(retry.state(key).state).toBe('importing');
  setTeamsImportChoice(db, key, 'chat', false);
  pending[0]!({ complete: true });
  await vi.waitFor(() => expect(retry.state(key).state).not.toBe('importing'));
  expect(retry.state(key).lastSuccessAt).toBe(priorSuccess);
  retry.stop();
});

test('a partial pass exposes its scheduled next check without changing the last success', async () => {
  const { runtime } = fixture();
  insertTeamsConversation(db, key, 'chat', 'direct', null, 'Chat');
  setTeamsImportChoice(db, key, 'chat', true);
  await runtime.connect(key);
  await vi.waitFor(() => expect(runtime.state(key).state).toBe('connected'));
  const lastSuccessAt = runtime.state(key).lastSuccessAt;
  const partial = createTeamsSourceRuntime({
    db: () => db,
    browser: {
      state: () => 'connected',
      spec: async () => ({
        endpoint: 'test',
        account: { provider: 'microsoft', accountKey: key },
        origins: {} as never,
      }),
    },
    runHistory: async () => ({ complete: false, outcome: 'partial', errorCode: 'teams-partial' }),
    statusChanged: () => {},
    browserCatalog: true,
  });
  partial.refresh(key);
  await vi.waitFor(() => expect(partial.state(key).state).toBe('interrupted'));
  expect(partial.state(key).lastSuccessAt).toBe(lastSuccessAt);
  expect(partial.state(key).nextCheckAt).toBeGreaterThan(Date.now());
  partial.stop();
});

test('the scheduler acknowledgement does not claim a history pass completed', async () => {
  const { runtime } = fixture();
  insertTeamsConversation(db, key, 'chat', 'direct', null, 'Chat');
  setTeamsImportChoice(db, key, 'chat', true);
  await runtime.connect(key);
  await vi.waitFor(() => expect(runtime.state(key).state).toBe('connected'));
  const accountId = db
    .prepare("SELECT id FROM source_accounts WHERE source='teams' AND account_key=?")
    .pluck()
    .get(key) as string;
  const scheduled = createTeamsSourceRuntime({
    db: () => db,
    browser: {
      state: () => 'connected',
      spec: async () => ({
        endpoint: 'test',
        account: { provider: 'microsoft', accountKey: key },
        origins: {} as never,
      }),
    },
    runHistory: () => new Promise(() => {}),
    statusChanged: () => {},
    browserCatalog: true,
  });
  const result = await scheduled.module.runScheduled(accountId);
  expect(result.state).toBe('deferred');
  scheduled.stop();
});

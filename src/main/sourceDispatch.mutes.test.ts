import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../db';
import { ensureSourceAccount } from '../db/source/sourceAccounts';
import { gmailMuteCoverageGeneration, publishGmailThreadMutes } from '../db/gmail/gmailThreadMutes';
import type { BackfillSpec } from './workers/backfill-protocol';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';

const state = vi.hoisted(() => ({
  changed: false,
  failure: null as 'abort' | 'sign-in' | 'later' | null,
  accountId: '',
}));
vi.mock('./gmailSourceDriver.js', () => ({
  runGmailSource: async (db: Db) => {
    if (state.failure) {
      if (state.failure === 'later') {
        const { publishGmailThreadMutes } = await import('../db/gmail/gmailThreadMutes');
        publishGmailThreadMutes(db, state.accountId, '1', ['new-muted'], true);
      } else db.prepare('DELETE FROM gmail_mute_state WHERE account_id=?').run(state.accountId);
      const error = new Error(state.failure);
      error.name = state.failure === 'abort' ? 'AbortError' : 'BrowserSignInNeededError';
      if (state.failure === 'later') Object.assign(error, { gmailMutesChanged: true });
      throw error;
    }
    return {
      batchesProcessed: 0,
      contentSeen: 0,
      contactsSeen: 0,
      durationMs: 0,
      gmailMutesChanged: state.changed,
    };
  },
}));
// The account's page lease and the browser client: the run gets a page at once and reads nothing through it.
vi.mock('./workers/browserLeaseClient.js', async (importOriginal) => ({
  runYieldingBrowserWork: (await importOriginal<typeof import('./workers/browserLeaseClient.js')>())
    .runYieldingBrowserWork,
  withWorkerAccountPage: async (_spec: unknown, run: (page: unknown) => Promise<unknown>) => run('fake-page'),
}));
vi.mock('../connectors/gmail/browser/client.js', () => ({ createGmailBrowserClient: () => ({}) }));
const { runTrackedSourceSpec } = await import('./sourceDispatch');

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function setup() {
  const account = ensureSourceAccount(db, 'gmail', 'owned@example.test');
  const spec: BackfillSpec = {
    kind: 'gmail',
    sourceAccount: { id: account.id, key: account.account_key, generation: 1 },
    workDomains: [],
    browser: {
      endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
      account: { provider: 'google', accountKey: account.account_key },
      origins: PROVIDER_ORIGINS.google,
    },
  };
  const env = {
    signal: new AbortController().signal,
    phoneRegion: 'US',
    log: () => undefined,
  } as never;
  return { account, spec, env };
}

it('reports a Gmail mute-only replacement as a changed account', async () => {
  const { account, spec, env } = setup();
  state.changed = false;
  state.failure = null;
  const prior = await runTrackedSourceSpec(db, '/tmp/brief-mute-dispatch.db', spec, env);
  expect(prior.type === 'backfill' && prior.result.changedAccounts).toEqual([]);
  state.changed = true;
  const changed = await runTrackedSourceSpec(db, '/tmp/brief-mute-dispatch.db', spec, env);
  expect(changed.type === 'backfill' && changed.result.changedAccounts).toEqual([account.id]);
});

it.each(['abort', 'sign-in'] as const)(
  'announces a committed coverage withdrawal before %s propagates',
  async (failure) => {
    const { account, spec, env } = setup();
    db.prepare('INSERT INTO gmail_mute_state(account_id,generation,acquired_at) VALUES(?,?,1)').run(account.id, '1');
    state.changed = false;
    state.failure = failure;
    state.accountId = account.id;
    await expect(runTrackedSourceSpec(db, '/tmp/brief-mute-dispatch.db', spec, env)).rejects.toMatchObject({
      message: failure,
      changedAccounts: [account.id],
    });
    expect(db.prepare('SELECT 1 FROM gmail_mute_state WHERE account_id=?').get(account.id)).toBeUndefined();
    expect(db.prepare('SELECT count(*) n FROM source_records WHERE account_id=?').get(account.id)).toEqual({ n: 0 });
  },
);

it('announces a same-generation mute replacement before a later history failure propagates', async () => {
  const { account, spec, env } = setup();
  db.prepare('UPDATE source_connections SET enabled=1,generation=1 WHERE account_id=?').run(account.id);
  publishGmailThreadMutes(db, account.id, '1', ['old-muted'], true);
  const coverage = gmailMuteCoverageGeneration(db, account.id);
  state.changed = false;
  state.failure = 'later';
  state.accountId = account.id;
  await expect(runTrackedSourceSpec(db, '/tmp/brief-mute-dispatch.db', spec, env)).rejects.toMatchObject({
    message: 'later',
    changedAccounts: [account.id],
  });
  expect(gmailMuteCoverageGeneration(db, account.id)).toBe(coverage);
  expect(
    db
      .prepare('SELECT native_thread_id FROM gmail_muted_threads WHERE account_id=? ORDER BY native_thread_id')
      .pluck()
      .all(account.id),
  ).toEqual(['new-muted']);
  expect(db.prepare('SELECT count(*) n FROM source_records WHERE account_id=?').get(account.id)).toEqual({ n: 0 });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GogGmailClient, type GogRunResult } from '../connectors/gmail/gog-client';
import { createGmailFixture, fixtureTokens, FIXTURE_SELF_EMAIL } from '../connectors/gmail/test-fixtures';
import { runGmailSource } from './gmailSourceDriver';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function held(): string[] {
  return db
    .prepare('SELECT native_thread_id FROM gmail_muted_threads ORDER BY native_thread_id')
    .pluck()
    .all() as string[];
}

function setup(read: (pageToken: string | undefined) => GogRunResult) {
  const fixture = createGmailFixture();
  const requests: Array<Record<string, unknown>> = [];
  const client = new GogGmailClient({
    binaryPath: '/unused',
    gogHome: '/tmp/brief-gmail-mutes-test',
    tokens: fixtureTokens(),
    credentials: { clientId: 'c', clientSecret: 's' },
    fetchImpl: fixture.fetchImpl,
    spawnFn: (args, env, signal) => {
      if (!args.includes('users.threads.list')) return fixture.spawnFn(args, env, signal);
      const params = JSON.parse(args[args.indexOf('--params') + 1]!) as Record<string, unknown>;
      requests.push(params);
      return Promise.resolve(read(params.pageToken as string | undefined));
    },
  });
  return { client, account: activateGmail(db, FIXTURE_SELF_EMAIL, 0), requests };
}

const page = (body: unknown): GogRunResult => ({ code: 0, stderr: '', stdout: JSON.stringify(body) });
const run = (client: GogGmailClient, account: ReturnType<typeof activateGmail>) =>
  runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });

describe('Gmail source mute acquisition', () => {
  it('publishes only a complete paginated is:muted thread set and replaces it on a later check', async () => {
    let phase = 0;
    const { client, account, requests } = setup((token) => {
      if (phase === 0)
        return token
          ? page({ threads: [{ id: 'thread-b' }], resultSizeEstimate: 2 })
          : page({ threads: [{ id: 'thread-a' }], nextPageToken: 'next', resultSizeEstimate: 2 });
      return page({ resultSizeEstimate: 0 });
    });
    await run(client, account);
    expect(held()).toEqual(['thread-a', 'thread-b']);
    expect(requests.map((request) => request.pageToken)).toEqual([undefined, 'next']);
    expect(requests.every((request) => request.q === 'is:muted' && request.maxResults === 500)).toBe(true);
    phase = 1;
    await run(client, account);
    expect(held()).toEqual([]);
  });

  it('publishes mutes before a later message walk fails and carries their change on the error', async () => {
    const { client, account } = setup(() => page({ threads: [{ id: 'early-muted' }], resultSizeEstimate: 1 }));
    const stopped = new Error('message walk stopped');
    await expect(
      runGmailSource(db, client, account, {
        workDomains: [],
        signal: new AbortController().signal,
        beforeAccept: async () => {
          expect(held()).toEqual(['early-muted']);
          throw stopped;
        },
      }),
    ).rejects.toMatchObject({ message: stopped.message, gmailMutesChanged: true });
    expect(held()).toEqual(['early-muted']);
  });

  it('verifies the provider account before publishing early mute facts', async () => {
    const { client, account, requests } = setup(() => page({ threads: [{ id: 'wrong-account' }] }));
    const getProfile = client.getProfile.bind(client);
    vi.spyOn(client, 'getProfile').mockImplementation(async () => ({
      ...(await getProfile()),
      emailAddress: 'other@example.test',
    }));
    await expect(run(client, account)).rejects.toMatchObject({ code: 'gmail-account-mismatch' });
    expect(requests).toHaveLength(0);
    expect(held()).toEqual([]);
  });

  it('preserves prior mutes after a malformed, denied, or interrupted walk', async () => {
    let response: 'complete' | 'malformed' | 'denied' | 'cycle' = 'complete';
    const { client, account } = setup((token) => {
      if (response === 'complete') return page({ threads: [{ id: 'held' }], resultSizeEstimate: 1 });
      if (response === 'malformed') return page({ threads: [{ id: 'missing-id' }, {}] });
      if (response === 'denied') return { code: 6, stderr: 'permission_denied', stdout: '' };
      return page({ threads: [], nextPageToken: token ?? 'same', resultSizeEstimate: 0 });
    });
    await run(client, account);
    expect(held()).toEqual(['held']);
    response = 'malformed';
    expect((await run(client, account)).gmailMutesChanged).toBe(true);
    expect(db.prepare('SELECT 1 FROM gmail_mute_state WHERE account_id=?').get(account.id)).toBeUndefined();
    expect(held()).toEqual(['held']);
    for (response of ['denied', 'cycle'] as const) {
      expect((await run(client, account)).gmailMutesChanged).toBe(false);
      expect(held()).toEqual(['held']);
    }
  });

  it('does not publish a staged result after its account generation changes', async () => {
    const { client, account } = setup((token) => {
      if (!token) {
        db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(account.id);
        return page({ threads: [{ id: 'stale' }], nextPageToken: 'next', resultSizeEstimate: 2 });
      }
      return page({ threads: [{ id: 'late' }], resultSizeEstimate: 2 });
    });
    await expect(run(client, account)).rejects.toMatchObject({ code: 'stale-gmail-request' });
    expect(held()).toEqual([]);
  });
});

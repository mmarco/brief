import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GmailApiError } from '../connectors/gmail/errors';
import type { MutedThreadPage } from '../connectors/gmail/source-client';
import type { GmailSourceClient } from '../connectors/gmail/source-client';
import { createGmailFixture, FIXTURE_SELF_EMAIL } from '../connectors/gmail/test-fixtures';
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

/** The fixture mailbox, with muted thread pages that `read` answers for each page token. */
function setup(read: (pageToken: string | null) => MutedThreadPage) {
  const requests: Array<string | null> = [];
  const client: GmailSourceClient = {
    ...createGmailFixture().client(),
    readMutedThreadPage: async (after) => {
      requests.push(after);
      return read(after);
    },
  };
  return { client, account: activateGmail(db, FIXTURE_SELF_EMAIL, 0), requests };
}

const page = (threadIds: string[], nextPageToken: string | null = null): MutedThreadPage => ({
  threadIds,
  nextPageToken,
  complete: nextPageToken === null,
});
const run = (client: GmailSourceClient, account: ReturnType<typeof activateGmail>) =>
  runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });

describe('Gmail source mute acquisition', () => {
  it('publishes only a complete paginated is:muted thread set and replaces it on a later check', async () => {
    let phase = 0;
    const { client, account, requests } = setup((token) => {
      if (phase === 0) return token ? page(['thread-b']) : page(['thread-a'], 'next');
      return page([]);
    });
    await run(client, account);
    expect(held()).toEqual(['thread-a', 'thread-b']);
    expect(requests).toEqual([null, 'next']);
    phase = 1;
    await run(client, account);
    expect(held()).toEqual([]);
  });

  it('publishes mutes before a later message walk fails and carries their change on the error', async () => {
    const { client, account } = setup(() => page(['early-muted']));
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
    const { client, account, requests } = setup(() => page(['wrong-account']));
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
      if (response === 'complete') return page(['held']);
      // The client refuses a page it cannot read, as the browser client does for an unknown answer.
      if (response === 'malformed') throw new Error('invalid-gmail-muted-threads');
      if (response === 'denied') throw new GmailApiError(403, null, 'source-read');
      return page([], token ?? 'same');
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
        return page(['stale'], 'next');
      }
      return page(['late']);
    });
    await expect(run(client, account)).rejects.toMatchObject({ code: 'stale-gmail-request' });
    expect(held()).toEqual([]);
  });
});

/**
 * The in-process arm (BRIEF_BACKFILL_IN_PROCESS=1) runs runSourceSpec on
 * main's own connection. Unmocked: the real Apple Contacts driver over its
 * fixture address book writes the cards, exactly as the worker would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import { activateGoogleContacts } from '../db/google/googleContactsAccounts';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT } from './appleContactsSourceDriver';
import { refreshIsCurrent, runSourceSpec, runTrackedSourceSpec } from './sourceDispatch';
import { installDevFixtures } from './devFixturePort';
import { createDevFixtures } from './devFixtures';

let root: string;
let db: Db;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-dispatch-'));
  db = open(join(root, 'brief.db'));
  installDevFixtures(createDevFixtures({}));
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
  installDevFixtures(null);
});

describe('runSourceSpec in process', () => {
  it('imports Apple Contacts fixture cards through the same driver the worker runs', async () => {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const { generation } = setSourceEnabled(db, account.id, true);
    const outcome = await runSourceSpec(
      db,
      join(root, 'brief.db'),
      { kind: 'apple-contacts', sourceModel: { accountId: account.id, generation, fixture: true } },
      {
        signal: new AbortController().signal,
        phoneRegion: 'US',
        onTokens: () => {
          throw new Error('no token here');
        },
        fetchFor: () => fetch,
        loadCalendarNative: () => {
          throw new Error('unused');
        },
        loadContactsNative: () => {
          throw new Error('the fixture replaces the binding');
        },
      },
    );
    expect(outcome.type).toBe('backfill');
    const cards = (
      db.prepare(`SELECT count(*) n FROM source_records WHERE kind='apple-contacts' AND state='live'`).get() as {
        n: number;
      }
    ).n;
    expect(cards).toBeGreaterThan(0);
  });
});

describe('runTrackedSourceSpec (task 14.8)', () => {
  const env = () => ({
    signal: new AbortController().signal,
    phoneRegion: 'US',
    onTokens: () => {
      throw new Error('no token here');
    },
    fetchFor: () => fetch,
    loadCalendarNative: () => {
      throw new Error('unused');
    },
    loadContactsNative: () => {
      throw new Error('the fixture replaces the binding');
    },
  });
  it("reports the accounts of the run's source whose records it changed, never another source's", async () => {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const { generation } = setSourceEnabled(db, account.id, true);
    const unrelated = ensureSourceAccount(db, 'gmail', 'someone@example.test');
    setSourceEnabled(db, unrelated.id, true);
    const spec = { kind: 'apple-contacts' as const, sourceModel: { accountId: account.id, generation, fixture: true } };
    const outcome = await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, env());
    expect(outcome.type === 'backfill' && outcome.result.changedAccounts).toEqual([account.id]);
  });
  it('a failed run carries its changed accounts on the error, so main announces only those', async () => {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const { generation } = setSourceEnabled(db, account.id, true);
    const spec = {
      kind: 'apple-contacts' as const,
      sourceModel: { accountId: account.id, generation, fixture: true, fixtureScenario: 'error' as const },
    };
    const failure = await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, env()).then(
      () => null,
      (err: unknown) => err,
    );
    expect(failure).toMatchObject({ message: 'contacts-unavailable', changedAccounts: [] });
  });
  it('reports a Google group rename when the People record set and total stay unchanged', async () => {
    const account = activateGoogleContacts(db, 'me@example.com');
    let name = 'Friends';
    let sync = 0;
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const body = url.pathname.endsWith('/contactGroups')
        ? {
            contactGroups: [
              { resourceName: 'contactGroups/friends', name, groupType: 'USER_CONTACT_GROUP', memberCount: 0 },
            ],
          }
        : { connections: [], nextSyncToken: `sync-${++sync}` };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const spec = {
      kind: 'google-contacts' as const,
      sourceAccount: account,
      credentials: { clientId: 'test-client', clientSecret: 'test-secret' },
      tokens: {
        accessToken: 'test-token',
        refreshToken: 'test-refresh',
        expiresAtMs: Date.now() + 3_600_000,
        refreshTokenExpiresAtMs: null,
      } as never,
    };
    const testEnv = { ...env(), fetchFor: () => fetchImpl };
    await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, testEnv);
    name = 'Colleagues';
    const second = await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, testEnv);
    expect(second.type === 'backfill' && second.result.changedAccounts).toEqual([account.id]);
    expect(db.prepare('SELECT name FROM contact_imported_groups WHERE account_id=?').get(account.id)).toEqual({
      name: 'Colleagues',
    });
    expect(db.prepare('SELECT count(*) n FROM source_records WHERE account_id=?').get(account.id)).toEqual({ n: 0 });
  });
});

describe('refreshIsCurrent (the refresh fence)', () => {
  function enabledAccount() {
    const account = ensureSourceAccount(db, 'gmail', 'me@example.com');
    const { generation } = setSourceEnabled(db, account.id, true);
    return { id: account.id, generation };
  }

  it('a refresh during a live run of the enabled account at its generation may be stored', () => {
    const run = enabledAccount();
    expect(refreshIsCurrent(db, run)).toBe(true);
    expect(refreshIsCurrent(db, run, false)).toBe(true);
  });

  it('not when the run was aborted', () => {
    expect(refreshIsCurrent(db, enabledAccount(), true)).toBe(false);
  });

  it('not when the account was disabled since', () => {
    const run = enabledAccount();
    setSourceEnabled(db, run.id, false);
    expect(refreshIsCurrent(db, run)).toBe(false);
    // Disabled at the run's own generation is still refused.
    const { generation } = db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(run.id) as {
      generation: number;
    };
    expect(refreshIsCurrent(db, { id: run.id, generation })).toBe(false);
  });

  it('not when the generation moved on, even if enabled again', () => {
    const run = enabledAccount();
    setSourceEnabled(db, run.id, false);
    const again = setSourceEnabled(db, run.id, true);
    expect(again.enabled).toBeTruthy();
    expect(refreshIsCurrent(db, run)).toBe(false);
    expect(refreshIsCurrent(db, { id: run.id, generation: again.generation })).toBe(true);
  });
});

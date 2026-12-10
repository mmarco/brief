/**
 * The in-process arm (BRIEF_BACKFILL_IN_PROCESS=1) runs runSourceSpec on
 * main's own connection. Apple Contacts and Google Contacts run their real
 * drivers on a fake page lease, over an in-memory iCloud address book and an
 * in-memory People source, exactly as the worker would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import { activateGoogleContacts } from '../db/google/googleContactsAccounts';
import { markUpgradeStep } from '../db/browser/browserUpgradeSteps';
import { runSourceSpec, runTrackedSourceSpec } from './sourceDispatch';
import { appleRemovalStep } from './browser-session/appleUpgrade';
import { LOCAL_CONTACTS_CARDS } from './testing/appleContactsSeed';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import type { GoogleContactsSourceClient } from '../connectors/google-contacts/source-client';
import type { IcloudContactsReads } from '../connectors/apple-contacts/source-client';

/** What the in-memory People source answers: one user group under this name, and no connections. */
const people = vi.hoisted(() => ({ group: 'Friends', sync: 0 }));
/** The in-memory iCloud address book: the Apple Account's address, and whether its card read fails. */
const icloud = vi.hoisted(() => ({ address: 'ada@icloud.example', fail: false, groupsOnly: false }));
vi.mock('./workers/browserLeaseClient.js', async (importOriginal) => ({
  runYieldingBrowserWork: (await importOriginal<typeof import('./workers/browserLeaseClient.js')>())
    .runYieldingBrowserWork,
  withWorkerAccountPage: async (_spec: unknown, run: (page: unknown) => Promise<unknown>) => run('fake-page'),
}));
vi.mock('../connectors/apple-contacts/browser/client.js', () => ({
  createIcloudContactsBrowserClient: (): IcloudContactsReads => ({
    account: async () => icloud.address,
    cards: async () => {
      if (icloud.fail) throw new Error('contacts-unavailable');
      if (icloud.groupsOnly)
        return {
          cards: [],
          listed: 0,
          syncToken: 's',
          prefToken: 'p',
          groups: [{ id: 'friends', name: 'Friends', memberIds: [] }],
        };
      return { cards: [...LOCAL_CONTACTS_CARDS], listed: LOCAL_CONTACTS_CARDS.length, syncToken: 's', prefToken: 'p' };
    },
    removedSince: async () => ({ removed: [], syncToken: 's', prefToken: 'p' }),
  }),
}));
vi.mock('../connectors/google-contacts/browser/client.js', () => ({
  createGoogleContactsBrowserClient: (): GoogleContactsSourceClient => ({
    listConnections: async () => ({ connections: [], nextPageToken: null, nextSyncToken: `sync-${++people.sync}` }),
    readContactGroupsPage: async () => ({
      contactGroups: [
        {
          resourceName: 'contactGroups/friends',
          name: people.group,
          groupType: 'USER_CONTACT_GROUP',
          memberCount: 0,
          metadata: { deleted: false, updateTime: null },
        },
      ],
      nextPageToken: null,
    }),
  }),
}));

let root: string;
let db: Db;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-dispatch-'));
  db = open(join(root, 'brief.db'));
  markUpgradeStep(db, appleRemovalStep('apple-contacts'), Date.now());
  icloud.fail = false;
  icloud.groupsOnly = false;
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

/** The Apple Contacts spec of the enabled iCloud account. */
function appleContactsSpec() {
  const account = ensureSourceAccount(db, 'apple-contacts', icloud.address);
  const { generation } = setSourceEnabled(db, account.id, true);
  const spec = {
    kind: 'apple-contacts' as const,
    sourceModel: { accountId: account.id, generation },
    browser: {
      endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
      account: { provider: 'apple' as const, accountKey: icloud.address },
      origins: PROVIDER_ORIGINS.apple,
    },
  };
  return { account, spec };
}

describe('runSourceSpec in process', () => {
  it('imports Apple Contacts cards through the same driver the worker runs', async () => {
    const { spec } = appleContactsSpec();
    const outcome = await runSourceSpec(db, join(root, 'brief.db'), spec, {
      signal: new AbortController().signal,
      phoneRegion: 'US',
    });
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
  });
  it("reports the accounts of the run's source whose records it changed, never another source's", async () => {
    const { account, spec } = appleContactsSpec();
    const unrelated = ensureSourceAccount(db, 'gmail', 'someone@example.test');
    setSourceEnabled(db, unrelated.id, true);
    const outcome = await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, env());
    expect(outcome.type === 'backfill' && outcome.result.changedAccounts).toEqual([account.id]);
  });
  it('a failed run carries its changed accounts on the error, so main announces only those', async () => {
    const { spec } = appleContactsSpec();
    icloud.fail = true;
    const failure = await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, env()).then(
      () => null,
      (err: unknown) => err,
    );
    expect(failure).toMatchObject({ message: 'contacts-unavailable', changedAccounts: [] });
  });
  it('reports the Apple account when only an iCloud contact group changes', async () => {
    const { account, spec } = appleContactsSpec();
    icloud.groupsOnly = true;
    const outcome = await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, env());
    expect(db.prepare('SELECT name FROM contact_imported_groups WHERE account_id=?').get(account.id)).toEqual({
      name: 'Friends',
    });
    expect(outcome.result.changedAccounts).toEqual([account.id]);
  });
  it('reports a Google group rename when the People record set and total stay unchanged', async () => {
    const account = activateGoogleContacts(db, 'me@example.com');
    people.group = 'Friends';
    const spec = {
      kind: 'google-contacts' as const,
      sourceAccount: account,
      browser: {
        endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
        account: { provider: 'google' as const, accountKey: account.key },
        origins: PROVIDER_ORIGINS.google,
      },
    };
    await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, env());
    people.group = 'Colleagues';
    const second = await runTrackedSourceSpec(db, join(root, 'brief.db'), spec, env());
    expect(second.type === 'backfill' && second.result.changedAccounts).toEqual([account.id]);
    expect(db.prepare('SELECT name FROM contact_imported_groups WHERE account_id=?').get(account.id)).toEqual({
      name: 'Colleagues',
    });
    expect(db.prepare('SELECT count(*) n FROM source_records WHERE account_id=?').get(account.id)).toEqual({ n: 0 });
  });
});

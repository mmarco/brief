import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db';
import { TeamsStore } from '../../db/teams/store';
import { getTeamsImportSettings, setTeamsImportChoice } from '../../db/teams/teamsImportSettings';
import { connectTeamsAccount, pauseTeamsAccount } from '../../db/teams/teamsSourceAccounts';
import { runTeamsHistoryWorker } from './teamsHistoryWorker';
import type { TeamsHistoryWork } from './backfill-protocol';
import type { TeamsReadPort } from '../../connectors/teams/connector';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const accountKey = tenant + ':alex@example.org';
let db: Db, store: TeamsStore, work: TeamsHistoryWork, port: TeamsReadPort;
const signal = new AbortController().signal;
beforeEach(() => {
  db = open(':memory:');
  db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
    accountKey,
    'alex@example.org',
    tenant,
  );
  db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(accountKey);
  store = new TeamsStore(db, accountKey);
  store.commit({
    accountKey,
    stream: 'catalog',
    previous: null,
    next: '1',
    conversations: [
      { id: 'c', kind: 'channel', teamId: 't', name: 'Chosen' },
      { id: 'other', kind: 'direct', name: 'Other' },
    ],
    messages: [],
  });
  setTeamsImportChoice(db, accountKey, 'c', true);
  work = {
    accountKey,
    address: 'alex@example.org',
    tenant,
    generation: connectTeamsAccount(db, accountKey).generation,
    ...getTeamsImportSettings(db, accountKey),
    browser: { account: { accountKey, provider: 'microsoft' } } as TeamsHistoryWork['browser'],
  };
  port = {
    identity: async () => ({
      url: 'https://teams.cloud.microsoft/',
      tenant,
      address: 'alex@example.org',
      guest: false,
    }),
    current: () => true,
    checkpoint: (id) => store.checkpoint(id),
    streams: async () => ['c'],
    page: async (stream, previous) => ({
      batch: {
        accountKey,
        stream,
        previous,
        next: '2',
        conversations: [],
        messages: [
          {
            id: 'new',
            revision: 1,
            author: 'a',
            parent: 'older',
            body: 'hello',
            sentAt: Date.now(),
            deleted: false,
            conversation: 'c',
            files: [],
            mentions: [],
            reactions: [],
          },
        ],
      },
      unsupported: 0,
      more: false,
    }),
  };
});
afterEach(() => db.close());
it('refuses a background read without receipt evidence and preserves the checkpoint', async () => {
  expect(await runTeamsHistoryWorker(db, work, signal)).toMatchObject({
    complete: false,
    errorCode: 'teams-read-safety-unverified',
  });
  expect(store.checkpoint('c')).toBeNull();
});
it('dispatches selected history and preserves a reply to an older post', async () => {
  expect(await runTeamsHistoryWorker(db, work, signal, port)).toEqual({ complete: true });
  expect(store.checkpoint('c')).toBe('2');
  expect(store.history('c', undefined, 'older')[0]?.body).toBe('hello');
});
it('blocks a changed selection and a generation lost during a read', async () => {
  const page = vi.spyOn(port, 'page');
  expect((await runTeamsHistoryWorker(db, { ...work, selected: [] }, signal, port)).complete).toBe(false);
  expect(page).not.toHaveBeenCalled();
  const old = port.page;
  port.page = async (...args) => {
    const result = await old(...args);
    pauseTeamsAccount(db, accountKey);
    return result;
  };
  expect((await runTeamsHistoryWorker(db, work, signal, port)).complete).toBe(false);
  expect(store.checkpoint('c')).toBeNull();
});
it('rejects a page with a message outside the selected chat', async () => {
  const old = port.page;
  port.page = async (...args) => {
    const result = await old(...args);
    result.batch.messages[0]!.conversation = 'other';
    return result;
  };
  expect((await runTeamsHistoryWorker(db, work, signal, port)).complete).toBe(false);
  expect(store.checkpoint('c')).toBeNull();
});

it('requires the selected principal and complete stream coverage before reading', async () => {
  const page = vi.spyOn(port, 'page');
  for (const patch of [{ address: 'other@example.org' }, { tenant: 'another' }]) {
    expect((await runTeamsHistoryWorker(db, { ...work, ...patch }, signal, port)).complete).toBe(false);
  }
  port.streams = async () => ['other'];
  expect((await runTeamsHistoryWorker(db, work, signal, port)).complete).toBe(false);
  expect(page).not.toHaveBeenCalled();
});

it('checks shared selections before leasing the account page', async () => {
  const { runTeamsBrowserHistory } = await import('./teamsBrowserHistory');
  const lease = vi.fn(async () => ({ complete: false, errorCode: 'lease-called' }));
  expect(await runTeamsBrowserHistory(db, work, signal, lease as never)).toMatchObject({ errorCode: 'lease-called' });
  expect(await runTeamsBrowserHistory(db, { ...work, selected: [] }, signal, lease as never)).toMatchObject({
    errorCode: 'teams-stale-selection',
  });
  expect(lease).toHaveBeenCalledOnce();
});
it('does not open Teams after selection changes in the lease queue', async () => {
  const { runTeamsBrowserHistory } = await import('./teamsBrowserHistory');
  setTeamsImportChoice(db, accountKey, 'c', false);
  setTeamsImportChoice(db, accountKey, '48:notes', true);
  const result = await runTeamsBrowserHistory(
    db,
    { ...work, selected: ['48:notes'] },
    signal,
    async (_browser, run) => {
      pauseTeamsAccount(db, accountKey);
      return run({} as never);
    },
  );
  expect(result).toEqual({ complete: false, errorCode: 'teams-stale-selection' });
});

it('retains known participants when the cache only observes a subset', () => {
  store.commit({
    accountKey,
    stream: 'people',
    previous: null,
    next: 'first',
    conversations: [
      { id: 'c', name: 'Chosen', kind: 'channel', teamId: 't', members: [{ id: 'member', name: 'Known' }] },
    ],
    messages: [],
  });
  store.commit({
    accountKey,
    stream: 'people',
    previous: 'first',
    next: 'second',
    conversations: [{ id: 'c', name: 'Chosen', kind: 'channel', teamId: 't', membersPartial: true, members: [] }],
    messages: [],
  });
  expect(db.prepare("SELECT name FROM teams_members WHERE member='member'").pluck().get()).toBe('Known');
});

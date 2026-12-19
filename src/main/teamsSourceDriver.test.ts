import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../db/index';
import { TeamsStore, type TeamsBatch } from '../db/teams/store';
import type { TeamsReadPort } from '../connectors/teams/connector';
import { runTeamsSource } from './teamsSourceDriver';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const key = `${tenant}:ada@example.org`;
const identity = { tenant, address: 'ada@example.org', guest: false, url: 'https://teams.cloud.microsoft/' };
let db: Db;
let store: TeamsStore;
let reads: string[];
let port: TeamsReadPort;
const batch = (stream: string, previous: string | null, next: string): TeamsBatch => ({
  accountKey: key,
  stream,
  previous,
  next,
  conversations: [{ id: 'chat', kind: 'group', name: 'Project' }],
  messages: [
    {
      id: next,
      conversation: 'chat',
      author: 'person',
      body: next,
      sentAt: next === 'reply' ? 3 : 1,
      revision: 1,
      parent: next === 'reply' ? 'root' : null,
      deleted: false,
      mentions: [],
      files: [],
      reactions: [],
    },
  ],
});
beforeEach(() => {
  db = open(':memory:');
  db.prepare(
    "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,?,'work',0,0)",
  ).run(key, 'ada@example.org', tenant);
  store = new TeamsStore(db, key);
  reads = [];
  port = {
    identity: async () => identity,
    current: () => true,
    checkpoint: (stream) => store.checkpoint(stream),
    streams: async () => ['history:chat', 'replies:root'],
    page: async (stream, previous) => {
      reads.push(`${stream}:${previous ?? 'start'}`);
      return {
        batch:
          stream === 'history:chat'
            ? {
                ...batch(stream, previous, previous ? 'history-end' : 'root'),
                messages: previous ? [] : batch(stream, previous, 'root').messages,
              }
            : batch(stream, previous, 'reply'),
        more: false,
        unsupported: 0,
      };
    },
  };
});
afterEach(() => db.close());

it('commits independent history and reply checkpoints with an old root', async () => {
  const result = await runTeamsSource(db, key, port, { mode: 'backfill' });
  expect(result).toMatchObject({ pagesCommitted: 2, yielded: false });
  expect(store.checkpoint('history:chat')).toBe('root');
  expect(store.checkpoint('replies:root')).toBe('reply');
  expect(store.history('chat', undefined, 'root').map((message) => message.id)).toEqual(['reply', 'root']);
});

it('yields at the committed page budget and resumes the other stream', async () => {
  expect(await runTeamsSource(db, key, port, { mode: 'backfill', maxCommittedPages: 1 })).toMatchObject({
    pagesCommitted: 1,
    yielded: true,
  });
  expect(store.checkpoint('history:chat')).toBe('root');
  expect(store.checkpoint('replies:root')).toBeNull();
  await runTeamsSource(db, key, port, { mode: 'backfill' });
  expect(reads).toEqual(['history:chat:start', 'history:chat:root', 'replies:root:start']);
  expect(store.checkpoint('replies:root')).toBe('reply');
});

it('preserves the last committed checkpoint when the next page fails', async () => {
  port.streams = async () => ['history:chat'];
  port.page = async (stream, previous) => {
    if (previous) throw new Error('throttled');
    return { batch: batch(stream, null, 'root'), more: true, unsupported: 0 };
  };
  await expect(runTeamsSource(db, key, port, { mode: 'backfill' })).rejects.toThrow('throttled');
  expect(store.checkpoint('history:chat')).toBe('root');
  expect(store.history('chat').map((message) => message.id)).toEqual(['root']);
});

it('does not read or commit when the run is already cancelled', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(runTeamsSource(db, key, port, { mode: 'backfill', signal: controller.signal })).rejects.toThrow(
    'teams-aborted',
  );
  expect(reads).toEqual([]);
  expect(store.checkpoint('history:chat')).toBeNull();
});

it('does not fetch a second page after cancellation at a committed checkpoint', async () => {
  const controller = new AbortController();
  port.streams = async () => ['history:chat'];
  port.page = async (stream, previous) => {
    reads.push(previous ?? 'start');
    return { batch: batch(stream, previous, previous ? 'later' : 'root'), more: true, unsupported: 0 };
  };
  await expect(
    runTeamsSource(db, key, port, {
      mode: 'backfill',
      signal: controller.signal,
      afterCommit: () => controller.abort(),
    }),
  ).rejects.toThrow('teams-aborted');
  expect(reads).toEqual(['start']);
  expect(store.checkpoint('history:chat')).toBe('root');
});

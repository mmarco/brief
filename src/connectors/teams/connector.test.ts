import { it, expect, vi } from 'vitest';
import { TeamsConnector, type TeamsReadPort } from './connector';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const key = tenant + ':ada@example.org';
const active = { tenant, address: 'ada@example.org', guest: false, url: 'https://teams.cloud.microsoft/' };
const stream = 'thread:one';
const batch = { accountKey: key, stream, previous: null, next: 'a', conversations: [], messages: [] };
function make() {
  const port: TeamsReadPort = {
    identity: async () => active,
    current: () => true,
    checkpoint: () => null,
    streams: async () => [stream],
    page: vi.fn(async () => ({ batch, more: true, unsupported: 0 })),
  };
  return port;
}
it('continues from committed pages, never from a stale or speculative cursor', async () => {
  const port = make();
  const reader = new TeamsConnector(key, port).backfill();
  expect((await reader.next()).value).toEqual(batch);
  await expect(reader.next()).rejects.toThrow('teams-uncommitted');
  expect(port.page).toHaveBeenCalledTimes(1);
});
it('uses a separate checkpoint per stream and stops on repeated pages', async () => {
  const port = make();
  port.checkpoint = () => 'a';
  port.page = async () => ({ batch: { ...batch, previous: 'a' }, more: true, unsupported: 0 });
  await expect(new TeamsConnector(key, port).watch().next()).rejects.toThrow('teams-cursor');
});
it('refuses a checkpoint when the provider returned unrecognized messages', async () => {
  const port = make();
  port.page = async () => ({ batch, more: false, unsupported: 1 });
  await expect(new TeamsConnector(key, port).watch().next()).rejects.toThrow('teams-incomplete-page');
});
it('rejects guest identities and switches during fetch', async () => {
  const port = make();
  port.identity = async () => ({ ...active, guest: true });
  await expect(new TeamsConnector(key, port).backfill().next()).rejects.toThrow();
  expect(port.page).not.toHaveBeenCalled();
  port.identity = async () => active;
  port.page = async () => {
    port.identity = async () => null;
    return { batch, more: true, unsupported: 0 };
  };
  await expect(new TeamsConnector(key, port).watch().next()).rejects.toThrow();
});
it('passes the import window to the reader and resumes a thread on the next turn', async () => {
  const port = make();
  const since = new Date(1000);
  port.checkpoint = () => 'a';
  port.page = vi.fn(async () => ({ batch: { ...batch, previous: 'a', next: 'b' }, more: false, unsupported: 0 }));
  const reader = new TeamsConnector(key, port).backfill({ since });
  expect((await reader.next()).value?.next).toBe('b');
  expect(port.page).toHaveBeenCalledWith(stream, 'a', 'backfill', since);
  port.checkpoint = () => 'b';
  expect((await reader.next()).done).toBe(true);
});
it('resumes the committed cursor after an interrupted or throttled page', async () => {
  const port = make();
  let committed: string | null = null;
  let blocked = true;
  port.checkpoint = () => committed;
  port.page = vi.fn(async (_, previous) => {
    if (previous === 'a' && blocked) throw new Error('throttled');
    return {
      batch: { ...batch, previous, next: previous === null ? 'a' : 'b' },
      more: previous === null,
      unsupported: 0,
    };
  });
  const interrupted = new TeamsConnector(key, port).backfill();
  expect((await interrupted.next()).value?.next).toBe('a');
  committed = 'a';
  await expect(interrupted.next()).rejects.toThrow('throttled');
  blocked = false;
  const resumed = new TeamsConnector(key, port).backfill();
  expect((await resumed.next()).value?.previous).toBe('a');
  committed = 'b';
  expect((await resumed.next()).done).toBe(true);
  expect(port.page).toHaveBeenCalledTimes(3);
});

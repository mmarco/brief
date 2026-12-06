import { describe, it, expect } from 'vitest';
import { GmailSourceConnector, type GmailSourcePorts } from './source-connector';
import { GmailHistoryExpiredError, GmailNotFoundError } from './gog-client';
import type { JsonValue, SourceEnvelope } from '../../source/contract';
const NOW = 1800000000000,
  LOWER = NOW - 90 * 86400000;
function setup() {
  let checkpoint: JsonValue = null,
    sequence = -1;
  const accepted: SourceEnvelope[] = [];
  const retained = new Set<string>();
  const ports: GmailSourcePorts = {
    progress: () => ({ checkpoint, sequence }),
    retained: (ids: readonly string[]) => new Set(ids.filter((x) => retained.has(x))),
    retainedPage: () => [],
  };
  const client = {
    getProfile: async () => ({ emailAddress: 'me@example.test', historyId: '100' }),
    listSourceMessages: async (_q: string, _p?: string): Promise<{ ids: string[]; nextPageToken?: string }> => ({
      ids: ['a', 'old'],
    }),
    getSourceMessage: async (id: string) => ({
      id,
      internalDate: String(id === 'old' ? LOWER - 1 : LOWER),
      payload: { partId: '', mimeType: 'text/plain', body: { data: 'SGVsbG8' } },
    }),
    sourceHistory: async (
      _h: string,
      _p?: string,
    ): Promise<{ ids: string[]; historyId: string; nextPageToken?: string }> => ({
      ids: [],
      historyId: '9999999999999999999',
    }),
  };
  const connector = () =>
    new GmailSourceConnector({
      client,
      ports,
      accountId: 'account',
      accountKey: 'me@example.test',
      generation: 1,
      operationId: 'op',
      days: 90,
      now: () => NOW,
    });
  const accept = (e: SourceEnvelope) => {
    checkpoint = structuredClone(e.checkpoint);
    sequence = e.sequence;
    accepted.push(e);
    if (e.type === 'batch')
      for (const m of e.mutations)
        if (m.type === 'upsert') retained.add(m.payload.nativeKey);
        else retained.delete(m.nativeKey);
  };
  return { client, connector, accept, accepted, retained, ports };
}
describe('typed Gmail checkpoints', () => {
  it('commits the anchor first, enforces exact boundary, and finishes explicitly after history', async () => {
    const f = setup(),
      c = f.connector();
    await c.initialize({ stateDir: '/unused' });
    for await (const e of c.backfill()) f.accept(e);
    expect(f.accepted[0]).toMatchObject({ mutations: [], checkpoint: { anchor: '100', phase: 'list' } });
    expect([...f.retained]).toEqual(['a']);
    expect(f.accepted.at(-1)).toMatchObject({
      terminal: true,
      checkpoint: { phase: 'done', anchor: '9999999999999999999' },
    });
  });
  it('refuses to advance a yielded page without a committed acknowledgment', async () => {
    const f = setup(),
      c = f.connector();
    await c.initialize({ stateDir: '/unused' });
    const iterator = c.backfill()[Symbol.asyncIterator]();
    await iterator.next();
    await expect(iterator.next()).rejects.toThrow('gmail-uncommitted-delivery');
  });
  it('keeps committed progress across a new connector and rejects repeated page tokens', async () => {
    const f = setup();
    f.client.listSourceMessages = async () => ({ ids: ['a'], nextPageToken: 'same' });
    const c = f.connector();
    await c.initialize({ stateDir: '/unused' });
    await expect(
      (async () => {
        for await (const e of c.backfill()) f.accept(e);
      })(),
    ).rejects.toThrow('gmail-repeated-page');
    const restart = f.connector();
    await restart.initialize({ stateDir: '/unused' });
    const it = restart.backfill()[Symbol.asyncIterator]();
    const next = await it.next();
    expect(next.value).toMatchObject({ checkpoint: { page: 'same' } });
  });
  it('chunks history changes and advances final watermark only with the last committed sub-batch', async () => {
    const f = setup();
    f.client.sourceHistory = async () => ({ ids: Array.from({ length: 60 }, (_, i) => 'm' + i), historyId: '200' });
    const c = f.connector();
    await c.initialize({ stateDir: '/unused' });
    for await (const e of c.backfill()) f.accept(e);
    const batches = f.accepted.filter((e) => e.type === 'batch' && e.mutations.length > 1);
    expect(batches.map((e) => (e.type === 'batch' ? e.mutations.length : 0))).toEqual([25, 25, 10]);
    expect(batches[0]).toMatchObject({ checkpoint: { anchor: '100' }, terminal: false });
    expect(batches.at(-1)).toMatchObject({ checkpoint: { anchor: '200' }, terminal: true });
  });
  it('recovers expired history with exact retained-ID verification and no absence deletion', async () => {
    const f = setup();
    f.retained.add('gone');
    let expired = false;
    f.ports.retainedPage = (_after?: string) => (_after ? [] : [{ id: 'opaque', nativeKey: 'gone' }]);
    const get = f.client.getSourceMessage;
    f.client.getSourceMessage = async (id) => {
      if (id === 'gone') throw new GmailNotFoundError('get', null);
      return get(id);
    };
    f.client.sourceHistory = async () => {
      if (!expired) {
        expired = true;
        throw new GmailHistoryExpiredError();
      }
      return { ids: [], historyId: '200' };
    };
    const c = f.connector();
    await c.initialize({ stateDir: '/unused' });
    for await (const e of c.backfill()) f.accept(e);
    expect(f.retained.has('gone')).toBe(false);
    expect(f.retained.has('a')).toBe(true);
  });
  it('rejects another mailbox before listing', async () => {
    const f = setup();
    f.client.getProfile = async () => ({ emailAddress: 'other@example.test', historyId: '1' });
    await expect(f.connector().initialize({ stateDir: '/unused' })).rejects.toThrow('gmail-account-mismatch');
  });
});
it('never commits a partially fetched page or turns a network error into deletion', async () => {
  const f = setup();
  f.retained.add('old');
  f.client.getSourceMessage = async () => {
    throw new Error('offline');
  };
  const c = f.connector();
  await c.initialize({ stateDir: '' });
  await expect(
    (async () => {
      for await (const e of c.backfill()) f.accept(e);
    })(),
  ).rejects.toThrow('offline');
  expect(f.accepted).toHaveLength(1);
  expect(f.retained.has('old')).toBe(true);
  expect(f.accepted[0]).toMatchObject({ checkpoint: { phase: 'list', page: null } });
});
it('does not infer deletion from a folder move and excludes only previously unseen spam', async () => {
  const f = setup();
  f.retained.add('old');
  const get = f.client.getSourceMessage;
  f.client.getSourceMessage = async (id) => ({ ...(await get(id)), labelIds: ['SPAM'] });
  const c = f.connector();
  await c.initialize({ stateDir: '' });
  for await (const e of c.backfill()) f.accept(e);
  expect([...f.retained]).toEqual(['old']);
  expect(f.accepted.find((e) => e.type === 'batch' && e.mutations.length)).toMatchObject({
    mutations: [{ type: 'upsert', payload: { nativeKey: 'old', labels: ['SPAM'] } }],
  });
});
it('restarts invalid list tokens with a new anchor without reconciling absence', async () => {
  const { GmailApiError } = await import('./gog-client');
  const f = setup();
  f.retained.add('outside');
  let calls = 0;
  f.client.listSourceMessages = async (_q, page) => {
    calls++;
    if (calls === 1) return { ids: ['a'], nextPageToken: 'expired' };
    if (page) throw new GmailApiError(400, null, 'list');
    return { ids: [] };
  };
  const c = f.connector();
  await c.initialize({ stateDir: '' });
  for await (const e of c.backfill()) f.accept(e);
  expect(f.retained.has('outside')).toBe(true);
  expect(calls).toBe(3);
  expect(f.accepted.at(-1)).toMatchObject({ terminal: true });
});
it('resumes each persisted stale-history phase without losing retained records', async () => {
  const f = setup();
  f.retained.add('outside');
  let expired = false;
  f.ports.retainedPage = (after) => (after ? [] : [{ id: 'stable-id', nativeKey: 'outside' }]);
  f.client.sourceHistory = async () => {
    if (!expired) {
      expired = true;
      throw new GmailHistoryExpiredError();
    }
    return { ids: ['a'], historyId: '200' };
  };
  let finished = false;
  for (let attempt = 0; attempt < 20 && !finished; attempt++) {
    const c = f.connector();
    await c.initialize({ stateDir: '' });
    const stream = c.backfill()[Symbol.asyncIterator]();
    const anchor = await stream.next();
    f.accept(anchor.value!);
    const next = await stream.next();
    expect(next.done).not.toBe(true);
    f.accept(next.value!);
    finished = next.value!.type === 'batch' && next.value!.terminal;
    await stream.return?.();
  }
  expect(finished).toBe(true);
  expect(f.retained.has('outside')).toBe(true);
  expect(f.retained.has('a')).toBe(true);
});
it('a changed window starts a new fixed walk instead of inheriting the old terminal checkpoint', async () => {
  const f = setup();
  let c = f.connector();
  await c.initialize({ stateDir: '' });
  for await (const e of c.backfill()) f.accept(e);
  c = new GmailSourceConnector({
    client: f.client,
    ports: f.ports,
    accountId: 'account',
    accountKey: 'me@example.test',
    generation: 1,
    operationId: 'op',
    days: 180,
    now: () => NOW,
  });
  await c.initialize({ stateDir: '' });
  const before = f.accepted.length;
  for await (const e of c.backfill()) f.accept(e);
  expect(f.accepted[before]).toMatchObject({ checkpoint: { phase: 'list', days: 180, lower: NOW - 180 * 86400000 } });
  expect(f.retained.has('old')).toBe(true);
});

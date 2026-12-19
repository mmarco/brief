import { describe, it, expect } from 'vitest';
import { withAuthenticatedRead } from '../../shared/node/authenticatedRead.js';
import { GmailSourceConnector, type GmailSourcePorts } from './source-connector';
import { GmailApiError, GmailHistoryExpiredError } from './errors';
import { GmailSourceAbsentError } from './source-client';
import type { JsonValue, SourceEnvelope } from '../../source/contract';
import { SourceItemError } from '../../source/itemErrors';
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
    listSourceThread: async (_threadId: string): Promise<{ ids: string[] }> => ({ ids: [] }),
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

it('reports a live profile only when it matches the requested mailbox', async () => {
  const f = setup();
  const reads: number[] = [];
  await withAuthenticatedRead(
    (at) => reads.push(at),
    () => f.connector().initialize({ stateDir: '/unused' }),
  );
  expect(reads).toHaveLength(1);
  f.client.getProfile = async () => ({ emailAddress: 'other@example.test', historyId: '100' });
  await expect(
    withAuthenticatedRead(
      (at) => reads.push(at),
      () => f.connector().initialize({ stateDir: '/unused' }),
    ),
  ).rejects.toThrow('gmail-account-mismatch');
  expect(reads).toHaveLength(1);
});
describe('typed Gmail checkpoints', () => {
  it('sets aside one failed raw fetch only when a sibling succeeds, and preserves an outage checkpoint', async () => {
    const f = setup();
    const original = f.client.getSourceMessage;
    const failed = Object.assign(new GmailApiError(0, null, 'source-read'), { failureClass: 'fetch' });
    f.client.listSourceMessages = async () => ({ ids: ['blocked', 'ok'] });
    f.client.getSourceMessage = async (id) => {
      if (id === 'blocked') throw failed;
      return original(id);
    };
    const run = async () => {
      const c = f.connector();
      await c.initialize({ stateDir: '/unused' });
      for await (const e of c.backfill()) f.accept(e);
    };
    await run();
    expect(f.retained.has('ok')).toBe(true);
    expect(f.accepted).toContainEqual(
      expect.objectContaining({ setAside: [{ kind: 'message', key: 'blocked', code: 'gmail-message-unavailable' }] }),
    );
    f.client.sourceHistory = async () => ({ ids: ['blocked', 'other'], historyId: '200' });
    f.client.getSourceMessage = async () => {
      throw failed;
    };
    await expect(run()).rejects.toBe(failed);
    expect(f.accepted.at(-1)?.checkpoint).toMatchObject({ pending: ['blocked', 'other'] });
  });
  it('queues an isolated bad retained message and continues to the next Inbox page', async () => {
    const f = setup();
    f.client.listSourceMessages = async () => ({ ids: [] });
    f.ports.retainedPage = (after) =>
      after === ''
        ? [
            { id: 'row-1', nativeKey: 'broken' },
            { id: 'row-2', nativeKey: 'valid' },
          ]
        : [{ id: 'row-3', nativeKey: 'older' }];
    const original = f.client.getSourceMessage;
    f.client.getSourceMessage = async (id) => {
      if (id === 'broken') throw new SourceItemError('gmail-message-unavailable', 'message', id);
      return original(id);
    };
    const run = async () => {
      const c = f.connector();
      await c.initialize({ stateDir: '/unused' });
      for await (const e of c.backfill()) f.accept(e);
    };
    await run();
    expect(f.accepted.at(-1)).toMatchObject({
      checkpoint: { reconcileAfter: 'row-2' },
      setAside: [{ kind: 'message', key: 'broken' }],
    });
    await run();
    expect(f.accepted.at(-1)).toMatchObject({ checkpoint: { reconcileAfter: 'row-3' } });
    expect(f.retained.has('older')).toBe(true);
  });
  it('rechecks retained ids outside the arrival window and resumes after a failed batch', async () => {
    const f = setup();
    f.retained.add('old');
    f.client.listSourceMessages = async () => ({ ids: [] });
    f.ports.retainedPage = (after) => (after === '' ? [{ id: 'row-1', nativeKey: 'old' }] : []);
    let fail = true;
    const original = f.client.getSourceMessage;
    f.client.getSourceMessage = async (id) => {
      if (id === 'old' && fail) throw new Error('transport failed');
      return { ...(await original(id)), labelIds: ['INBOX', 'UNREAD'] };
    };
    const c = f.connector();
    await c.initialize({ stateDir: '/unused' });
    await expect(
      (async () => {
        for await (const e of c.backfill()) f.accept(e);
      })(),
    ).rejects.toThrow('transport failed');
    expect(f.accepted.at(-1)?.checkpoint).toMatchObject({ reconcileAfter: '' });
    fail = false;
    const resumed = f.connector();
    await resumed.initialize({ stateDir: '/unused' });
    for await (const e of resumed.backfill()) f.accept(e);
    expect(f.accepted.at(-1)).toMatchObject({ terminal: true, checkpoint: { reconcileAfter: 'row-1' } });
    const last = f.accepted.at(-1);
    expect(last?.type).toBe('batch');
    if (last?.type === 'batch')
      expect(last.mutations).toMatchObject([
        { type: 'upsert', payload: { nativeKey: 'old', labels: ['INBOX', 'UNREAD'] } },
      ]);
  });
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
    expect(batches.at(-1)).toMatchObject({ checkpoint: { anchor: '200' }, terminal: false });
    expect(f.accepted.at(-1)).toMatchObject({ checkpoint: { anchor: '200' }, terminal: true });
  });
  it('recovers expired history with exact retained-ID verification and keeps an absent held record', async () => {
    const f = setup();
    f.retained.add('gone');
    let expired = false;
    f.ports.retainedPage = (_after?: string) => (_after ? [] : [{ id: 'opaque', nativeKey: 'gone' }]);
    const get = f.client.getSourceMessage;
    f.client.getSourceMessage = async (id) => {
      if (id === 'gone') throw new GmailSourceAbsentError();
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
    expect(f.retained.has('gone')).toBe(true);
    expect(f.retained.has('a')).toBe(true);
  });
  it('rejects another mailbox before listing', async () => {
    const f = setup();
    f.client.getProfile = async () => ({ emailAddress: 'other@example.test', historyId: '1' });
    await expect(f.connector().initialize({ stateDir: '/unused' })).rejects.toThrow('gmail-account-mismatch');
  });
});
it("deletes only the held drafts that Brief's own writer deleted, in the run's first envelope (task 17.1)", async () => {
  const f = setup();
  f.retained.add('discarded-draft');
  f.retained.add('kept');
  f.ports.draftMessagesGone = () => ['discarded-draft'];
  const c = f.connector();
  await c.initialize({ stateDir: '/unused' });
  for await (const e of c.backfill()) f.accept(e);
  // The first envelope restates the anchor and carries Brief's own evidence; absence still deletes nothing.
  expect(f.accepted[0]).toMatchObject({
    mutations: [{ type: 'delete', nativeKey: 'discarded-draft' }],
    checkpoint: { anchor: '100', phase: 'list' },
  });
  expect([...f.retained].sort()).toEqual(['a', 'kept']);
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
  const { GmailApiError } = await import('./errors');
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
describe('due set-aside messages (make-source-imports-resilient 4.3)', () => {
  const due = (...keys: string[]) =>
    keys.map((key) => ({ kind: 'message' as const, key, code: 'gmail-message-unavailable', tries: 1 }));
  const run = async (f: ReturnType<typeof setup>) => {
    const c = f.connector();
    await c.initialize({ stateDir: '' });
    for await (const e of c.backfill()) f.accept(e);
  };

  it('reads a due message by id before new work, stores it and restores it, also in the history phase', async () => {
    const f = setup();
    await run(f);
    expect(f.accepted.at(-1)).toMatchObject({ checkpoint: { phase: 'done' } });
    const before = f.accepted.length;
    const asked: number[] = [];
    f.ports.dueSetAside = (limit) => {
      asked.push(limit);
      return due('later');
    };
    await run(f);
    // The anchor first, then the retry page with the checkpoint of the anchor, before the history read.
    const [anchor, retry] = f.accepted.slice(before);
    expect(retry).toMatchObject({
      checkpoint: anchor!.checkpoint,
      terminal: false,
      mutations: [{ type: 'upsert', payload: { nativeKey: 'later' } }],
      restored: [{ kind: 'message', key: 'later' }],
    });
    expect(retry).not.toHaveProperty('setAside');
    expect(asked).toEqual([20]);
    expect(f.retained.has('later')).toBe(true);
  });

  it('restores a due message that Gmail no longer gives, and keeps its held record', async () => {
    const f = setup();
    f.retained.add('gone');
    f.ports.dueSetAside = () => due('gone');
    const get = f.client.getSourceMessage;
    f.client.getSourceMessage = async (id) => {
      if (id === 'gone') throw new GmailSourceAbsentError();
      return get(id);
    };
    await run(f);
    expect(f.accepted[1]).toMatchObject({ mutations: [], restored: [{ kind: 'message', key: 'gone' }] });
    expect(f.retained.has('gone')).toBe(true);
  });

  it('sets a due message aside again when it still fails, and goes on with the walk', async () => {
    const f = setup();
    f.ports.dueSetAside = () => due('dead');
    const get = f.client.getSourceMessage;
    f.client.getSourceMessage = async (id) => {
      if (id === 'dead') throw new SourceItemError('gmail-message-unavailable', 'message', 'dead');
      return get(id);
    };
    await run(f);
    expect(f.accepted[1]).toMatchObject({
      mutations: [],
      setAside: [{ kind: 'message', key: 'dead', code: 'gmail-message-unavailable' }],
    });
    expect(f.accepted[1]).not.toHaveProperty('restored');
    expect(f.accepted.at(-1)).toMatchObject({ terminal: true });
    expect(f.retained.has('a')).toBe(true);
  });

  it('sets aside a message with no receive time and the list entries of another form', async () => {
    const f = setup();
    f.client.listSourceMessages = async () => ({ ids: ['a', 'undated'], bad: ['odd', { digest: 'd1' }] });
    const get = f.client.getSourceMessage;
    f.client.getSourceMessage = async (id) => {
      const message = await get(id);
      if (id !== 'undated') return message;
      const { internalDate: _drop, ...rest } = message;
      return rest as typeof message;
    };
    await run(f);
    const page = f.accepted.find((e) => e.type === 'batch' && e.setAside);
    expect(page).toMatchObject({
      mutations: [{ type: 'upsert', payload: { nativeKey: 'a' } }],
      setAside: [
        { kind: 'message', key: 'odd', code: 'gmail-message-unreadable' },
        { kind: 'message', key: 'page:gmail:d1', code: 'gmail-message-unreadable' },
        { kind: 'message', key: 'undated', code: 'gmail-missing-internal-date' },
      ],
    });
  });

  // Review M1: the tally counts the good ids of the page before it counts the bad entries.
  it('keeps the account going when 4 of 50 list entries have another form', async () => {
    const f = setup();
    const ids = Array.from({ length: 46 }, (_, i) => `m${i}`);
    f.client.listSourceMessages = async () => ({ ids, bad: ['b1', 'b2', 'b3', 'b4'] });
    await run(f);
    expect(f.accepted.at(-1)).toMatchObject({ terminal: true });
    expect(f.accepted.flatMap((e) => (e.type === 'batch' ? (e.setAside ?? []) : [])).map((i) => i.key)).toEqual([
      'b1',
      'b2',
      'b3',
      'b4',
    ]);
    expect(f.retained.size).toBe(46);
  });

  // Review M3: a thread entry of another form lists none of its messages. The thread is set aside by its id, and its
  // retry reads every message that the thread gives.
  it('sets aside a thread whose list entry has another form, and later stores all 3 of its messages', async () => {
    const f = setup();
    const list = f.client.listSourceMessages;
    f.client.listSourceMessages = async () => ({ ids: ['a'], badThreads: ['t1', { digest: 'd2' }] });
    await run(f);
    const asides = f.accepted.flatMap((e) => (e.type === 'batch' ? (e.setAside ?? []) : []));
    expect(asides).toEqual([
      { kind: 'thread', key: 't1', code: 'gmail-message-unreadable' },
      { kind: 'thread', key: 'page:gmail:d2', code: 'gmail-message-unreadable' },
    ]);
    expect(f.accepted.at(-1)).toMatchObject({ terminal: true });
    expect([...f.retained]).toEqual(['a']);

    f.client.listSourceMessages = list;
    const asked: string[] = [];
    f.client.listSourceThread = async (threadId: string) => {
      asked.push(threadId);
      return { ids: ['t1', 't1-2', 't1-3'] };
    };
    f.ports.dueSetAside = () => [{ kind: 'thread', key: 't1', code: 'gmail-message-unreadable', tries: 1 }];
    const before = f.accepted.length;
    await run(f);
    expect(asked).toEqual(['t1']);
    const retry = f.accepted[before + 1];
    expect(retry).toMatchObject({ restored: [{ kind: 'thread', key: 't1' }] });
    expect(retry).not.toHaveProperty('setAside');
    for (const id of ['t1', 't1-2', 't1-3']) expect(f.retained.has(id)).toBe(true);
  });

  it('sets a due thread aside again when its read by id still fails', async () => {
    const f = setup();
    f.client.listSourceThread = async (threadId: string) => {
      throw new SourceItemError('gmail-message-unreadable', 'thread', threadId);
    };
    f.ports.dueSetAside = () => [{ kind: 'thread', key: 't1', code: 'gmail-message-unreadable', tries: 1 }];
    await run(f);
    expect(f.accepted[1]).toMatchObject({
      mutations: [],
      setAside: [{ kind: 'thread', key: 't1', code: 'gmail-message-unreadable' }],
    });
    expect(f.accepted[1]).not.toHaveProperty('restored');
    expect(f.accepted.at(-1)).toMatchObject({ terminal: true });
  });

  it('still stops the account when most list entries of a page have another form', async () => {
    const f = setup();
    f.client.listSourceMessages = async () => ({ ids: ['a'], bad: ['b1', 'b2', 'b3', 'b4'] });
    await expect(run(f)).rejects.toMatchObject({ name: 'BrowserNeedsUpdateError' });
  });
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

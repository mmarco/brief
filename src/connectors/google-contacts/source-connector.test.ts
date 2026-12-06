import { describe, expect, it } from 'vitest';
import type { JsonValue, SourceEnvelope } from '../../source/contract';
import type { PeoplePage } from './api-client';
import { GoogleContactsError } from './errors';
import { GoogleContactsSourceConnector, parseGoogleContactsCheckpoint } from './source-connector';

type Call = { syncToken?: string; pageToken?: string };
function harness(pages: Array<PeoplePage | Error>, initial: JsonValue = null, forceFull = false) {
  let cp = initial,
    sequence = -1;
  const calls: Call[] = [];
  const known = new Set<string>();
  const connector = new GoogleContactsSourceConnector({
    client: {
      listConnections: async (request: Call) => {
        calls.push(request);
        const page = pages.shift();
        if (page instanceof Error) throw page;
        if (!page) throw new Error('unexpected People request');
        return page;
      },
    },
    accountId: 'account',
    generation: 1,
    operationId: 'operation',
    phoneRegion: 'US',
    forceFull,
    ports: { progress: () => ({ checkpoint: cp, sequence }), hasCard: (key) => known.has(key) },
  });
  async function run(): Promise<Extract<SourceEnvelope, { type: 'batch' }>[]> {
    const out: Extract<SourceEnvelope, { type: 'batch' }>[] = [];
    await connector.initialize({ stateDir: '' });
    for await (const envelope of connector.backfill()) {
      if (envelope.type !== 'batch') throw new Error('unexpected snapshot envelope');
      out.push(envelope);
      for (const mutation of envelope.mutations) {
        if (mutation.type === 'upsert') known.add(mutation.payload.nativeKey);
        else known.delete(mutation.nativeKey);
      }
      cp = envelope.checkpoint;
      sequence = envelope.sequence;
    }
    return out;
  }
  return { run, calls, known, checkpoint: () => parseGoogleContactsCheckpoint(cp) };
}
const card = (resourceName: string) => ({
  resourceName,
  names: [{ displayName: 'Local' }],
  metadata: { sources: [{ type: 'CONTACT' }] },
});

describe('Google Contacts acquisition', () => {
  it('commits each page with a durable continuation and terminal sync token', async () => {
    const h = harness([
      { connections: [card('people/1')], nextPageToken: 'page-2', nextSyncToken: null },
      { connections: [card('people/2')], nextPageToken: null, nextSyncToken: 'sync' },
    ]);
    const pages = await h.run();
    expect(pages.map((p) => [p.sequence, p.terminal, p.mutations.length])).toEqual([
      [0, false, 1],
      [1, true, 1],
    ]);
    expect(h.calls).toEqual([{}, { pageToken: 'page-2' }]);
    expect(h.checkpoint()).toMatchObject({ complete: true, syncToken: 'sync', page: null });
  });

  it('uses one delta token across pages and deletes only known explicit tombstones', async () => {
    const first = harness([{ connections: [card('people/1')], nextPageToken: null, nextSyncToken: 'old' }]);
    await first.run();
    const delta = harness(
      [
        {
          connections: [{ resourceName: 'people/unknown', metadata: { deleted: true } }],
          nextPageToken: 'p',
          nextSyncToken: null,
        },
        {
          connections: [{ resourceName: 'people/1', metadata: { deleted: true } }],
          nextPageToken: null,
          nextSyncToken: 'new',
        },
      ],
      first.checkpoint() as unknown as JsonValue,
    );
    delta.known.add('people/1');
    const pages = await delta.run();
    expect(delta.calls).toEqual([{ syncToken: 'old' }, { syncToken: 'old', pageToken: 'p' }]);
    expect(pages.map((p) => p.mutations.length)).toEqual([0, 1]);
    expect(pages[1]?.mutations).toEqual([{ type: 'delete', nativeKey: 'people/1' }]);
  });

  it('retains cards and records unverified removal coverage after token expiry', async () => {
    const first = harness([{ connections: [card('people/1')], nextPageToken: null, nextSyncToken: 'old' }]);
    await first.run();
    const h = harness(
      [
        new GoogleContactsError('google-contacts-sync-expired', 410),
        { connections: [], nextPageToken: null, nextSyncToken: 'new' },
      ],
      first.checkpoint() as unknown as JsonValue,
    );
    h.known.add('people/1');
    const pages = await h.run();
    expect(h.calls).toEqual([{ syncToken: 'old' }, {}]);
    expect(pages[0]?.mutations).toEqual([]);
    expect(h.known.has('people/1')).toBe(true);
    expect(h.checkpoint()).toMatchObject({ removalCoverage: 'unverified', complete: true });
    const full = harness(
      [{ connections: [], nextPageToken: null, nextSyncToken: 'fresh' }],
      h.checkpoint() as unknown as JsonValue,
      true,
    );
    await full.run();
    expect(full.calls).toEqual([{}]);
    expect(full.checkpoint()?.removalCoverage).toBe('unverified');
  });

  it('rejects repeated pagination tokens, duplicate keys and missing terminal tokens', async () => {
    await expect(
      harness([
        { connections: [], nextPageToken: 'p', nextSyncToken: null },
        { connections: [], nextPageToken: 'p', nextSyncToken: null },
      ]).run(),
    ).rejects.toThrow('google-contacts-page-stalled');
    await expect(
      harness([
        { connections: [card('people/1'), card('people/1')], nextPageToken: null, nextSyncToken: 'sync' },
      ]).run(),
    ).rejects.toThrow('google-contacts-duplicate-key');
    await expect(harness([{ connections: [], nextPageToken: null, nextSyncToken: null }]).run()).rejects.toThrow(
      'google-contacts-missing-sync-token',
    );
  });
});

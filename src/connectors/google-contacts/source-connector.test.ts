import { describe, expect, it } from 'vitest';
import type { JsonValue, SourceEnvelope } from '../../source/contract';
import type { PeoplePage } from './source-client';
import { GoogleContactsError } from './errors';
import {
  GOOGLE_CONTACTS_QUERY,
  GoogleContactsSourceConnector,
  parseGoogleContactsCheckpoint,
} from './source-connector';

type Call = { syncToken?: string; pageToken?: string };
function harness(
  pages: Array<PeoplePage | Error>,
  initial: JsonValue = null,
  forceFull = false,
  due: readonly string[] = [],
  pageKeys: readonly string[] = [],
) {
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
    ports: {
      progress: () => ({ checkpoint: cp, sequence }),
      hasCard: (key) => known.has(key),
      dueSetAside: () =>
        due.map((key) => ({ kind: 'contact' as const, key, code: 'google-contacts-contact-unreadable', tries: 1 })),
      setAsidePageKeys: () => new Set(pageKeys),
    },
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

  // Value: protects=a set-aside contact leaves the list only on a read that proves it: it parses, or a read of the
  // whole list no longer gives it; fails_when=a due contact stays for ever, or leaves on a partial read;
  // why_new=make-source-imports-resilient 6.2 (D6); seam=fake client
  describe('set-aside contacts (make-source-imports-resilient 6.2)', () => {
    const restoredOf = (pages: Array<{ restored?: Array<{ key: string }> }>) =>
      pages.flatMap((p) => (p.restored ?? []).map((r) => r.key));
    const setAsideOf = (pages: Array<{ setAside?: Array<{ key: string; code: string }> }>) =>
      pages.flatMap((p) => (p.setAside ?? []).map((s) => [s.key, s.code]));

    it('sets aside a person of another form and stores the others of its page', async () => {
      const h = harness([
        { connections: [card('people/c1')], nextPageToken: 'p', nextSyncToken: null, bad: ['people/x2', null] },
        { connections: [card('people/c3')], nextPageToken: null, nextSyncToken: 'sync' },
      ]);
      const pages = await h.run();
      expect(setAsideOf(pages)).toEqual([
        ['people/x2', 'google-contacts-contact-unreadable'],
        ['page:google-contacts:full:0:1', 'google-contacts-contact-unreadable'],
      ]);
      expect([...h.known].sort()).toEqual(['people/c1', 'people/c3']);
    });

    it('restores a due contact on the page that gives it in its normal form', async () => {
      const h = harness(
        [
          { connections: [card('people/c1')], nextPageToken: 'p', nextSyncToken: null },
          { connections: [card('people/c2')], nextPageToken: null, nextSyncToken: 'sync' },
        ],
        null,
        false,
        ['people/c1'],
      );
      const pages = await h.run();
      expect(pages[0]?.restored).toEqual([{ kind: 'contact', key: 'people/c1' }]);
      expect(pages[0]?.mutations).toHaveLength(1);
      expect(restoredOf(pages)).toEqual(['people/c1']);
    });

    it('restores a due contact that a read of the whole list no longer gives, with no change', async () => {
      const h = harness(
        [{ connections: [card('people/c1')], nextPageToken: null, nextSyncToken: 'sync' }],
        null,
        false,
        ['people/x9'],
      );
      const pages = await h.run();
      expect(restoredOf(pages)).toEqual(['people/x9']);
      expect(pages.flatMap((p) => p.mutations)).toHaveLength(1);
      expect(h.known.has('people/x9')).toBe(false);
    });

    it('keeps a due contact that still has another form in the list', async () => {
      const h = harness(
        [{ connections: [], nextPageToken: null, nextSyncToken: 'sync', bad: ['people/x9'] }],
        null,
        false,
        ['people/x9'],
      );
      const pages = await h.run();
      expect(restoredOf(pages)).toEqual([]);
      expect(setAsideOf(pages)).toEqual([['people/x9', 'google-contacts-contact-unreadable']]);
    });

    it('restores no absent contact when the run goes on from a committed page', async () => {
      const resumed = harness(
        [{ connections: [card('people/c2')], nextPageToken: null, nextSyncToken: 'sync' }],
        {
          version: 1,
          query: GOOGLE_CONTACTS_QUERY,
          mode: 'full',
          page: 'p2',
          baseSyncToken: null,
          syncToken: null,
          complete: false,
          removalCoverage: 'verified',
        } as unknown as JsonValue,
        false,
        ['people/x9'],
      );
      const pages = await resumed.run();
      expect(resumed.calls).toEqual([{ pageToken: 'p2' }]);
      expect(restoredOf(pages)).toEqual([]);
    });

    // Review S5: a person with no id gets the same key at every run for the same place, so its row does not multiply.
    it('gives a person with no id the same key at every run, whatever the page tokens', async () => {
      const keysOf = async (token: string, initial: JsonValue) => {
        const h = harness(
          [
            { connections: [card('people/c1')], nextPageToken: token, nextSyncToken: null, bad: [null] },
            { connections: [card('people/c2')], nextPageToken: null, nextSyncToken: 'sync', bad: [null] },
          ],
          initial,
          true,
        );
        return setAsideOf(await h.run()).map(([key]) => key);
      };
      const first = await keysOf('token-a', null);
      const later = await keysOf('token-b', {
        version: 1,
        query: GOOGLE_CONTACTS_QUERY,
        mode: 'full',
        page: null,
        baseSyncToken: null,
        syncToken: 'old',
        complete: true,
        removalCoverage: 'unverified',
      } as unknown as JsonValue);
      expect(first).toEqual(['page:google-contacts:full:0:0', 'page:google-contacts:full:1:0']);
      expect(later).toEqual(first);
    });

    it('takes the rows with no id that a read of the whole list no longer gives off the list', async () => {
      const h = harness(
        [{ connections: [card('people/c1')], nextPageToken: null, nextSyncToken: 'sync', bad: [null] }],
        null,
        false,
        [],
        ['page:google-contacts:full:0:0', 'page:google-contacts:full:3:0', 'page:9f86d081884c7d65:2'],
      );
      const pages = await h.run();
      expect(setAsideOf(pages)).toEqual([['page:google-contacts:full:0:0', 'google-contacts-contact-unreadable']]);
      expect(restoredOf(pages).sort()).toEqual(['page:9f86d081884c7d65:2', 'page:google-contacts:full:3:0']);
    });

    // Review M6: the mapper refuses 1 person outside the list check. That person is set aside, and the page commits.
    it('sets aside a person that the mapper refuses, and stores the others of its page', async () => {
      const odd = { ...card('people/c2'), emailAddresses: [{ value: 5 }] };
      const h = harness(
        [{ connections: [card('people/c1'), odd], nextPageToken: null, nextSyncToken: 'sync' }],
        null,
        false,
        ['people/c2'],
      );
      const pages = await h.run();
      expect(setAsideOf(pages)).toEqual([['people/c2', 'google-contacts-contact-unreadable']]);
      expect(restoredOf(pages)).toEqual([]);
      expect([...h.known]).toEqual(['people/c1']);
      expect(h.checkpoint()).toMatchObject({ complete: true });
    });

    it('stops the account when most people of a run have another form, and emits none of them', async () => {
      const h = harness([
        { connections: [card('people/c1')], nextPageToken: null, nextSyncToken: 'sync', bad: ['a', 'b', 'c', 'd'] },
      ]);
      await expect(h.run()).rejects.toMatchObject({ name: 'BrowserNeedsUpdateError' });
      expect(h.known.size).toBe(0);
    });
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

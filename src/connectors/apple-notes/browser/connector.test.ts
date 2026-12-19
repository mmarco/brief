/**
 * The iCloud Notes walk on a scripted client, with no browser: each `changes` call gives the next page of the test.
 */
import { runWithSourceReadTrace } from '../../../shared/node/sourceReadTrace';
import { describe, expect, it } from 'vitest';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { SourceEnvelope } from '../../../source/contract';
import type { IcloudNotesPage } from '../source-client';
import { icloudNoteLink, IcloudNotesSourceConnector } from './connector';

const ME = 'ada@icloud.example';

function connector(pages: Array<(token: string | null) => IcloudNotesPage>) {
  let calls = 0;
  return new IcloudNotesSourceConnector({
    client: {
      account: async () => ME,
      changes: async (token) => {
        const page = pages[Math.min(calls++, pages.length - 1)]!;
        // A walk that never ends would call for ever: stop it here, as a test failure.
        if (calls > 20) throw new Error('walk-did-not-end');
        return page(token);
      },
      folders: async () => [],
      records: async () => [],
    },
    ports: { progress: () => ({ checkpoint: null, sequence: 0 }), held: () => new Set() },
    accountId: 'account-1',
    generation: 1,
    operationId: 'operation-1',
    epoch: 'epoch-1',
    accountKey: ME,
    signal: new AbortController().signal,
  });
}

async function walk(c: IcloudNotesSourceConnector): Promise<SourceEnvelope[]> {
  const envelopes: SourceEnvelope[] = [];
  for await (const envelope of c.backfill()) envelopes.push(envelope);
  return envelopes;
}

describe('iCloud Notes walk', () => {
  // Value: protects=the walk ends; fails_when=a page with no records, the same token and moreComing loops for ever and
  // commits empty pages that keep the worker alive; why_new=second review pass 2026-12-07;
  // seam=IcloudNotesSourceConnector.backfill
  it('stops with needs-update when a page gives no records, the same token and more to come', async () => {
    const stuck = connector([
      () => ({ changes: [{ kind: 'other', key: 'att-1' }], syncToken: 'tok-1', moreComing: true }),
      () => ({ changes: [], syncToken: 'tok-1', moreComing: true }),
    ]);
    await expect(walk(stuck)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    // An empty page that moves the token is progress: the walk goes on and ends.
    const moving = connector([
      () => ({ changes: [], syncToken: 'tok-1', moreComing: true }),
      () => ({ changes: [], syncToken: 'tok-2', moreComing: true }),
      () => ({ changes: [], syncToken: 'tok-2', moreComing: false }),
    ]);
    const reads = new Set<string>();
    const envelopes = await runWithSourceReadTrace(reads, () => walk(moving));
    expect(reads.has('icloud.notes.changes')).toBe(true);
    expect(envelopes.at(-1)).toMatchObject({ type: 'batch', terminal: true });
  });

  // Value: protects=Open on a note opens that note in iCloud; fails_when=the link is the Notes app with no note, or the
  // token has another form than the app's own address; why_new=owner decision of 2026-12-08, probe runs 10 to 12;
  // seam=IcloudNotesSourceConnector.backfill
  it('gives each note the address of that note in the iCloud Notes app', async () => {
    const key = '0A1B2C3D-0000-4000-8000-00000000000F';
    const envelopes = await walk(
      connector([
        () => ({
          changes: [
            {
              kind: 'note',
              key,
              title: 'Plan',
              snippet: 'First line',
              body: null,
              locked: false,
              folderKey: null,
              createdAt: 1,
              modifiedAt: 2,
              deleted: false,
            },
          ],
          syncToken: 'tok-1',
          moreComing: false,
        }),
      ]),
    );
    const link = JSON.stringify(envelopes).match(/"deepLink":"([^"]+)"/)?.[1] ?? '';
    expect(link).toBe(icloudNoteLink(key));
    const token = link.replace('https://www.icloud.com/notes/note/', '');
    // The app's own form: standard base64 with its padding, not percent-encoded.
    expect(token).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(Buffer.from(token, 'base64').toString('utf8')).toBe(`Private::Notes::currentUser::${key}`);
  });

  const note = (key: string) => ({
    kind: 'note' as const,
    key,
    title: key,
    snippet: 'First line',
    body: null,
    locked: false,
    folderKey: null,
    createdAt: 1,
    modifiedAt: 2,
    deleted: false,
  });
  const asides = (envelopes: SourceEnvelope[]) =>
    envelopes.flatMap((e) => (e.type === 'batch' ? (e.setAside ?? []) : []));

  // Value: protects=a few odd notes among many good ones do not stop the Apple Account; fails_when=the tally counts
  // only the odd notes; why_new=review M1; seam=IcloudNotesSourceConnector.backfill
  it('keeps the account going when 4 of 50 notes of a page have another form', async () => {
    const changes = [
      ...Array.from({ length: 46 }, (_, i) => note(`note-${i}`)),
      ...Array.from({ length: 4 }, (_, i) => ({
        kind: 'unreadable' as const,
        key: `bad-${i}`,
        code: 'apple-notes-note-unreadable',
      })),
    ];
    const envelopes = await walk(connector([() => ({ changes, syncToken: 'tok-1', moreComing: false })]));
    expect(asides(envelopes).map((item) => item.key)).toEqual(['bad-0', 'bad-1', 'bad-2', 'bad-3']);
  });

  // Value: protects=a record with no name that iCloud sends again keeps 1 row; fails_when=its key names the
  // checkpoint, which changes with each sync token, so each run adds a row; why_new=review S5;
  // seam=IcloudNotesSourceConnector.backfill
  it('gives a record with no name the same key at each run', async () => {
    const bad = { kind: 'unreadable' as const, key: null, code: 'apple-notes-note-unreadable', digest: 'abc123' };
    const first = await walk(connector([() => ({ changes: [bad], syncToken: 'tok-1', moreComing: false })]));
    const second = await walk(connector([() => ({ changes: [bad], syncToken: 'tok-9', moreComing: false })]));
    expect(asides(first).map((item) => item.key)).toEqual(['page:notes:abc123']);
    expect(asides(second).map((item) => item.key)).toEqual(['page:notes:abc123']);
  });
});

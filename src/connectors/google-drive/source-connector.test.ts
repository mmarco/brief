/**
 * The Drive connector's removal evidence (complete-uat-ws05-search-drive D4, REV-28): a change Google reports removed
 * is checked directly; a confirmed unreachable file becomes `access-lost` (the repository decides whether the account's
 * own file means Deleted at source), a trashed file it still reaches stays `delete`, and a failed check emits nothing.
 */
import { describe, expect, it } from 'vitest';
import { BrowserNeedsUpdateError } from '../../shared/node/browser-session/errors';
import type { JsonValue, SourceEnvelope, SourceMutation } from '../../source/contract';
import { GoogleDriveError, type DriveFile, type DriveListFault } from './source-client';
import { GoogleDriveSourceConnector, type DriveConnectorOptions } from './source-connector';

const file = (id: string, over: Partial<DriveFile> = {}): DriveFile => ({
  id,
  name: `File ${id}`,
  mimeType: 'application/vnd.google-apps.document',
  ...over,
});

/** Runs one check: an empty scan, then one change page holding `changes`, with `getFile` answering per id. */
async function check(
  changes: Array<{ fileId: string; removed: boolean; file?: DriveFile }>,
  getFile: (id: string) => Promise<DriveFile>,
): Promise<SourceMutation[]> {
  let state: { checkpoint: JsonValue; sequence: number } = { checkpoint: null, sequence: 0 };
  const client: DriveConnectorOptions['client'] = {
    startPageToken: async () => 'start',
    listFiles: async () => ({ files: [], nextPageToken: null, incompleteSearch: false }),
    listChanges: async () => ({ changes, nextPageToken: null, newStartPageToken: 'next' }),
    getFile,
  };
  const connector = new GoogleDriveSourceConnector({
    client,
    accountId: 'acct',
    generation: 1,
    operationId: 'op',
    progress: () => state,
  });
  const mutations: SourceMutation[] = [];
  for await (const envelope of connector.backfill()) {
    const batch = envelope as Extract<SourceEnvelope, { type: 'batch' }>;
    mutations.push(...batch.mutations);
    state = { checkpoint: batch.checkpoint, sequence: batch.sequence };
  }
  return mutations;
}

it('a removed file confirmed not found or forbidden is access-lost', async () => {
  for (const code of ['not-found', 'permission-denied'] as const)
    expect(
      await check([{ fileId: 'shared', removed: true }], async () => {
        throw new GoogleDriveError(code);
      }),
    ).toEqual([{ type: 'access-lost', nativeKey: 'shared' }]);
});

// Review finding 8: a trashed file is unreachable too; the repository decides by ownership (own: Deleted at source).
it('trashed is access-lost for the repository to decide; reachable elsewhere is an upsert', async () => {
  expect(
    await check([{ fileId: 'bin', removed: false, file: file('bin', { trashed: true }) }], async () =>
      file('bin', { trashed: true }),
    ),
  ).toEqual([{ type: 'access-lost', nativeKey: 'bin' }]);
  const moved = await check([{ fileId: 'moved', removed: true }], async () => file('moved'));
  expect(moved).toMatchObject([{ type: 'upsert', payload: { fileId: 'moved' } }]);
});

it('401 and network errors throw and emit nothing', async () => {
  for (const error of [new GoogleDriveError('rate-limited'), new Error('network')])
    await expect(
      check([{ fileId: 'x', removed: true }], async () => {
        throw error;
      }),
    ).rejects.toBe(error);
});

// Value: protects=1 removed file that Google does not answer sets that file aside and the change page commits, with no
// evidence recorded for it; fails_when=the page fails, or the file is marked; why_new=make-source-imports-resilient 7.3;
// seam=fake client
it('sets aside a removed file whose read Google does not answer, records no evidence, and commits the page', async () => {
  const h = await walk({
    changes: [
      { fileId: 'x', removed: true },
      { fileId: 'y', removed: false, file: file('y') },
    ],
    getFile: async () => {
      throw new GoogleDriveError('unavailable');
    },
  });
  expect(h.mutations).toMatchObject([{ type: 'upsert', payload: { fileId: 'y' } }]);
  expect(h.setAside).toEqual([{ kind: 'file', key: 'x', code: 'google-drive-file-unavailable' }]);
  expect(h.terminal).toBe(true);
});

// Value: protects=a set-aside file is read again by id at a later run: a pass stores it, a "not found" or "access
// denied" goes into the existing access-lost path, and a failure keeps it in the list; the retry deletes nothing by
// itself; fails_when=a due file stays for ever, or leaves the list with no read; why_new=make-source-imports-resilient
// 7.4 (D6); seam=fake client
describe('retry of due files (make-source-imports-resilient 7.4)', () => {
  const due = (...keys: string[]) =>
    keys.map((key) => ({ kind: 'file' as const, key, code: 'google-drive-file-unreadable', tries: 1 }));

  it('stores a due file that its read gives, and restores it', async () => {
    const h = await walk({ due: due('back'), getFile: async (id) => file(id) });
    expect(h.mutations).toMatchObject([{ type: 'upsert', payload: { fileId: 'back' } }]);
    expect(h.restored).toEqual([{ kind: 'file', key: 'back' }]);
    expect(h.setAside).toEqual([]);
  });

  it('sends a due file that Google no longer gives or refuses into the access-lost path, and restores it', async () => {
    for (const code of ['not-found', 'permission-denied'] as const) {
      const h = await walk({
        due: due('gone'),
        getFile: async () => {
          throw new GoogleDriveError(code);
        },
      });
      expect(h.mutations).toEqual([{ type: 'access-lost', nativeKey: 'gone' }]);
      expect(h.restored).toEqual([{ kind: 'file', key: 'gone' }]);
    }
  });

  it('keeps a due file that Google still does not answer in the list, and goes on with the walk', async () => {
    const h = await walk({
      due: due('dead'),
      getFile: async () => {
        throw new GoogleDriveError('unavailable');
      },
    });
    expect(h.mutations).toEqual([]);
    expect(h.restored).toEqual([]);
    expect(h.setAside).toEqual([{ kind: 'file', key: 'dead', code: 'google-drive-file-unavailable' }]);
    expect(h.terminal).toBe(true);
  });

  // Review M2: a parse failure of the read by id is a fault of that 1 file, not of the account.
  it('keeps a due file whose read by id has another form in the list, and goes on with the walk', async () => {
    const h = await walk({
      due: due('odd'),
      getFile: async () => {
        throw new BrowserNeedsUpdateError('gdrive.file');
      },
    });
    expect(h.restored).toEqual([]);
    expect(h.setAside).toEqual([{ kind: 'file', key: 'odd', code: 'google-drive-file-unreadable' }]);
    expect(h.terminal).toBe(true);
  });

  it('still ends the run when another read than the file read has another form', async () => {
    const error = new BrowserNeedsUpdateError('gdrive.changes');
    await expect(
      walk({
        due: due('odd'),
        getFile: async () => {
          throw error;
        },
      }),
    ).rejects.toBe(error);
  });

  it('ends the run for a retry that hits a lost session or a slow-down', async () => {
    const error = new GoogleDriveError('rate-limited');
    await expect(
      walk({
        due: due('slow'),
        getFile: async () => {
          throw error;
        },
      }),
    ).rejects.toBe(error);
  });
});

// Value: protects=a refusal of 1 shared drive is a failure of that drive, and a refusal of My Drive stays a failure of
// the whole Drive; fails_when=a shared drive's 403 reads as permission-denied for the account; why_new=
// make-source-imports-resilient 7.5; seam=fake client
it('makes a refusal of the lists of 1 shared drive a failure of that drive, and not of My Drive', async () => {
  const refused = async () => {
    throw new GoogleDriveError('permission-denied', 403);
  };
  await expect(walk({ driveId: 'team', listFiles: refused })).rejects.toMatchObject({
    name: 'SourceItemError',
    code: 'google-drive-drive-denied',
    itemKind: 'drive',
    itemKey: 'team',
  });
  await expect(walk({ listFiles: refused })).rejects.toMatchObject({ code: 'permission-denied' });
});

// Review M1: the tally counts every change of the page before it counts the bad entries.
it('keeps the account going when 4 of 100 changes have another form', async () => {
  const h = await walk({
    changes: Array.from({ length: 96 }, (_, i) => ({ fileId: `f${i}`, removed: false, file: file(`f${i}`) })),
    bad: ['b1', 'b2', 'b3', 'b4'],
  });
  expect(h.mutations).toHaveLength(96);
  expect(h.setAside).toHaveLength(4);
  expect(h.terminal).toBe(true);
});

// Review S5: an entry with no id is keyed by its corpus and the digest of its stable fields, not by the checkpoint.
it('gives an entry with no id the same key at each read, by its corpus and its digest', async () => {
  const changes = Array.from({ length: 8 }, (_, i) => ({ fileId: `f${i}`, removed: false, file: file(`f${i}`) }));
  const first = await walk({ changes, bad: [{ digest: 'd1' }] });
  const again = await walk({ changes: changes.slice(2), bad: [{ digest: 'd1' }] });
  expect(first.setAside).toEqual([
    { kind: 'file', key: 'page:google-drive:user:d1', code: 'google-drive-file-unreadable' },
  ]);
  expect(again.setAside).toEqual(first.setAside);
  const team = await walk({ driveId: 'team', changes, bad: [{ digest: 'd1' }] });
  expect(team.setAside).toEqual([
    { kind: 'file', key: 'page:google-drive:team:d1', code: 'google-drive-file-unreadable' },
  ]);
});

it('still stops the account when most changes of a page have another form', async () => {
  await expect(
    walk({ changes: [{ fileId: 'f', removed: false, file: file('f') }], bad: ['b1', 'b2', 'b3', 'b4'] }),
  ).rejects.toMatchObject({ name: 'BrowserNeedsUpdateError' });
});

/** 1 walk of 1 corpus, with every envelope's set-aside and restored entries. */
async function walk(o: {
  changes?: Array<{ fileId: string; removed: boolean; file?: DriveFile }>;
  bad?: DriveListFault[];
  getFile?: (id: string) => Promise<DriveFile>;
  listFiles?: DriveConnectorOptions['client']['listFiles'];
  due?: ReturnType<NonNullable<DriveConnectorOptions['dueSetAside']>>;
  driveId?: string;
}) {
  let state: { checkpoint: JsonValue; sequence: number } = { checkpoint: null, sequence: 0 };
  const connector = new GoogleDriveSourceConnector({
    client: {
      startPageToken: async () => 'start',
      listFiles: o.listFiles ?? (async () => ({ files: [], nextPageToken: null, incompleteSearch: false })),
      listChanges: async () => ({
        changes: o.changes ?? [],
        nextPageToken: null,
        newStartPageToken: 'next',
        ...(o.bad ? { bad: o.bad } : {}),
      }),
      getFile: o.getFile ?? (async (id) => file(id)),
    },
    accountId: 'acct',
    generation: 1,
    operationId: 'op',
    ...(o.driveId ? { driveId: o.driveId } : {}),
    ...(o.due ? { dueSetAside: () => o.due ?? [] } : {}),
    progress: () => state,
  });
  const out = {
    mutations: [] as SourceMutation[],
    setAside: [] as unknown[],
    restored: [] as unknown[],
    terminal: false,
  };
  for await (const envelope of connector.backfill()) {
    const batch = envelope as Extract<SourceEnvelope, { type: 'batch' }>;
    out.mutations.push(...batch.mutations);
    out.setAside.push(...(batch.setAside ?? []));
    out.restored.push(...(batch.restored ?? []));
    out.terminal ||= batch.terminal;
    state = { checkpoint: batch.checkpoint, sequence: batch.sequence };
  }
  return out;
}

it('maps ownedByMe into the payload when Google reports it', async () => {
  const mutations = await check(
    [
      { fileId: 'mine', removed: false, file: file('mine', { ownedByMe: true }) },
      { fileId: 'theirs', removed: false, file: file('theirs', { ownedByMe: false }) },
      { fileId: 'unknown', removed: false, file: file('unknown') },
    ],
    async (id) => file(id),
  );
  expect(
    mutations.map((m) => (m.type === 'upsert' && m.payload.source === 'google-drive' ? m.payload.ownedByMe : 'x')),
  ).toEqual([true, false, undefined]);
});

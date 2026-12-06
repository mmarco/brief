/**
 * The Drive connector's removal evidence (complete-uat-ws05-search-drive D4, REV-28): a change Google reports removed
 * is checked directly; a confirmed unreachable file becomes `access-lost` (the repository decides whether the account's
 * own file means Deleted at source), a trashed file it still reaches stays `delete`, and a failed check emits nothing.
 */
import { expect, it } from 'vitest';
import type { JsonValue, SourceEnvelope, SourceMutation } from '../../source/contract';
import { GoogleDriveError, type DriveFile } from './api-client';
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
  for (const error of [new GoogleDriveError('unavailable'), new GoogleDriveError('rate-limited'), new Error('network')])
    await expect(
      check([{ fileId: 'x', removed: true }], async () => {
        throw error;
      }),
    ).rejects.toBe(error);
});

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

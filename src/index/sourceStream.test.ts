import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import type { SourceEnvelope } from '../source/contract';
import { SourceIngestion } from './sourceIngestion';
import { runExclusive, runSourceStream, type SourceStreamOptions } from './sourceStream';
import { fixturePayload, fixtureRepository } from './testing/sourceFixture';
import { withRunActivity } from '../shared/node/runActivity';
import type { ImportProgressNote } from '../shared/web/importProgress';

let dir: string, db: Db, accountId: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-stream-'));
  db = open(join(dir, 'brief.db'));
  accountId = ensureSourceAccount(db, 'gmail', 'fixture').id;
  setSourceEnabled(db, accountId, true);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const live = (): number =>
  (
    db.prepare(`SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'`).get(accountId) as {
      n: number;
    }
  ).n;

/** A connector that emits `pages` one-record pages, the last terminal, and records the checkpoint it saw before each read. */
function connector(pages: number, seenBeforeRead: unknown[] = [], empty: number[] = []) {
  return (operationId: string) => ({
    initialize: async () => undefined,
    async *backfill(): AsyncIterable<SourceEnvelope> {
      const { generation } = getSourceConnection(db, accountId);
      for (let sequence = 0; sequence < pages; sequence++) {
        seenBeforeRead.push(sourceCheckpoint(db, accountId, 'main'));
        yield {
          contractVersion: 1,
          source: 'gmail',
          accountId,
          streamId: 'main',
          ingestionOperationId: operationId,
          generation,
          batchId: `b-${sequence}`,
          sequence,
          checkpoint: { cursor: sequence },
          type: 'batch',
          terminal: sequence === pages - 1,
          mutations: empty.includes(sequence) ? [] : [{ type: 'upsert', payload: fixturePayload(`k${sequence}`) }],
        };
      }
    },
  });
}
function options(overrides: Partial<SourceStreamOptions> = {}): SourceStreamOptions {
  return {
    db,
    account: { id: accountId, generation: getSourceConnection(db, accountId).generation },
    stream: 'main',
    repositories: { gmail: fixtureRepository(db) },
    limits: { records: 100, bytes: 1 << 20 },
    staleCode: 'stale-fixture',
    connector: connector(3),
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe('runSourceStream', () => {
  // Value: protects=every source's committed pages reach Settings as an import count for the account they belong to (show-import-progress D1); fails_when=the accept loop stops noting, counts uncommitted pages, or drops the account; why_new=the loop only noted liveness; seam=none (withRunActivity)
  it('notes each committed page as import progress for its account', async () => {
    const notes: ImportProgressNote[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => runSourceStream(options({ connector: connector(3, [], [1]) })),
    );
    expect(notes.map((n) => n.read?.count)).toEqual([1, 1, 2]);
    expect(notes[0]).toMatchObject({ accountId, step: 'reading', read: { noun: 'messages' }, clearSlow: true });
    expect(typeof notes[0]?.lastCommitAt).toBe('number');
  });

  it('commits each page with its checkpoint before the connector reads the next', async () => {
    const seen: unknown[] = [];
    await expect(runSourceStream(options({ connector: connector(3, seen) }))).resolves.toEqual({
      batchesProcessed: 3,
      seen: 3,
      yielded: false,
    });
    expect(seen).toEqual([null, { cursor: 0 }, { cursor: 1 }]);
    expect(live()).toBe(3);
  });

  it('yields at the page budget on a nonterminal page, with the checkpoint of that page', async () => {
    await expect(runSourceStream(options({ connector: connector(3), maxCommittedPages: 2 }))).resolves.toMatchObject({
      batchesProcessed: 2,
      yielded: true,
    });
    expect(sourceCheckpoint(db, accountId, 'main')).toEqual({ cursor: 1 });
  });

  it('a budget reached on the terminal page completes instead of yielding', async () => {
    await expect(runSourceStream(options({ connector: connector(2), maxCommittedPages: 2 }))).resolves.toMatchObject({
      batchesProcessed: 2,
      yielded: false,
    });
  });

  it('a page the driver says does not consume the budget is not counted', async () => {
    const result = await runSourceStream(
      options({
        connector: connector(4, [], [0]),
        maxCommittedPages: 2,
        consumesBudget: (e) => e.type === 'batch' && e.mutations.length > 0,
      }),
    );
    expect(result).toMatchObject({ batchesProcessed: 3, seen: 2, yielded: true });
  });

  it('counts what the driver counts, and runs its per-page bookkeeping after each accept', async () => {
    const committed: boolean[] = [];
    const result = await runSourceStream(
      options({
        countSeen: (e) => e.mutations.length * 10,
        onAccepted: (_e, c) => {
          committed.push(c);
        },
      }),
    );
    expect(result.seen).toBe(30);
    expect(committed).toEqual([true, true, true]);
  });

  it('refuses a stale generation before the connector is built or anything is written', async () => {
    const stale = options();
    setSourceEnabled(db, accountId, false);
    setSourceEnabled(db, accountId, true);
    let built = false;
    await expect(
      runSourceStream({
        ...stale,
        connector: (id) => {
          built = true;
          return connector(1)(id);
        },
      }),
    ).rejects.toMatchObject({ name: 'SourceContractError', code: 'stale-fixture' });
    expect(built).toBe(false);
    expect(live()).toBe(0);
  });

  it('an abort after a committed page keeps that page and its checkpoint', async () => {
    const abort = new AbortController();
    await expect(
      runSourceStream(
        options({
          signal: abort.signal,
          afterAccept: async (e) => {
            if (e.type === 'batch' && e.sequence === 0) abort.abort();
          },
        }),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(live()).toBe(1);
    expect(sourceCheckpoint(db, accountId, 'main')).toEqual({ cursor: 0 });
  });

  it('a disconnect mid-walk refuses every later page', async () => {
    const offered: number[] = [];
    const walkGeneration = getSourceConnection(db, accountId).generation;
    await expect(
      runSourceStream(
        options({
          connector: connector(5),
          beforeAccept: async (e) => {
            if (e.type !== 'batch') return;
            offered.push(e.sequence);
            if (e.sequence === 1) setSourceEnabled(db, accountId, false);
          },
        }),
      ),
    ).rejects.toMatchObject({ name: 'SourceContractError', code: 'disabled-account' });
    expect(live()).toBe(1);
    expect(sourceCheckpoint(db, accountId, 'main')).toEqual({ cursor: 0 });
    // The walk stops at the refused page: pages 2-4 are never offered, let alone accepted.
    expect(offered).toEqual([0, 1]);
    // And every later page of that walk, offered anyway (a connector still draining), is refused too.
    const { ingestion_operation_id: operation } = getSourceConnection(db, accountId);
    const ingest = new SourceIngestion(
      db,
      { gmail: fixtureRepository(db) },
      { limits: { records: 100, bytes: 1 << 20 } },
    );
    for (let sequence = 1; sequence < 5; sequence++)
      expect(
        () =>
          ingest.accept(
            {
              contractVersion: 1,
              source: 'gmail',
              accountId,
              streamId: 'main',
              ingestionOperationId: operation!,
              generation: walkGeneration,
              batchId: `b-${sequence}`,
              sequence,
              checkpoint: { cursor: sequence },
              type: 'batch',
              terminal: sequence === 4,
              mutations: [{ type: 'upsert', payload: fixturePayload(`k${sequence}`) }],
            },
            'available',
          ),
        `page ${sequence}`,
      ).toThrow(expect.objectContaining({ code: 'disabled-account' }));
    expect(live()).toBe(1);
  });

  it('a Disconnect and reconnect mid-walk refuses every later page of the old generation', async () => {
    await expect(
      runSourceStream(
        options({
          connector: connector(5),
          beforeAccept: async (e) => {
            if (e.type === 'batch' && e.sequence === 1) {
              setSourceEnabled(db, accountId, false);
              setSourceEnabled(db, accountId, true);
            }
          },
        }),
      ),
    ).rejects.toMatchObject({ name: 'SourceContractError', code: 'stale-generation' });
    expect(live()).toBe(1);
  });
});

describe('runExclusive', () => {
  it('refuses a second run for one account on one connection, and frees it after', async () => {
    let release!: () => void;
    const first = runExclusive(
      db,
      'a',
      'busy',
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    await expect(runExclusive(db, 'a', 'busy', async () => 1)).rejects.toMatchObject({
      name: 'SourceContractError',
      code: 'busy',
    });
    await expect(runExclusive(db, 'b', 'busy', async () => 2)).resolves.toBe(2);
    release();
    await first;
    await expect(runExclusive(db, 'a', 'busy', async () => 3)).resolves.toBe(3);
  });
});

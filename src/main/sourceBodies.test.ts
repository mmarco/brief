/**
 * hydrateDownloadedBodies (task 11.7), directly: a real database, the fixture
 * repository and real private copies on disk. Gmail and Apple Mail differ only
 * in the hooks they pass; these tests pin what each hook means.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../db/source/sourceAccounts';
import { readSourceRecords, type SourceRecord } from '../db/source/sourceRecords';
import type { SourceRepository } from '../db/source/sourceRepository';
import { SourceIngestion } from '../index/sourceIngestion';
import { fixturePayload, fixtureRepository } from '../index/testing/sourceFixture';
import type { SourcePayload } from '../source/contract';
import { BODY_ENVELOPE_BYTES, hydrateDownloadedBodies, type BodyJob, type HydrateBodiesOptions } from './sourceBodies';

interface Job extends BodyJob {
  revision: number;
}

let dir: string, db: Db, repo: SourceRepository, accountId: string, generation: number;
let jobs: Map<string, Job>;
let sequence = 0;

/** Writes (or rewrites) records through a real operation on the 'main' stream. */
function upsert(payloads: SourcePayload[]): void {
  const op = beginSourceOperation(db, accountId, 'main');
  new SourceIngestion(db, { gmail: repo }, { limits: { records: 100, bytes: 1 << 20 } }).accept(
    {
      contractVersion: 1,
      source: 'gmail',
      accountId,
      streamId: 'main',
      ingestionOperationId: op.ingestion_operation_id!,
      generation,
      batchId: `seed-${sequence}`,
      sequence: 0,
      checkpoint: { cursor: sequence++ },
      type: 'batch',
      terminal: true,
      mutations: payloads.map((payload) => ({ type: 'upsert' as const, payload })),
    },
    'available',
  );
}
const record = (key: string): SourceRecord => readSourceRecords(db, accountId, [key]).get(key)!;
const stored = (key: string) => repo.readStored(db, record(key))!.payload;

/** One downloaded body per key: a job pointing at its record and a real file holding `body-<key>`. */
function seed(keys: string[]): void {
  upsert(keys.map((k) => ({ ...fixturePayload(k), body: '', bodyStatus: 'source-empty' as const })));
  for (const key of keys) {
    const text = `body-${key}`;
    writeFileSync(join(dir, `${key}.part`), text);
    jobs.set(key, {
      record_id: record(key).id,
      byte_count: Buffer.byteLength(text),
      charset: null,
      body_format: 'text',
      revision: record(key).revision,
    });
  }
}

function options(overrides: Partial<HydrateBodiesOptions<Job>> = {}): HydrateBodiesOptions<Job> {
  return {
    db,
    source: 'gmail',
    account: { id: accountId, generation },
    stream: 'bodies',
    repository: repo,
    signal: new AbortController().signal,
    bodies: [...jobs.keys()],
    job: (id) => jobs.get(id),
    verifiedPath: async (id) => join(dir, `${id}.part`),
    markTooLarge: vi.fn(),
    expectedRevision: (_id, job) => job.revision,
    fence: { after: vi.fn() },
    bodyStatus: (_prior, body) => (body ? 'ok' : 'source-empty'),
    countStale: true,
    ...overrides,
  };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-bodies-'));
  db = open(join(dir, 'brief.db'));
  repo = fixtureRepository(db);
  accountId = ensureSourceAccount(db, 'gmail', 'fixture').id;
  generation = setSourceEnabled(db, accountId, true).generation;
  jobs = new Map();
  sequence = 0;
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('hydrateDownloadedBodies', () => {
  it('writes each downloaded body into its record with the status bodyStatus gives', async () => {
    seed(['a', 'b']);
    const bodyStatus = vi.fn((_prior: SourcePayload, body: string) =>
      body === 'body-a' ? ('ok' as const) : ('partial' as const),
    );
    await expect(hydrateDownloadedBodies(options({ bodyStatus }))).resolves.toBe(2);
    expect(stored('a')).toMatchObject({ body: 'body-a', bodyFormat: 'text', bodyStatus: 'ok' });
    expect(stored('b')).toMatchObject({ body: 'body-b', bodyStatus: 'partial' });
    expect(bodyStatus.mock.calls[0]![0]).toMatchObject({ nativeKey: 'a', body: '' });
  });

  describe('a record whose revision changed before accept', () => {
    /** `a` is rewritten by an independent writer just before its body is accepted. */
    const racing = async (id: string) => {
      if (id === 'a') upsert([{ ...fixturePayload('a'), title: 'Edited meanwhile', body: '' }]);
    };

    it('is not written; the stale-record-revision refusal is swallowed and the next body lands', async () => {
      seed(['a', 'b']);
      await expect(hydrateDownloadedBodies(options({ beforeAccept: racing, countStale: false }))).resolves.toBe(1);
      expect(stored('a')).toMatchObject({ title: 'Edited meanwhile', body: '' });
      expect(stored('b')).toMatchObject({ body: 'body-b' });
    });

    it('counts toward maxJobs only when countStale is true', async () => {
      seed(['a', 'b']);
      await expect(
        hydrateDownloadedBodies(options({ beforeAccept: racing, countStale: true, maxJobs: 1 })),
      ).resolves.toBe(1);
      expect(stored('b')).toMatchObject({ body: '' });
    });

    it('does not count toward maxJobs when countStale is false', async () => {
      seed(['a', 'b']);
      await expect(
        hydrateDownloadedBodies(options({ beforeAccept: racing, countStale: false, maxJobs: 1 })),
      ).resolves.toBe(1);
      expect(stored('a')).toMatchObject({ body: '' });
      expect(stored('b')).toMatchObject({ body: 'body-b' });
    });
  });

  it('expectedRevision null skips the body without writing, starting an operation or counting it', async () => {
    seed(['a', 'b']);
    const fence = { after: vi.fn() };
    await expect(
      hydrateDownloadedBodies(
        options({ fence, maxJobs: 1, expectedRevision: (id, job) => (id === 'a' ? null : job.revision) }),
      ),
    ).resolves.toBe(1);
    expect(stored('a')).toMatchObject({ body: '' });
    expect(stored('b')).toMatchObject({ body: 'body-b' });
    expect(fence.after).toHaveBeenCalledTimes(1);
  });

  it('an oversized body is marked too large and the next body still hydrates', async () => {
    seed(['a', 'b', 'c']);
    jobs.set('a', { ...jobs.get('a')!, byte_count: BODY_ENVELOPE_BYTES + 1 });
    jobs.set('b', { ...jobs.get('b')!, byte_count: null });
    const markTooLarge = vi.fn();
    await expect(hydrateDownloadedBodies(options({ markTooLarge, maxJobs: 1 }))).resolves.toBe(1);
    expect(markTooLarge.mock.calls).toEqual([['a'], ['b']]);
    expect(stored('a')).toMatchObject({ body: '' });
    expect(stored('c')).toMatchObject({ body: 'body-c' });
  });

  it('fence.before runs before the body operation begins', async () => {
    seed(['a']);
    const streams: Array<string | null> = [];
    const before = vi.fn(() => {
      streams.push(getSourceConnection(db, accountId).stream_id);
    });
    await expect(hydrateDownloadedBodies(options({ fence: { before } }))).resolves.toBe(1);
    expect(before).toHaveBeenCalledTimes(1);
    expect(streams).toEqual(['main']);
    expect(getSourceConnection(db, accountId).stream_id).toBe('bodies');
  });

  it("fence.after runs with the operation's generation, once it has begun", async () => {
    seed(['a']);
    const seen: Array<[number, string | null]> = [];
    const after = vi.fn((g: number) => {
      seen.push([g, getSourceConnection(db, accountId).stream_id]);
    });
    await expect(hydrateDownloadedBodies(options({ fence: { after } }))).resolves.toBe(1);
    expect(seen).toEqual([[generation, 'bodies']]);
  });

  it('a throwing fence stops the run before anything is written', async () => {
    for (const fence of [
      {
        before: () => {
          throw new Error('fenced-before');
        },
      },
      {
        after: () => {
          throw new Error('fenced-after');
        },
      },
    ]) {
      jobs.clear();
      seed(['a', 'b']);
      await expect(hydrateDownloadedBodies(options({ fence }))).rejects.toThrow(/fenced-/);
      expect(stored('a')).toMatchObject({ body: '' });
      expect(stored('b')).toMatchObject({ body: '' });
    }
  });

  it('a missing job or unverified copy is skipped without counting', async () => {
    seed(['a', 'b', 'c']);
    jobs.delete('a');
    await expect(
      hydrateDownloadedBodies(
        options({
          bodies: ['a', 'b', 'c'],
          maxJobs: 1,
          verifiedPath: async (id) => (id === 'b' ? null : join(dir, `${id}.part`)),
        }),
      ),
    ).resolves.toBe(1);
    expect(stored('c')).toMatchObject({ body: 'body-c' });
  });
});

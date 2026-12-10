import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { MIGRATIONS, open, type Db } from '../db';
import {
  ensureSourceAccount,
  setSourceEnabled,
  beginSourceOperation,
  getSourceConnection,
  checkSourceModel,
} from '../db/source/sourceAccounts';
import { readSourceRecords } from '../db/source/sourceRecords';
import { fingerprint } from '../source/fingerprint';
import { sourceCheckpoint } from '../db/source/sourceSync';
import {
  ensureProjectionTarget,
  invalidateProjection,
  enumerateAccounts,
  projectionStatus,
  getProjectionTarget,
  retryProjection,
  retireObsoleteProjectionWork,
} from '../db/source/sourceProjection';
import { enumerateFixture, restartFixtureEnumeration } from './testing/fixtureEnumeration';
import { SourceIngestion } from './sourceIngestion';
import { replaySourceProjection, ProjectionUnavailable, type SourceProjector } from '../db/source/sourceProjector';
import { fixturePayload, fixtureRepository } from './testing/sourceFixture';
import { normalizeContent, NORMALIZATION_VERSION } from '../shared/node/contentNormalization';
import type { SetAsideItem, SetAsideKind, SourceEnvelope } from '../source/contract';
import { readSource, type SourceRepository } from '../db/source/sourceRepository';
let db: Db, repo: SourceRepository, ingest: SourceIngestion, account: string, sequence: number, now: number;
const event = (key = 'a', body = 'hello'): SourceEnvelope => {
  const c = getSourceConnection(db, account);
  const seq = sequence++;
  return {
    contractVersion: 1,
    source: 'gmail',
    accountId: account,
    streamId: 's',
    ingestionOperationId: c.ingestion_operation_id!,
    generation: c.generation,
    batchId: `b${seq}`,
    sequence: seq,
    checkpoint: seq,
    type: 'batch',
    terminal: false,
    mutations: [{ type: 'upsert', payload: { ...fixturePayload(key), body } }],
  };
};
const policy = () => ({ maxAttempts: 2, delayMs: 10, maxDelayMs: 50, budget: 10, now: () => now });
const projector = (): SourceProjector => ({
  id: 'fixture',
  recipe: 'v1',
  compute: async (value) => value,
  publish(db, output, work) {
    if (work.action === 'delete') db.prepare('DELETE FROM fixture_projection WHERE record_id=?').run(work.record_id);
    else
      db.prepare(
        'INSERT INTO fixture_projection VALUES(?,?) ON CONFLICT(record_id) DO UPDATE SET value_json=excluded.value_json',
      ).run(work.record_id, JSON.stringify(output));
  },
});
beforeEach(() => {
  db = open(':memory:');
  repo = fixtureRepository(db);
  account = ensureSourceAccount(db, 'gmail', 'local').id;
  expect(getSourceConnection(db, account).enabled).toBe(0);
  setSourceEnabled(db, account, true);
  beginSourceOperation(db, account, 's');
  ingest = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 } });
  ensureProjectionTarget(db, 'fixture', 'v1');
  sequence = 0;
  now = 100;
});
afterEach(() => db.close());
it('initializes additively and rejects incompatible model mutations', () => {
  expect(db.prepare('SELECT max(version) v FROM schema_migrations').get()).toEqual({
    v: Math.max(...MIGRATIONS.map((m) => m.version)),
  });
  expect(sourceCheckpoint(db, account, 's')).toBeNull();
  db.prepare('UPDATE source_model_state SET format_version=99').run();
  expect(() => checkSourceModel(db)).toThrow('unsupported-source-model');
  expect(() => ingest.accept(event(), 'available')).toThrow();
});
it('reuses normalization, invalidates versions and input, preserves receipt/seen bookkeeping', () => {
  const normalize = vi.fn(normalizeContent);
  ingest = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 }, normalize });
  ingest.accept(event(), 'available');
  ingest.accept(event(), 'available');
  expect(normalize).toHaveBeenCalledTimes(1);
  expect(sourceCheckpoint(db, account, 's')).toBe(1);
  const original = readSourceRecords(db, account, ['a']).get('a')!;
  ingest = new SourceIngestion(
    db,
    { gmail: repo },
    { limits: { records: 10, bytes: 100000 }, normalize, normalizationVersion: NORMALIZATION_VERSION + 1 },
  );
  ingest.accept(event(), 'available');
  expect(normalize).toHaveBeenCalledTimes(2);
  expect(readSourceRecords(db, account, ['a']).get('a')!.revision).toBe(original.revision);
  ingest.accept(event('a', 'changed'), 'available');
  expect(normalize).toHaveBeenCalledTimes(3);
  expect(readSourceRecords(db, account, ['a']).get('a')!.revision).toBe(2);
});
it('reprepares a stale cache observation outside the transaction', () => {
  ingest.accept(event(), 'available');
  const normalize = vi.fn(normalizeContent);
  let once = true;
  const raced = new SourceIngestion(
    db,
    { gmail: repo },
    {
      limits: { records: 10, bytes: 100000 },
      normalize,
      beforeCommit: () => {
        if (once) {
          once = false;
          db.prepare('UPDATE source_records SET normalization_version=0').run();
        }
      },
    },
  );
  raced.accept(event(), 'available');
  expect(normalize).toHaveBeenCalledTimes(1);
  expect(readSourceRecords(db, account, ['a']).get('a')!.normalization_version).toBe(NORMALIZATION_VERSION);
});
it('commits projection output and exact acknowledgment atomically', async () => {
  ingest.accept(event(), 'available');
  const committed = vi.fn();
  const notified = { ...projector(), committed };
  db.exec("CREATE TEMP TRIGGER fail_ack BEFORE DELETE ON source_projection_work BEGIN SELECT RAISE(ABORT,'ack'); END");
  await replaySourceProjection(db, { gmail: repo }, notified, policy());
  expect(db.prepare('SELECT count(*) n FROM fixture_projection').get()).toEqual({ n: 0 });
  expect(projectionStatus(db, 'fixture')).toBe('indexing');
  expect(committed).not.toHaveBeenCalled();
  db.exec('DROP TRIGGER fail_ack');
  now += 10;
  await replaySourceProjection(db, { gmail: repo }, notified, policy());
  expect(db.prepare('SELECT count(*) n FROM fixture_projection').get()).toEqual({ n: 1 });
  expect(projectionStatus(db, 'fixture')).toBe('current');
  expect(committed).toHaveBeenCalledTimes(1);
  await replaySourceProjection(db, { gmail: repo }, notified, policy());
  expect(committed).toHaveBeenCalledTimes(1);
});
it('fences late source, connection, index and recipe results; replacement survives', async () => {
  for (const fence of ['source', 'connection', 'index', 'recipe']) {
    ingest.accept(event(), 'available');
    let release: () => void = () => {};
    const waiting = new Promise<void>((r) => (release = r));
    const p = { ...projector(), recipe: getProjectionTarget(db, 'fixture').recipe };
    p.compute = async (value) => {
      await waiting;
      return value;
    };
    const flight = replaySourceProjection(db, { gmail: repo }, p, { ...policy(), budget: 1 });
    await Promise.resolve();
    if (fence === 'source') ingest.accept(event('a', fence), 'available');
    if (fence === 'connection') {
      setSourceEnabled(db, account, false);
      setSourceEnabled(db, account, true);
      beginSourceOperation(db, account, 's');
      sequence = 0;
    }
    if (fence === 'index' || fence === 'recipe')
      invalidateProjection(db, 'fixture', fence === 'recipe' ? 'v2' : 'v1', (db) =>
        db.prepare('DELETE FROM fixture_projection').run(),
      );
    release();
    await flight;
    expect(db.prepare('SELECT count(*) n FROM fixture_projection').get()).toEqual({ n: 0 });
  }
});
it('resumes rebuild enumeration and includes intervening inserts/edits/deletes', async () => {
  ingest.accept(event(), 'available');
  const before = readSourceRecords(db, account, ['a']).get('a')!;
  const checkpoint = sourceCheckpoint(db, account, 's');
  const epoch = invalidateProjection(db, 'fixture', 'v1', (db) => {
    db.prepare('DELETE FROM fixture_projection').run();
    restartFixtureEnumeration(db);
  });
  expect(enumerateFixture(db, 1)).toBe(true);
  ingest.accept(event('b'), 'available');
  const remove = event();
  ingest.accept(
    { ...remove, type: 'batch', terminal: false, mutations: [{ type: 'delete', nativeKey: 'a' }] },
    'available',
  );
  while (enumerateFixture(db, 1)) {}
  await replaySourceProjection(db, { gmail: repo }, projector(), policy());
  expect(projectionStatus(db, 'fixture')).toBe('current');
  expect(readSourceRecords(db, account, ['a']).get('a')!.id).toBe(before.id);
  expect(checkpoint).toBe(0);
  expect(invalidateProjection(db, 'fixture', 'v1', () => {})).toBe(epoch + 1);
});
it('joins duplicate owners, keeps cancelled work pending, avoids recomputing completed work', async () => {
  ingest.accept(event(), 'available');
  let release: () => void = () => {};
  const waiting = new Promise<void>((r) => (release = r));
  const p = projector();
  p.compute = vi.fn(async (value) => {
    await waiting;
    return value;
  });
  const cancel = new AbortController();
  const a = replaySourceProjection(db, { gmail: repo }, p, policy(), cancel.signal);
  const b = replaySourceProjection(db, { gmail: repo }, p, policy());
  expect(a).toBe(b);
  await Promise.resolve();
  cancel.abort();
  release();
  await a;
  expect(db.prepare('SELECT count(*) n FROM fixture_projection').get()).toEqual({ n: 0 });
  await replaySourceProjection(db, { gmail: repo }, p, policy());
  await replaySourceProjection(db, { gmail: repo }, p, policy());
  expect(p.compute).toHaveBeenCalledTimes(2);
});
it('bounds per-record retries while healthy work progresses and exposes exhaustion', async () => {
  ingest.accept(event('a', 'fail'), 'available');
  ingest.accept(event('b', 'healthy'), 'available');
  const p = projector();
  p.compute = async (value) => {
    if (value?.body === 'fail') throw Error('private body must not enter error code');
    return value;
  };
  await replaySourceProjection(db, { gmail: repo }, p, policy());
  expect(db.prepare('SELECT count(*) n FROM fixture_projection').get()).toEqual({ n: 1 });
  now += 10;
  await replaySourceProjection(db, { gmail: repo }, p, policy());
  expect(projectionStatus(db, 'fixture')).toBe('unavailable');
  expect(db.prepare("SELECT error_code FROM source_projection_work WHERE state='error'").get()).toEqual({
    error_code: 'projection-failed',
  });
  retryProjection(db, 'fixture');
  await replaySourceProjection(db, { gmail: repo }, projector(), policy());
  expect(projectionStatus(db, 'fixture')).toBe('current');
});
it('target-wide failure stops the pass and respects persisted delay', async () => {
  ingest.accept(event('a'), 'available');
  ingest.accept(event('b'), 'available');
  const p = projector();
  p.compute = vi.fn(async () => {
    throw new ProjectionUnavailable();
  });
  await replaySourceProjection(db, { gmail: repo }, p, policy());
  await replaySourceProjection(db, { gmail: repo }, p, policy());
  expect(p.compute).toHaveBeenCalledTimes(1);
  expect(projectionStatus(db, 'fixture')).toBe('unavailable');
  now += 10;
  await replaySourceProjection(db, { gmail: repo }, projector(), policy());
  expect(projectionStatus(db, 'fixture')).toBe('current');
});
it('obsolete work cannot consume a one-job budget; retirement rolls back and preserves current work', async () => {
  ingest.accept(event('a', 'old'), 'available');
  ingest.accept(event('a', 'new'), 'available');
  db.exec(
    "CREATE TEMP TRIGGER fail_retire BEFORE DELETE ON source_projection_work BEGIN SELECT RAISE(ABORT,'retire'); END",
  );
  expect(() => retireObsoleteProjectionWork(db, 'fixture')).toThrow('retire');
  expect(db.prepare('SELECT count(*) n FROM source_projection_work').get()).toEqual({ n: 2 });
  db.exec('DROP TRIGGER fail_retire');
  await replaySourceProjection(db, { gmail: repo }, projector(), { ...policy(), budget: 1 });
  expect(projectionStatus(db, 'fixture')).toBe('current');
  expect(db.prepare('SELECT count(*) n FROM source_projection_work').get()).toEqual({ n: 0 });
});
it('on-complete buffers, computes whole-snapshot identities and rolls all publication back', () => {
  repo = fixtureRepository(db, 'apple-contacts', 'on-complete');
  account = ensureSourceAccount(db, 'apple-contacts', 'cards').id;
  setSourceEnabled(db, account, true);
  beginSourceOperation(db, account, 's');
  const c = getSourceConnection(db, account);
  const base = {
    contractVersion: 1 as const,
    source: 'apple-contacts' as const,
    accountId: account,
    streamId: 's',
    ingestionOperationId: c.ingestion_operation_id!,
    generation: c.generation,
    checkpoint: null,
  };
  const begin: SourceEnvelope = {
    ...base,
    type: 'snapshot-begin',
    batchId: 'begin',
    sequence: 0,
    snapshotId: 'cards',
    scope: { kind: 'account' },
    policy: 'on-complete',
  };
  const pages = [1, 2].map((n) => ({
    ...base,
    type: 'snapshot-page' as const,
    batchId: `p${n}`,
    sequence: n,
    snapshotId: 'cards',
    mutations: [
      {
        type: 'upsert' as const,
        payload: {
          ...fixturePayload(`card${n}`, 'apple-contacts'),
          identifiers: [
            { label: 'mobile', kind: 'phone' as const, value: '+15085551234', normalizedValue: '+15085551234' },
          ],
        },
      },
    ],
  }));
  ingest = new SourceIngestion(db, { 'apple-contacts': repo }, { limits: { records: 2, bytes: 100000 } });
  ingest.accept(begin, 'available');
  for (const page of pages) ingest.accept(page, 'available');
  expect(db.prepare('SELECT count(*) n FROM fixture_source').get()).toEqual({ n: 0 });
  expect(sourceCheckpoint(db, account, 's')).toBeNull();
  db.exec(
    "CREATE TEMP TRIGGER identity_fail BEFORE INSERT ON fixture_identity BEGIN SELECT RAISE(ABORT,'identity'); END",
  );
  const complete: SourceEnvelope = {
    ...base,
    type: 'snapshot-complete',
    batchId: 'done',
    sequence: 3,
    snapshotId: 'cards',
    scope: { kind: 'account' },
    pageDigests: pages.map(fingerprint),
    authoritative: true,
  };
  expect(() => ingest.accept(complete, 'available')).toThrow('identity');
  expect(db.prepare('SELECT count(*) n FROM source_records').get()).toEqual({ n: 0 });
  expect(sourceCheckpoint(db, account, 's')).toBeNull();
});
it('sanitized repository reads preserve each privacy context and reuse the shared phone rule', async () => {
  const { readSource } = await import('../db/source/sourceRepository');
  const { storedPhone } = await import('../shared/node/phone');
  const contexts = ['personal', 'work', 'ambiguous'] as const;
  for (const context of contexts) {
    const e = event(context);
    ingest.accept(
      {
        ...e,
        type: 'batch',
        terminal: false,
        mutations: [
          {
            type: 'upsert',
            payload: {
              ...fixturePayload(context),
              context,
              body: '<script>private()</script><p>safe</p>',
              bodyFormat: 'html',
            },
          },
        ],
      },
      'available',
    );
    const record = readSourceRecords(db, account, [context]).get(context)!;
    const read = readSource(db, repo, record)!;
    expect(read.context).toBe(context);
    expect(read.body).toBe('safe');
    expect(read).not.toHaveProperty('payload');
  }
  expect(storedPhone('(508) 555-1234', 'US')).toBe('+15085551234');
});
it('metadata-only edits change revision; deleted records never reuse normalization', () => {
  const normalize = vi.fn(normalizeContent);
  ingest = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 }, normalize });
  ingest.accept(event(), 'available');
  const edited = event();
  ingest.accept(
    {
      ...edited,
      type: 'batch',
      terminal: false,
      mutations: [{ type: 'upsert', payload: { ...fixturePayload(), title: 'Edited subject', body: 'hello' } }],
    },
    'available',
  );
  expect(readSourceRecords(db, account, ['a']).get('a')!.revision).toBe(2);
  const removal = event();
  ingest.accept(
    { ...removal, type: 'batch', terminal: false, mutations: [{ type: 'delete', nativeKey: 'a' }] },
    'available',
  );
  ingest.accept(event(), 'available');
  expect(normalize).toHaveBeenCalledTimes(3);
  expect(readSourceRecords(db, account, ['a']).get('a')!.revision).toBe(4);
});
it('temporarily ineligible current projection work is retained', async () => {
  ingest.accept(event(), 'available');
  db.prepare("UPDATE source_connections SET phase='disconnecting'").run();
  expect(retireObsoleteProjectionWork(db, 'fixture')).toBe(0);
  await replaySourceProjection(db, { gmail: repo }, projector(), policy());
  expect(db.prepare('SELECT count(*) n FROM source_projection_work').get()).toEqual({ n: 1 });
  db.prepare("UPDATE source_connections SET phase='idle'").run();
  await replaySourceProjection(db, { gmail: repo }, projector(), policy());
  expect(projectionStatus(db, 'fixture')).toBe('current');
});

it('stops an old recipe runner before it consumes replacement recipe work', async () => {
  ingest.accept(event(), 'available');
  let release: () => void = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  const old = projector();
  old.compute = vi.fn(async () => {
    await waiting;
    return 'old recipe output';
  });
  const flight = replaySourceProjection(db, { gmail: repo }, old, policy());
  await Promise.resolve();
  invalidateProjection(db, 'fixture', 'v2', restartFixtureEnumeration);
  enumerateFixture(db, 100);
  release();
  await flight;
  expect(old.compute).toHaveBeenCalledTimes(1);
  expect(db.prepare('SELECT count(*) n FROM fixture_projection').get()).toEqual({ n: 0 });
  expect(projectionStatus(db, 'fixture')).toBe('indexing');
  expect(db.prepare("SELECT count(*) n FROM source_projection_work WHERE recipe='v2'").get()).toEqual({ n: 1 });
  await replaySourceProjection(
    db,
    { gmail: repo },
    { ...projector(), recipe: 'v2', compute: async () => 'new recipe output' },
    policy(),
  );
  expect(db.prepare('SELECT value_json FROM fixture_projection').get()).toEqual({
    value_json: JSON.stringify('new recipe output'),
  });
  expect(projectionStatus(db, 'fixture')).toBe('current');
});

it('stops after three stale preparations without advancing checkpoint or publishing the batch', () => {
  ingest.accept(event(), 'available');
  const beforeCommit = vi.fn(() =>
    db.prepare('UPDATE source_records SET normalization_version=normalization_version+1').run(),
  );
  const raced = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 }, beforeCommit });
  expect(() => raced.accept(event('a', 'not published'), 'available')).toThrow('preparation-contention');
  expect(beforeCommit).toHaveBeenCalledTimes(3);
  expect(sourceCheckpoint(db, account, 's')).toBe(0);
  expect(readSourceRecords(db, account, ['a']).get('a')!.revision).toBe(1);
  expect(db.prepare('SELECT count(*) n FROM source_batch_receipts').get()).toEqual({ n: 1 });
});
it('rejects duplicate native keys atomically and reads beyond the SQL key chunk boundary', () => {
  const base = event();
  const mutation = { type: 'upsert' as const, payload: fixturePayload() };
  expect(() =>
    ingest.accept({ ...base, type: 'batch', terminal: false, mutations: [mutation, mutation] }, 'available'),
  ).toThrow('duplicate-native-key');
  expect(sourceCheckpoint(db, account, 's')).toBeNull();
  const keys = Array.from({ length: 401 }, (_, n) => `key-${n}`);
  ingest.accept(
    {
      ...base,
      type: 'batch',
      terminal: false,
      mutations: keys.map((key) => ({ type: 'upsert', payload: fixturePayload(key) })),
    },
    'available',
  );
  expect(readSourceRecords(db, account, keys).size).toBe(401);
  expect(readSourceRecords(db, account, []).size).toBe(0);
  expect(sourceCheckpoint(db, account, 's')).toBe(0);
});

it('rejects invalid limits and replay policies before source or projection effects', () => {
  expect(() => new SourceIngestion(db, { gmail: repo }, { limits: { records: 0, bytes: 10 } })).toThrow(
    'invalid-snapshot-limits',
  );
  expect(() => replaySourceProjection(db, { gmail: repo }, projector(), { ...policy(), budget: 0 })).toThrow(
    'invalid-retry-policy',
  );
  expect(() => ensureProjectionTarget(db, 'fixture', 'v2')).toThrow('recipe-requires-rebuild');
  expect(() =>
    enumerateAccounts(
      db,
      'fixture',
      {
        next: () => {
          throw Error('not reached');
        },
        advance: () => {},
      },
      0,
    ),
  ).toThrow('invalid-limit');
  expect(() => retireObsoleteProjectionWork(db, 'fixture', 0)).toThrow('invalid-limit');
  expect(sourceCheckpoint(db, account, 's')).toBeNull();
});
it('never returns raw or missing storage for live records and hides tombstones', () => {
  ingest.accept(event(), 'available');
  const record = readSourceRecords(db, account, ['a']).get('a')!;
  expect(readSource(db, repo, { ...record, state: 'deleted' })).toBeUndefined();
  db.prepare('DELETE FROM fixture_source WHERE record_id=?').run(record.id);
  expect(() => readSource(db, repo, record)).toThrow('source-registry-inconsistent');
});

it('bounds cleanup candidates and advances past current work without deleting it', () => {
  ingest.accept(event('a'), 'available');
  ingest.accept(event('b'), 'available');
  const rows = db.prepare('SELECT id FROM source_projection_work ORDER BY id').all() as Array<{ id: string }>;
  db.prepare("UPDATE source_projection_work SET id='a-current' WHERE id=?").run(rows[0]!.id);
  db.prepare("UPDATE source_projection_work SET id='z-obsolete',index_generation=0 WHERE id=?").run(rows[1]!.id);
  expect(retireObsoleteProjectionWork(db, 'fixture', 1)).toBe(0);
  expect(getProjectionTarget(db, 'fixture').cleanup_after_id).toBe('a-current');
  expect(db.prepare("SELECT count(*) n FROM source_projection_work WHERE id='z-obsolete'").get()).toEqual({ n: 1 });
  db.exec(
    "CREATE TEMP TRIGGER fail_cleanup BEFORE DELETE ON source_projection_work BEGIN SELECT RAISE(ABORT,'cleanup'); END",
  );
  expect(() => retireObsoleteProjectionWork(db, 'fixture', 1)).toThrow('cleanup');
  expect(getProjectionTarget(db, 'fixture').cleanup_after_id).toBe('a-current');
  db.exec('DROP TRIGGER fail_cleanup');
  expect(retireObsoleteProjectionWork(db, 'fixture', 1)).toBe(1);
  expect(getProjectionTarget(db, 'fixture').cleanup_after_id).toBe('z-obsolete');
  expect(retireObsoleteProjectionWork(db, 'fixture', 1)).toBe(0);
  expect(getProjectionTarget(db, 'fixture').cleanup_after_id).toBe('');
  expect(db.prepare('SELECT id FROM source_projection_work').all()).toEqual([{ id: 'a-current' }]);
});
const attention = (): number =>
  (db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').pluck().get(account) as
    number | undefined) ?? 0;

// Value: protects=an unchanged re-delivery writes no record row and moves no attention generation (spec: Unchanged re-delivered records write nothing); fails_when=putSourceRecord runs for an identical record; why_new=D1; seam=none
it('writes nothing for an unchanged re-delivery and still writes a changed record', () => {
  ingest.accept(event('a', 'hello'), 'available');
  ingest.accept(event('b', 'world'), 'available');
  const settled = attention();
  const before = readSourceRecords(db, account, ['a', 'b']);
  ingest.accept(event('a', 'hello'), 'available');
  expect(attention()).toBe(settled);
  expect(readSourceRecords(db, account, ['a'])).toEqual(new Map([['a', before.get('a')]]));
  ingest.accept(event('b', 'changed'), 'available');
  expect(attention()).toBe(settled + 1);
  expect(readSourceRecords(db, account, ['b']).get('b')!.revision).toBe(before.get('b')!.revision + 1);
});

// Value: protects=a re-normalized record is still written (Review Focus 1's sibling: normalization version change); fails_when=the skip ignores normalization_version; why_new=D1; seam=none
it('still writes a record re-normalized under a new version', () => {
  ingest.accept(event('a', 'hello'), 'available');
  const settled = attention();
  ingest = new SourceIngestion(
    db,
    { gmail: repo },
    { limits: { records: 10, bytes: 100000 }, normalizationVersion: NORMALIZATION_VERSION + 1 },
  );
  ingest.accept(event('a', 'hello'), 'available');
  expect(attention()).toBe(settled + 1);
  expect(readSourceRecords(db, account, ['a']).get('a')!.normalization_version).toBe(NORMALIZATION_VERSION + 1);
});

// Value: protects=sightings still record on an unchanged re-delivery (Apple Calendar's walk stamp depends on it); fails_when=the skip also skips repo.sighted; why_new=D1; seam=repository sighted hook
it('still calls the repository sighted hook for an unchanged record', () => {
  const sighted = vi.fn();
  ingest = new SourceIngestion(db, { gmail: { ...repo, sighted } }, { limits: { records: 10, bytes: 100000 } });
  ingest.accept(event('a', 'hello'), 'available');
  ingest.accept(event('a', 'hello'), 'available');
  expect(sighted).toHaveBeenCalledTimes(2);
  expect(sighted.mock.calls[1]![1]).toMatchObject({ native_key: 'a', state: 'live' });
});

// Value: protects=one envelope mixing an unchanged and an edited record writes and queues only the edited one (spec: Unchanged re-delivered records write nothing); fails_when=the skip is decided per envelope rather than per record, or an unchanged record on a changed page still writes or queues projection; why_new=final review M4; seam=temp write-count trigger + source_projection_work
it('writes and queues only the edited record of a page that also re-delivers an unchanged one', async () => {
  ingest.accept(event('a', 'hello'), 'available');
  ingest.accept(event('b', 'world'), 'available');
  await replaySourceProjection(db, { gmail: repo }, projector(), policy());
  expect(db.prepare('SELECT count(*) n FROM source_projection_work').get()).toEqual({ n: 0 });
  const settled = attention();
  const before = readSourceRecords(db, account, ['a', 'b']);
  db.exec(`CREATE TEMP TABLE record_writes(record_id TEXT);
    CREATE TEMP TRIGGER count_record_updates AFTER UPDATE ON main.source_records BEGIN
      INSERT INTO record_writes VALUES(new.id);
    END;
    CREATE TEMP TRIGGER count_record_inserts AFTER INSERT ON main.source_records BEGIN
      INSERT INTO record_writes VALUES(new.id);
    END;`);
  ingest.accept(
    {
      ...event(),
      type: 'batch',
      terminal: false,
      mutations: [
        { type: 'upsert', payload: { ...fixturePayload('a'), body: 'hello' } },
        { type: 'upsert', payload: { ...fixturePayload('b'), body: 'edited' } },
      ],
    },
    'available',
  );
  const b = before.get('b')!;
  expect(db.prepare('SELECT record_id FROM record_writes').all()).toEqual([{ record_id: b.id }]);
  expect(attention()).toBe(settled + 1);
  expect(readSourceRecords(db, account, ['a']).get('a')).toEqual(before.get('a'));
  expect(readSourceRecords(db, account, ['b']).get('b')!.revision).toBe(b.revision + 1);
  expect(db.prepare('SELECT record_id FROM source_projection_work').all()).toEqual([{ record_id: b.id }]);
});

// Value: protects=a page, its checkpoint, its set-aside items and its commit time are committed together or not at
// all; fails_when=a set-aside row survives a failed write, a replay adds a row, or restored does not delete its row;
// why_new=make-source-imports-resilient 1.7 (D4, D10); seam=none
const SET_ASIDE_CODE = 'outlook-mail-conversation-unavailable';
const setAsideRows = () =>
  db.prepare('SELECT kind,item_key,tries FROM source_set_aside_items ORDER BY kind,item_key').all() as Array<{
    kind: string;
    item_key: string;
    tries: number;
  }>;
const lastCommittedAt = () => getSourceConnection(db, account).last_committed_at;
const withSetAside = (
  e: SourceEnvelope,
  fields: { setAside?: SetAsideItem[]; restored?: Array<{ kind: SetAsideKind; key: string }> },
): SourceEnvelope => (e.type === 'batch' ? { ...e, ...fields } : e);
const twoMutations = (): SourceEnvelope => {
  const e = event('a');
  return e.type === 'batch'
    ? { ...e, mutations: [...e.mutations, { type: 'upsert', payload: { ...fixturePayload('b'), body: 'b' } }] }
    : e;
};

it('commits the mutations, the set-aside items, the checkpoint and last_committed_at of 1 batch together', () => {
  const timed = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 }, now: () => 4_000 });
  expect(lastCommittedAt()).toBeNull();
  timed.accept(
    withSetAside(twoMutations(), { setAside: [{ kind: 'message', key: 'm-9', code: SET_ASIDE_CODE }] }),
    'available',
  );
  expect([...readSourceRecords(db, account, ['a', 'b']).keys()].sort()).toEqual(['a', 'b']);
  expect(setAsideRows()).toEqual([{ kind: 'message', item_key: 'm-9', tries: 1 }]);
  expect(sourceCheckpoint(db, account, 's')).toBe(0);
  expect(lastCommittedAt()).toBe(4_000);
});

// Value: protects=a run that made no progress does not clear a recorded failure; fails_when=an empty envelope with the
// stored checkpoint moves last_committed_at; why_new=review S11 (Gmail emits an anchor envelope at every run start);
// seam=none
it('marks a commit only for an envelope that changes something', () => {
  let time = 4_000;
  const timed = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 }, now: () => time });
  const first = event('a');
  timed.accept(first, 'available');
  expect(lastCommittedAt()).toBe(4_000);
  // No mutation, no set-aside entry, and the checkpoint that is stored: no progress.
  time = 5_000;
  const same = event('a');
  const empty = same.type === 'batch' ? { ...same, mutations: [], checkpoint: first.checkpoint } : same;
  timed.accept(empty, 'available');
  expect(lastCommittedAt()).toBe(4_000);
  // A new checkpoint is progress.
  time = 6_000;
  const moved = event('a');
  timed.accept(moved.type === 'batch' ? { ...moved, mutations: [] } : moved, 'available');
  expect(lastCommittedAt()).toBe(6_000);
  // A set-aside entry is progress too.
  time = 7_000;
  const aside = event('a');
  timed.accept(
    aside.type === 'batch'
      ? {
          ...aside,
          mutations: [],
          checkpoint: sourceCheckpoint(db, account, 's'),
          setAside: [{ kind: 'message', key: 'm-9', code: SET_ASIDE_CODE }],
        }
      : aside,
    'available',
  );
  expect(lastCommittedAt()).toBe(7_000);
});

it('commits none of them when the mutation write throws', () => {
  db.exec("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON source_records BEGIN SELECT RAISE(ABORT,'write'); END");
  expect(() =>
    ingest.accept(
      withSetAside(twoMutations(), { setAside: [{ kind: 'message', key: 'm-9', code: SET_ASIDE_CODE }] }),
      'available',
    ),
  ).toThrow('write');
  expect(readSourceRecords(db, account, ['a', 'b']).size).toBe(0);
  expect(setAsideRows()).toEqual([]);
  expect(sourceCheckpoint(db, account, 's')).toBeNull();
  expect(lastCommittedAt()).toBeNull();
});

it('leaves 1 set-aside row after a replay of the same batch', () => {
  const e = withSetAside(event('a'), { setAside: [{ kind: 'message', key: 'm-9', code: SET_ASIDE_CODE }] });
  ingest.accept(e, 'available');
  ingest.accept(e, 'available');
  expect(setAsideRows()).toEqual([{ kind: 'message', item_key: 'm-9', tries: 1 }]);
});

it('deletes the row of a restored item in the transaction of its page', () => {
  ingest.accept(
    withSetAside(event('a'), { setAside: [{ kind: 'message', key: 'm-9', code: SET_ASIDE_CODE }] }),
    'available',
  );
  db.exec("CREATE TEMP TRIGGER fail_write BEFORE INSERT ON source_records BEGIN SELECT RAISE(ABORT,'write'); END");
  const restore = withSetAside(event('c'), { restored: [{ kind: 'message', key: 'm-9' }] });
  expect(() => ingest.accept(restore, 'available')).toThrow('write');
  expect(setAsideRows()).toHaveLength(1);
  db.exec('DROP TRIGGER fail_write');
  ingest.accept(restore, 'available');
  expect(setAsideRows()).toEqual([]);
});

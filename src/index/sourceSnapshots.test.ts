import { afterEach, beforeEach, it, expect } from 'vitest';
import { open, type Db } from '../db';
import {
  ensureSourceAccount,
  setSourceEnabled,
  beginSourceOperation,
  getSourceConnection,
} from '../db/source/sourceAccounts';
import { readSourceRecords } from '../db/source/sourceRecords';
import { fingerprint, canonical } from '../source/fingerprint';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { SourceIngestion } from './sourceIngestion';
import { fixtureRepository, fixturePayload } from './testing/sourceFixture';
import type { SourceEnvelope, SourcePayloads } from '../source/contract';
import type { SourceRepository } from '../db/source/sourceRepository';
let db: Db, repo: SourceRepository, account: string, ingest: SourceIngestion;
const factory = (records = 2, bytes = 100000) =>
  new SourceIngestion(db, { 'apple-contacts': repo }, { limits: { records, bytes } });
const base = () => {
  const c = getSourceConnection(db, account);
  return {
    contractVersion: 1 as const,
    source: 'apple-contacts' as const,
    accountId: account,
    streamId: 'cards',
    ingestionOperationId: c.ingestion_operation_id!,
    generation: c.generation,
    checkpoint: null,
  };
};
const begin = (): Extract<SourceEnvelope, { type: 'snapshot-begin' }> => ({
  ...base(),
  type: 'snapshot-begin',
  batchId: 'begin',
  sequence: 0,
  snapshotId: 'snap',
  scope: { kind: 'account' },
  policy: 'on-complete',
});
const page = (
  n: number,
  key = `c${n}`,
): Extract<
  SourceEnvelope,
  {
    type: 'snapshot-page';
  }
> => ({
  ...base(),
  type: 'snapshot-page',
  batchId: `page${n}`,
  sequence: n,
  snapshotId: 'snap',
  mutations: [
    {
      type: 'upsert',
      payload: {
        ...(fixturePayload(key, 'apple-contacts') as SourcePayloads['apple-contacts']),
        identifiers: [{ label: 'mobile', kind: 'phone', value: '+15085551234', normalizedValue: '+15085551234' }],
      },
    },
  ],
});
const complete = (pages: SourceEnvelope[]): Extract<SourceEnvelope, { type: 'snapshot-complete' }> => ({
  ...base(),
  type: 'snapshot-complete',
  batchId: 'complete',
  sequence: pages.length + 1,
  snapshotId: 'snap',
  scope: { kind: 'account' },
  pageDigests: pages.map(fingerprint),
  authoritative: true,
});
beforeEach(() => {
  db = open(':memory:');
  repo = fixtureRepository(db, 'apple-contacts', 'on-complete');
  account = ensureSourceAccount(db, 'apple-contacts', 'cards').id;
  setSourceEnabled(db, account, true);
  beginSourceOperation(db, account, 'cards');
  ingest = factory();
});
afterEach(() => db.close());
it('does not double-charge duplicate pages and publishes the exact record limit', () => {
  ingest.accept(begin(), 'available');
  const a = page(1),
    b = page(2);
  ingest.accept(a, 'available');
  ingest.accept(a, 'available');
  ingest.accept(b, 'available');
  expect(sourceCheckpoint(db, account, 'cards')).toBeNull();
  ingest.accept(complete([a, b]), 'available');
  expect(readSourceRecords(db, account, ['c1', 'c2']).size).toBe(2);
  expect(db.prepare('SELECT value_json FROM fixture_identity').get()).toEqual({
    value_json: '["+15085551234","+15085551234"]',
  });
});
it('whole-snapshot identity preparation is page-order independent', () => {
  const a = {
    payload: page(1).mutations[0]!.payload,
    normalized: { body: '', title: null, preview: '', bodyStatus: 'source-empty' as const },
  };
  const b = { ...a, payload: page(2).mutations[0]!.payload };
  expect(repo.prepareSnapshot!([a, b])).toEqual(repo.prepareSnapshot!([b, a]));
});
it('overflow, conflicting duplicates and missing sequence discard all unpublished changes', () => {
  for (const mode of ['records', 'duplicate', 'sequence']) {
    db.prepare('DELETE FROM source_snapshot_runs').run();
    beginSourceOperation(db, account, 'cards');
    ingest = factory(1);
    ingest.accept(begin(), 'available');
    const a = page(1);
    ingest.accept(a, 'available');
    const bad = mode === 'duplicate' ? { ...a, checkpoint: 'conflict' } : page(mode === 'sequence' ? 3 : 2);
    expect(() => ingest.accept(bad, 'available')).toThrow();
    expect(readSourceRecords(db, account, ['c1', 'c2']).size).toBe(0);
    expect(sourceCheckpoint(db, account, 'cards')).toBeNull();
    expect(getSourceConnection(db, account).ingestion_status).toBe('abandoned');
  }
});
it('enforces byte boundaries before retaining pages, including digest metadata', () => {
  const start = begin(),
    a = page(1);
  const exact =
    Buffer.byteLength(canonical(start)) + Buffer.byteLength(canonical(a)) + Buffer.byteLength(fingerprint(a));
  ingest = factory(2, exact);
  ingest.accept(start, 'available');
  expect(ingest.accept(a, 'available').state).toBe('received');
  expect(() => ingest.accept(page(2), 'available')).toThrow('snapshot-limit');
  expect(readSourceRecords(db, account, ['c1']).size).toBe(0);
});
it('cancellation, permission loss, unavailable source and generation changes preserve published data', () => {
  for (const mode of ['cancel', 'permission-denied', 'unavailable', 'generation']) {
    db.prepare('DELETE FROM source_snapshot_runs').run();
    beginSourceOperation(db, account, 'cards');
    ingest = factory();
    const start = begin();
    ingest.accept(start, 'available');
    const a = page(1);
    ingest.accept(a, 'available');
    const done = complete([a]);
    if (mode === 'cancel') ingest.cancel(account, start.ingestionOperationId);
    if (mode === 'generation') setSourceEnabled(db, account, false);
    expect(() =>
      ingest.accept(done, mode === 'permission-denied' || mode === 'unavailable' ? mode : 'available'),
    ).toThrow();
    expect(readSourceRecords(db, account, ['c1']).size).toBe(0);
    expect(sourceCheckpoint(db, account, 'cards')).toBeNull();
    setSourceEnabled(db, account, true);
  }
});
it('restart recovery abandons an unpublished snapshot and requires a fresh operation', () => {
  const start = begin();
  ingest.accept(start, 'available');
  ingest.accept(page(1), 'available');
  ingest = factory();
  ingest.recover(account);
  expect(getSourceConnection(db, account).ingestion_status).toBe('abandoned');
  expect(() => ingest.accept(page(2), 'available')).toThrow();
  expect(readSourceRecords(db, account, ['c1']).size).toBe(0);
});
it('completion scope mismatch cannot authorize reconciliation', () => {
  ingest.accept(begin(), 'available');
  const done = { ...complete([]), scope: { kind: 'time' as const, version: 1 as const, start: 0, end: 1 } };
  expect(() => ingest.accept(done, 'available')).toThrow('scope-mismatch');
  expect(sourceCheckpoint(db, account, 'cards')).toBeNull();
});
it('all publication write stages roll back identity, source, work and checkpoint together', () => {
  for (const table of [
    'source_records',
    'fixture_source',
    'fixture_identity',
    'source_checkpoints',
    'source_batch_receipts',
  ]) {
    db.prepare('DELETE FROM source_snapshot_runs').run();
    beginSourceOperation(db, account, 'cards');
    ingest = factory();
    ingest.accept(begin(), 'available');
    const a = page(1);
    ingest.accept(a, 'available');
    db.exec(
      `CREATE TEMP TRIGGER fail_publication BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'publication'); END`,
    );
    expect(() => ingest.accept(complete([a]), 'available')).toThrow();
    db.exec('DROP TRIGGER fail_publication');
    expect(readSourceRecords(db, account, ['c1']).size).toBe(0);
    expect(db.prepare('SELECT count(*) n FROM fixture_identity').get()).toEqual({ n: 0 });
    expect(sourceCheckpoint(db, account, 'cards')).toBeNull();
  }
});
it('replacement and disconnect immediately release abandoned buffers without another delivery', () => {
  const buffers = Reflect.get(ingest, 'buffers') as Map<string, unknown>;
  for (let n = 0; n < 5; n++) {
    beginSourceOperation(db, account, 'cards');
    expect(buffers.size).toBe(0);
    const snapshotId = `replacement-${n}`;
    ingest.accept({ ...begin(), snapshotId }, 'available');
    ingest.accept({ ...page(1), snapshotId }, 'available');
    expect(buffers.size).toBe(1);
  }
  setSourceEnabled(db, account, false);
  expect(buffers.size).toBe(0);
  expect(readSourceRecords(db, account, ['c1']).size).toBe(0);
  expect(sourceCheckpoint(db, account, 'cards')).toBeNull();
});
it('lifecycle invalidation preserves another account and reaches every local owner', () => {
  ingest.accept(begin(), 'available');
  ingest.accept(page(1), 'available');
  const first = account;
  const secondOwner = factory();
  account = ensureSourceAccount(db, 'apple-contacts', 'other-cards').id;
  setSourceEnabled(db, account, true);
  beginSourceOperation(db, account, 'cards');
  secondOwner.accept({ ...begin(), snapshotId: 'other' }, 'available');
  secondOwner.accept({ ...page(1), snapshotId: 'other' }, 'available');
  setSourceEnabled(db, first, false);
  expect((Reflect.get(ingest, 'buffers') as Map<string, unknown>).size).toBe(0);
  expect((Reflect.get(secondOwner, 'buffers') as Map<string, unknown>).size).toBe(1);
  beginSourceOperation(db, account, 'cards');
  expect((Reflect.get(secondOwner, 'buffers') as Map<string, unknown>).size).toBe(0);
});

it('detaches buffered payloads from connector mutations before publication', () => {
  ingest.accept(begin(), 'available');
  const a = page(1);
  const done = complete([a]);
  ingest.accept(a, 'available');
  a.mutations[0]!.payload.body = 'connector changed its reused object';
  ingest.accept(done, 'available');
  const record = readSourceRecords(db, account, ['c1']).get('c1')!;
  expect(repo.readStored(db, record)!.payload.body).toBe('Hello world');
});
it('rejects cross-account reconciliation rows without deletion or completion', () => {
  ingest.accept(begin(), 'available');
  const a = page(1);
  ingest.accept(a, 'available');
  ingest.accept(complete([a]), 'available');
  const record = readSourceRecords(db, account, ['c1']).get('c1')!;
  beginSourceOperation(db, account, 'cards');
  repo = { ...repo, enumerateScope: () => [{ ...record, account_id: 'other-account' }] };
  ingest = factory();
  ingest.accept({ ...begin(), snapshotId: 'bad-enumeration' }, 'available');
  expect(() => ingest.accept({ ...complete([]), snapshotId: 'bad-enumeration' }, 'available')).toThrow(
    'invalid-scope-enumeration',
  );
  expect(readSourceRecords(db, account, ['c1']).get('c1')!.state).toBe('live');
  expect(sourceCheckpoint(db, account, 'cards')).toBeNull();
});

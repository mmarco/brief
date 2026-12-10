/**
 * reclaim-profile-storage: receipts of a superseded ingestion operation are
 * removed when the account begins a new one, and nothing else changes.
 * make-source-imports-resilient: the page-commit mark, and a profile from before it.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { beginSourceOperation, ensureSourceAccount, getSourceConnection, setSourceEnabled } from './sourceAccounts';
import { readSourceRecords } from './sourceRecords';
import { markSourceCommitted, sourceCheckpoint } from './sourceSync';
import { openAt } from '../testing/openAt';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload, fixtureRepository } from '../../index/testing/sourceFixture';
import type { SourceEnvelope } from '../../source/contract';

let db: Db, ingest: SourceIngestion;

function account(key: string): string {
  const id = ensureSourceAccount(db, 'gmail', key).id;
  setSourceEnabled(db, id, true);
  beginSourceOperation(db, id, 's');
  return id;
}

/** The next batch of the account's current operation. */
function batch(accountId: string, key: string, sequence: number): SourceEnvelope {
  const c = getSourceConnection(db, accountId);
  return {
    contractVersion: 1,
    source: 'gmail',
    accountId,
    streamId: 's',
    ingestionOperationId: c.ingestion_operation_id!,
    generation: c.generation,
    batchId: `b${sequence}`,
    sequence,
    checkpoint: sequence,
    type: 'batch',
    terminal: false,
    mutations: [{ type: 'upsert', payload: fixturePayload(key) }],
  };
}

const receipts = (accountId: string): Array<{ operation_id: string }> =>
  db
    .prepare('SELECT operation_id FROM source_batch_receipts WHERE account_id=? ORDER BY operation_id,sequence')
    .all(accountId) as Array<{ operation_id: string }>;

beforeEach(() => {
  db = open(':memory:');
  ingest = new SourceIngestion(db, { gmail: fixtureRepository(db) }, { limits: { records: 10, bytes: 100000 } });
});
afterEach(() => db.close());

it('removes the receipts of earlier operations when a new operation begins, and nothing else', () => {
  const a = account('one');
  ingest.accept(batch(a, 'x', 0), 'available');
  ingest.accept(batch(a, 'y', 1), 'available');
  beginSourceOperation(db, a, 's');
  ingest.accept(batch(a, 'z', 0), 'available');
  expect(receipts(a)).toHaveLength(1);
  const before = {
    records: [...readSourceRecords(db, a, ['x', 'y', 'z']).keys()].sort(),
    checkpoint: sourceCheckpoint(db, a, 's'),
  };

  beginSourceOperation(db, a, 's');

  expect(receipts(a)).toEqual([]);
  expect([...readSourceRecords(db, a, ['x', 'y', 'z']).keys()].sort()).toEqual(before.records);
  expect(before.records).toEqual(['x', 'y', 'z']);
  expect(sourceCheckpoint(db, a, 's')).toBe(before.checkpoint);
});

it('still answers a replayed batch of the current operation from its receipt', () => {
  const a = account('one');
  const first = batch(a, 'x', 0);
  const committed = ingest.accept(first, 'available');
  const revision = readSourceRecords(db, a, ['x']).get('x')!.revision;

  expect(ingest.accept(first, 'available')).toEqual(committed);

  expect(readSourceRecords(db, a, ['x']).get('x')!.revision).toBe(revision);
  expect(receipts(a)).toHaveLength(1);
});

it("leaves another account's receipts untouched", () => {
  const a = account('one'),
    b = account('two');
  ingest.accept(batch(a, 'x', 0), 'available');
  ingest.accept(batch(b, 'x', 0), 'available');
  const other = receipts(b);

  beginSourceOperation(db, a, 's');

  expect(receipts(a)).toEqual([]);
  expect(receipts(b)).toEqual(other);
  expect(other).toHaveLength(1);
});

it('still refuses a batch of a superseded operation as stale', () => {
  const a = account('one');
  const old = batch(a, 'x', 0);
  ingest.accept(old, 'available');
  beginSourceOperation(db, a, 's');

  expect(() => ingest.accept(old, 'available')).toThrow('stale-operation');
  expect(() => ingest.accept({ ...old, batchId: 'late', sequence: 1, checkpoint: 1 }, 'available')).toThrow(
    'stale-operation',
  );
});

it('records the commit time of a page on a current profile', () => {
  const a = account('one');

  markSourceCommitted(db, a, 1234);

  expect(getSourceConnection(db, a).last_committed_at).toBe(1234);
});

it('records no commit time on a profile from before migration 107, and does not throw', () => {
  const old = openAt(':memory:', 106);
  try {
    const id = ensureSourceAccount(old, 'gmail', 'old').id;
    const row = () => old.prepare('SELECT * FROM source_connections WHERE account_id=?').get(id);
    const before = row();

    expect(() => markSourceCommitted(old, id, 1234)).not.toThrow();
    expect(row()).toEqual(before);
    expect(Object.keys(before as object)).not.toContain('last_committed_at');
  } finally {
    old.close();
  }
});

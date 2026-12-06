import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { open } from '../db';
import { ensureSourceAccount, setSourceEnabled, beginSourceOperation } from '../db/source/sourceAccounts';
import { SourceIngestion } from './sourceIngestion';
import { fixturePayload, fixtureRepository } from './testing/sourceFixture';
import type { SourceEnvelope } from '../source/contract';
it('accepts a transactional absence witness once and refuses a later duplicate overwrite', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'gmail', 'absence', 'Test');
    setSourceEnabled(db, a.id, true);
    const c = beginSourceOperation(db, a.id, 'send-test'),
      payload = fixturePayload('a');
    const ingestion = new SourceIngestion(
      db,
      { gmail: fixtureRepository(db) },
      { limits: { records: 100, bytes: 1000000 } },
    );
    const event: SourceEnvelope = {
      contractVersion: 1,
      source: 'gmail',
      accountId: a.id,
      streamId: 'send-test',
      ingestionOperationId: c.ingestion_operation_id!,
      generation: c.generation,
      batchId: randomUUID(),
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: false,
      mutations: [{ type: 'upsert', payload }],
    };
    expect(() => ingestion.accept(event, 'available', new Map([['a', null]]))).not.toThrow();
    expect(() =>
      ingestion.accept({ ...event, batchId: randomUUID(), sequence: 1 }, 'available', new Map([['a', null]])),
    ).toThrow('stale-record-revision');
  } finally {
    db.close();
  }
});

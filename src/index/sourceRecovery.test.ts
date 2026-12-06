import { it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../db';
import { ensureSourceAccount, setSourceEnabled, beginSourceOperation } from '../db/source/sourceAccounts';
import {
  ensureProjectionTarget,
  invalidateProjection,
  getProjectionTarget,
  projectionStatus,
  retireObsoleteProjectionWork,
} from '../db/source/sourceProjection';
import { enumerateFixture, fixtureEnumerationCursor, restartFixtureEnumeration } from './testing/fixtureEnumeration';
import { SourceIngestion } from './sourceIngestion';
import { replaySourceProjection, ProjectionUnavailable, type SourceProjector } from '../db/source/sourceProjector';
import { fixtureRepository, fixturePayload } from './testing/sourceFixture';
import type { SourceEnvelope } from '../source/contract';
// gstack-shortcut(dec-d69e676b-2b80-4b8f-b51a-eecbe9bc9f59): 7/10 evidence;
// upgrade at source-worker integration before claiming real crash/concurrent-writer recovery.
it('reopens WAL with retry timing, rebuild progress, exact retirement and durable references intact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-source-recovery-'));
  const path = join(dir, 'db');
  let db = open(path);
  try {
    let repo = fixtureRepository(db);
    const account = ensureSourceAccount(db, 'gmail', 'fixture');
    setSourceEnabled(db, account.id, true);
    const op = beginSourceOperation(db, account.id, 'mail');
    ensureProjectionTarget(db, 'fixture', 'v1');
    const ingest = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 } });
    const event = (sequence: number, body: string): SourceEnvelope => ({
      contractVersion: 1,
      source: 'gmail',
      accountId: account.id,
      streamId: 'mail',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: `b${sequence}`,
      sequence,
      checkpoint: sequence,
      type: 'batch',
      terminal: false,
      mutations: [{ type: 'upsert', payload: { ...fixturePayload(), body } }],
    });
    ingest.accept(event(0, 'old'), 'available');
    ingest.accept(event(1, 'new'), 'available');
    db.exec('CREATE TABLE fixture_reference(record_id TEXT REFERENCES source_records(id))');
    db.prepare('INSERT INTO fixture_reference SELECT id FROM source_records').run();
    let now = 100;
    const policy = { maxAttempts: 2, delayMs: 10, maxDelayMs: 100, budget: 1, now: () => now };
    let calls = 0;
    const failing: SourceProjector = {
      id: 'fixture',
      recipe: 'v1',
      compute: async () => {
        calls++;
        throw new ProjectionUnavailable();
      },
      publish: () => {
        throw Error('not reached');
      },
    };
    await replaySourceProjection(db, { gmail: repo }, failing, policy);
    db.close();
    db = open(path);
    repo = fixtureRepository(db);
    await replaySourceProjection(db, { gmail: repo }, failing, policy);
    expect(calls).toBe(1);
    expect(getProjectionTarget(db, 'fixture').next_eligible_at).toBe(110);
    expect(() =>
      invalidateProjection(db, 'fixture', 'v2', () => {
        throw Error('clear failed');
      }),
    ).toThrow('clear failed');
    expect(getProjectionTarget(db, 'fixture').index_generation).toBe(1);
    const epoch = invalidateProjection(db, 'fixture', 'v2', (db) => {
      db.prepare('DELETE FROM fixture_projection').run();
      restartFixtureEnumeration(db);
    });
    expect(enumerateFixture(db, 1)).toBe(true);
    const cursor = fixtureEnumerationCursor(db, account.id);
    expect(cursor).not.toBe('');
    db.close();
    db = open(path);
    repo = fixtureRepository(db);
    expect(getProjectionTarget(db, 'fixture')).toMatchObject({ index_generation: epoch, phase: 'enumerating' });
    expect(fixtureEnumerationCursor(db, account.id)).toBe(cursor);
    expect(enumerateFixture(db, 1)).toBe(true);
    expect(enumerateFixture(db, 1)).toBe(false);
    retireObsoleteProjectionWork(db, 'fixture', 1);
    const cleanupCursor = getProjectionTarget(db, 'fixture').cleanup_after_id;
    expect(cleanupCursor).not.toBe('');
    db.close();
    db = open(path);
    repo = fixtureRepository(db);
    expect(getProjectionTarget(db, 'fixture').cleanup_after_id).toBe(cleanupCursor);
    now = 1000;
    const healthy: SourceProjector = {
      id: 'fixture',
      recipe: 'v2',
      compute: async (v) => v,
      publish(db, output, work) {
        db.prepare('INSERT INTO fixture_projection VALUES(?,?)').run(work.record_id, JSON.stringify(output));
      },
    };
    await replaySourceProjection(db, { gmail: repo }, healthy, policy);
    expect(projectionStatus(db, 'fixture')).toBe('current');
    db.close();
    db = open(path);
    repo = fixtureRepository(db);
    await replaySourceProjection(
      db,
      { gmail: repo },
      {
        ...healthy,
        compute: async () => {
          throw Error('completed job repeated');
        },
      },
      policy,
    );
    expect(projectionStatus(db, 'fixture')).toBe('current');
    expect(
      db.prepare('SELECT count(*) n FROM fixture_reference f JOIN source_records r ON r.id=f.record_id').get(),
    ).toEqual({ n: 1 });
    expect(db.prepare('SELECT checkpoint_json FROM source_checkpoints').get()).toEqual({ checkpoint_json: '1' });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

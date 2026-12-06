/**
 * retain-deleted-source-records, task 1: migration 079's additive tables and the
 * source-owned immutable version store. Capture runs inside the caller's source
 * transaction; a record with no lifecycle row reads as current, epoch 0 (R1).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LATEST_SCHEMA_VERSION, open, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { beginSourceOperation, ensureSourceAccount, getSourceConnection, setSourceEnabled } from './sourceAccounts';
import { readSourceRecords, type SourceRecord } from './sourceRecords';
import type { SourceRepository, StoredSource } from './sourceRepository';
import {
  captureSourceVersion,
  getCurrentSourceVersion,
  readSourceVersion,
  SOURCE_VERSION_TRANSACTION_REQUIRED,
} from './sourceVersions';
import { getSourceLifecycle, sourceIdentityDigest } from './sourceLifecycle';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload, fixtureRepository } from '../../index/testing/sourceFixture';
import type { SourceEnvelope } from '../../source/contract';

const RETAINED_TABLES = [
  'source_record_lifecycle',
  'source_record_versions',
  'source_evidence_representations',
  'source_record_purges',
  'source_record_purge_receipts',
  'source_record_suppressions',
  'ask_source_version_refs',
  'ask_tool_result_manifests',
  'ask_tool_result_segment_owners',
  'source_version_backfill_progress',
];

const count = (db: Db, table: string): number =>
  (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;

describe('source-owned retained versions', () => {
  let db: Db, repo: SourceRepository, ingest: SourceIngestion, accountId: string, sequence: number;

  /** Deliver one Gmail message through the real ingestion path; returns its record and stored value. */
  function deliver(key: string, body: string): { record: SourceRecord; value: StoredSource } {
    const c = getSourceConnection(db, accountId);
    const envelope: SourceEnvelope = {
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
      mutations: [{ type: 'upsert', payload: { ...fixturePayload(key), body } }],
    };
    sequence += 1;
    ingest.accept(envelope, 'available');
    const record = readSourceRecords(db, accountId, [key]).get(key)!;
    return { record, value: repo.readStored(db, record)! };
  }

  beforeEach(() => {
    db = open(':memory:');
    repo = fixtureRepository(db);
    ingest = new SourceIngestion(db, { gmail: repo }, { limits: { records: 10, bytes: 100000 } });
    accountId = ensureSourceAccount(db, 'gmail', 'one').id;
    setSourceEnabled(db, accountId, true);
    beginSourceOperation(db, accountId, 's');
    sequence = 0;
  });
  afterEach(() => db.close());

  it('retains two acquired revisions under distinct immutable versions', () => {
    const a = deliver('a', 'original');
    const first = db.transaction(() => captureSourceVersion(db, a.record, a.value))();
    const b = deliver('a', 'edited');
    const second = db.transaction(() => captureSourceVersion(db, b.record, b.value))();

    expect(first.recordId).toBe(second.recordId);
    expect(first.versionId).not.toBe(second.versionId);
    expect(second.sourceRevision).toBeGreaterThan(first.sourceRevision);
    expect(readSourceVersion(db, first)?.value.normalized.body).toBe('original');
    expect(readSourceVersion(db, second)?.value.normalized.body).toBe('edited');
    expect(readSourceVersion(db, first)?.value.payload).toEqual(a.value.payload);
    expect(readSourceVersion(db, second)?.codecVersion).toBe(1);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('adds no version for an identical delivery', () => {
    const a = deliver('a', 'original');
    const first = db.transaction(() => captureSourceVersion(db, a.record, a.value))();
    const again = deliver('a', 'original');
    const repeat = db.transaction(() => captureSourceVersion(db, again.record, again.value))();
    expect(repeat).toEqual(first);
    expect(count(db, 'source_record_versions')).toBe(1);
  });

  it('a version is not readable under another record, revision or after Delete from Brief is accepted', () => {
    const a = deliver('a', 'original');
    const ref = db.transaction(() => captureSourceVersion(db, a.record, a.value))();
    expect(readSourceVersion(db, { ...ref, recordId: 'other' })).toBeNull();
    expect(readSourceVersion(db, { ...ref, sourceRevision: ref.sourceRevision + 1 })).toBeNull();
    db.prepare(
      "UPDATE source_record_lifecycle SET state='deleted-from-brief', epoch=epoch+1, purge_state='pending' WHERE record_id=?",
    ).run(ref.recordId);
    expect(readSourceVersion(db, ref)).toBeNull();
    expect(() => db.transaction(() => captureSourceVersion(db, a.record, a.value))()).toThrow(/record-purged/);
  });

  it('an injected version insert failure rolls back the whole source transaction', () => {
    const a = deliver('a', 'original');
    const edited: StoredSource = {
      ...a.value,
      payload: { ...a.value.payload, body: 'edited' },
      normalized: { ...a.value.normalized, body: 'edited' },
    };
    db.exec(
      "CREATE TEMP TRIGGER fail_version BEFORE INSERT ON source_record_versions BEGIN SELECT RAISE(ABORT,'injected'); END",
    );
    expect(() =>
      db.transaction(() => {
        repo.write(db, a.record, edited);
        captureSourceVersion(db, a.record, edited);
      })(),
    ).toThrow(/injected/);
    expect(repo.readStored(db, a.record)?.normalized.body).toBe('original');
    // Only the version ingestion captured with the original delivery remains.
    expect(count(db, 'source_record_versions')).toBe(1);
    expect(count(db, 'source_record_lifecycle')).toBe(1);
  });

  it('capture commits only with its caller: a later failure in the same transaction discards it', () => {
    const a = deliver('a', 'original');
    const edited: StoredSource = { ...a.value, normalized: { ...a.value.normalized, body: 'edited' } };
    expect(() =>
      db.transaction(() => {
        captureSourceVersion(db, a.record, edited);
        throw new Error('caller failed after capture');
      })(),
    ).toThrow(/caller failed/);
    expect(count(db, 'source_record_versions')).toBe(1);
    expect(getCurrentSourceVersion(db, a.record.id)?.versionId).toBe(
      (db.prepare('SELECT id FROM source_record_versions').get() as { id: string }).id,
    );
  });

  it('refuses to capture outside the caller transaction', () => {
    const a = deliver('a', 'original');
    const edited: StoredSource = { ...a.value, normalized: { ...a.value.normalized, body: 'edited' } };
    expect(() => captureSourceVersion(db, a.record, edited)).toThrow(SOURCE_VERSION_TRANSACTION_REQUIRED);
    expect(count(db, 'source_record_versions')).toBe(1);
  });

  it('reads a known record without a lifecycle row as current at epoch 0, and an unknown one as null', () => {
    const a = deliver('a', 'original');
    // As a record acquired before this upgrade: no lifecycle row, no version.
    db.prepare('DELETE FROM source_record_lifecycle').run();
    db.prepare('DELETE FROM source_record_versions').run();
    const current = { state: 'current', epoch: 0, reason: null, sourceDeletedAt: null, observedAt: null };
    expect(getSourceLifecycle(db, a.record.id)).toEqual(current);
    expect(getSourceLifecycle(db, 'never-imported')).toBeNull();
    db.transaction(() => captureSourceVersion(db, a.record, a.value))();
    expect(getSourceLifecycle(db, a.record.id)).toEqual(current);
  });

  it('versions belong to the record id and outlive its account row', () => {
    const a = deliver('a', 'original');
    const ref = db.transaction(() => captureSourceVersion(db, a.record, a.value))();
    // The test repository's own table references source_records without a cascade; the
    // retained-version tables reference neither source_records nor source_accounts.
    db.prepare('DELETE FROM fixture_source WHERE record_id=?').run(ref.recordId);
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(accountId);
    expect(readSourceRecords(db, accountId, ['a']).size).toBe(0);
    expect(readSourceVersion(db, ref)?.value.normalized.body).toBe('original');
    expect(getSourceLifecycle(db, ref.recordId)?.state).toBe('current');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('suppression identity is a content-free digest of source, account key and native key', () => {
    const digest = sourceIdentityDigest('gmail', 'one', 'a');
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(sourceIdentityDigest('gmail', 'one', 'a')).toBe(digest);
    expect(sourceIdentityDigest('gmail', 'two', 'a')).not.toBe(digest);
    expect(sourceIdentityDigest('whatsapp', 'one', 'a')).not.toBe(digest);
    const columns = (db.prepare("PRAGMA table_info('source_record_suppressions')").all() as { name: string }[]).map(
      (c) => c.name,
    );
    expect(columns.sort()).toEqual(['created_at', 'identity_digest', 'source']);
  });
});

describe('migration 079', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-migration-079-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('adds the retained-record tables to a populated 078 profile without scanning its records', () => {
    const path = join(dir, 'brief.db');
    const old = openAt(path, 78);
    const account = ensureSourceAccount(old, 'gmail', 'one').id;
    old
      .prepare(
        "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES('r1',?,'a','gmail',1,'i',1,'p','live')",
      )
      .run(account);
    old.close();

    const db = open(path);
    try {
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(79);
      const tables = (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]
      ).map((t) => t.name);
      expect(tables).toEqual(expect.arrayContaining(RETAINED_TABLES));
      for (const table of RETAINED_TABLES) expect(count(db, table)).toBe(0);
      // Chat deletion removes its references through this index, never by a scan.
      const plan = db.prepare('EXPLAIN QUERY PLAN SELECT id FROM ask_source_version_refs WHERE chat_id=?').all('c') as {
        detail: string;
      }[];
      expect(plan.map((p) => p.detail).join(' ')).toMatch(/USING (COVERING )?INDEX ask_source_version_refs_chat/);
      expect(getSourceLifecycle(db, 'r1')).toEqual({
        state: 'current',
        epoch: 0,
        reason: null,
        sourceDeletedAt: null,
        observedAt: null,
      });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(count(db, 'source_records')).toBe(1);
    } finally {
      db.close();
    }
    const again = open(path);
    try {
      expect(
        (again.prepare('SELECT count(*) n FROM schema_migrations WHERE version=79').get() as { n: number }).n,
      ).toBe(1);
    } finally {
      again.close();
    }
  });
});

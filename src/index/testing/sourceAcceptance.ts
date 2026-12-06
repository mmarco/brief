// gstack-shortcut(dec-d2e4deb4-e65f-4d33-b9e2-502733f5d606): completeness 7/10; upgrade during source integration 3–7 before claiming shared-suite support for account-only repositories.
/** Reusable acceptance entry point. Future source fixtures supply only repository + payload. */
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db';
import {
  ensureSourceAccount,
  setSourceEnabled,
  beginSourceOperation,
  getSourceConnection,
} from '../../db/source/sourceAccounts';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { fingerprint } from '../../source/fingerprint';
import { sourceCheckpoint, compactSourceProgress } from '../../db/source/sourceSync';
import { ensureProjectionTarget } from '../../db/source/sourceProjection';
import { getSourceLifecycle } from '../../db/source/sourceLifecycle';
import { getCurrentSourceVersion, readSourceVersion } from '../../db/source/sourceVersions';
import { canonical } from '../../source/fingerprint';
import { SNAPSHOT_ABSENCE_REASON, SOURCE_DELETION_REASON } from '../../source/sourceDeletion';
import { SourceIngestion } from '../sourceIngestion';
import type { SourceRepository } from '../../db/source/sourceRepository';
import type { SourceEnvelope, SourceKind, SourceMutation, SourcePayload } from '../../source/contract';
export interface AcceptanceFixture {
  source: SourceKind;
  repository(db: Db): SourceRepository;
  payload(key: string, accountKey?: string): SourcePayload;
  /** Sources without a meaningful time scope exercise complete-account authority. */
  snapshotScope?: { kind: 'account' };
  /** Map shorthand test keys to a source's native key format. */
  nativeKey?: (key: string) => string;
  /** Some sources never claim deletion from a completed enumeration. */
  snapshotSupported?: boolean;
  configureAccount?: (db: Db, accountId: string, accountKey: string) => void;
  /** An acquired edit of `payload` (default: a changed title). */
  edit?: (payload: SourcePayload) => SourcePayload;
  /** The account key for the suite's two accounts, for sources that validate its form (default: the name). */
  accountKey?: (name: 'fixture' | 'other') => string;
}
const lifecycleState = (db: Db, recordId: string): string | undefined => getSourceLifecycle(db, recordId)?.state;
export function sourceAcceptanceSuite(fixture: AcceptanceFixture): void {
  describe(`source acceptance: ${fixture.source}`, () => {
    const native = (key: string): string => fixture.nativeKey?.(key) ?? key;
    const keyOf = (name: 'fixture' | 'other'): string => fixture.accountKey?.(name) ?? name;
    let db: Db,
      dir: string,
      path: string,
      account: string,
      accountKey: string,
      repo: SourceRepository,
      ingest: SourceIngestion;
    const setup = () => {
      repo = fixture.repository(db);
      ingest = new SourceIngestion(db, { [fixture.source]: repo }, { limits: { records: 100, bytes: 1000000 } });
    };
    const operation = () => {
      setSourceEnabled(db, account, true);
      return beginSourceOperation(db, account, 'main');
    };
    const event = (key = 'a', sequence = 0, terminal = false): SourceEnvelope => {
      const c = getSourceConnection(db, account);
      return {
        contractVersion: 1,
        source: fixture.source,
        accountId: account,
        streamId: 'main',
        ingestionOperationId: c.ingestion_operation_id!,
        generation: c.generation,
        batchId: `b-${sequence}`,
        sequence,
        checkpoint: { cursor: sequence },
        type: 'batch',
        terminal,
        mutations: [{ type: 'upsert', payload: fixture.payload(key, accountKey) }],
      };
    };
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'brief-source-'));
      path = join(dir, 'test.db');
      db = open(path);
      accountKey = keyOf('fixture');
      account = ensureSourceAccount(db, fixture.source, accountKey).id;
      fixture.configureAccount?.(db, account, accountKey);
      setup();
      ensureProjectionTarget(db, 'fixture', 'v1');
      operation();
    });
    afterEach(() => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    });
    it('retains identity and unchanged revision across replay, reopen and label change', () => {
      const e = event();
      const ack = ingest.accept(e, 'available');
      const before = readSourceRecords(db, account, [native('a')]).get(native('a'))!;
      db.close();
      db = open(path);
      setup();
      expect(ingest.accept(e, 'available')).toEqual(ack);
      ensureSourceAccount(db, fixture.source, keyOf('fixture'), 'Renamed');
      ingest.accept(event('a', 1), 'available');
      expect(readSourceRecords(db, account, [native('a')]).get(native('a'))).toEqual(before);
      expect(db.prepare('SELECT count(*) n FROM source_projection_work').get()).toEqual({ n: 1 });
    });
    it('recovers terminal acknowledgment but rejects unseen writes, conflicts and replaced operations', () => {
      const e = event('a', 0, true);
      const ack = ingest.accept(e, 'available');
      db.close();
      db = open(path);
      setup();
      expect(ingest.accept(e, 'available')).toEqual(ack);
      expect(() => ingest.accept(event('b', 1), 'available')).toThrow('completed-operation');
      expect(() => ingest.accept({ ...e, checkpoint: 'different' }, 'available')).toThrow('conflicting-replay');
      compactSourceProgress(db, account);
      expect(ingest.accept(e, 'available')).toEqual(ack);
      beginSourceOperation(db, account, 'main');
      expect(() => ingest.accept(e, 'available')).toThrow('stale-operation');
      compactSourceProgress(db, account);
      expect(sourceCheckpoint(db, account, 'main')).toEqual({ cursor: 0 });
      expect(() => ingest.accept(e, 'available')).toThrow();
    });
    it('isolates native keys across accounts and treats only explicit deletion as deletion', () => {
      ingest.accept(event(), 'available');
      const old = readSourceRecords(db, account, [native('a')]).get(native('a'))!;
      const first = account;
      accountKey = keyOf('other');
      account = ensureSourceAccount(db, fixture.source, accountKey).id;
      fixture.configureAccount?.(db, account, accountKey);
      operation();
      ingest.accept(event(), 'available');
      expect(readSourceRecords(db, account, [native('a')]).get(native('a'))!.id).not.toBe(old.id);
      account = first;
      accountKey = keyOf('fixture');
      const e = event('b', 1);
      ingest.accept(e, 'available');
      expect(readSourceRecords(db, account, [native('a')]).get(native('a'))!.state).toBe('live');
      ingest.accept(
        { ...event('a', 2), type: 'batch', terminal: false, mutations: [{ type: 'delete', nativeKey: native('a') }] },
        'available',
      );
      ingest.accept(
        { ...event('a', 3), type: 'batch', terminal: false, mutations: [{ type: 'delete', nativeKey: native('a') }] },
        'available',
      );
      expect(readSourceRecords(db, account, [native('a')]).get(native('a'))!.revision).toBe(2);
      ingest.accept(event('a', 4), 'available');
      expect(readSourceRecords(db, account, [native('a')]).get(native('a'))).toMatchObject({
        id: old.id,
        revision: 3,
        state: 'live',
      });
    });
    it('retains each acquired version, as the repository stores it, through explicit deletion', () => {
      const batch = (sequence: number, mutations: SourceMutation[]): SourceEnvelope => ({
        ...event('a', sequence),
        type: 'batch',
        terminal: false,
        mutations,
      });
      const original = fixture.payload('a', accountKey);
      const edited = fixture.edit?.(original) ?? ({ ...original, title: 'Edited subject' } as SourcePayload);
      const record = () => readSourceRecords(db, account, [native('a')]).get(native('a'))!;
      const asStored = (id: string) => canonical(repo.readStored(db, record()) ?? null) === id;

      ingest.accept(batch(0, [{ type: 'upsert', payload: original }]), 'available');
      const v1 = getCurrentSourceVersion(db, record().id)!;
      // The retained version is exactly the repository's typed, sanitized StoredSource.
      expect(asStored(canonical(readSourceVersion(db, v1)!.value))).toBe(true);
      ingest.accept(batch(1, [{ type: 'upsert', payload: edited }]), 'available');
      const v2 = getCurrentSourceVersion(db, record().id)!;
      expect(v2.versionId).not.toBe(v1.versionId);
      expect(asStored(canonical(readSourceVersion(db, v2)!.value))).toBe(true);
      ingest.accept(batch(2, [{ type: 'upsert', payload: edited }]), 'available');
      expect(getCurrentSourceVersion(db, record().id)).toEqual(v2);

      ingest.accept(batch(3, [{ type: 'delete', nativeKey: native('a') }]), 'available');
      ingest.accept(batch(4, [{ type: 'delete', nativeKey: native('a') }]), 'available');
      expect(record().state).toBe('deleted');
      expect(getSourceLifecycle(db, record().id)).toMatchObject({
        state: 'deleted-at-source',
        epoch: 1,
        reason: SOURCE_DELETION_REASON,
      });
      expect(canonical(readSourceVersion(db, v1)!.value)).not.toBe(canonical(readSourceVersion(db, v2)!.value));
      // Deletion keeps the repository's storage: only local purge removes it.
      expect(asStored(canonical(readSourceVersion(db, v2)!.value))).toBe(true);

      ingest.accept(batch(5, [{ type: 'upsert', payload: edited }]), 'available');
      expect(record().state).toBe('live');
      expect(getSourceLifecycle(db, record().id)).toMatchObject({ state: 'current', epoch: 2 });
      expect(getCurrentSourceVersion(db, record().id)).toEqual(v2);
    });
    it('rolls back source, projection and checkpoint/receipt failures', () => {
      for (const table of ['source_records', 'source_projection_work', 'source_checkpoints', 'source_batch_receipts']) {
        db.exec(`CREATE TEMP TRIGGER injected BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'injected'); END`);
        expect(() => ingest.accept(event(), 'available')).toThrow('injected');
        expect(readSourceRecords(db, account, [native('a')]).size).toBe(0);
        expect(sourceCheckpoint(db, account, 'main')).toBeNull();
        db.exec('DROP TRIGGER injected');
      }
      const failing = {
        ...repo,
        write: () => {
          throw new Error('source-table-failure');
        },
      };
      const bad = new SourceIngestion(db, { [fixture.source]: failing }, { limits: { records: 100, bytes: 1000000 } });
      expect(() => bad.accept(event(), 'available')).toThrow();
      expect(readSourceRecords(db, account, [native('a')]).size).toBe(0);
      ingest.accept(event(), 'available');
    });
    it('rejects sequence gaps, disconnect replay and disabled restart without touching another account', () => {
      expect(() => ingest.accept(event('a', 1), 'available')).toThrow('out-of-order');
      const e = event();
      ingest.accept(e, 'available');
      setSourceEnabled(db, account, false);
      compactSourceProgress(db, account);
      db.close();
      db = open(path);
      setup();
      expect(getSourceConnection(db, account).enabled).toBe(0);
      expect(() => ingest.accept(e, 'available')).toThrow('disabled-account');
      expect(readSourceRecords(db, account, [native('a')]).size).toBe(1);
    });
    if (fixture.snapshotSupported !== false) {
      it('preserves unseen data after interruption, requires explicit empty scoped completion', () => {
        const scope = fixture.snapshotScope ?? { kind: 'time' as const, version: 1 as const, start: 0, end: 500 };
        const outsidePayload = fixture.payload('outside', accountKey);
        ingest.accept(event(), 'available');
        ingest.accept(
          {
            ...event('outside', 1),
            type: 'batch',
            terminal: false,
            mutations: [
              {
                type: 'upsert',
                // Only a time scope needs a record outside its window.
                payload: scope.kind === 'time' ? { ...outsidePayload, timestamp: 900 } : outsidePayload,
              },
            ],
          },
          'available',
        );
        beginSourceOperation(db, account, 'main');
        const base = event();
        const begin: SourceEnvelope = {
          ...base,
          type: 'snapshot-begin',
          snapshotId: 'snap',
          scope,
          policy: repo.publicationPolicy,
        };
        ingest.accept(begin, 'available');
        expect(readSourceRecords(db, account, [native('a')]).get(native('a'))!.state).toBe('live');
        const complete: SourceEnvelope = {
          ...base,
          type: 'snapshot-complete',
          batchId: 'complete',
          sequence: 1,
          snapshotId: 'snap',
          scope,
          pageDigests: [],
          authoritative: true,
        };
        const a = readSourceRecords(db, account, [native('a')]).get(native('a'))!;
        expect(lifecycleState(db, a.id)).toBe('current');
        ingest.accept(complete, 'available');
        expect(readSourceRecords(db, account, [native('a')]).get(native('a'))!.state).toBe('deleted');
        const outside = readSourceRecords(db, account, [native('outside')]).get(native('outside'))!;
        expect(outside.state).toBe(scope.kind === 'account' ? 'deleted' : 'live');
        expect(getSourceLifecycle(db, a.id)).toMatchObject({
          state: 'deleted-at-source',
          reason: SNAPSHOT_ABSENCE_REASON,
        });
        expect(lifecycleState(db, outside.id)).toBe(scope.kind === 'account' ? 'deleted-at-source' : 'current');
        // The authoritative snapshot retained the content it no longer holds.
        expect(readSourceVersion(db, getCurrentSourceVersion(db, a.id)!)).not.toBeNull();
      });
      it('rejects missing pages/scope mismatch and permission loss without absence deletion', () => {
        ingest.accept(event(), 'available');
        beginSourceOperation(db, account, 'main');
        const base = event();
        const scope = { kind: 'account' as const };
        ingest.accept(
          { ...base, type: 'snapshot-begin', snapshotId: 'snap', scope, policy: repo.publicationPolicy },
          'available',
        );
        expect(() =>
          ingest.accept(
            {
              ...base,
              type: 'snapshot-complete',
              batchId: 'complete',
              sequence: 1,
              snapshotId: 'snap',
              scope,
              pageDigests: ['missing'],
              authoritative: true,
            },
            'available',
          ),
        ).toThrow();
        expect(readSourceRecords(db, account, [native('a')]).get(native('a'))!.state).toBe('live');
        expect(() =>
          ingest.accept(
            { ...base, type: 'snapshot-page', batchId: 'p', sequence: 1, snapshotId: 'snap', mutations: [] },
            'permission-denied',
          ),
        ).toThrow('permission-denied');
        const a = readSourceRecords(db, account, [native('a')]).get(native('a'))!;
        expect(a.state).toBe('live');
        expect(lifecycleState(db, a.id)).toBe('current');
      });
      it('publishes pages according to policy and validates their ordered digests', () => {
        const base = event();
        const scope = { kind: 'account' as const };
        ingest.accept(
          { ...base, type: 'snapshot-begin', snapshotId: 'snap', scope, policy: repo.publicationPolicy },
          'available',
        );
        const page: SourceEnvelope = {
          ...base,
          type: 'snapshot-page',
          batchId: 'p',
          sequence: 1,
          snapshotId: 'snap',
          mutations: [{ type: 'upsert', payload: fixture.payload('a', accountKey) }],
        };
        const progress = ingest.accept(page, 'available');
        expect(progress.state).toBe(repo.publicationPolicy === 'on-complete' ? 'received' : 'committed');
        expect(ingest.accept(page, 'available')).toEqual(progress);
        const complete: SourceEnvelope = {
          ...base,
          type: 'snapshot-complete',
          batchId: 'complete',
          sequence: 2,
          snapshotId: 'snap',
          scope,
          pageDigests: [fingerprint(page)],
          authoritative: true,
        };
        const ack = ingest.accept(complete, 'available');
        expect(db.prepare('SELECT status,page_digests_json FROM source_snapshot_runs WHERE id=?').get('snap')).toEqual({
          status: 'completed',
          page_digests_json: '[]',
        });
        db.close();
        db = open(path);
        setup();
        expect(ingest.accept(complete, 'available')).toEqual(ack);
        expect(readSourceRecords(db, account, [native('a')]).get(native('a'))!.state).toBe('live');
      });
    }
  });
}

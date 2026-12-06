import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index';
import { getSourceConnection, setSourceEnabled, beginSourceOperation } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { imessageRepository } from './imessage';
import {
  activateImessage,
  enabledImessageAccounts,
  finishImessageWalk,
  imessageAccounts,
  imessageCutover,
  IMESSAGE_FIXTURE_STORE,
} from './imessageAccounts';
import { imessageStoreKey } from '../../main/storage/imessageStore';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';

describe('iMessage accounts', () => {
  it('keys the default store, a dev override and the fixture as separate accounts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-imsg-store-'));
    try {
      const real = join(dir, 'chat.db');
      writeFileSync(real, '');
      const link = join(dir, 'link.db');
      // Resolve the same store through the platform's actual directory/file alias.
      if (process.platform === 'win32') {
        symlinkSync(dir, link, 'junction');
        expect(imessageStoreKey(join(link, 'chat.db'))).toBe(imessageStoreKey(real));
      } else {
        symlinkSync(real, link);
        expect(imessageStoreKey(link)).toBe(imessageStoreKey(real));
      }
      const keys = new Set([
        imessageStoreKey(real),
        imessageStoreKey(join(dir, 'other', 'chat.db')),
        imessageStoreKey(real, true),
      ]);
      expect(keys.size).toBe(3);
      expect(imessageStoreKey(real, true)).toBe(IMESSAGE_FIXTURE_STORE);
      const db = open(':memory:');
      try {
        const a = activateImessage(db, imessageStoreKey(real), 0);
        const b = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
        expect(a.id).not.toBe(b.id);
        // One store is connected at a time; the other keeps its identity, disabled.
        expect(enabledImessageAccounts(db).map((x) => x.id)).toEqual([b.id]);
        expect(imessageAccounts(db)).toHaveLength(2);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never enables from a grant; only activation does', () => {
    const db = open(':memory:');
    try {
      expect(imessageAccounts(db)).toEqual([]);
      const account = activateImessage(db, 'messages-store:/Users/me/Library/Messages/chat.db', 5);
      expect(getSourceConnection(db, account.id).enabled).toBe(1);
      expect(imessageCutover(db, account.id)).toMatchObject({ phase: 'importing', lower_bound: 5 });
      setSourceEnabled(db, account.id, false);
      expect(enabledImessageAccounts(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('keeps identities across a keep-disconnect and reimport of the same store', () => {
    const db = open(':memory:');
    try {
      const key = 'messages-store:/Users/me/Library/Messages/chat.db';
      const first = activateImessage(db, key, 0);
      const op = beginSourceOperation(db, first.id, 'imessage-v1');
      const ingest = new SourceIngestion(
        db,
        { imessage: imessageRepository },
        { limits: { records: 10, bytes: 100000 } },
      );
      ingest.accept(
        {
          contractVersion: 1,
          source: 'imessage',
          accountId: first.id,
          streamId: 'imessage-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: 'b',
          sequence: 0,
          checkpoint: null,
          type: 'batch',
          terminal: true,
          mutations: [{ type: 'upsert', payload: fixturePayload('GUID-1', 'imessage') }],
        },
        'available',
      );
      const id = readSourceRecords(db, first.id, ['GUID-1']).get('GUID-1')!.id;
      setSourceEnabled(db, first.id, false);
      const again = activateImessage(db, key, 0);
      expect(again.id).toBe(first.id);
      expect(again.generation).toBeGreaterThan(first.generation);
      expect(readSourceRecords(db, again.id, ['GUID-1']).get('GUID-1')!.id).toBe(id);
    } finally {
      db.close();
    }
  });

  it('records walk completion only for the current generation and refuses activation while cleanup is pending', () => {
    const db = open(':memory:');
    try {
      const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      expect(() => finishImessageWalk(db, a.id, a.generation - 1, 10)).toThrow('stale-generation');
      finishImessageWalk(db, a.id, a.generation, 10);
      expect(imessageCutover(db, a.id)).toMatchObject({
        phase: 'complete',
        walk_completed_at: 10,
        last_success_at: 10,
      });
      finishImessageWalk(db, a.id, a.generation, 20);
      expect(imessageCutover(db, a.id)).toMatchObject({ walk_completed_at: 10, last_success_at: 20 });
      db.prepare("UPDATE source_connections SET enabled=0,phase='deleting' WHERE account_id=?").run(a.id);
      expect(() => activateImessage(db, IMESSAGE_FIXTURE_STORE, 0)).toThrow('imessage-cleanup-pending');
    } finally {
      db.close();
    }
  });
});

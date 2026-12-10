/**
 * Apple Calendar's Disconnect: keep or delete, per calendar account. The
 * accounts are independent — unlike the one Google credential — so
 * disconnecting one must leave the others importing, and deleting one
 * account's data must leave the others' alone.
 */
import { describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../db';
import { beginSourceOperation, getSourceConnection } from '../db/source/sourceAccounts';
import { activateIcloudCalendarAccount, appleCalendarAccounts } from '../db/apple/appleCalendarAccounts';
import { appleCalendarRepository } from '../db/apple/appleCalendar';
import { removeSourceRecords, retainedSourceData } from '../db/source/sourceRetention';
import { SourceIngestion } from '../index/sourceIngestion';
import { fixturePayload } from '../index/testing/sourceFixture';
import {
  disconnectSource,
  deleteRetainedSourceData,
  replaySourceRetention,
  type RetentionPorts,
} from './sourceRetention';
import { appleCalendarNativeKey, type SourcePayloads } from '../source/contract';

type Payload = SourcePayloads['apple-calendar'];
function ingest(db: Db, accountId: string, accountKey: string, ids: string[]): void {
  const op = beginSourceOperation(db, accountId, 'test');
  new SourceIngestion(
    db,
    { 'apple-calendar': appleCalendarRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  ).accept(
    {
      contractVersion: 1,
      source: 'apple-calendar',
      accountId,
      streamId: 'test',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: `b-${accountId}`,
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: ids.map((id) => ({
        type: 'upsert' as const,
        payload: {
          ...(fixturePayload(id, 'apple-calendar') as Payload),
          accountKey,
          externalId: id,
          occurrenceKey: '1000',
          nativeKey: appleCalendarNativeKey(id, '1000'),
        },
      })),
    },
    'available',
  );
}
function ports(db: Db): RetentionPorts & { quiesced: string[] } {
  const quiesced: string[] = [];
  return {
    quiesced,
    quiesce: vi.fn(async (_s, accountId?: string) => {
      quiesced.push(accountId ?? 'all');
    }),
    release: vi.fn(async () => {}),
    deleteRecords: vi.fn(async (source, account) => {
      removeSourceRecords(db, source, account);
    }),
    cleanupFiles: vi.fn(async () => {}),
  };
}
const events = (db: Db, accountId: string): number =>
  (db.prepare('SELECT count(*) n FROM apple_calendar_events WHERE account_id=?').get(accountId) as { n: number }).n;

function setup(): {
  db: Db;
  icloud: { id: string; key: string; generation: number };
  other: { id: string; key: string; generation: number };
} {
  const db = open(':memory:');
  const icloud = activateIcloudCalendarAccount(db, 'ada@icloud.example');
  const other = activateIcloudCalendarAccount(db, 'bo@icloud.example');
  ingest(db, icloud.id, icloud.key, ['ext-1', 'ext-2']);
  ingest(db, other.id, other.key, ['ext-3']);
  return { db, icloud, other };
}

describe('Apple Calendar Disconnect', () => {
  it("keeps one account's data and leaves the other importing", async () => {
    const { db, icloud, other } = setup();
    try {
      const result = await disconnectSource(db, 'apple-calendar', 'keep', ports(db), icloud.id);
      expect(result).toEqual({ cleanup: 'complete' });
      expect(getSourceConnection(db, icloud.id).enabled).toBe(0);
      expect(
        appleCalendarAccounts(db)
          .filter((a) => getSourceConnection(db, a.id).enabled)
          .map((a) => a.id),
      ).toEqual([other.id]);
      // Keep retains every record.
      expect(events(db, icloud.id)).toBe(2);
      expect(retainedSourceData(db, 'apple-calendar')).toBe(true);
    } finally {
      db.close();
    }
  });

  it("deletes only the named account's occurrences", async () => {
    const { db, icloud, other } = setup();
    const p = ports(db);
    try {
      const result = await disconnectSource(db, 'apple-calendar', 'delete', p, icloud.id);
      expect(result.cleanup).toBe('complete');
      expect(p.quiesced).toEqual([icloud.id]);
      expect(events(db, icloud.id)).toBe(0);
      expect(events(db, other.id)).toBe(1);
      expect(getSourceConnection(db, icloud.id).phase).toBe('idle');
      // Its checkpoints and calendar list are gone; the other account's stay.
      expect(
        (
          db.prepare('SELECT count(*) n FROM apple_calendar_account_state WHERE account_id=?').get(icloud.id) as {
            n: number;
          }
        ).n,
      ).toBe(0);
    } finally {
      db.close();
    }
  });

  it('deletes every account when none is named', async () => {
    const { db } = setup();
    try {
      await disconnectSource(db, 'apple-calendar', 'delete', ports(db));
      expect(retainedSourceData(db, 'apple-calendar')).toBe(false);
    } finally {
      db.close();
    }
  });

  it('deletes retained data later, for one account alone, without reconnecting', async () => {
    const { db, icloud, other } = setup();
    try {
      await disconnectSource(db, 'apple-calendar', 'keep', ports(db), icloud.id);
      await deleteRetainedSourceData(db, 'apple-calendar', ports(db), icloud.id);
      // Every disconnected account's data goes; the enabled one keeps importing.
      expect(events(db, icloud.id)).toBe(0);
      expect(events(db, other.id)).toBe(1);
      expect(
        appleCalendarAccounts(db)
          .filter((a) => getSourceConnection(db, a.id).enabled)
          .map((a) => a.id),
      ).toEqual([other.id]);
    } finally {
      db.close();
    }
  });

  it('resumes an interrupted deletion at the next launch', async () => {
    const { db, icloud } = setup();
    const failing = {
      ...ports(db),
      cleanupFiles: vi.fn(async () => {
        throw new Error('file-cleanup-pending');
      }),
    };
    try {
      const result = await disconnectSource(db, 'apple-calendar', 'delete', failing, icloud.id);
      expect(result.cleanup).toBe('pending');
      expect(getSourceConnection(db, icloud.id).phase).toBe('deleting');

      const replayed = await replaySourceRetention(db, ports(db));
      expect(replayed['apple-calendar'].cleanup).toBe('complete');
      expect(getSourceConnection(db, icloud.id).phase).toBe('idle');
      expect(events(db, icloud.id)).toBe(0);
    } finally {
      db.close();
    }
  });

  it('refuses to delete without an explicit choice', async () => {
    const { db, icloud } = setup();
    try {
      await expect(disconnectSource(db, 'apple-calendar', undefined, ports(db), icloud.id)).rejects.toThrow(
        'retention-choice-required',
      );
      await expect(disconnectSource(db, 'apple-calendar', 'yes please', ports(db), icloud.id)).rejects.toThrow(
        'retention-choice-required',
      );
      expect(events(db, icloud.id)).toBe(2);
      expect(getSourceConnection(db, icloud.id).enabled).toBe(1);
    } finally {
      db.close();
    }
  });

  it('leaves saved chats alone in both modes (D50)', async () => {
    const { db } = setup();
    try {
      db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved',1,1)").run();
      db.prepare(
        `INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at)
        VALUES('m','saved',NULL,0,'user','What did we decide?','complete',1,1)`,
      ).run();
      await disconnectSource(db, 'apple-calendar', 'delete', ports(db));
      expect(db.prepare("SELECT title FROM chats WHERE id='saved'").get()).toEqual({ title: 'Saved' });
      expect((db.prepare('SELECT count(*) n FROM chat_messages').get() as { n: number }).n).toBe(1);
    } finally {
      db.close();
    }
  });
});

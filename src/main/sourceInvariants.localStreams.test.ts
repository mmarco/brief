/**
 * Per-source invariants for the two local-stream drivers (iMessage, Apple
 * Calendar), pinned before the refactor that moves them into source modules
 * (refactor-reliability-foundation task 11.5):
 *
 *   (A) an EMPTY walk over already-stored records deletes and marks nothing;
 *   (B) a PARTIAL walk (the source fails after a committed page) deletes and
 *       marks nothing, rejects, and keeps the committed checkpoint;
 *   (C) an abort AFTER a committed page keeps that page's records and its
 *       checkpoint.
 *
 * Apple Calendar A, B and D and iMessage D are covered in the drivers' own
 * test files; this file adds iMessage A, B, C and Apple Calendar C.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { open, type Db } from '../db';
import { activateImessage, IMESSAGE_FIXTURE_STORE, type ImessageSourceAccount } from '../db/imessage/imessageAccounts';
import { activateIcloudCalendarAccount, appleCalendarAccountState } from '../db/apple/appleCalendarAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { ImsgClient } from '../connectors/imessage/imsg-client';
import { createImessageFixture } from '../connectors/imessage/test-fixtures';
import { IMESSAGE_SOURCE_STREAM, IMESSAGE_RECONCILE_STREAM } from '../connectors/imessage/source-connector';
import {
  createFakeIcloudCalendar,
  FAKE_ICLOUD_ADDRESS,
  fakeEvent,
} from '../connectors/apple-calendar/testing/fakeIcloudCalendar';
import {
  APPLE_CALENDAR_STREAM,
  PAST_WINDOW_MS,
  SLICE_MS,
  parseAppleCalendarCheckpoint,
} from '../connectors/apple-calendar/source-connector';
import type { JsonValue } from '../source/contract';
import { runImessageSource, type ImessageDriverOptions } from './imessageSourceDriver';
import { runAppleCalendarSource } from './appleCalendarSourceDriver';

const DAY = 86_400_000;
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
/** Every record's identity, state and revision: a delete, a tombstone or a re-publish changes it. */
const recordsOf = (db: Db, accountId: string): Array<{ id: string; state: string; revision: number }> =>
  db.prepare('SELECT id,state,revision FROM source_records WHERE account_id=? ORDER BY id').all(accountId) as never;
const liveRecords = (db: Db, accountId: string): number =>
  count(db, "SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", accountId);

const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

// ─── iMessage ────────────────────────────────────────────────────────────────

const IM_NOW = Date.parse('2026-09-19T12:00:00.000Z');

function imessageSetup() {
  const db = open(':memory:');
  dbs.push(db);
  const account: ImessageSourceAccount = activateImessage(db, IMESSAGE_FIXTURE_STORE, IM_NOW - 365 * DAY);
  const fixture = createImessageFixture({ now: IM_NOW });
  const client = new ImsgClient({
    binaryPath: '/unused',
    capabilities: ['read'] as const,
    spawnFn: fixture.spawnFn,
    dbPath: '/fixture/chat.db',
    respawn: false,
    stderr: () => {},
  });
  /** Set to make the Nth messages.history request of the next run fail like a dying helper. */
  const failure = { onHistoryCall: 0 };
  let historyCalls = 0;
  const source = {
    request: async (method: string, params?: unknown): Promise<unknown> => {
      if (method === 'messages.history' && failure.onHistoryCall > 0 && ++historyCalls === failure.onHistoryCall)
        throw new Error('helper failed mid-walk');
      return client.request(method, params);
    },
  };
  const run = (o: Partial<ImessageDriverOptions> = {}) => {
    historyCalls = 0;
    return runImessageSource(db, source, account, {
      region: 'US',
      signal: new AbortController().signal,
      now: () => IM_NOW,
      days: 365,
      ...o,
    });
  };
  const messages = (): number => count(db, 'SELECT count(*) n FROM imessage_messages WHERE account_id=?', account.id);
  return { db, account, fixture, failure, run, messages };
}

describe('iMessage source invariants', () => {
  it('(A) an empty source deletes and marks nothing that is already stored', async () => {
    const t = imessageSetup();
    await t.run();
    const stored = t.messages();
    expect(stored).toBeGreaterThan(0);
    const before = recordsOf(t.db, t.account.id);

    // The WHOLE source answers empty: no chats, no history.
    t.fixture.server.corpus.chats.length = 0;
    t.fixture.server.corpus.history.clear();

    // A catch-up, a full selected-window reconciliation and a fresh walk
    // (the window widened) all complete over nothing.
    expect((await t.run()).walkComplete).toBe(true);
    await t.run({ reconcile: true });
    expect(sourceCheckpoint(t.db, t.account.id, IMESSAGE_RECONCILE_STREAM)).toMatchObject({ phase: 'done' });
    expect((await t.run({ days: 730 })).walkComplete).toBe(true);

    expect(t.messages()).toBe(stored);
    expect(liveRecords(t.db, t.account.id)).toBe(stored);
    expect(recordsOf(t.db, t.account.id)).toEqual(before);
  });

  it('(B) a walk the source fails midway deletes and marks nothing, rejects and keeps its committed checkpoint', async () => {
    const t = imessageSetup();
    await t.run({ pageSize: 5 });
    const stored = t.messages();
    const before = recordsOf(t.db, t.account.id);

    // Catch-up re-reads only chats active since their tip (stop-unchanged-source-rewrites D2), so four chats report a
    // last message after their tip; the catch-up re-reads them and the helper dies on its third page.
    for (const chat of t.fixture.server.corpus.chats)
      if ([1, 2, 3, 5].includes(chat.id)) chat.last_message_at = new Date(IM_NOW).toISOString();
    t.failure.onHistoryCall = 3;
    let committedPages = 0;
    let lastCommitted: JsonValue = null;
    await expect(
      t.run({
        pageSize: 5,
        afterAccept: async (e, committed) => {
          if (!committed) return;
          if (e.type === 'batch' && e.mutations.length > 0) committedPages++;
          lastCommitted = sourceCheckpoint(t.db, t.account.id, IMESSAGE_SOURCE_STREAM);
        },
      }),
    ).rejects.toThrow('helper failed mid-walk');

    expect(committedPages).toBeGreaterThanOrEqual(1);
    const checkpoint = sourceCheckpoint(t.db, t.account.id, IMESSAGE_SOURCE_STREAM);
    expect(checkpoint).not.toBeNull();
    expect(checkpoint).toEqual(lastCommitted);
    expect(checkpoint).toMatchObject({ phase: 'catchup' });
    expect(t.messages()).toBe(stored);
    expect(liveRecords(t.db, t.account.id)).toBe(stored);
    expect(recordsOf(t.db, t.account.id)).toEqual(before);
  });

  it("(C) an abort after a committed page keeps that page's records and its checkpoint", async () => {
    const t = imessageSetup();
    const abort = new AbortController();
    const committedGuids = new Set<string>();
    let pages = 0;
    let atAbort: JsonValue = null;
    await expect(
      t.run({
        pageSize: 5,
        signal: abort.signal,
        afterAccept: async (e, committed) => {
          if (!committed || e.type !== 'batch' || e.mutations.length === 0) return;
          for (const m of e.mutations)
            if (m.type === 'upsert') committedGuids.add(String((m.payload as { nativeKey: unknown }).nativeKey));
          if (++pages === 2) {
            atAbort = sourceCheckpoint(t.db, t.account.id, IMESSAGE_SOURCE_STREAM);
            abort.abort();
          }
        },
      }),
    ).rejects.toThrow();

    expect(pages).toBe(2);
    expect(committedGuids.size).toBeGreaterThan(0);
    // Exactly the committed pages' messages are stored, all live.
    expect(t.messages()).toBe(committedGuids.size);
    expect(liveRecords(t.db, t.account.id)).toBe(committedGuids.size);
    // The checkpoint is the one committed with the second page, past the start.
    const checkpoint = sourceCheckpoint(t.db, t.account.id, IMESSAGE_SOURCE_STREAM);
    expect(atAbort).not.toBeNull();
    expect(checkpoint).toEqual(atAbort);
    const cp = checkpoint as { phase: string; chatAfter: number; chat: unknown };
    expect(cp.phase).toBe('walk');
    expect(cp.chatAfter > -1 || cp.chat !== null).toBe(true);
  });
});

// ─── Apple Calendar ──────────────────────────────────────────────────────────

const CAL_NOW = Date.UTC(2026, 5, 1, 12, 0, 0);

describe('Apple Calendar source invariants', () => {
  it("(C) an abort after a committed slice keeps that slice's records and its checkpoint", async () => {
    const db = open(':memory:');
    dbs.push(db);
    const account = activateIcloudCalendarAccount(db, FAKE_ICLOUD_ADDRESS);
    const client = createFakeIcloudCalendar({
      events: [
        fakeEvent({ externalId: 'first-slice', startMs: CAL_NOW - PAST_WINDOW_MS + 1000 }),
        fakeEvent({ externalId: 'second-slice', startMs: CAL_NOW - PAST_WINDOW_MS + SLICE_MS + 1000 }),
        fakeEvent({ externalId: 'later', startMs: CAL_NOW + DAY }),
      ],
    });
    const abort = new AbortController();
    let atAbort: JsonValue = null;
    await expect(
      runAppleCalendarSource(db, account, {
        client,
        workDomains: [],
        signal: abort.signal,
        now: () => CAL_NOW,
        newWalkId: () => 'walk-1',
        log: () => {},
        afterAccept: async (_e, committed) => {
          // Abort (not throw) once the third slice has committed.
          if (committed && client.reads.length >= 3 && atAbort === null) {
            atAbort = sourceCheckpoint(db, account.id, APPLE_CALENDAR_STREAM);
            abort.abort();
          }
        },
      }),
    ).rejects.toThrow();

    const checkpoint = sourceCheckpoint(db, account.id, APPLE_CALENDAR_STREAM);
    expect(atAbort).not.toBeNull();
    expect(checkpoint).toEqual(atAbort);
    const cp = parseAppleCalendarCheckpoint(checkpoint)!;
    expect(cp).toMatchObject({ walkId: 'walk-1', slicesDone: 3, sawEvents: true });
    expect(cp.sliceStart).toBeLessThan(cp.upper);
    // The committed slices' occurrences are kept, live and unmarked; nothing past them was read.
    expect(db.prepare('SELECT external_id,removed_at FROM apple_calendar_events ORDER BY external_id').all()).toEqual([
      { external_id: 'first-slice', removed_at: null },
      { external_id: 'second-slice', removed_at: null },
    ]);
    expect(liveRecords(db, account.id)).toBe(2);
    expect(client.reads).toHaveLength(3);
    expect(appleCalendarAccountState(db, account.id).first_walk_complete).toBe(0);
  });
});

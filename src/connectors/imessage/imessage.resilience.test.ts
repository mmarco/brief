/**
 * iMessage in the item resilience suite (make-source-imports-resilient 15.3, D13). The real driver
 * (`runImessageSource`), the real connector and the real `ImsgClient` read a fake `imsg` helper (the in-process
 * fixture of `test-fixtures.ts`), and the real ingestion commits to a database in a temporary folder, with the suite's
 * clock.
 *
 * The fixture holds 42 messages in the 365-day window. The faults:
 * - `bad-item`: 1 row of chat 2 has a text that is not a string. It is set aside as 1 message.
 * - `dead-item`: 1 row of chat 2 has a date that never reads. The helper gives no per-message read that can stay
 *   silent, so a row that never comes in a usable form is the message that the helper never gives.
 * - `dead-container`: chat 2's history never answers. The chat is set aside, and the walk completes.
 * - `bad-page`: after a first good run, the chat list is not a list. The source stops (iMessage has no browser
 *   account), and every held message stays.
 * - `item-returns`: the row of `bad-item`, healed before the second run.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db';
import {
  activateImessage,
  IMESSAGE_FIXTURE_STORE,
  type ImessageSourceAccount,
} from '../../db/imessage/imessageAccounts';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
} from '../../index/testing/sourceItemResilience';
import { runImessageSource } from '../../main/imessageSourceDriver';
import { safeSyncError } from '../../main/sourceSyncErrors';
import { ImsgClient, ImsgTimeoutError } from './imsg-client';
import { createImessageFixture, type ImessageFixture } from './test-fixtures';

const DAY = 86_400_000;
/** The fixture's messages inside the 365-day window (see `imessageSourceDriver.test.ts`). */
const IN_WINDOW = 42;
/** The chat that the faults touch: 2 messages, newest first. */
const FAULTY_CHAT = 2;
const FAULTY_MESSAGE = 'FX-BBBB-0001';
const START = Date.UTC(2026, 0, 1);

interface Run {
  dir: string;
  db: Db;
  account: ImessageSourceAccount;
  fixture: ImessageFixture;
  client: ImsgClient<'read'>;
  requests: Array<{ method: string; params: Record<string, unknown> }>;
  run(o?: {
    pageSize?: number;
    maxCommittedPages?: number;
  }): Promise<{ state: 'completed' | 'yielded' | 'failed'; errorCode?: string }>;
  close(): void;
}

/** 1 account on the fake helper, with the suite's clock. */
function imessageRun(clock: ResilienceClock): Run {
  const dir = mkdtempSync(join(tmpdir(), 'brief-imessage-resilience-'));
  const db = open(join(dir, 'db'));
  const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, clock.now() - 365 * DAY);
  const fixture = createImessageFixture({ now: clock.now() });
  const client = new ImsgClient({
    binaryPath: '/unused',
    capabilities: ['read'] as const,
    spawnFn: fixture.spawnFn,
    dbPath: '/fixture/chat.db',
    respawn: false,
    restartAfterTimeout: true,
    requestTimeoutMs: 40,
    stderr: () => {},
  });
  const requests: Run['requests'] = [];
  const recording = {
    request: (method: string, params?: unknown) => {
      requests.push({ method, params: params as Record<string, unknown> });
      return client.request(method, params);
    },
  };
  return {
    dir,
    db,
    account,
    fixture,
    client,
    requests,
    async run(o = {}) {
      try {
        const result = await runImessageSource(db, recording, account, {
          region: 'US',
          signal: new AbortController().signal,
          now: () => clock.now(),
          days: 365,
          ...o,
        });
        return { state: result.yielded ? 'yielded' : 'completed' };
      } catch (error) {
        return { state: 'failed', errorCode: safeSyncError(error).code };
      }
    },
    close() {
      void client.kill();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A row of the faulty chat, to change in place. */
function faultyRow(f: ImessageFixture, guid = FAULTY_MESSAGE): Record<string, unknown> {
  return f.server.corpus.history.get(FAULTY_CHAT)!.find((m) => m.guid === guid)!;
}

/** A date that the fixture still filters by, and that Brief cannot read: a space for the `T`. */
function unreadableDate(row: Record<string, unknown>): void {
  row.created_at = (row.created_at as string).replace('T', ' ');
}

function setAsideRows(db: Db): Array<{ kind: string; key: string; code: string }> {
  return (
    db.prepare('SELECT kind,item_key,reason_code FROM source_set_aside_items ORDER BY kind,item_key').all() as Array<{
      kind: string;
      item_key: string;
      reason_code: string;
    }>
  ).map((r) => ({ kind: r.kind, key: r.item_key, code: r.reason_code }));
}

function liveRecords(db: Db): number {
  return (db.prepare("SELECT count(*) n FROM source_records WHERE state='live'").get() as { n: number }).n;
}

sourceItemResilienceSuite({
  source: 'imessage',
  containers: true,
  pageStop: { scope: 'source', reason: 'iMessage has no browser account: its account is the 1 Messages store' },
  optional: {
    // The row's date never reads: the due read of the chat from the row before it sets it aside again.
    'item-still-fails': {
      async setup(clock) {
        const s = imessageRun(clock);
        unreadableDate(faultyRow(s.fixture));
        return {
          db: s.db,
          accountId: s.account.id,
          run: () => s.run(),
          close: () => s.close(),
          expected: { stored: IN_WINDOW - 1, kind: 'message' },
        };
      },
    },
    'held-refresh-fails': {
      none: 'a later run reads a chat from the last row that it read: no held message is read again',
    },
  },
  async setup(fault: ResilienceFault, clock: ResilienceClock) {
    const s = imessageRun(clock);
    let heal: (() => void) | undefined;
    if (fault === 'bad-item' || fault === 'item-returns') {
      const row = faultyRow(s.fixture);
      const text = row.text;
      row.text = 42;
      heal = () => {
        row.text = text;
      };
    } else if (fault === 'dead-item') unreadableDate(faultyRow(s.fixture));
    else if (fault === 'dead-container') s.fixture.server.faults.silentChats.add(FAULTY_CHAT);
    else {
      // A first good run holds every message; then the list has another form.
      expect(await s.run()).toEqual({ state: 'completed' });
      s.fixture.server.faults.chatListForm = true;
    }
    return {
      db: s.db,
      accountId: s.account.id,
      run: () => s.run(),
      ...(heal ? { heal } : {}),
      close: () => s.close(),
      expected: {
        stored: fault === 'bad-page' ? IN_WINDOW : fault === 'dead-container' ? IN_WINDOW - 2 : IN_WINDOW - 1,
        kind: 'message',
        containerKind: 'chat',
      },
    };
  },
});

describe('iMessage item faults (make-source-imports-resilient 15.3)', () => {
  let time = START;
  const clock: ResilienceClock = { now: () => time };
  const open: Run[] = [];
  const setup = (): Run => {
    time = START;
    const s = imessageRun(clock);
    open.push(s);
    return s;
  };
  afterEach(() => {
    for (const s of open.splice(0)) s.close();
  });
  const histories = (s: Run, chat: number) =>
    s.requests.filter((r) => r.method === 'messages.history' && r.params.chat_id === chat);

  it('sets 1 bad entry of the chat list aside as its chat, and reads the other chats', async () => {
    const s = setup();
    const entry = s.fixture.server.corpus.chats.find((c) => c.id === FAULTY_CHAT)!;
    entry.guid = 7 as unknown as string;
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(setAsideRows(s.db)).toEqual([{ kind: 'chat', key: '2', code: 'imessage-chat-unreadable' }]);
    expect(liveRecords(s.db)).toBe(IN_WINDOW - 2);
    // The next run does not set it aside again before it is due.
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(s.db.prepare('SELECT tries FROM source_set_aside_items').pluck().get()).toBe(1);
  });

  it('reads a set-aside chat again from the start of its window when it is due, and restores it', async () => {
    const s = setup();
    s.fixture.server.faults.silentChats.add(FAULTY_CHAT);
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(setAsideRows(s.db)).toEqual([{ kind: 'chat', key: '2', code: 'imessage-chat-unavailable' }]);
    // Before it is due, the walk does not read it.
    s.fixture.server.faults.silentChats.delete(FAULTY_CHAT);
    s.requests.length = 0;
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(histories(s, FAULTY_CHAT)).toEqual([]);
    time += SET_ASIDE_MAX_WAIT_MS + 1;
    s.requests.length = 0;
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(histories(s, FAULTY_CHAT).map((r) => r.params.start)).toEqual([new Date(START - 365 * DAY).toISOString()]);
    expect(setAsideRows(s.db)).toEqual([]);
    expect(liveRecords(s.db)).toBe(IN_WINDOW);
  });

  it('reads a due message again from the readable row before it, and restores it', async () => {
    const s = setup();
    // The older row of chat 2 is bad; the newer one is before it in the page.
    const row = faultyRow(s.fixture, 'FX-BBBB-0001');
    row.text = 42;
    expect(await s.run()).toEqual({ state: 'completed' });
    const newer = Date.parse(faultyRow(s.fixture, 'FX-BBBB-0002').created_at as string);
    expect(
      s.db.prepare('SELECT item_key,container_key FROM source_set_aside_items').get() as Record<string, string>,
    ).toEqual({ item_key: 'FX-BBBB-0001', container_key: `2:${newer + 1}` });
    row.text = 'healed';
    time += SET_ASIDE_MAX_WAIT_MS + 1;
    s.requests.length = 0;
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(histories(s, FAULTY_CHAT)[0]!.params.end).toBe(new Date(newer + 1).toISOString());
    expect(setAsideRows(s.db)).toEqual([]);
    expect(liveRecords(s.db)).toBe(IN_WINDOW);
  });

  it('lets a due message that is gone from its chat leave the list, and deletes nothing', async () => {
    const s = setup();
    faultyRow(s.fixture).text = 42;
    expect(await s.run()).toEqual({ state: 'completed' });
    const history = s.fixture.server.corpus.history.get(FAULTY_CHAT)!;
    history.splice(history.indexOf(faultyRow(s.fixture) as never), 1);
    time += SET_ASIDE_MAX_WAIT_MS + 1;
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(setAsideRows(s.db)).toEqual([]);
    expect(liveRecords(s.db)).toBe(IN_WINDOW - 1);
  });

  it('never moves a chat past a row that it did not read: a bad oldest row of a full page is read again', async () => {
    const s = setup();
    // Chat 5 has 12 messages; with pages of 5, the oldest row of the first page is its 5th row.
    const long = s.fixture.server.corpus.history.get(5)!;
    unreadableDate(long[4]!);
    expect(await s.run({ pageSize: 5 })).toEqual({ state: 'completed' });
    const reads = histories(s, 5);
    // The second page starts at the oldest readable row of the first (its 4th row), so the bad 5th row and every row
    // after it are read.
    expect(reads[1]!.params.end).toBe(new Date(Date.parse(long[3]!.created_at as string) + 1).toISOString());
    expect(liveRecords(s.db)).toBe(IN_WINDOW - 1);
    expect(setAsideRows(s.db)).toEqual([{ kind: 'message', key: long[4]!.guid, code: 'imessage-invalid-date' }]);
  });

  it('sets a chat aside, and keeps nothing of its page, when its rows come in another order', async () => {
    const s = setup();
    const long = s.fixture.server.corpus.history.get(5)!;
    [long[1], long[2]] = [long[2]!, long[1]!];
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(setAsideRows(s.db)).toEqual([{ kind: 'chat', key: '5', code: 'imessage-chat-unreadable' }]);
    expect(liveRecords(s.db)).toBe(IN_WINDOW - 12);
  });

  it('ends the run as a helper outage after 5 silent chats in a row, and sets none aside', async () => {
    const s = setup();
    for (const chat of [1, 2, 3, 4, 5]) s.fixture.server.faults.silentChats.add(chat);
    expect(await s.run()).toEqual({ state: 'failed', errorCode: 'imessage-unavailable' });
    expect(setAsideRows(s.db)).toEqual([]);
  });

  it('ends the run as a helper outage when the helper answers no chat list after a deadline', async () => {
    const s = setup();
    s.fixture.server.faults.silentChats.add(FAULTY_CHAT);
    const request = s.client.request.bind(s.client);
    let silent = false;
    s.client.request = (method: string, params?: unknown) => {
      if (method === 'messages.history' && (params as { chat_id: number }).chat_id === FAULTY_CHAT) silent = true;
      return silent && method === 'chats.list'
        ? Promise.reject(new ImsgTimeoutError(method, 40))
        : request(method, params);
    };
    expect(await s.run()).toEqual({ state: 'failed', errorCode: 'imessage-unavailable' });
    expect(setAsideRows(s.db)).toEqual([]);
  });

  it('stops the source with "needs an update" when most rows of a run have another form, and sets none aside', async () => {
    const s = setup();
    // The 12 rows of chat 5 fail on 1 page, after 10 good rows: nothing of that page is committed.
    for (const row of s.fixture.server.corpus.history.get(5)!) (row as Record<string, unknown>).text = 42;
    expect(await s.run()).toEqual({ state: 'failed', errorCode: 'needs-update' });
    expect(setAsideRows(s.db)).toEqual([]);
  });

  /** `n` more rows in chat 5, older than its own, each with its own guid. */
  const moreRows = (s: Run, n: number): Array<Record<string, unknown>> => {
    const history = s.fixture.server.corpus.history.get(5)! as Array<Record<string, unknown>>;
    const oldest = Date.parse(history.at(-1)!.created_at as string);
    const rows = Array.from({ length: n }, (_, i) => ({
      ...history.at(-1)!,
      id: 9000 + i,
      guid: `FX-MORE-${String(i).padStart(4, '0')}`,
      created_at: new Date(oldest - (i + 1) * 60_000).toISOString(),
    }));
    history.push(...rows);
    return rows;
  };

  // Value: protects=a few odd rows of a long chat do not stop the source; fails_when=the tally counts only the odd
  // rows; why_new=review M1; seam=ImessageSourceConnector.backfill
  it('keeps the source going when 4 of 50 rows of a chat have another form', async () => {
    const s = setup();
    const rows = moreRows(s, 38);
    for (const row of rows.slice(0, 4)) row.text = 42;
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(setAsideRows(s.db).map((r) => r.code)).toEqual(Array(4).fill('imessage-invalid-row'));
    expect(liveRecords(s.db)).toBe(IN_WINDOW + 34);
  });

  // Value: protects=a few odd entries of a long chat list do not stop the source; fails_when=the tally counts only the
  // odd entries; why_new=review M1; seam=ImessageSourceConnector.backfill
  it('keeps the source going when 4 of 50 entries of the chat list have another form', async () => {
    const s = setup();
    const chats = s.fixture.server.corpus.chats;
    const template = chats.find((c) => c.id === FAULTY_CHAT)!;
    for (let i = 0; i < 50 - chats.length; i++)
      chats.push({ ...template, id: 100 + i, guid: `iMessage;-;more-${i}@example.com` });
    for (const entry of chats.slice(-4)) entry.guid = 7 as unknown as string;
    expect(await s.run()).toEqual({ state: 'completed' });
    expect(setAsideRows(s.db).map((r) => r.code)).toEqual(Array(4).fill('imessage-chat-unreadable'));
  });

  // Value: protects=a row or a chat entry with no id that the helper gives again keeps 1 row; fails_when=its key names
  // its page bounds and its place, which change with the page size and with the chats before it; why_new=review S5;
  // seam=ImessageSourceConnector.backfill
  it('gives a row and a chat entry with no id the same set-aside key at each read', async () => {
    const keys = async (o: { pageSize?: number; chatBefore?: boolean }): Promise<string[]> => {
      const s = setup();
      const history = s.fixture.server.corpus.history.get(5)! as Array<Record<string, unknown>>;
      delete history[6]!.guid;
      history[6]!.text = 42;
      const chats = s.fixture.server.corpus.chats;
      const bad = { ...chats.find((c) => c.id === FAULTY_CHAT)!, id: 'x' as unknown as number };
      if (o.chatBefore)
        chats.unshift({ ...chats.find((c) => c.id === FAULTY_CHAT)!, id: 77, guid: 'iMessage;-;new@x' });
      chats.push(bad);
      await s.run(o.pageSize ? { pageSize: o.pageSize } : {});
      return setAsideRows(s.db)
        .filter((r) => r.key.startsWith('page:'))
        .map((r) => r.key);
    };
    const first = await keys({});
    expect(first).toHaveLength(2);
    expect(await keys({ pageSize: 5, chatBefore: true })).toEqual(first);
  });

  // Value: protects=a due chat that a run does not reach keeps its turn; fails_when=the run takes every due item at
  // its start, which moves its next try, also for a chat that a page budget leaves for a later run; why_new=review S6;
  // seam=ImessageSourceConnector.backfill
  it('does not take a due chat that the run does not reach', async () => {
    const s = setup();
    s.fixture.server.faults.silentChats.add(2);
    s.fixture.server.faults.silentChats.add(3);
    expect(await s.run()).toEqual({ state: 'completed' });
    const nextTry = (key: string) =>
      s.db.prepare("SELECT next_try_at FROM source_set_aside_items WHERE kind='chat' AND item_key=?").pluck().get(key);
    const before = nextTry('3');
    s.fixture.server.faults.silentChats.clear();
    time += SET_ASIDE_MAX_WAIT_MS + 1;
    // The page budget ends the run after the retry of chat 2.
    expect(await s.run({ maxCommittedPages: 1 })).toEqual({ state: 'yielded' });
    expect(nextTry('2')).toBeUndefined();
    expect(nextTry('3')).toBe(before);
  });
});

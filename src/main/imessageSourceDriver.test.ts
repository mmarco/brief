import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../db';
import {
  activateImessage,
  imessageCutover,
  IMESSAGE_FIXTURE_STORE,
  type ImessageSourceAccount,
} from '../db/imessage/imessageAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setSourceEnabled } from '../db/source/sourceAccounts';
import { ImsgClient, ImsgRpcError, ImsgProcessError, ImsgTimeoutError } from '../connectors/imessage/imsg-client';
import { createImessageFixture, type ImsgFixtureOptions } from '../connectors/imessage/test-fixtures';
import {
  IMESSAGE_SOURCE_STREAM,
  IMESSAGE_RECONCILE_STREAM,
  CHATS_LIST_LIMIT,
} from '../connectors/imessage/source-connector';
import { runImessageSource, type ImessageDriverOptions } from './imessageSourceDriver';

const NOW = Date.parse('2026-09-19T12:00:00.000Z');
const HOUR = 3_600_000,
  DAY = 24 * HOUR;
/** The default corpus inside a 365-day window: chats 1–5 plus 20 fillers; the 800-day-old chat is outside. */
const DEFAULT_IN_WINDOW = 3 + 2 + 4 + 1 + 12 + 20;

interface Setup {
  dir: string;
  db: Db;
  account: ImessageSourceAccount;
  fixture: ReturnType<typeof createImessageFixture>;
  unsupportedReadRefresh?: boolean;
  requests: Array<{ method: string; params: Record<string, unknown> }>;
  run(o?: Partial<ImessageDriverOptions>): ReturnType<typeof runImessageSource>;
}
const open_: Setup[] = [];
function setup(options: ImsgFixtureOptions = {}, clientOptions: { requestTimeoutMs?: number } = {}): Setup {
  const dir = mkdtempSync(join(tmpdir(), 'brief-imessage-driver-'));
  const db = open(join(dir, 'db'));
  const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, NOW - 365 * DAY);
  const fixture = createImessageFixture({ now: NOW, ...options });
  const requests: Setup['requests'] = [];
  const client = new ImsgClient({
    binaryPath: '/unused',
    capabilities: ['read'] as const,
    spawnFn: fixture.spawnFn,
    dbPath: '/fixture/chat.db',
    respawn: false,
    stderr: () => {},
    ...clientOptions,
  });
  const recording = {
    request: (method: string, params?: unknown) => {
      requests.push({ method, params: params as Record<string, unknown> });
      if (s.unsupportedReadRefresh && method === 'messages.after')
        throw new ImsgRpcError(-32601, 'Method not found', method);
      return client.request(method, params);
    },
  };
  const s: Setup = {
    dir,
    db,
    account,
    fixture,
    requests,
    run: (o = {}) =>
      runImessageSource(db, recording, account, {
        region: 'US',
        signal: new AbortController().signal,
        now: () => NOW,
        days: 365,
        ...o,
      }),
  };
  open_.push(s);
  return s;
}
afterEach(() => {
  for (const s of open_.splice(0)) {
    s.db.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});
const iso = (ms: number): string => new Date(ms).toISOString();
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const messages = (db: Db): number => count(db, 'SELECT count(*) n FROM imessage_messages');

describe('iMessage walk', () => {
  it('keeps a recent range in the read budget when resuming older ranges', async () => {
    const s = setup();
    await s.run();
    const check = async () => {
      s.requests.length = 0;
      await s.run();
      return s.requests.filter((r) => r.method === 'messages.after').map((r) => r.params.since_rowid);
    };
    const first = await check();
    const second = await check();
    expect(first.length).toBeGreaterThan(0);
    expect(second[0]).toBe(first[0]);
    expect(second.length).toBeLessThanOrEqual(4);
  });
  it('refreshes a quiet incoming GUID without a new body revision or a local choice', async () => {
    const s = setup();
    const message = s.fixture.server.corpus.history.get(2)!.find((m) => !m.is_from_me)!;
    Object.assign(message, { is_read: false });
    await s.run();
    const state = () =>
      s.db
        .prepare(
          'SELECT o.read,r.revision FROM source_records r JOIN chat_read_observations o ON r.id=o.record_id WHERE r.native_key=?',
        )
        .get(message.guid);
    expect(state()).toEqual({ read: 0, revision: 1 });
    Object.assign(message, { is_read: true });
    // The first four ranges cover newer chats. The next check resumes below them.
    await s.run({ now: () => NOW + 60000 });
    expect(s.requests.filter((r) => r.method === 'messages.after')).toHaveLength(4);
    await s.run({ now: () => NOW + 120000 });
    expect(state()).toEqual({ read: 1, revision: 1 });
    expect(count(s.db, 'SELECT count(*) n FROM record_read_state')).toBe(0);
  });
  it('pages every chat exhaustively, enumerates past 20 chats and records completion', async () => {
    const s = setup();
    const result = await s.run({ pageSize: 5 });
    expect(result.walkComplete).toBe(true);
    expect(messages(s.db)).toBe(DEFAULT_IN_WINDOW);
    expect(count(s.db, 'SELECT count(*) n FROM source_records WHERE revision<>1')).toBe(0);
    expect(count(s.db, "SELECT count(*) n FROM imessage_messages WHERE chat_guid='iMessage;-;long@example.com'")).toBe(
      12,
    );
    expect(s.requests.find((r) => r.method === 'chats.list' && r.params.limit === CHATS_LIST_LIMIT)).toBeTruthy();
    // The long chat needed three pages; each later page narrowed the top.
    const long = s.requests.filter((r) => r.method === 'messages.history' && r.params.chat_id === 5);
    expect(long.map((r) => r.params.end === undefined)).toEqual([true, false, false]);
    expect(s.fixture.spawns[0]).toEqual(['rpc', '--db', '/fixture/chat.db']);
    // The old and the empty chat were never read.
    expect(
      s.requests.some((r) => r.method === 'messages.history' && (r.params.chat_id === 40 || r.params.chat_id === 41)),
    ).toBe(false);
    expect(sourceCheckpoint(s.db, s.account.id, IMESSAGE_SOURCE_STREAM)).toMatchObject({
      phase: 'done',
      walkCompletedAt: NOW,
      chat: null,
    });
    expect(imessageCutover(s.db, s.account.id)).toMatchObject({ phase: 'complete', walk_completed_at: NOW });
    expect(count(s.db, 'SELECT count(*) n FROM contacts')).toBe(0);
  });

  it('enforces the frozen lower bound exactly: inclusive at the bound, nothing older', async () => {
    const s = setup();
    const lower = NOW - 90 * DAY;
    const chat1 = s.fixture.server.corpus.history.get(1)!;
    const template = chat1[0]!;
    for (const [guid, at] of [
      ['EDGE-BEFORE', lower - 1],
      ['EDGE-AT', lower],
      ['EDGE-AFTER', lower + 1],
    ] as const)
      chat1.push({ ...template, id: 7000 + chat1.length, guid, created_at: new Date(at).toISOString() });
    chat1.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    await s.run({ days: 90 });
    const guids = (
      s.db.prepare("SELECT guid FROM imessage_messages WHERE guid LIKE 'EDGE-%' ORDER BY guid").all() as {
        guid: string;
      }[]
    ).map((r) => r.guid);
    expect(guids).toEqual(['EDGE-AFTER', 'EDGE-AT']);
  });

  it('fails visibly on a page that cannot advance and keeps committed progress', async () => {
    const s = setup({ scenario: 'stall' });
    await expect(s.run({ pageSize: 5 })).rejects.toMatchObject({
      code: 'source-needs-update',
      recoveryOperation: 'imessage.historyPaging',
    });
    expect(messages(s.db)).toBeGreaterThan(0);
    expect(sourceCheckpoint(s.db, s.account.id, IMESSAGE_SOURCE_STREAM)).toMatchObject({ phase: 'walk' });
    expect(imessageCutover(s.db, s.account.id)?.walk_completed_at).toBeNull();
  });

  it('resumes after a crash around a commit without losing or duplicating a message', async () => {
    const s = setup();
    let pages = 0;
    await expect(
      s.run({
        pageSize: 5,
        afterAccept: async (e) => {
          if (e.type === 'batch' && e.mutations.length && ++pages === 3) throw new Error('crash after commit');
        },
      }),
    ).rejects.toThrow('crash after commit');
    const partial = messages(s.db);
    expect(partial).toBeGreaterThan(0);
    await expect(
      s.run({
        pageSize: 5,
        beforeAccept: async (e) => {
          if (e.type === 'batch' && e.mutations.length) throw new Error('crash before commit');
        },
      }),
    ).rejects.toThrow('crash before commit');
    expect(messages(s.db)).toBe(partial);
    await s.run({ pageSize: 5 });
    expect(messages(s.db)).toBe(DEFAULT_IN_WINDOW);
    expect(count(s.db, 'SELECT count(*) n FROM source_records WHERE revision<>1')).toBe(0);
  });

  it('starts a fresh walk when the window widens and deletes nothing when it narrows', async () => {
    const s = setup();
    const chat2 = s.fixture.server.corpus.history.get(2)!;
    chat2.push({ ...chat2[0]!, id: 2999, guid: 'FX-BBBB-OLD', created_at: new Date(NOW - 200 * DAY).toISOString() });
    await s.run({ days: 90 });
    expect(count(s.db, "SELECT count(*) n FROM imessage_messages WHERE guid='FX-BBBB-OLD'")).toBe(0);
    await s.run({ days: 365 });
    expect(count(s.db, "SELECT count(*) n FROM imessage_messages WHERE guid='FX-BBBB-OLD'")).toBe(1);
    const all = messages(s.db);
    await s.run({ days: 90 });
    expect(messages(s.db)).toBe(all);
    expect(count(s.db, "SELECT count(*) n FROM source_records WHERE state='deleted'")).toBe(0);
  });

  // Value: protects=1 row of another form no longer fails the whole check (make-source-imports-resilient 15.3);
  // fails_when=a bad row or a row of another chat fails the page; why_new=task 15.3; seam=imsg fixture
  it('sets a malformed row and the rows of another chat aside, and stores the others', async () => {
    const malformed = setup({ scenario: 'malformed' });
    await expect(malformed.run()).resolves.toMatchObject({ walkComplete: true });
    expect(messages(malformed.db)).toBe(DEFAULT_IN_WINDOW - 1);
    expect(
      malformed.db.prepare('SELECT kind,item_key,container_key,reason_code FROM source_set_aside_items').all(),
    ).toEqual([
      // The row has no guid, so it is counted with a page key and never read again.
      expect.objectContaining({ kind: 'message', container_key: '2:', reason_code: 'imessage-invalid-row' }),
    ]);
    const wrongChat = setup({ scenario: 'wrong-chat' });
    await expect(wrongChat.run()).resolves.toMatchObject({ walkComplete: true });
    expect(messages(wrongChat.db)).toBe(DEFAULT_IN_WINDOW - 2);
    expect(
      wrongChat.db.prepare('SELECT item_key,reason_code FROM source_set_aside_items ORDER BY item_key').all(),
    ).toEqual([
      { item_key: 'FX-BBBB-0001', reason_code: 'imessage-wrong-chat' },
      { item_key: 'FX-BBBB-0002', reason_code: 'imessage-wrong-chat' },
    ]);
  });

  it('reports a helper exit and a stalled helper as failures', async () => {
    await expect(setup({ scenario: 'exit' }).run()).rejects.toBeInstanceOf(ImsgProcessError);
    // With no restart after a deadline, the helper cannot answer again: the run ends as a helper outage.
    await expect(setup({ scenario: 'slow', delayMs: 200 }, { requestTimeoutMs: 30 }).run()).rejects.toBeInstanceOf(
      ImsgTimeoutError,
    );
  });

  it('keeps content sync and existing observations when a shared dev bundle lacks messages.after', async () => {
    const s = setup();
    Object.assign(s.fixture.server.corpus.history.get(2)![0]!, { is_read: true });
    await s.run();
    s.unsupportedReadRefresh = true;
    expect((await s.run()).walkComplete).toBe(true);
    expect(count(s.db, 'SELECT count(*) n FROM chat_read_observations WHERE read=1')).toBe(1);
  });

  it('discards a quiet read refresh if the store disconnects before commit', async () => {
    const s = setup();
    await s.run();
    for (const messages of s.fixture.server.corpus.history.values())
      for (const row of messages) Object.assign(row, { is_read: true });
    let fenced = false;
    await expect(
      s.run({
        beforeAccept: async (e) => {
          if (e.type === 'batch' && e.terminal && e.chatReads?.length) {
            setSourceEnabled(s.db, s.account.id, false);
            fenced = true;
          }
        },
      }),
    ).rejects.toThrow();
    expect(fenced).toBe(true);
    expect(count(s.db, 'SELECT count(*) n FROM chat_read_observations')).toBe(0);
  });

  it('refuses a request whose generation was fenced by a disconnect', async () => {
    const s = setup();
    setSourceEnabled(s.db, s.account.id, false);
    await expect(s.run()).rejects.toThrow('stale-imessage-request');
    expect(messages(s.db)).toBe(0);
  });
});

describe('iMessage catch-up', () => {
  // Value: protects=a scheduled catch-up with no newer messages requests no chat history (spec: Unchanged chats between checks); fails_when=the activity test uses tip − overlap; why_new=root cause of the iMessage re-delivery churn; seam=imsg request log
  it('requests no chat history when no chat has a message newer than its tip', async () => {
    const s = setup();
    await s.run();
    s.requests.length = 0;
    await s.run();
    expect(s.requests.filter((r) => r.method === 'messages.history')).toEqual([]);
  });

  // Value: protects=a chat with a newer message is read from its overlap point; fails_when=active chats are skipped or read from the window start; why_new=D2; seam=imsg request log
  it('reads a chat with a newer message from its tip minus the overlap', async () => {
    const s = setup();
    await s.run({ overlapMs: HOUR });
    const alice = s.fixture.server.corpus.history.get(2)!;
    const tip = Date.parse(alice[0]!.created_at);
    const at = NOW + 60_000;
    alice.unshift({
      ...alice[0]!,
      id: 2600,
      guid: 'FX-BBBB-NEWER',
      text: 'newer',
      created_at: new Date(at).toISOString(),
    });
    const chat = s.fixture.server.corpus.chats.find((c) => c.id === 2)!;
    chat.last_message_at = new Date(at).toISOString();
    s.requests.length = 0;
    await s.run({ overlapMs: HOUR });
    const reads = s.requests.filter((r) => r.method === 'messages.history');
    expect(reads.map((r) => r.params.chat_id)).toEqual([2]);
    expect(reads[0]!.params.start).toBe(new Date(tip - HOUR).toISOString());
    expect(count(s.db, "SELECT count(*) n FROM imessage_messages WHERE guid='FX-BBBB-NEWER'")).toBe(1);
  });

  /** A tapback on chat 2's newest message at `at`, which moves the chat's last_message_at as chat.db does. */
  function tapback(s: Setup, at: number): number {
    const alice = s.fixture.server.corpus.history.get(2)!;
    (alice[0] as Record<string, unknown>).reactions = [
      { id: 2998, type: 'love', emoji: '❤️', sender: 'alice@example.com', is_from_me: false, created_at: iso(at) },
    ];
    s.fixture.server.corpus.chats.find((c) => c.id === 2)!.last_message_at = iso(at);
    return Date.parse(alice[0]!.created_at);
  }

  // Value: protects=a chat whose last activity was a tapback goes quiet once the reaction is stored (spec: Unchanged chats between checks); fails_when=the activity test ignores stored reactions, so the chat is re-read every check; why_new=final review I1; seam=imsg request log
  it('reads a chat once for a tapback, then not again while its last activity is that stored reaction', async () => {
    const s = setup();
    await s.run({ overlapMs: HOUR });
    const tip = tapback(s, NOW + 30_000);
    s.requests.length = 0;
    await s.run({ overlapMs: HOUR });
    expect(s.requests.filter((r) => r.method === 'messages.history').map((r) => r.params.chat_id)).toEqual([2]);
    expect(count(s.db, 'SELECT count(*) n FROM imessage_reactions WHERE created_at=?', NOW + 30_000)).toBe(1);
    // The stored message tip is older than the stored reaction, and the helper's last message time is the reaction's.
    expect(
      count(s.db, "SELECT max(timestamp) n FROM imessage_messages WHERE chat_guid='iMessage;-;alice@example.com'"),
    ).toBe(tip);
    s.requests.length = 0;
    await s.run({ overlapMs: HOUR });
    expect(s.requests.filter((r) => r.method === 'messages.history')).toEqual([]);
  });

  // Value: protects=activity after the newest stored reaction is still read, from the message tip − overlap; fails_when=the read start moves to the reaction time, or the reaction hides newer activity; why_new=final review I1; seam=imsg request log
  it('reads a chat active after its newest stored reaction from its message tip minus the overlap', async () => {
    const s = setup();
    await s.run({ overlapMs: HOUR });
    const tip = tapback(s, NOW + 30_000);
    await s.run({ overlapMs: HOUR });
    s.fixture.server.corpus.chats.find((c) => c.id === 2)!.last_message_at = iso(NOW + 90_000);
    s.requests.length = 0;
    await s.run({ overlapMs: HOUR });
    const reads = s.requests.filter((r) => r.method === 'messages.history');
    expect(reads.map((r) => r.params.chat_id)).toEqual([2]);
    expect(reads[0]!.params.start).toBe(iso(tip - HOUR));
  });

  it('updates recent changes in place, adds late and new chats, and retains what the source dropped', async () => {
    const s = setup();
    await s.run();
    const before = new Map(
      (s.db.prepare('SELECT guid,record_id FROM imessage_messages').all() as { guid: string; record_id: string }[]).map(
        (r) => [r.guid, r.record_id],
      ),
    );
    const history = s.fixture.server.corpus.history;
    // An edit and a new reaction inside the overlap.
    const family = history.get(3)!;
    family.find((m) => m.guid === 'FX-CCCC-0001')!.text = 'dinner at 8?';
    (family.find((m) => m.guid === 'FX-CCCC-0002') as Record<string, unknown>).reactions = [
      {
        id: 3999,
        type: 'laugh',
        emoji: '😂',
        sender: 'bob@example.com',
        is_from_me: false,
        created_at: new Date(NOW - HOUR).toISOString(),
      },
    ];
    // An unsend: the helper now reports empty text.
    history.get(1)!.find((m) => m.guid === 'FX-AAAA-0003')!.text = '';
    // A late arrival with an older timestamp, inside the overlap.
    const alice = history.get(2)!;
    alice.push({
      ...alice[0]!,
      id: 2500,
      guid: 'FX-BBBB-LATE',
      text: 'arrived late',
      created_at: new Date(NOW - 3 * DAY).toISOString(),
    });
    // Deleted in Messages: gone from the helper, kept in Brief.
    history.set(4, []);
    // A brand-new chat.
    s.fixture.server.corpus.chats.push({
      id: 60,
      identifier: 'new@example.com',
      guid: 'iMessage;-;new@example.com',
      name: 'new@example.com',
      service: 'iMessage',
      last_message_at: new Date(NOW - HOUR).toISOString(),
      participants: ['new@example.com'],
      is_group: false,
    });
    history.set(60, [
      {
        ...alice[0]!,
        id: 6001,
        chat_id: 60,
        guid: 'FX-NEW-0001',
        text: 'hi, new here',
        chat_guid: 'iMessage;-;new@example.com',
        chat_identifier: 'new@example.com',
        participants: ['new@example.com'],
        created_at: new Date(NOW - HOUR).toISOString(),
      },
    ]);
    // catch-up re-reads only chats active since their tip (stop-unchanged-source-rewrites D2); quiet chats are the reconciliation's (next test).
    // The helper's last_message_at moves only when chat.db gains a row: a new message or a reaction (tapback) does, an
    // edit or an unsend does not. Chat 3's new reaction and chat 2's late arrival move theirs; chat 1 is marked active
    // here as if a row had arrived too, so this test covers in-place updates on a catch-up read. An edit or unsend
    // alone in a quiet chat is the reconciliation's.
    for (const id of [1, 2, 3]) s.fixture.server.corpus.chats.find((c) => c.id === id)!.last_message_at = iso(NOW);
    s.requests.length = 0;
    const result = await s.run();
    expect(result.walkComplete).toBe(true);
    const revision = (guid: string): number =>
      (
        s.db
          .prepare(
            'SELECT r.revision n FROM source_records r JOIN imessage_messages m ON m.record_id=r.id WHERE m.guid=?',
          )
          .get(guid) as { n: number }
      ).n;
    expect(revision('FX-CCCC-0001')).toBe(2);
    expect(revision('FX-CCCC-0002')).toBe(2);
    expect(revision('FX-AAAA-0003')).toBe(2);
    expect(s.db.prepare("SELECT body,body_status FROM imessage_messages WHERE guid='FX-AAAA-0003'").get()).toEqual({
      body: '',
      body_status: 'source-empty',
    });
    expect(revision('FX-BBBB-LATE')).toBe(1);
    expect(revision('FX-NEW-0001')).toBe(1);
    expect(revision('FX-DDDD-0001')).toBe(1);
    // Everything else re-read was unchanged: no new revisions, same identities.
    expect(count(s.db, 'SELECT count(*) n FROM source_records WHERE revision>1')).toBe(3);
    for (const [guid, id] of before)
      expect(
        (s.db.prepare('SELECT record_id FROM imessage_messages WHERE guid=?').get(guid) as { record_id: string })
          .record_id,
      ).toBe(id);
    expect(count(s.db, "SELECT count(*) n FROM source_records WHERE state='deleted'")).toBe(0);
    // Quiet chats, the dropped chat among them, are not read at all; the active and new chats are.
    const read = new Set(s.requests.filter((r) => r.method === 'messages.history').map((r) => r.params.chat_id));
    expect([...read].sort((a, b) => Number(a) - Number(b))).toEqual([1, 2, 3, 60]);
  });

  it('finds an older edit in an inactive chat through full selected-window reconciliation', async () => {
    const s = setup();
    await s.run({ overlapMs: HOUR });
    // FX-LONG-0000 is 11 hours older than its chat's newest message.
    s.fixture.server.corpus.history.get(5)!.find((m) => m.guid === 'FX-LONG-0000')!.text = 'edited later';
    await s.run({ overlapMs: HOUR });
    expect(s.db.prepare("SELECT body FROM imessage_messages WHERE guid='FX-LONG-0000'").get()).toEqual({
      body: 'long chat message 0',
    });
    s.requests.length = 0;
    await s.run({ overlapMs: HOUR, reconcile: true, maxCommittedPages: 1 });
    const partial = sourceCheckpoint(s.db, s.account.id, IMESSAGE_RECONCILE_STREAM);
    expect(partial).toMatchObject({ version: 2, phase: 'walk' });
    await s.run({ overlapMs: HOUR });
    expect(sourceCheckpoint(s.db, s.account.id, IMESSAGE_RECONCILE_STREAM)).toEqual(partial);
    for (
      let attempt = 0;
      attempt < 100 &&
      (sourceCheckpoint(s.db, s.account.id, IMESSAGE_RECONCILE_STREAM) as { phase: string }).phase !== 'done';
      attempt++
    )
      await s.run({ overlapMs: HOUR, reconcile: true, maxCommittedPages: 1 });
    expect(sourceCheckpoint(s.db, s.account.id, IMESSAGE_RECONCILE_STREAM)).toMatchObject({ phase: 'done' });
    expect(s.db.prepare("SELECT body FROM imessage_messages WHERE guid='FX-LONG-0000'").get()).toEqual({
      body: 'edited later',
    });
    expect(s.requests.some((r) => r.method === 'messages.history' && r.params.chat_id === 5)).toBe(true);
    const revision = (
      s.db
        .prepare(
          "SELECT r.revision n FROM source_records r JOIN imessage_messages m ON m.record_id=r.id WHERE m.guid='FX-LONG-0000'",
        )
        .get() as { n: number }
    ).n;
    await s.run({ reconcile: true });
    expect(
      (
        s.db
          .prepare(
            "SELECT r.revision n FROM source_records r JOIN imessage_messages m ON m.record_id=r.id WHERE m.guid='FX-LONG-0000'",
          )
          .get() as { n: number }
      ).n,
    ).toBe(revision);
  });
});

describe('iMessage selected-window reconciliation', () => {
  it('resumes a committed interruption without deleting messages absent from the helper', async () => {
    const s = setup();
    await s.run();
    const before = messages(s.db);
    s.fixture.server.corpus.history.set(4, []);
    let committed = 0;
    await expect(
      s.run({
        reconcile: true,
        pageSize: 5,
        afterAccept: async (envelope) => {
          if (envelope.type === 'batch' && envelope.mutations.length && ++committed === 2)
            throw new Error('reconcile-interrupted');
        },
      }),
    ).rejects.toThrow('reconcile-interrupted');
    const partial = sourceCheckpoint(s.db, s.account.id, IMESSAGE_RECONCILE_STREAM);
    expect(partial).toMatchObject({ version: 2, phase: 'walk' });
    await s.run({ reconcile: true, pageSize: 5 });
    expect(sourceCheckpoint(s.db, s.account.id, IMESSAGE_RECONCILE_STREAM)).toMatchObject({ phase: 'done' });
    expect(messages(s.db)).toBe(before);
    expect(count(s.db, "SELECT count(*) n FROM source_records WHERE state='deleted'")).toBe(0);
  });
});

describe('runImessageSpec', () => {
  it('builds the read-only client with --db and kills the helper when the run is cancelled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-imessage-spec-'));
    const db = open(join(dir, 'db'));
    try {
      const { runImessageSpec } = await import('./imessageSourceDriver');
      const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      const fixture = createImessageFixture({ now: NOW, scenario: 'slow', delayMs: 2_000 });
      let killed = 0;
      const spawnFn: typeof fixture.spawnFn = (binary, args) => {
        const child = fixture.spawnFn(binary, args);
        const kill = child.kill.bind(child);
        child.kill = ((sig?: NodeJS.Signals | number) => {
          killed++;
          return kill(sig);
        }) as typeof child.kill;
        return child;
      };
      const abort = new AbortController();
      const run = runImessageSpec(
        db,
        {
          kind: 'imessage',
          sourceAccount: account,
          binaryPath: '/unused',
          chatDbPath: '/probed/chat.db',
          attachmentsRoot: join(dir, 'none'),
        },
        { signal: abort.signal, region: 'US', filesRoot: join(dir, 'files'), spawnFn },
      );
      setTimeout(() => abort.abort(), 50);
      await expect(run).rejects.toThrow();
      expect(fixture.spawns[0]).toEqual(['rpc', '--db', '/probed/chat.db']);
      expect(killed).toBeGreaterThan(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('runImessageSpec steps', () => {
  it('commits messages without copying, then copies in a separate files step fenced by generation', async () => {
    const { cpSync } = await import('node:fs');
    const { DEFAULT_ATTACHMENTS_ROOT } = await import('../connectors/imessage/test-fixtures');
    const { runImessageSpec } = await import('./imessageSourceDriver');
    const dir = mkdtempSync(join(tmpdir(), 'brief-imessage-steps-'));
    const db = open(join(dir, 'db'));
    try {
      cpSync(DEFAULT_ATTACHMENTS_ROOT, join(dir, 'Attachments'), { recursive: true });
      const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      const fixture = createImessageFixture({ now: NOW, attachmentsRoot: join(dir, 'Attachments') });
      const spec = {
        kind: 'imessage' as const,
        sourceAccount: account,
        binaryPath: '/unused',
        chatDbPath: '/fixture/chat.db',
        attachmentsRoot: join(dir, 'Attachments'),
      };
      const opts = {
        signal: new AbortController().signal,
        region: 'US',
        filesRoot: join(dir, 'files'),
        spawnFn: fixture.spawnFn,
      };
      const walked = await runImessageSpec(db, { ...spec, step: 'messages' }, opts);
      expect(walked.walkComplete).toBe(true);
      expect(count(db, "SELECT count(*) n FROM imessage_attachment_copies WHERE state='copied'")).toBe(0);
      await runImessageSpec(db, { ...spec, step: 'files' }, opts);
      expect(count(db, "SELECT count(*) n FROM imessage_attachment_copies WHERE state='copied'")).toBe(2);
      setSourceEnabled(db, account.id, false);
      await expect(runImessageSpec(db, { ...spec, step: 'files' }, opts)).rejects.toThrow('stale-imessage-request');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

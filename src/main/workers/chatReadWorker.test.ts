import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord, startChatUnreadAt } from '../../db/rag/testing';
import { runChatReadWorker } from './chatReadWorker';
import { getChatReadJob, listChatReadJobs, snapshotInboxReadJob, sweepChatReadJobs } from '../../db/chat/chatReadJobs';
import { setRecordRead } from '../../db/inbox/recordReadState';
import { inboxUnreadSnapshot } from '../../db/inbox/inboxConversations';
import { CHAT_UNREAD_SEED_MS } from '../../db/inbox/chatUnreadStarts';
import type { ChatReadJob } from '../../shared/web/chat';
let db: Db;
const now = Date.UTC(2026, 9, 1),
  scope = { sources: ['imessage'] as Array<'imessage'>, accountIds: [] },
  paths = { dbPath: '/unused-test', stateDir: '/unused-test' };
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('announces the committed snapshot before processing, cooperatively cancels, and excludes old-date arrivals and later same-clock choices', async () => {
  for (let i = 0; i < 61; i++)
    seedRecord(db, 'imessage', String(i), {
      edit: (p) => {
        p.timestamp = now;
      },
    });
  const abort = new AbortController(),
    progress: ChatReadJob[] = [];
  let turns = 0;
  const job = await runChatReadWorker(
    db,
    { id: 1, type: 'chat-mark-read', action: 'start', scope, paths },
    {
      signal: abort.signal,
      now: () => now,
      progress: (j) => progress.push(j),
      yield: async () => {
        if (++turns === 1) {
          seedRecord(db, 'imessage', 'arriving', {
            edit: (p) => {
              p.timestamp = now - 1;
            },
          });
          setRecordRead(db, 'imessage:0', false, now);
        } else abort.abort();
      },
    },
  );
  expect(progress[0]).toMatchObject({ total: 61, processed: 0, state: 'running' });
  expect(job).toMatchObject({ state: 'cancelled', processed: 50, skipped: 1 });
  expect(progress.at(-1)?.state).toBe('cancelled');
  expect(db.prepare("SELECT count(*) FROM record_read_state WHERE record_id='imessage:arriving'").pluck().get()).toBe(
    0,
  );
});
it('rolls back a failing chunk and marks the job failed; cancel ends it and a new start finishes the work', async () => {
  seedRecord(db, 'imessage', 'm', {
    edit: (p) => {
      p.timestamp = now;
    },
  });
  db.exec(
    "CREATE TRIGGER owned_test_failure BEFORE INSERT ON record_read_state BEGIN SELECT RAISE(ABORT,'owned-test-failure'); END",
  );
  const seen: ChatReadJob[] = [];
  await expect(
    runChatReadWorker(
      db,
      { id: 1, type: 'chat-mark-read', action: 'start', scope, paths },
      { signal: new AbortController().signal, now: () => now, progress: (j) => seen.push(j) },
    ),
  ).rejects.toThrow('owned-test-failure');
  const failed = seen[0]!.id;
  expect(getChatReadJob(db, failed)).toMatchObject({ state: 'failed', processed: 0, error: 'chat-read-failed' });
  expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
  db.exec('DROP TRIGGER owned_test_failure');
  // A failed job is never resumed: cancel ends it without marking anything.
  const cancelled = await runChatReadWorker(
    db,
    { id: 2, type: 'chat-mark-read', action: 'cancel', jobId: failed, paths },
    { signal: new AbortController().signal, now: () => now, progress: () => {} },
  );
  expect(cancelled).toMatchObject({ state: 'cancelled', processed: 0 });
  expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
  const finished = await runChatReadWorker(
    db,
    { id: 3, type: 'chat-mark-read', action: 'start', scope, paths },
    { signal: new AbortController().signal, now: () => now, progress: () => {} },
  );
  expect(finished).toMatchObject({ state: 'complete', processed: 1 });
  sweepChatReadJobs(db, now + 8 * 86400000);
  expect(listChatReadJobs(db)).toEqual([]);
  expect(db.prepare('SELECT count(*) FROM chat_mark_read_records').pluck().get()).toBe(0);
});

// consolidate-inbox-filters 5.2: Inbox's Mark all read runs on this job from a snapshot main fixed at invocation.
const inbox = (recordIds: string[], accountIds: string[]) =>
  ({
    id: 3,
    type: 'chat-mark-read',
    action: 'start-inbox',
    choice: { kind: 'all' },
    accountIds,
    recordIds,
    paths,
  }) as const;
/** Every non-virtual table that holds provider-side facts (messages, labels, flags, connections). */
const providerTables = (): Record<string, string> =>
  Object.fromEntries(
    (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND sql NOT LIKE '%VIRTUAL%' AND (name LIKE '%message%' OR name LIKE 'source_%' OR name LIKE '%label%')",
        )
        .pluck()
        .all() as string[]
    ).map((t) => [t, JSON.stringify(db.prepare(`SELECT * FROM "${t}"`).all())]),
  );
it('Inbox Mark all read marks only the invoked snapshot; a later arrival stays unread and no provider fact changes', async () => {
  const held = [0, 1, 2].map((i) =>
    seedRecord(db, 'imessage', `in-${i}`, {
      edit: (p) => {
        p.timestamp = now;
      },
    }),
  );
  const heldRows = (): unknown[] =>
    db
      .prepare(
        `SELECT * FROM imessage_messages WHERE record_id IN (${held.map(() => '?').join(',')}) ORDER BY record_id`,
      )
      .all(...held.map((r) => r.id));
  const before = providerTables(),
    heldBefore = heldRows();
  let turns = 0;
  const job = await runChatReadWorker(
    db,
    inbox(
      held.map((r) => r.id),
      [held[0]!.account_id],
    ),
    {
      signal: new AbortController().signal,
      now: () => now,
      progress: () => {},
      yield: async () => {
        if (++turns === 1)
          seedRecord(db, 'imessage', 'arrived-after', {
            edit: (p) => {
              p.timestamp = now;
            },
          });
      },
    },
  );
  expect(job).toMatchObject({ state: 'complete', total: 3, processed: 3, skipped: 0 });
  expect(
    db.prepare("SELECT count(*) FROM record_read_state WHERE record_id='imessage:arrived-after'").pluck().get(),
  ).toBe(0);
  const after = providerTables(),
    unchanged = { ...before };
  // The later arrival adds its own source and message rows; every other provider fact, and the marked messages'
  // own rows, are as they were.
  for (const t of Object.keys(after)) if (t === 'source_records' || t.includes('imessage')) delete after[t];
  for (const t of Object.keys(unchanged)) if (t === 'source_records' || t.includes('imessage')) delete unchanged[t];
  expect(after).toEqual(unchanged);
  expect(heldRows()).toEqual(heldBefore);
});
// Value: protects=D5: Mark all read's page-by-page snapshot no longer shifts between pages, since no `now` bounds chat unread; fails_when=a later page drops chat messages a rolling window aged out; why_new=durable unread; seam=inboxUnreadSnapshot cursor
it('Mark all read snapshot is stable across pages without a time bound', () => {
  const held = [0, 1, 2].map((i) =>
    seedRecord(db, 'imessage', `snap-${i}`, {
      edit: (p) => {
        p.timestamp = now - 60_000;
        if (p.source === 'imessage') p.direction = 'incoming';
      },
    }),
  );
  startChatUnreadAt(db, held[0]!.account_id, now - CHAT_UNREAD_SEED_MS);
  const day = 86_400_000;
  const seen: string[] = [];
  let cursor: string | undefined;
  for (const at of [now, now + 8 * day, now + 30 * day, now + 60 * day]) {
    const page = inboxUnreadSnapshot(db, { choice: { kind: 'all' }, limit: 1, ...(cursor ? { cursor } : {}) }, at);
    seen.push(...page.recordIds);
    if (!page.next) break;
    cursor = page.next;
  }
  expect(seen).toEqual(held.map((r) => r.id).sort());
  expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
});
it('cancel stops between batches and a retry of the same snapshot is idempotent', async () => {
  const ids = Array.from(
    { length: 120 },
    (_, i) =>
      seedRecord(db, 'imessage', `c-${i}`, {
        edit: (p) => {
          p.timestamp = now;
        },
      }).id,
  );
  const abort = new AbortController();
  let turns = 0;
  const account = [db.prepare("SELECT account_id FROM source_records WHERE id='imessage:c-0'").pluck().get() as string];
  const cancelled = await runChatReadWorker(db, inbox(ids, account), {
    signal: abort.signal,
    now: () => now,
    progress: () => {},
    yield: async () => {
      if (++turns === 2) abort.abort();
    },
  });
  expect(cancelled).toMatchObject({ state: 'cancelled', processed: 50 });
  expect(db.prepare('SELECT count(*) FROM record_read_state WHERE read=1').pluck().get()).toBe(50);
  // Retrying the same invocation twice ends in the same state: every record read once, nothing else written.
  for (const id of [5, 6]) {
    const done = await runChatReadWorker(
      db,
      { ...inbox(ids, account), id },
      { signal: new AbortController().signal, now: () => now, progress: () => {} },
    );
    expect(done).toMatchObject({ state: 'complete', total: 120, processed: 120 });
  }
  expect(db.prepare('SELECT count(*) FROM record_read_state WHERE read=1').pluck().get()).toBe(120);
});
it('an Inbox snapshot takes no deleted record and no record of an account being deleted', () => {
  const live = seedRecord(db, 'imessage', 'live'),
    doomed = seedRecord(db, 'imessage', 'doomed', { accountKey: 'other' });
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(doomed.account_id);
  const job = snapshotInboxReadJob(
    db,
    {
      choice: { kind: 'all' },
      accountIds: [live.account_id, doomed.account_id],
      recordIds: [live.id, doomed.id, 'imessage:missing'],
    },
    now,
  );
  expect(job.total).toBe(1);
  expect(db.prepare('SELECT account_id FROM chat_mark_read_accounts WHERE job_id=?').pluck().all(job.id)).toEqual([
    live.account_id,
  ]);
  // A record of an account main did not name is never taken.
  expect(snapshotInboxReadJob(db, { choice: { kind: 'all' }, accountIds: [], recordIds: [live.id] }, now).total).toBe(
    0,
  );
  // An empty snapshot is complete at once.
  expect(snapshotInboxReadJob(db, { choice: { kind: 'all' }, accountIds: [], recordIds: [] }, now)).toMatchObject({
    state: 'complete',
    total: 0,
  });
});
// Value: protects=Mark all read under Email only marks an unread Outlook message read in Brief alone: the snapshot
// takes it, the job writes local read state, Outlook's own read flag is unchanged and nothing reaches Graph;
// fails_when=Outlook is left out of the Email snapshot, or marking read touches the message row or the network;
// why_new=add-microsoft-outlook-mail 7.2; seam=fetch (Graph's only route) stubbed to record calls
it('Mark all read under Email only marks an unread Outlook message read locally, with no call to Graph', async () => {
  const graph = vi.fn();
  vi.stubGlobal('fetch', graph);
  try {
    const unread = seedRecord(db, 'outlook-mail', 'unread', {
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.isRead = false;
          p.timestamp = now;
        }
      },
    });
    const chat = seedRecord(db, 'imessage', 'chat', {
      edit: (p) => {
        p.timestamp = now;
      },
    });
    const email = { kind: 'group', group: 'email' } as const;
    const { recordIds } = inboxUnreadSnapshot(db, { choice: email }, now);
    expect(recordIds).toEqual([unread.id]);
    const row = () => db.prepare('SELECT * FROM outlook_mail_messages WHERE record_id=?').get(unread.id);
    const before = row();
    const job = await runChatReadWorker(
      db,
      { ...inbox(recordIds, [unread.account_id]), choice: email },
      { signal: new AbortController().signal, now: () => now, progress: () => {} },
    );
    expect(job).toMatchObject({ state: 'complete', total: 1, processed: 1 });
    expect(db.prepare('SELECT record_id,read FROM record_read_state').all()).toEqual([
      { record_id: unread.id, read: 1 },
    ]);
    expect(row()).toEqual(before); // provider_unread stays Outlook's own fact
    expect(inboxUnreadSnapshot(db, { choice: email }, now).recordIds).toEqual([]);
    expect(db.prepare('SELECT count(*) FROM record_read_state WHERE record_id=?').pluck().get(chat.id)).toBe(0);
    expect(graph).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

/**
 * The hot reads on main walk their own index instead of every source record
 * (walk-indexes-for-today-and-list-records). Without planner statistics SQLite
 * started `list_records` from `source_records`, scanned all of it and sorted
 * in a temporary B-tree (78 ms warm, 343 ms cold, on 44,230 records). The
 * order is forced in the SQL (`INDEXED BY`, `CROSS JOIN`); the plan, not a
 * timing, is what this pins.
 */
import { commitTeamsPage, teamsTestMessage } from './testing/teams';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from './index';
import { listRecords, type ListRecordsQuery, type RecordScope } from './recordListing';
import { countRecords, COUNT_GROUP_BY } from './recordCounts';
import { listThreads } from './threadListing';
import { listSourceEventsInRange } from './source/sourceCalendar';
import { indexAll, seedRecord } from './rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { projectionStatus } from './source/sourceProjection';
import { listSourceSyncSnapshots } from './source/sourceSyncStatus';
import { allDayKeyBounds } from '../shared/node/time';
import { estimatedReclaimableBytes } from './profileStorage';
import { listInboxSource } from './source/sourceInspection';
import { inboxAccountCounts } from './inbox/inboxMembership';
import { inspectSlack } from './slack/slackInspection';
import { deferOlderSlackFiles } from './slack/slackFiles';
import { catalogEntry, party, slackHarness, slackMessage, slackTs } from './testing/slack';
import { setChatFollow } from './chat/chatLocalState';
import type { InboxSource } from '../shared/web/sourceInspection';

interface Plan {
  id: number;
  parent: number;
  detail: string;
}

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

/** Every statement `run` executes whose SQL `matches`, with the arguments it ran with. */
function statements(matches: (sql: string) => boolean, run: () => void): Array<{ sql: string; args: unknown[] }> {
  const seen: Array<{ sql: string; args: unknown[] }> = [];
  const prepare = db.prepare.bind(db);
  const spy = (sql: string) => {
    const statement = prepare(sql);
    if (!matches(sql)) return statement;
    const record =
      (method: 'get' | 'all' | 'iterate') =>
      (...args: unknown[]) => {
        seen.push({ sql, args });
        return (statement[method] as (...a: unknown[]) => unknown).apply(statement, args);
      };
    const proxy: typeof statement = Object.assign(Object.create(statement) as typeof statement, {
      get: record('get'),
      all: record('all'),
      iterate: record('iterate'),
      raw: (toggle?: boolean) => {
        statement.raw(toggle ?? true);
        return proxy;
      },
      pluck: (toggle?: boolean) => {
        statement.pluck(toggle ?? true);
        return proxy;
      },
    });
    return proxy;
  };
  (db as unknown as { prepare: typeof spy }).prepare = spy;
  try {
    run();
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
  }
  return seen;
}
const plan = ({ sql, args }: { sql: string; args: unknown[] }): Plan[] =>
  db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Plan[];
/** The lines that walk every source record. */
const recordScans = (lines: Plan[]) => lines.map((l) => l.detail).filter((d) => /^SCAN r\b/.test(d));
/** The outer loop: the first top-level line, or each index a MULTI-INDEX OR at the top reads. */
function outerLoop(lines: Plan[]): string[] {
  const first = lines.find((l) => l.parent === 0);
  if (first?.detail !== 'MULTI-INDEX OR') return first ? [first.detail] : [];
  return lines
    .filter((l) => l.parent === first.id)
    .flatMap((index) => lines.filter((l) => l.parent === index.id).map((l) => l.detail));
}

async function seed(): Promise<string> {
  for (const key of ['m1', 'm2'])
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.participants = [{ role: 'sender', kind: 'email', value: 'ana@work.test', name: 'Ana Costa' }];
          p.threadId = 'thread-1';
        }
      },
    });
  seedRecord(db, 'apple-notes', 'n1');
  seedRecord(db, 'apple-calendar', 'e1');
  seedRecord(db, 'google-calendar', 'e2');
  seedRecord(db, 'slack', 's1');
  await indexAll(db);
  await stepContactProjection(db, 'US');
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  return (
    db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana@work.test'").get() as {
      contact_id: string;
    }
  ).contact_id;
}

it("walks rag_documents_timestamp for list_records in every filter shape, never scanning records, sorting only a date bound's seeks", async () => {
  const contactId = await seed();
  const keys = allDayKeyBounds({ from: 0, to: Date.now() }, 'America/New_York');
  const cursor = listRecords(db, { limit: 1 }).nextCursor;
  expect(cursor).not.toBeNull();
  const shapes: Record<string, ListRecordsQuery> = {
    unfiltered: { limit: 50 },
    source: { sources: ['gmail'], limit: 50 },
    // `slack` alone leaves out Slack's profile cards (D117): one more predicate on the record, same walk.
    slack: { sources: ['slack'], limit: 50 },
    dated: { from: 0, to: Date.now(), allDayFrom: keys.from!, allDayTo: keys.to!, limit: 50 },
    cursor: { cursor: cursor!, limit: 50 },
    contact: { participant: { contactId }, limit: 50 },
  };
  for (const [shape, query] of Object.entries(shapes)) {
    const seen = statements(
      (sql) => sql.includes('FROM rag_documents d'),
      () => {
        expect(listRecords(db, query).records.length, shape).toBeGreaterThan(0);
      },
    );
    expect(seen, shape).toHaveLength(1);
    const lines = plan(seen[0]!);
    expect(outerLoop(lines).length, shape).toBeGreaterThan(0);
    for (const detail of outerLoop(lines))
      expect(detail, shape).toMatch(/^(SCAN|SEARCH) d USING INDEX rag_documents_timestamp\b/);
    expect(recordScans(lines), shape).toEqual([]);
    // A date bound is two seeks into the index (timed by instant, all-day by date key) whose union must be sorted;
    // every other shape reads the index in the ORDER BY's own order and stops at the limit.
    if (shape !== 'dated')
      expect(
        lines.filter((l) => l.detail.includes('USE TEMP B-TREE FOR ORDER BY')),
        shape,
      ).toEqual([]);
  }
});

it('walks rag_documents_thread for a thread-scoped list_records, in its own order (broaden-ask-tools)', async () => {
  await seed();
  const threadKey = db
    .prepare("SELECT thread_key FROM rag_documents WHERE record_id='gmail:m1'")
    .pluck()
    .get() as string;
  expect(threadKey).toMatch(/^t:/);
  for (const query of [
    { threadKey, limit: 50 },
    { threadKey, sources: ['gmail' as const], limit: 50 },
  ]) {
    const seen = statements(
      (sql) => sql.includes('FROM rag_documents d'),
      () => {
        expect(
          listRecords(db, query)
            .records.map((r) => r.recordId)
            .sort(),
        ).toEqual(['gmail:m1', 'gmail:m2']);
      },
    );
    expect(seen).toHaveLength(1);
    const lines = plan(seen[0]!);
    for (const detail of outerLoop(lines))
      expect(detail).toMatch(/^SEARCH d USING INDEX rag_documents_thread \(thread_key=\?\)/);
    expect(recordScans(lines)).toEqual([]);
    expect(lines.filter((l) => l.detail.includes('USE TEMP B-TREE FOR ORDER BY'))).toEqual([]);
  }
});

it('reads count_records and list_threads from their rag_documents index, never scanning records (broaden-ask-tools)', async () => {
  await seed();
  for (const groupBy of COUNT_GROUP_BY) {
    const seen = statements(
      (sql) => sql.includes('FROM rag_documents d'),
      () => {
        countRecords(db, { sources: ['gmail'] }, groupBy, 20, 'America/New_York');
      },
    );
    expect(seen.length, groupBy).toBeGreaterThan(0);
    for (const one of seen) {
      const lines = plan(one);
      for (const detail of outerLoop(lines))
        expect(detail, groupBy).toMatch(/^(SCAN|SEARCH) d USING (COVERING )?INDEX rag_documents_(timestamp|thread)\b/);
      expect(recordScans(lines), groupBy).toEqual([]);
    }
  }
  const seen = statements(
    (sql) => sql.includes('FROM rag_documents d'),
    () => {
      listThreads(db, { scope: {}, limit: 20, region: 'US', now: Date.now() });
    },
  );
  expect(seen).toHaveLength(1);
  const lines = plan(seen[0]!);
  for (const detail of outerLoop(lines)) expect(detail).toMatch(/^(SCAN|SEARCH) d USING INDEX rag_documents_thread\b/);
  expect(recordScans(lines)).toEqual([]);
});

// Value: protects=add-ask-attention-filters' plans: mentionsMe and a reply chain read their candidates and never walk the corpus newest first, unread combined with either is tested per row on their read, the dense inbox test rides the timestamp walk with a key lookup per Inbox table, unread alone reads each account's unread rows from their own indexes (newest first for mail and chats, so a page stops at its LIMIT), and a read without them is today's statement; fails_when=a filter falls back to the timestamp walk over everything, scans a message table, reads another account's unread rows, or leaks into an unfiltered read; why_new=the filters are new; seam=EXPLAIN QUERY PLAN over the statements list_records and count_records run
it('reads unread, mentionsMe and a reply chain from their candidates and inbox on the timestamp walk, for list_records and count_records (add-ask-attention-filters)', async () => {
  const contactId = await seed();
  const now = Date.UTC(2026, 9, 1);
  vi.spyOn(Date, 'now').mockReturnValue(now);
  for (const source of ['apple-mail', 'imessage', 'whatsapp'] as const)
    seedRecord(db, source, 'u1', {
      edit: (p) => {
        if (p.source === 'apple-mail') {
          p.mailboxKey = 'imap://A/INBOX';
          p.read = false;
        }
        if (p.source === 'imessage' || p.source === 'whatsapp') {
          p.direction = 'incoming';
          p.timestamp = now - 86_400_000;
        }
      },
    });
  const t = slackHarness(
    [catalogEntry('C1', 'channel'), catalogEntry('D1', 'im', { lastRead: slackTs(1_789_999_000) })],
    db,
  );
  const root = slackTs(1_790_000_000);
  t.send([
    slackMessage({
      conversation: 'C1',
      ts: root,
      threadTs: root,
      replyCount: 1,
      from: party('U1ANA', 'Anna'),
      mentionsSelf: true,
    }),
    slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_060), threadTs: root, from: party('U1ANA', 'Anna') }),
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: slackTs(1_790_000_120),
      from: party('U1ANA', 'Anna'),
      to: [party('U1ANA', 'Anna')],
    }),
  ]);
  db.prepare("INSERT INTO gmail_message_labels(record_id,label) SELECT record_id,'UNREAD' FROM gmail_messages").run();
  await indexAll(db);
  const replyThreadKey = db
    .prepare('SELECT reply_thread_key FROM rag_documents WHERE reply_thread_key IS NOT NULL LIMIT 1')
    .pluck()
    .get() as string;
  expect(replyThreadKey).toMatch(/^rt:/);
  const shapes: Record<string, { scope: RecordScope; outer: RegExp; candidates?: RegExp }> = {
    unreadMentions: {
      scope: { unread: true, mentionsMe: true },
      outer: /^SEARCH d USING INDEX sqlite_autoindex_rag_documents_1 \(record_id=\?\)$/,
      candidates: /^SCAN slack_messages USING COVERING INDEX slack_messages_mentions$/,
    },
    unreadReplyThread: {
      scope: { unread: true, replyThreadKey },
      outer: /^SEARCH d USING INDEX rag_documents_reply_thread \(reply_thread_key=\?\)$/,
    },
    mentionsMe: {
      scope: { mentionsMe: true },
      outer: /^SEARCH d USING INDEX sqlite_autoindex_rag_documents_1 \(record_id=\?\)$/,
      candidates: /^SCAN slack_messages USING COVERING INDEX slack_messages_mentions$/,
    },
    replyThread: {
      scope: { replyThreadKey },
      outer: /^SEARCH d USING INDEX rag_documents_reply_thread \(reply_thread_key=\?\)$/,
    },
    replyThreadInThread: {
      scope: {
        replyThreadKey,
        threadKey: db
          .prepare('SELECT thread_key FROM rag_documents WHERE reply_thread_key=?')
          .pluck()
          .get(replyThreadKey) as string,
      },
      outer: /^SEARCH d USING INDEX rag_documents_reply_thread \(reply_thread_key=\?\)$/,
    },
    inbox: { scope: { inbox: true }, outer: /^SCAN d USING INDEX rag_documents_timestamp$/ },
  };
  for (const [shape, { scope, outer, candidates }] of Object.entries(shapes)) {
    const reads = [
      statements(
        (sql) => sql.includes('FROM rag_documents d'),
        () => {
          expect(listRecords(db, { ...scope, limit: 50 }).records.length, shape).toBeGreaterThanOrEqual(
            shape.startsWith('unread') ? 0 : 1,
          );
        },
      ),
      // Thread groups are named afterwards from their own index (threadNames), outside the scope.
      ...COUNT_GROUP_BY.map((groupBy) =>
        statements(
          (sql) => sql.includes('FROM rag_documents d') && !sql.includes('d.thread_key IN ('),
          () => {
            countRecords(db, scope, groupBy, 20, 'America/New_York');
          },
        ),
      ),
    ];
    for (const seen of reads) {
      expect(seen.length, shape).toBeGreaterThan(0);
      for (const one of seen) {
        const lines = plan(one);
        const details = lines.map((l) => l.detail);
        expect(outerLoop(lines), shape).toEqual([expect.stringMatching(outer)]);
        expect(recordScans(lines), shape).toEqual([]);
        // Never a newest-first walk of the corpus for a sparse filter, and never a scan of a message table.
        if (shape !== 'inbox')
          expect(
            details.some((d) => d.includes('rag_documents_timestamp')),
            shape,
          ).toBe(false);
        expect(
          details.filter(
            (d) =>
              /^SCAN (m|gmail_messages|apple_mail_messages|imessage_messages|whatsapp_messages|slack_messages)\b/.test(
                d,
              ) && !/slack_messages_mentions$/.test(d),
          ),
          shape,
        ).toEqual([]);
        if (candidates)
          expect(
            details.some((d) => candidates.test(d)),
            shape,
          ).toBe(true);
        // Inbox: a key lookup per Inbox table under the walk.
        if (shape === 'inbox')
          for (const table of ['gmail', 'apple_mail', 'imessage', 'whatsapp', 'slack'])
            expect(
              details.some((d) =>
                new RegExp(
                  `^SEARCH m USING (COVERING )?INDEX sqlite_autoindex_${table}_messages_1 \\(record_id=\\?\\)$`,
                ).test(d),
              ),
              `${shape} ${table}`,
            ).toBe(true);
        // A reply chain reads its own index in the listing's order.
        if (shape.startsWith('replyThread') && one.sql.includes('LIMIT'))
          expect(
            details.filter((d) => d.includes('USE TEMP B-TREE FOR ORDER BY')),
            shape,
          ).toEqual([]);
      }
    }
  }
  // Unread alone: each visible Inbox account's walks over its own unread rows, then their documents by key.
  const WALKS =
    /^SEARCH m USING (COVERING )?INDEX (gmail_messages_unread|apple_mail_messages_unread|imessage_messages_account_time|whatsapp_messages_account_time) \(account_id=\? AND timestamp[<>=]/;
  const BY_KEY =
    /^SEARCH m USING INDEX sqlite_autoindex_(gmail|apple_mail|imessage|whatsapp|slack)_messages_1 \(record_id=\?\)$/;
  const cursor = listRecords(db, { unread: true, limit: 1 }).nextCursor!;
  expect(cursor).not.toBeNull();
  for (const [shape, query] of Object.entries({
    unread: { unread: true, limit: 50 },
    cursor: { unread: true, limit: 50, cursor },
    sources: { unread: true, sources: ['gmail', 'slack'], limit: 50 },
    contact: { unread: true, participant: { contactId }, limit: 50 },
    // Ask's default 30-day window (or any dates): the walk seeks to the range instead of reading the account's backlog.
    dated: { unread: true, from: now - 30 * 86_400_000, allDayFrom: now - 30 * 86_400_000, limit: 50 },
  } as Record<string, ListRecordsQuery>)) {
    const seen = statements(
      (sql) => sql.includes('rag_documents d'),
      () => {
        listRecords(db, query);
      },
    );
    // Gmail, Apple Mail, iMessage, WhatsApp and Slack (sources: Gmail and Slack only): a walk of unread rows and one of the user's unread choices each.
    expect(seen.length, shape).toBeGreaterThanOrEqual(shape === 'sources' ? 4 : 10);
    let ordered = 0;
    for (const one of seen) {
      const lines = plan(one);
      const details = lines.map((l) => l.detail);
      const outer = lines.find((l) => l.parent === 0)!.detail;
      expect(outer, shape).toMatch(new RegExp(`${WALKS.source}|${BY_KEY.source}`));
      if (WALKS.test(outer)) {
        ordered++;
        if (shape === 'dated') expect(outer, shape).toMatch(/timestamp>\?/);
        // Mail walks its index in the listing's order and stops at the LIMIT; a chat index sorts ties by id only.
        expect(
          details.filter((d) => d === 'USE TEMP B-TREE FOR ORDER BY'),
          shape,
        ).toEqual([]);
      }
      expect(
        details.some((d) => /rag_documents_timestamp|^SCAN (d|m)\b/.test(d)),
        shape,
      ).toBe(false);
      expect(
        details.filter((d) => /^SEARCH d /.test(d)),
        shape,
      ).toEqual(['SEARCH d USING INDEX sqlite_autoindex_rag_documents_1 (record_id=?)']);
      expect(recordScans(lines), shape).toEqual([]);
    }
    expect(ordered, shape).toBeGreaterThan(0);
  }
  for (const groupBy of COUNT_GROUP_BY) {
    const seen = statements(
      (sql) => sql.includes('rag_documents d') && !sql.includes('d.thread_key IN ('),
      () => {
        countRecords(db, { unread: true }, groupBy, 20, 'America/New_York');
      },
    );
    expect(seen, groupBy).toHaveLength(1);
    const details = plan(seen[0]!).map((l) => l.detail);
    // Every account's walk reads its own unread rows; documents follow by key; nothing walks the corpus or scans a message table.
    for (const index of ['gmail_messages_unread', 'apple_mail_messages_unread', 'imessage_messages_account_time'])
      expect(
        details.some(
          (d) =>
            d.includes(`USING COVERING INDEX ${index} (account_id=?`) ||
            d.includes(`USING INDEX ${index} (account_id=?`),
        ),
        `${groupBy} ${index}`,
      ).toBe(true);
    expect(
      details.some((d) =>
        /rag_documents_timestamp|^SCAN (d|m|r)\b|^SCAN (gmail|apple_mail|imessage|whatsapp|slack)_messages\b/.test(d),
      ),
      groupBy,
    ).toBe(false);
    expect(details, groupBy).toContain('SEARCH d USING INDEX sqlite_autoindex_rag_documents_1 (record_id=?)');
  }
  // Under a date bound each count walk seeks to the range.
  const dated = statements(
    (sql) => sql.includes('rag_documents d'),
    () => {
      countRecords(
        db,
        { unread: true, from: now - 30 * 86_400_000, allDayFrom: now - 30 * 86_400_000 },
        'source',
        20,
        'America/New_York',
      );
    },
  );
  const datedDetails = plan(dated[0]!).map((l) => l.detail);
  for (const index of ['gmail_messages_unread', 'apple_mail_messages_unread'])
    expect(
      datedDetails.some((d) =>
        new RegExp(`INDEX ${index} \\(account_id=\\? AND timestamp>\\? AND timestamp<\\?\\)`).test(d),
      ),
      index,
    ).toBe(true);
  // Without the new filters a read is today's statement: no candidate list, Inbox, mention or reply-chain term (the chain is only a returned column).
  for (const query of [{ limit: 50 }, { sources: ['gmail' as const], limit: 50 }]) {
    const seen = statements(
      (sql) => sql.includes('FROM rag_documents d'),
      () => {
        listRecords(db, query);
      },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]!.sql).not.toMatch(
      /reply_thread_key = \?|mentions_self|_messages m\b|sqlite_autoindex_rag_documents_1|chat_unread_starts/,
    );
    expect(seen[0]!.sql).toContain('INDEXED BY rag_documents_timestamp');
  }
});

it('starts both halves of calendar_range from the calendar tables, never scanning records', async () => {
  await seed();
  const now = Date.now();
  const seen = statements(
    (sql) => sql.includes('_calendar_events e'),
    () => {
      listSourceEventsInRange(db, now - 30 * 86_400_000, now, 'America/New_York', { includeCancelled: true });
    },
  );
  expect(seen).toHaveLength(1);
  const lines = plan(seen[0]!);
  // A compound select: each half's first line is that half's outer loop.
  const outer = lines
    .filter((l) => /^(LEFT-MOST SUBQUERY|UNION ALL)$/.test(l.detail))
    .map((half) => lines.find((l) => l.parent === half.id)?.detail);
  expect(outer).toEqual([expect.stringMatching(/^(SCAN|SEARCH) e\b/), expect.stringMatching(/^(SCAN|SEARCH) e\b/)]);
  expect(recordScans(lines)).toEqual([]);
});

// Value: protects=Settings' file counts (filePending, fileFailed) leave out a retired record's files with a lookup per counted job (the attachment by its key, its lifecycle by its key), and each source's jobs are still read from the account's own state index; fails_when=the retired filter becomes uncorrelated or loses a key, so SQLite scans attachments or lifecycle rows per job, or a job table is scanned; why_new=retain-deleted-source-records added the filter (final review asked for its plan); seam=EXPLAIN QUERY PLAN over the statement listSourceSyncSnapshots runs
it('counts Settings’ waiting and failed files by seeks, the retired filter a key lookup per counted job', () => {
  seedRecord(db, 'gmail', 'm1');
  const seen = statements(
    (sql) => sql.includes('filePending'),
    () => {
      listSourceSyncSnapshots(db, Date.now());
    },
  );
  expect(seen).toHaveLength(1);
  const lines = plan(seen[0]!).map((p) => p.detail);
  expect(lines.filter((l) => /^SCAN /.test(l))).toEqual(['SCAN CONSTANT ROW']);
  // Six job tables, each counted twice (waiting, failed): the account's state index, then two key lookups per job.
  expect(
    lines.filter((l) => /^SEARCH j USING (?:COVERING )?INDEX \w+_queue \(account_id=\? AND state=\?\)$/.test(l)),
  ).toHaveLength(12);
  expect(
    lines.filter((l) => /^SEARCH ra USING INDEX sqlite_autoindex_\w+_attachments_1 \(id=\?\)$/.test(l)),
  ).toHaveLength(12);
  expect(
    lines.filter((l) => l === 'SEARCH rl USING INDEX sqlite_autoindex_source_record_lifecycle_1 (record_id=?)'),
  ).toHaveLength(12);
});

// Value: protects=the launch estimate (main, before any window) counts the kept receipts from the few connections outward, never a lookup per receipt over 1.3M rows; fails_when=the CROSS JOIN is dropped and SQLite scans receipts again; why_new=the estimate rule is new; seam=EXPLAIN QUERY PLAN over the statement it runs
it('counts the receipts a prune keeps from the connections, walking the receipt key as a prefix, never scanning receipts', () => {
  const seen = statements(
    (sql) => sql.includes('source_batch_receipts r'),
    () => {
      estimatedReclaimableBytes(db);
    },
  );
  expect(seen).toHaveLength(1);
  const lines = plan(seen[0]!).map((p) => p.detail);
  expect(lines[0]).toMatch(/^SCAN c/);
  expect(
    lines.some((l) =>
      /SEARCH r USING COVERING INDEX sqlite_autoindex_source_batch_receipts_[12] \(account_id=\? AND operation_id=\?\)/.test(
        l,
      ),
    ),
  ).toBe(true);
  expect(lines.some((l) => /^SCAN r/.test(l))).toBe(false);
});

// Value: protects=Inbox's Unread filter (inbox-unread-filter) reads every source's unread rows from an index (the partial indexes of 056 and 059, the chat window's start, Slack's read points) instead of walking every Inbox row of the account, and never scans a message table; fails_when=the `+` on the account term, Slack's CROSS JOIN, a 056/059 index or Slack's thread index (060, with ts) is dropped and SQLite walks the account or the conversation again; why_new=the filter is new (the thread arm's pin moved to 060's index); seam=EXPLAIN QUERY PLAN over the statements the list and the count run
it("reads the Unread filter from each source's unread rows first, never walking an account or scanning a message table", () => {
  const t = slackHarness([catalogEntry('D1', 'im')], db);
  t.send([
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: slackTs(1_790_000_000),
      from: party('U1ANA', 'Anna'),
      to: [party('U1ANA', 'Anna')],
    }),
  ]);
  for (const source of ['gmail', 'apple-mail', 'imessage', 'whatsapp'] as const) seedRecord(db, source, 'u1');
  seedRecord(db, 'outlook-mail', 'u1', {
    edit: (p) => {
      if (p.source === 'outlook-mail') p.isRead = false;
    },
  });
  commitTeamsPage(db, 'tenant:alex@example.org', {
    conversations: [{ kind: 'direct', id: 'dm', name: 'Mina Torres' }],
    messages: [teamsTestMessage('dm', 'u1', 1_790_000_000_000, { read: false })],
  });
  const accounts = db
    .prepare(
      "SELECT id,source FROM source_accounts WHERE source IN ('gmail','apple-mail','outlook-mail','imessage','whatsapp','slack','teams')",
    )
    .all() as Array<{ id: string; source: InboxSource }>;
  expect(accounts).toHaveLength(7);
  const run = (read: () => unknown) =>
    statements(
      (sql) => /FROM (gmail|apple_mail|outlook_mail|imessage|whatsapp|slack|teams)_messages m\b/.test(sql),
      () => {
        read();
      },
    );
  // Each statement binds its account (readStateParams), which names its source.
  const sourceOf = (seen: { args: unknown[] }) =>
    accounts.find((a) => (seen.args[0] as { account: string }).account === a.id)!.source;
  // First, before the statement cache holds it (stmt): the counts' chat unread starts.
  const starts = statements(
    (sql) => sql.startsWith('SELECT account_id id,starts_at startsAt FROM chat_unread_starts'),
    () => {
      inboxAccountCounts(db, { unread: true });
    },
  );
  const all = [
    ...accounts.flatMap(({ id, source }) =>
      run(() => listInboxSource(db, { source, accountId: id, limit: 50, unread: true })),
    ),
    ...run(() => inboxAccountCounts(db, { unread: true })),
  ];
  // The counts' memo key (memoize-unchanged-inbox-reads D3) is each chat account's stored unread start
  // (complete-uat-ws02 D5): one primary-key read of chat_unread_starts, never a walk of a message table.
  expect(all.filter((s) => s.sql.startsWith('SELECT min(m.timestamp) FROM'))).toEqual([]);
  // One statement (stmt caches it, so the later counts call is recorded here too).
  expect(new Set(starts.map((s) => s.sql)).size).toBe(1);
  const startPlan = plan(starts[0]!).map((l) => l.detail);
  expect(startPlan.filter((d) => /^SCAN /.test(d) && !/json_each/.test(d))).toEqual([]);
  expect(startPlan.some((d) => /^SEARCH chat_unread_starts USING PRIMARY KEY \(account_id=\?\)$/.test(d))).toBe(true);
  // The list (one per account) and the counts (one per account) read the unread rows themselves.
  const seen = all;
  expect(seen).toHaveLength(2 * accounts.length);
  const candidates: Record<InboxSource, RegExp[]> = {
    // The account's own UNREAD rows (migration 059), never another account's labels (D4).
    gmail: [/^SEARCH u USING COVERING INDEX gmail_messages_unread \(account_id=\?\)$/],
    'apple-mail': [/^SEARCH u USING COVERING INDEX apple_mail_messages_unread \(account_id=\?\)$/],
    // The account's held rows Outlook marks unread (migration 072), never another account's.
    'outlook-mail': [/^SEARCH u USING COVERING INDEX outlook_mail_messages_unread \(account_id=\?\)$/],
    imessage: [/^SEARCH u USING COVERING INDEX imessage_messages_account_time \(account_id=\? AND timestamp>\?\)$/],
    whatsapp: [], // The observation index is the only provider candidate walk.
    // A conversation from its read point over its (account, conversation, ts) key; a thread over its own index (migration 060), never the conversation's key.
    slack: [
      /^SEARCH u USING COVERING INDEX slack_chat_history \(account_id=\? AND conversation_id=\? AND ts>\?\)$/,
      /^SEARCH u USING INDEX slack_messages_thread \(account_id=\? AND conversation_id=\? AND thread_ts=\? AND ts>\?\)$/,
    ],
    // The account's received messages Teams marks unread (migration 128), never the account's other messages.
    teams: [/^SEARCH u USING INDEX teams_messages_unread \(account_id=\?\)$/],
  };
  for (const statement of seen) {
    const source = sourceOf(statement),
      lines = plan(statement);
    const details = lines.map((l) => l.detail);
    // The outer loop is the unread rows, looked up by key; never the account's rows.
    expect(lines.find((l) => l.parent === 0)!.detail).toMatch(
      /^SEARCH m USING INDEX sqlite_autoindex_\w+_messages_1 \(record_id=\?\)$/,
    );
    expect(details.some((d) => /^SEARCH [mu] USING .*\(account_id=\?\)$/.test(d) && !/_unread /.test(d))).toBe(false);
    // The only scan reads the partial index of the user's unread choices.
    expect(details.filter((d) => /^SCAN /.test(d))).toEqual([
      'SCAN record_read_state USING COVERING INDEX record_read_state_unread',
    ]);
    if (source === 'whatsapp')
      expect(details.some((d) => d.startsWith('SEARCH chat_read_observations') && d.includes('account_id=?'))).toBe(
        true,
      );
    const read = details.filter((d) => /^(SCAN|SEARCH) u /.test(d));
    expect(read).toHaveLength(candidates[source].length);
    candidates[source].forEach((pattern, i) => expect(read[i]).toMatch(pattern));
  }
});

// Value: protects=Slack's thread reads seek the thread's own (account, conversation, thread, ts) index (migration 060) and Ask's dated unread read bounds Slack's candidates by its date (a conversation read long ago no longer brings every later message onto main), and the post-import file deferral starts from the few pending downloads; fails_when=060's index loses ts, the INDEXED BY is dropped, the `u.timestamp>=@from` bound leaves the candidates, or the deferral walks the account's messages again; why_new=the review found these reads unbounded; seam=EXPLAIN QUERY PLAN over the statements the reads run
it("reads one Slack thread from its own index, bounds Ask's dated Slack candidates by the date, and reconciles file size from the account's download queue", async () => {
  const t = slackHarness(
    [
      catalogEntry('C1', 'channel', { lastRead: slackTs(1_780_000_000) }),
      catalogEntry('D1', 'im', { lastRead: slackTs(1_789_999_000) }),
    ],
    db,
  );
  const root = slackTs(1_790_000_000),
    reply = slackTs(1_790_000_060);
  t.send([
    slackMessage({ conversation: 'C1', ts: root, threadTs: root, replyCount: 2, from: party('U1ANA', 'Anna') }),
    slackMessage({ conversation: 'C1', ts: reply, threadTs: root, from: party('U1ANA', 'Anna') }),
    slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_120), threadTs: root, from: party('U2DEV', 'Dev') }),
  ]);
  db.prepare(
    'INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read) VALUES(?,?,?,1,?)',
  ).run(t.account, 'C1', root, root);
  await indexAll(db);
  // The reader's replies around the opened one, and their counts: the thread's index, in reply order, never sorted.
  const reader = statements(
    (sql) => /FROM slack_messages INDEXED BY slack_messages_thread/.test(sql),
    () => {
      expect(inspectSlack(db, t.record(`message:C1:${reply}`).id)?.thread?.items).toHaveLength(3);
    },
  );
  expect(reader).toHaveLength(3);
  for (const one of reader) {
    const details = plan(one).map((l) => l.detail);
    expect(details[0]).toMatch(
      /^SEARCH slack_messages USING (COVERING )?INDEX slack_messages_thread \(account_id=\? AND conversation_id=\? AND thread_ts=\?( AND ts[<>]\?)?\)$/,
    );
    expect(details).not.toContain('USE TEMP B-TREE FOR ORDER BY');
  }
  // Ask's unread read under its date (the 30-day default): both candidate arms carry it; the conversation arm seeks its time
  // index from the date instead of everything after a read point, the thread arm its own index; Inbox's rule is unchanged.
  const now = Date.UTC(2026, 9, 1),
    from = now - 30 * 86_400_000;
  const bounded = (read: () => unknown) =>
    statements(
      (sql) => /FROM slack_messages m\b/.test(sql) && sql.includes('slack_conversations sc CROSS JOIN'),
      () => {
        read();
      },
    );
  for (const seen of [
    bounded(() => listRecords(db, { unread: true, sources: ['slack'], from, allDayFrom: from, limit: 50 })),
    bounded(() => countRecords(db, { unread: true, sources: ['slack'], from, allDayFrom: from }, 'source', 20, 'UTC')),
  ]) {
    expect(seen).toHaveLength(1);
    expect(seen[0]!.sql.match(/u\.timestamp>=@from/g)).toHaveLength(2);
    const details = plan(seen[0]!)
      .map((l) => l.detail)
      .filter((d) => /^SEARCH u /.test(d));
    expect(details).toEqual([
      'SEARCH u USING INDEX slack_messages_conversation_time (account_id=? AND conversation_id=? AND timestamp>?)',
      'SEARCH u USING INDEX slack_messages_thread (account_id=? AND conversation_id=? AND thread_ts=? AND ts>?)',
    ]);
  }
  // Without a date (Inbox, or Ask with an explicit open range) the candidates are the Inbox rule's, unbounded.
  const open = bounded(() => listRecords(db, { unread: true, sources: ['slack'], limit: 50 }));
  expect(open.length).toBeGreaterThan(0);
  for (const one of open) expect(one.sql).not.toContain('@from');
  // Reconcile bounded batches from the account's queue and read each file size by its key.
  const updates: string[] = [];
  const prepare = db.prepare.bind(db);
  (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
    if (sql.startsWith('UPDATE slack_attachment_downloads')) updates.push(sql);
    return prepare(sql);
  };
  try {
    deferOlderSlackFiles(db, t.account, now);
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
  }
  expect(updates).toHaveLength(1);
  expect(updates[0]).toContain('LIMIT 100');
  for (const sql of updates) {
    const details = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(now, t.account, 25_000_000) as Plan[]).map(
      (row) => row.detail,
    );
    expect(details).toContain('SEARCH d USING INDEX slack_download_queue (account_id=? AND state=?)');
    expect(details).toContain('SEARCH a USING INDEX sqlite_autoindex_slack_attachments_1 (id=?)');
    expect(details.some((line) => /^SCAN (d|a|m)\b/.test(line))).toBe(false);
  }
});

// Value: protects=Prioritized Inbox's counts and bucket pages resolve each sender once per Contact (refactoring-roadmap-2026-10 D3): step 1 walks each account from its own index, and the count and bucket statements look senders up in bound lists instead of running a holder and Contact-kind subquery per row (6.8 s at median on the real profile); fails_when=a per-row sender lookup returns to the count, the bucket where or the grouped conversations, or step 1 scans a message table; seam=EXPLAIN QUERY PLAN over the statements the reads run
it('resolves Prioritized senders per account from its index, never per row, in the counts, the bucket pages and the grouped conversations', async () => {
  const t = slackHarness([catalogEntry('D1', 'im'), catalogEntry('C1', 'channel')], db);
  t.send([
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: slackTs(1_790_000_000),
      from: party('U1ANA', 'Anna'),
      to: [party('U1ANA', 'Anna')],
    }),
    slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_100), from: party('U2DEV', 'Dev') }),
  ]);
  for (const source of ['gmail', 'apple-mail', 'imessage', 'whatsapp'] as const)
    seedRecord(db, source, 'p1', {
      edit: (p) => {
        if (p.source === 'gmail' || p.source === 'apple-mail')
          p.participants = [
            { role: 'sender', kind: 'email', value: 'ana@work.test' },
            { role: 'to', kind: 'email', value: 'me@work.test' },
          ];
      },
    });
  let settled = false;
  for (let i = 0; i < 30 && !settled; i++) {
    await stepContactProjection(db, 'US');
    settled = projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0;
  }
  const { inboxAttentionCounts } = await import('./inbox/inboxAttention');
  const { listInboxConversations } = await import('./inbox/inboxConversations');
  const accounts = db
    .prepare(
      "SELECT id,source FROM source_accounts WHERE source IN ('gmail','apple-mail','imessage','whatsapp','slack')",
    )
    .all() as Array<{ id: string; source: InboxSource }>;
  expect(accounts).toHaveLength(5);
  /** A per-row sender lookup reads a holder, a participant identity or a Contact for each row. */
  const senderTables = /(contact_|contacts|source_participant_identifiers)/;
  const step1 = (sql: string) => sql.includes('LEFT JOIN contact_identity_holders h ON sr.id IS NOT NULL');
  // Step 1's second statement seeks the rows an exact-message star can promote (complete-uat-ws03 D10).
  const starArm = (sql: string) => step1(sql) && sql.includes('AND +m.account_id=@account');
  const counted = (sql: string) => sql.startsWith('WITH counted AS MATERIALIZED');
  const grouped = (sql: string) =>
    sql.includes('WITH groups AS MATERIALIZED') || sql.includes('WITH waiting AS MATERIALIZED');
  const seen = statements(
    (sql) => step1(sql) || counted(sql) || grouped(sql),
    () => {
      inboxAttentionCounts(db);
      inboxAttentionCounts(db, { unread: true });
      for (const bucket of ['attention', 'muted'] as const) {
        listInboxConversations(db, { mode: 'prioritized', bucket, limit: 50 });
        for (const { id, source } of accounts)
          listInboxSource(db, { source, accountId: id, limit: 50, mode: 'prioritized', bucket });
      }
    },
  );
  // Step 1 once per account for every read above (the lists are kept until a commit), each from the account's own index.
  const walks = seen.filter((s) => step1(s.sql) && !starArm(s.sql));
  expect(walks).toHaveLength(accounts.length);
  for (const walk of walks) {
    const lines = plan(walk);
    expect(lines.find((l) => l.parent === 0)!.detail).toMatch(/^SEARCH m USING (COVERING )?INDEX \w+ \(account_id=\?/);
    expect(lines.map((l) => l.detail).filter((d) => /^SCAN /.test(d))).toEqual([]);
  }
  // The starred rows' seek, once per account too, reads each starred message by its record id, never the account's rows.
  const starred = seen.filter((s) => starArm(s.sql));
  expect(starred).toHaveLength(accounts.length);
  for (const seek of starred) {
    const details = plan(seek).map((l) => l.detail);
    expect(details.filter((d) => /^SCAN m\b/.test(d))).toEqual([]);
    expect(
      details.some((d) => /^SEARCH m USING .*\(record_id=\?\)/.test(d)),
      details.join('\n'),
    ).toBe(true);
  }
  // The counts (all and unread) and the grouped buckets: no statement reads a sender's holders or Contacts.
  const reads = seen.filter((s) => !step1(s.sql));
  expect(reads.filter((s) => counted(s.sql))).toHaveLength(2 * accounts.length);
  expect(reads.filter((s) => grouped(s.sql)).length).toBeGreaterThanOrEqual(2 * accounts.length);
  for (const read of reads) {
    const details = plan(read).map((l) => l.detail);
    expect(
      details.filter((d) => senderTables.test(d)),
      read.sql.slice(0, 60),
    ).toEqual([]);
    // Local conversation favorites may be checked per message, but only by their exact unique target key.
    for (const favoriteLookup of details.filter((d) => /chat_favorites/.test(d)))
      expect(favoriteLookup).toMatch(/SEARCH cf USING (?:COVERING )?INDEX .* \(target_key=\?\)/);
    expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
  }
});

// Value: protects=the grouped Inbox groups each account's qualifying rows in one pass and reads the page's groups by seeks (or, for a mail account with many threads, by a lazy newest-first walk), with one statement for the page's targets, instead of a representative lookup per group and a statement per row (refactoring-roadmap-2026-10 R3); fails_when=the representative returns to the grouping statement, a statement runs per listed group, the walk sorts (so it cannot stop early) or a facts read scans a message table; why_new=R3 rewrote the read; seam=EXPLAIN QUERY PLAN over the statements the read runs
it('groups the Inbox per account in one pass and reads the page by seeks, never per group or per row', async () => {
  for (let i = 0; i < 510; i++)
    seedRecord(db, 'gmail', `g${i}`, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = `t${i}`;
          p.timestamp = 1000 + i;
          p.labels = i % 3 ? ['INBOX'] : ['INBOX', 'UNREAD'];
        }
      },
    });
  for (const source of ['apple-mail', 'imessage', 'whatsapp', 'slack'] as const)
    seedRecord(db, source, 'p1', {
      edit: (p) => {
        if (p.source === 'apple-mail') p.mailboxKey = 'imap://account/Inbox';
      },
    });
  const { listInboxConversations } = await import('./inbox/inboxConversations');
  const tables = /\b(gmail|apple_mail|imessage|whatsapp|slack)_messages\b/;
  const grouping = (sql: string) => sql.includes('WITH groups AS MATERIALIZED');
  const named = (sql: string) => sql.startsWith('WITH g AS');
  const walked = (sql: string) => /INDEXED BY \w+_messages_account_time/.test(sql) && sql.startsWith('SELECT w.');
  // The facts statement wraps its union to read each target's unread state (speed-inbox-and-unread).
  const facts = (sql: string) => sql.startsWith('SELECT f.*') && sql.includes("SELECT 'native' kind");
  const perRow = (sql: string) => /^SELECT m\.record_id FROM \w+_messages m WHERE/.test(sql);
  for (const unread of [false, true]) {
    const seen = statements(
      (sql) => tables.test(sql),
      () => {
        listInboxConversations(db, { limit: 50, unread }, 2000);
      },
    );
    // No statement per listed group or row: one grouping statement per account, then the page and its targets.
    expect(seen.filter((s) => perRow(s.sql))).toEqual([]);
    expect(seen.filter((s) => grouping(s.sql))).toHaveLength(5);
    // An account with no qualifying group reads no page.
    const pages = seen.filter((s) => named(s.sql) || walked(s.sql));
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.length).toBeLessThanOrEqual(5);
    expect(seen.filter((s) => facts(s.sql)).length).toBeGreaterThan(0);
    expect(seen.filter((s) => facts(s.sql)).length).toBeLessThanOrEqual(5);
    for (const s of seen.filter((s) => grouping(s.sql))) {
      const details = plan(s).map((l) => l.detail);
      // The grouping pass looks up no conversation: representatives are read for the page's groups only.
      expect(
        details.filter((d) =>
          /^SEARCH m USING .*\(account_id=\? AND (thread_id|chat_guid|chat_jid|conversation_id)=\?/.test(d),
        ),
      ).toEqual([]);
      expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
    }
    for (const s of seen.filter((s) => named(s.sql) || facts(s.sql))) {
      const details = plan(s).map((l) => l.detail);
      expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
      expect(details.some((d) => /^SCAN j VIRTUAL TABLE/.test(d))).toBe(true);
    }
    // Gmail's 510 threads: walked newest first down its time index, in index order, so the page stops the walk.
    const walk = seen.filter((s) => walked(s.sql));
    expect(walk).toHaveLength(unread ? 0 : 1);
    for (const s of walk) {
      const lines = plan(s);
      expect(lines.find((l) => l.parent === 0)!.detail).toBe(
        'SEARCH w USING INDEX gmail_messages_account_time (account_id=?)',
      );
      expect(lines.map((l) => l.detail).filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
      expect(lines.map((l) => l.detail)).toContain(
        'SEARCH n USING COVERING INDEX gmail_thread_history (account_id=? AND thread_id=? AND <expr>>?)',
      );
    }
  }
});

// Value: protects=Starred's grouping pass starts from star evidence (partial indexes, the star tables, the conversation index), never from every message of the account; fails_when=the starred filter becomes an OR or loses '+m.account_id' and SQLite walks the account's time index; why_new=consolidate-inbox-filters Starred; seam=EXPLAIN QUERY PLAN over the statements the read runs
it('groups Starred from each source’s star evidence, never every message of an account', async () => {
  for (let i = 0; i < 40; i++)
    seedRecord(db, 'gmail', `g${i}`, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = `t${i}`;
          p.labels = i % 10 ? ['INBOX'] : ['INBOX', 'STARRED'];
        }
      },
    });
  seedRecord(db, 'apple-mail', 'a1', {
    edit: (p) => {
      if (p.source === 'apple-mail') p.flagged = true;
    },
  });
  // Outlook (final review Minor 8): a flagged message in a held folder, and one flagged in Deleted Items.
  for (const [key, held] of [
    ['o1', true],
    ['o2', false],
  ] as const)
    seedRecord(db, 'outlook-mail', key, {
      folder: held
        ? { id: 'f-archive', role: 'archive', name: 'Archive', held: true }
        : { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.threadId = `ot-${key}`;
          p.flagged = true;
          p.isRead = false;
        }
      },
    });
  const w = seedRecord(db, 'whatsapp', 'w1');
  db.prepare(
    'INSERT INTO whatsapp_starred_messages SELECT account_id,chat_jid,message_id,1 FROM whatsapp_messages WHERE record_id=?',
  ).run(w.id);
  const im = seedRecord(db, 'imessage', 'i1');
  const chatGuid = db.prepare('SELECT chat_guid FROM imessage_messages WHERE record_id=?').pluck().get(im.id) as string;
  const { setChatConversationStar } = await import('./chat/chatFavorites');
  setChatConversationStar(
    db,
    { source: 'imessage', accountId: im.account_id, identity: { kind: 'native', id: chatGuid } },
    true,
    1,
  );
  const t = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  t.send([slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_000), from: party('U1ANA', 'Anna') })]);
  const { listInboxStarred } = await import('./inbox/inboxStarred');
  const { listInboxConversations } = await import('./inbox/inboxConversations');
  const seen = statements(
    (sql) => sql.includes('WITH groups AS MATERIALIZED'),
    () => {
      expect(listInboxStarred(db, { choice: { kind: 'all' } }).rows).toHaveLength(9);
    },
  );
  expect(seen).toHaveLength(6);
  const byEvidence: Record<string, RegExp> = {
    gmail_messages: /gmail_messages_starred/,
    apple_mail_messages: /apple_mail_messages_flagged/,
    outlook_mail_messages: /outlook_mail_messages_starred/,
    whatsapp_messages: /whatsapp_starred_messages/,
    imessage_messages: /chat_favorites/,
    slack_messages: /slack_conversations/,
  };
  for (const s of seen) {
    const lines = plan(s),
      details = lines.map((l) => l.detail);
    expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
    // Never the account's whole time index as the outer loop.
    expect(outerLoop(lines).some((d) => /_account_time \(account_id=\?\)$/.test(d))).toBe(false);
    const table = Object.keys(byEvidence).find((name) => s.sql.includes(`FROM ${name} m`))!;
    expect(details.join('\n')).toMatch(byEvidence[table]!);
  }
  // Starred narrowed to unread (move-unread-starred-to-filters D2): the same star evidence first, then each starred
  // conversation's own history index for an unread message, never the account's rows or a full scan of the history.
  const narrowed = statements(
    (sql) => sql.includes('WITH groups AS MATERIALIZED'),
    () => {
      listInboxStarred(db, { choice: { kind: 'all' }, unread: true });
    },
  );
  expect(narrowed).toHaveLength(6);
  const { INBOX_HISTORY_INDEX } = await import('./inbox/inboxMembership');
  const sourceOf: Record<string, InboxSource> = {
    gmail_messages: 'gmail',
    apple_mail_messages: 'apple-mail',
    outlook_mail_messages: 'outlook-mail',
    whatsapp_messages: 'whatsapp',
    imessage_messages: 'imessage',
    slack_messages: 'slack',
  };
  for (const s of narrowed) {
    const lines = plan(s),
      details = lines.map((l) => l.detail);
    expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
    expect(outerLoop(lines).some((d) => /_account_time \(account_id=\?\)$/.test(d))).toBe(false);
    const table = Object.keys(sourceOf).find((name) => s.sql.includes(`FROM ${name} m`))!;
    const index = INBOX_HISTORY_INDEX[sourceOf[table]!];
    expect(details.join('\n')).toMatch(new RegExp(`SEARCH m USING (COVERING )?INDEX ${index} \\(account_id=\\? AND`));
  }
  // Star state on rows (All, Unread, Starred alike): one batched statement per account with rows on the page, never per row,
  // and each evidence probe is a keyed SEARCH, never a scan of the account's messages.
  const starLookups = statements(
    (sql) => sql.includes('FROM json_each(@groups) j') && /\) star,/.test(sql),
    () => {
      listInboxConversations(db, { limit: 50 });
    },
  );
  expect(starLookups.length).toBeGreaterThan(0);
  expect(starLookups.length).toBeLessThanOrEqual(6);
  for (const s of starLookups)
    expect(
      plan(s)
        .map((l) => l.detail)
        .some((d) => /^SCAN m\b/.test(d)),
    ).toBe(false);
});

// Value: protects=the All sources feed walks each account's record ids from its Inbox or unread index after the shared cursor and reads only the page's rows, instead of reading a full page of rows per account and sorting every unread row (refactoring-roadmap-2026-10 R3); fails_when=the feed lists through each source's row read again, a walk sorts the account's rows, or rows are read beyond the page; why_new=R3 rewrote the read; seam=EXPLAIN QUERY PLAN over the statements the read runs
it("walks the feed's ids from each account's Inbox or unread index and reads only the page's rows", async () => {
  for (const source of ['gmail', 'apple-mail', 'imessage', 'whatsapp'] as const)
    for (let i = 0; i < 3; i++)
      seedRecord(db, source, `f${i}`, {
        ...(i === 2 ? { accountKey: `${source}-second` } : {}),
        edit: (p) => {
          if (p.source === 'gmail') p.labels = ['INBOX', 'UNREAD'];
          if (p.source === 'apple-mail') p.mailboxKey = 'imap://account/Inbox';
          if (p.source === 'imessage' || p.source === 'whatsapp') p.timestamp = Date.now() - 60_000;
        },
      });
  const { listInboxFeed } = await import('./inbox/inboxFeed');
  const walk = (sql: string) => sql.startsWith('SELECT m.record_id id,m.timestamp FROM');
  const accounts = db
    .prepare("SELECT count(*) FROM source_accounts WHERE source IN ('gmail','apple-mail','imessage','whatsapp')")
    .pluck()
    .get() as number;
  for (const unread of [false, true]) {
    const seen = statements(
      (sql) => /\b(gmail|apple_mail|imessage|whatsapp|slack)_messages\b/.test(sql),
      () => {
        listInboxFeed(db, { limit: 2, unread });
      },
    );
    const walks = seen.filter((s) => walk(s.sql));
    expect(walks.length).toBeGreaterThanOrEqual(accounts);
    for (const s of walks) {
      const details = plan(s).map((l) => l.detail);
      expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
      if (!unread) {
        // The Inbox rows down the account's time index, in its order: no sort, so LIMIT stops the walk.
        expect(details[0]).toMatch(/^SEARCH m USING INDEX \w+_messages_account_time \(account_id=\?\)$/);
        expect(details.filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
      }
    }
    if (unread) {
      // Gmail's unread rows from their own index, sorting only equal timestamps; never every unread row.
      const gmail = walks.filter((s) => s.sql.includes('INDEXED BY gmail_messages_unread'));
      expect(gmail.length).toBeGreaterThan(0);
      for (const s of gmail) {
        const details = plan(s).map((l) => l.detail);
        expect(details[0]).toMatch(
          /^SEARCH m USING COVERING INDEX gmail_messages_unread \(account_id=\? AND timestamp/,
        );
        expect(details.filter((d) => /TEMP B-TREE FOR ORDER BY/.test(d))).toEqual([]);
      }
    }
    // Rows are read for the page only: every row read names its ids, two in all.
    const rows = seen.filter((s) => /normalized_preview/.test(s.sql));
    expect(rows.length).toBeGreaterThan(0);
    const ids = rows.map((s) => (s.args[0] as { selectedIds?: string }).selectedIds);
    expect(ids.every((v) => typeof v === 'string')).toBe(true);
    expect(ids.reduce((n, v) => n + (JSON.parse(v!) as string[]).length, 0)).toBe(2);
  }
});

// Value: protects=retain-deleted-source-records: each mail account's Standard Inbox list and the feed's Inbox walk read
// current records only through currentRecordSql (active), whose held rows come once from migration 070's partial
// source_records_deleted, never a lookup per row, while the list still walks the account's time index in order;
// fails_when=the active term is dropped (a retained message lists) or reshaped into a per-row registry probe or a
// sort; why_new=task 3 fix round 2; seam=EXPLAIN QUERY PLAN over the statements the reads run
it('reads each mail Inbox list and feed walk down its time index, held rows once from source_records_deleted', async () => {
  for (const source of ['gmail', 'apple-mail', 'outlook-mail'] as const)
    for (let i = 0; i < 3; i++)
      seedRecord(db, source, `h${i}`, {
        edit: (p) => {
          if (p.source === 'gmail') p.labels = ['INBOX'];
          if (p.source === 'apple-mail') p.mailboxKey = 'imap://account/Inbox';
        },
      });
  const { listInboxFeed } = await import('./inbox/inboxFeed');
  const accounts = db
    .prepare("SELECT id,source FROM source_accounts WHERE source IN ('gmail','apple-mail','outlook-mail')")
    .all() as Array<{ id: string; source: 'gmail' | 'apple-mail' | 'outlook-mail' }>;
  const mail = (sql: string) => /\b(gmail|apple_mail|outlook_mail)_messages m\b/.test(sql);
  const seen = statements(mail, () => {
    for (const { id, source } of accounts) listInboxSource(db, { source, accountId: id, limit: 50 });
    listInboxFeed(db, { limit: 2 });
  });
  const held = seen.filter((s) => /NOT IN \(SELECT id FROM source_records WHERE account_id=@account/.test(s.sql));
  // The feed's page hydration (its ids, by key) carries the same term; the walks are the rest.
  const lists = held.filter((s) => !s.sql.includes('@selectedIds'));
  // One Standard list per account, and one feed walk per account.
  expect(lists.length).toBe(accounts.length * 2);
  for (const s of lists) {
    const details = plan(s).map((l) => l.detail);
    if (process.env.BRIEF_PRINT_PLANS) console.log(JSON.stringify(details));
    expect(outerLoop(plan(s))[0]).toMatch(
      /^SEARCH m USING (COVERING )?INDEX \w+_messages_account_time \(account_id=\?\)$/,
    );
    expect(details.filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
    expect(
      details.filter((d) => /^(SCAN|SEARCH) source_records USING COVERING INDEX source_records_deleted\b/.test(d)),
    ).toHaveLength(1);
    expect(
      details.filter((d) => /^SEARCH source_records USING INDEX sqlite_autoindex|^SCAN source_records\b/.test(d)),
    ).toEqual([]);
  }
});

// Value: protects=retain-deleted-source-records final review (Important 1): each chat account's Content list, Standard
// and Unread Inbox lists and the feed's id walks read current records only through currentRecordSql, whose held rows
// come once from migration 070's partial source_records_deleted, never a lookup per row, while each list keeps the
// walk it had (the account's time index, or its unread walks); fails_when=the term is dropped (a message whose Delete
// from Brief was accepted lists until the purge's records phase runs) or reshaped into a per-row registry probe or a
// new sort; why_new=the final review found the chat lists unfenced; seam=EXPLAIN QUERY PLAN over the statements the reads run
it('reads each chat list and feed walk with its own walk, held rows once from source_records_deleted', async () => {
  for (const source of ['imessage', 'whatsapp'] as const)
    for (let i = 0; i < 3; i++)
      seedRecord(db, source, `c${i}`, {
        edit: (p) => {
          if (p.source === 'imessage' || p.source === 'whatsapp') p.timestamp = Date.now() - 60_000;
        },
      });
  for (let i = 0; i < 3; i++) seedRecord(db, 'slack', `c${i}`);
  const { listInboxFeed } = await import('./inbox/inboxFeed');
  const { listInspectedContent } = await import('./source/sourceInspection');
  const accounts = db
    .prepare("SELECT id,source FROM source_accounts WHERE source IN ('imessage','whatsapp','slack')")
    .all() as Array<{ id: string; source: 'imessage' | 'whatsapp' | 'slack' }>;
  expect(accounts).toHaveLength(3);
  const chat = (sql: string) => /\b(imessage|whatsapp|slack)_messages m\b/.test(sql);
  const seen = statements(chat, () => {
    for (const { id, source } of accounts) {
      listInspectedContent(db, { source, accountId: id, limit: 50 });
      listInboxSource(db, { source, accountId: id, limit: 50 });
      listInboxSource(db, { source, accountId: id, limit: 50, unread: true });
    }
    listInboxFeed(db, { limit: 2 });
    listInboxFeed(db, { limit: 2, unread: true });
  });
  const held = seen.filter((s) => /NOT IN \(SELECT id FROM source_records WHERE account_id=@account/.test(s.sql));
  // Content, Standard and Unread per account, the feed walks (Standard one per account, Unread one per unread walk) and
  // the feed's page hydration.
  const walks = held.filter((s) => s.sql.startsWith('SELECT m.record_id id,m.timestamp FROM'));
  const lists = held.filter((s) => !walks.includes(s) && !s.sql.includes('@selectedIds'));
  expect(lists).toHaveLength(accounts.length * 3);
  expect(walks.length).toBeGreaterThanOrEqual(accounts.length * 2);
  expect(held.some((s) => s.sql.includes('@selectedIds'))).toBe(true);
  if (process.env.BRIEF_PRINT_PLANS)
    for (const s of held)
      console.log(s.sql.slice(0, 60).replace(/\s+/g, ' '), JSON.stringify(plan(s).map((l) => l.detail)));
  for (const s of held) {
    const lines = plan(s),
      details = lines.map((l) => l.detail);
    // The registry term: one read of the account's few deleted records, never a probe per row or a registry scan.
    expect(
      details.filter((d) => /^(SCAN|SEARCH) source_records USING COVERING INDEX source_records_deleted\b/.test(d)),
    ).toHaveLength(1);
    expect(
      details.filter((d) => /^SEARCH source_records USING INDEX sqlite_autoindex|^SCAN source_records\b/.test(d)),
    ).toEqual([]);
    expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
  }
  // Each keeps its walk: the Content and Standard lists and the feed's Standard walks go down the account's time index
  // in order (no sort, so LIMIT stops the walk); the iMessage and WhatsApp feed unread walks go down it from the
  // window's start; the Unread lists and the remaining unread walks start from their unread candidates by key, as
  // the Unread test above pins; the feed's hydration reads its ids. The registry term adds only its list subquery.
  const time =
    /^SEARCH m USING INDEX (imessage|whatsapp|slack)_messages_account_time \(account_id=\?( AND timestamp>\?( AND timestamp<\?)?)?\)$/;
  const byKey = /^SEARCH m USING INDEX sqlite_autoindex_(imessage|whatsapp|slack)_messages_1 \(record_id=\?\)$/;
  let walked = 0;
  for (const s of held) {
    const lines = plan(s),
      outer = outerLoop(lines)[0]!;
    expect(outer, s.sql.slice(0, 80)).toMatch(new RegExp(`${time.source}|${byKey.source}`));
    if (time.test(outer)) {
      walked++;
      expect(lines.map((l) => l.detail).filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
    }
  }
  // Content, Standard and the feed's Standard walk, per account, at least.
  expect(walked).toBeGreaterThanOrEqual(accounts.length * 3);
});

// Value: protects=chat Threads reads each Slack account's roots with their newest message in one statement over the thread and parent indexes, and the page's counts, parents and follow state in one json_each statement, instead of statements per listed root (refactoring-roadmap-2026-10 R3); fails_when=a per-root detail, parent or follow statement returns, or the roots statement scans a message table; why_new=R3 rewrote the read; seam=EXPLAIN QUERY PLAN over the statements the read runs
it("reads chat threads' roots in one statement per account, and the page in one more", async () => {
  const t = slackHarness([catalogEntry('C1', 'channel')], db);
  const parents = [1_790_000_000, 1_790_000_100, 1_790_000_200].map((s) => slackTs(s));
  t.send(
    parents.flatMap((parent, i) => [
      slackMessage({ conversation: 'C1', ts: parent, from: party('U1ANA', 'Anna'), threadTs: parent, replyCount: 2 }),
      slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_000 + i * 100 + 10),
        from: party('U2DEV', 'Dev'),
        threadTs: parent,
        mentionsSelf: true,
      }),
      slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_000 + i * 100 + 20),
        from: party('U2DEV', 'Dev'),
        threadTs: parent,
      }),
    ]),
  );
  const { listChatThreads } = await import('./chat/chatThreads');
  const seen = statements(
    () => true,
    () => {
      expect(
        listChatThreads(db, { scope: { sources: ['slack'], accountIds: [] } }).items.map((i) => i.replies),
      ).toEqual([2, 2, 2]);
    },
  );
  const roots = seen.filter((s) => s.sql.startsWith('WITH roots AS MATERIALIZED'));
  expect(roots).toHaveLength(1);
  const details = plan(roots[0]!).map((l) => l.detail);
  expect(details.some((d) => /^SCAN (m|slack_messages)\b/.test(d))).toBe(false);
  // Replies over the thread index, the parent over its (account, conversation, ts) key.
  expect(
    details.some((d) => d.includes('slack_messages_thread (account_id=? AND conversation_id=? AND thread_ts=?')),
  ).toBe(true);
  expect(details.some((d) => /\(account_id=\? AND conversation_id=\? AND ts=\?\)/.test(d))).toBe(true);
  // The page: one json_each statement for the listed roots, and nothing per root.
  expect(seen.filter((s) => s.sql.includes('FROM json_each(@roots) j'))).toHaveLength(1);
  expect(seen.filter((s) => /chat_follow_overrides WHERE account_id=\? AND source=\?/.test(s.sql))).toEqual([]);
  expect(seen.filter((s) => s.sql.startsWith('SELECT subscribed FROM slack_threads'))).toEqual([]);
  expect(seen.filter((s) => s.sql.includes('SELECT count(CASE WHEN m.ts'))).toEqual([]);
});

// Value: protects=Inbox's Threads unread count reads an account's roots once and counts the unread ones in one json_each statement over the thread, parent and read-point keys; fails_when=a per-root statement returns, the count reads parent previews, or it scans a message or read-point table; why_new=consolidate-inbox-filters 3.7 added the count; seam=EXPLAIN QUERY PLAN over the statements the count runs
it('counts chat threads with unread replies in one statement per account over the message indexes', async () => {
  const t = slackHarness([catalogEntry('C1', 'channel', { lastRead: slackTs(1_800_000_000) })], db);
  const parents = [1_790_000_000, 1_790_000_100, 1_790_000_200].map((s) => slackTs(s));
  t.send(
    parents.flatMap((parent, i) => [
      slackMessage({ conversation: 'C1', ts: parent, from: party('U1ANA', 'Anna'), threadTs: parent, replyCount: 1 }),
      slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_000 + i * 100 + 10),
        from: party('U2DEV', 'Dev'),
        threadTs: parent,
        mentionsSelf: true,
      }),
    ]),
  );
  // The first discussion is read through its parent only: its reply is unread.
  db.prepare(
    "INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read) VALUES(?,'C1',?,1,?)",
  ).run(t.account, parents[0], parents[0]);
  const { countChatThreads } = await import('./chat/chatThreads');
  const seen = statements(
    () => true,
    () => {
      expect(
        countChatThreads(db, { scope: { sources: ['slack'], accountIds: [] }, unreadReplies: true }, 1_790_000_300_000),
      ).toBe(1);
    },
  );
  const counts = seen.filter((s) => s.sql.includes('FROM json_each(@roots) j'));
  expect(counts).toHaveLength(1);
  const details = plan(counts[0]!).map((l) => l.detail);
  // Only the bound roots are walked; replies over the thread index, the parent over its key, read points by key.
  expect(details.filter((d) => /^SCAN /.test(d) && !/^SCAN j\b/.test(d))).toEqual([]);
  expect(
    details.some((d) => d.includes('slack_messages_thread (account_id=? AND conversation_id=? AND thread_ts=?')),
  ).toBe(true);
  expect(details.some((d) => /\(account_id=\? AND conversation_id=\? AND ts=\?\)/.test(d))).toBe(true);
  // Membership reads Brief's follow choices (WS-03 D3) in the roots statement only; the count reads no preview.
  expect(seen.filter((s) => /normalized_preview/.test(s.sql))).toEqual([]);
  expect(counts.filter((s) => /chat_follow_overrides/.test(s.sql))).toEqual([]);
});

// Value: protects=Threads' authored arm seeks the user's own originals over slack_chat_outgoing_roots (migration 082) and each one's other-person reply over the thread index, and follow precedence reads chat_follow_overrides by its key; fails_when=the arm or the follow wrapper scans slack_messages or the overrides; why_new=complete-uat-ws03-chat-threads-stars D3 added the authored arm and Follow/Unfollow precedence; seam=EXPLAIN QUERY PLAN over the count statement
it('authored arm uses slack_chat_outgoing_roots and the thread index', async () => {
  const t = slackHarness([catalogEntry('C1', 'channel')], db);
  const parents = [1_790_000_000, 1_790_000_100, 1_790_000_200].map((s) => slackTs(s));
  t.send(
    parents.flatMap((parent, i) => [
      slackMessage({ conversation: 'C1', ts: parent, from: party('U0ME', 'Me'), threadTs: parent, replyCount: 1 }),
      slackMessage({
        conversation: 'C1',
        ts: slackTs(1_790_000_000 + i * 100 + 10),
        from: party('U2DEV', 'Dev'),
        threadTs: parent,
      }),
    ]),
  );
  setChatFollow(
    db,
    { source: 'slack', accountId: t.account, nativeConversationId: 'C1', parentId: parents[0]! },
    false,
    1,
  );
  const { countChatThreads } = await import('./chat/chatThreads');
  const seen = statements(
    (sql) => sql.includes('slack_chat_outgoing_roots'),
    () => {
      expect(countChatThreads(db, { scope: { sources: ['slack'], accountIds: [] } })).toBe(2);
    },
  );
  expect(seen).toHaveLength(1);
  const details = plan(seen[0]!).map((l) => l.detail);
  expect(details.some((d) => d.includes('USING INDEX slack_chat_outgoing_roots (account_id=?)'))).toBe(true);
  expect(
    details.some((d) => d.includes('slack_messages_thread (account_id=? AND conversation_id=? AND thread_ts=?')),
  ).toBe(true);
  // No message or override table is walked: every read seeks a key.
  expect(details.filter((d) => /^SCAN (m|reply|o|u|f|slack_messages|chat_follow_overrides)\b/.test(d))).toEqual([]);
});

// Value: protects=followed iMessage roots and page facts seek held messages through their native indexes; fails_when=either read scans the messages table; why_new=R3's plan check covered Slack only; seam=EXPLAIN QUERY PLAN over the statements the read runs
it("seeks iMessage threads' followed roots and page facts through message indexes", async () => {
  const root = seedRecord(db, 'imessage', 'root');
  seedRecord(db, 'imessage', 'reply', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  setChatFollow(
    db,
    { source: 'imessage', accountId: root.account_id, nativeConversationId: 'chat', parentId: 'root' },
    true,
    1,
  );
  const { listChatThreads } = await import('./chat/chatThreads');
  const seen = statements(
    () => true,
    () => {
      expect(listChatThreads(db, { scope: { sources: ['imessage'], accountIds: [] } }).items).toHaveLength(1);
    },
  );
  const roots = seen.filter((s) => s.sql.startsWith('WITH RECURSIVE') && s.sql.includes('json_group_array'));
  const facts = seen.filter((s) => s.sql.includes('FROM json_each(@roots) j ORDER BY j.key'));
  expect(roots).toHaveLength(1);
  expect(facts).toHaveLength(1);
  const rootDetails = plan(roots[0]!).map((l) => l.detail);
  const factDetails = plan(facts[0]!).map((l) => l.detail);
  expect(rootDetails.some((d) => /^SCAN (m|p|imessage_messages)\b/.test(d))).toBe(false);
  expect(factDetails.some((d) => /^SCAN (m|p|imessage_messages)\b/.test(d))).toBe(false);
  expect(rootDetails).toContain(
    'SEARCH m USING INDEX imessage_thread_guid (account_id=? AND chat_guid=? AND thread_originator_guid=?)',
  );
  expect(rootDetails).toContain(
    'SEARCH m USING INDEX imessage_reply_guid (account_id=? AND chat_guid=? AND reply_to_guid=?)',
  );
  expect(rootDetails).toContain('SEARCH m USING INDEX imessage_native_guid (account_id=? AND chat_guid=? AND guid=?)');
  expect(rootDetails).toContain('SEARCH p USING INDEX imessage_native_guid (account_id=? AND chat_guid=? AND guid=?)');
  expect(rootDetails).toContain('SEARCH p USING INDEX imessage_messages_chat_time (account_id=?)');
  expect(factDetails).toContain('SEARCH p USING INDEX imessage_native_guid (account_id=? AND chat_guid=? AND guid=?)');
  expect(factDetails).toContain('SEARCH m USING INDEX imessage_native_guid (account_id=? AND chat_guid=?)');
});

// Value: protects=a Threads target under Messages seeks the record and reads the followed members once, never walking the account's messages; fails_when=the record-id list is planned per row or the account time index is scanned; why_new=consolidate-inbox-filters K20 Threads eligibility; seam=EXPLAIN QUERY PLAN
it('resolves a Messages Threads target by seeks, reading the followed members once', async () => {
  const root = seedRecord(db, 'imessage', 'root');
  const reply = seedRecord(db, 'imessage', 'reply', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  setChatFollow(
    db,
    { source: 'imessage', accountId: root.account_id, nativeConversationId: 'chat', parentId: 'root' },
    true,
    1,
  );
  const { resolveInboxConversationTarget } = await import('./inbox/inboxConversations');
  const seen = statements(
    (sql) => sql.startsWith('SELECT 1 FROM imessage_messages m') && sql.includes('m.record_id=@record'),
    () => {
      expect(resolveInboxConversationTarget(db, { scope: { view: 'threads' }, recordId: reply.id })?.qualifying).toBe(
        true,
      );
    },
  );
  expect(seen).toHaveLength(1);
  const lines = plan(seen[0]!);
  const details = lines.map((l) => l.detail);
  expect(outerLoop(lines)).toEqual(['SEARCH m USING INDEX sqlite_autoindex_imessage_messages_1 (record_id=?)']);
  expect(details.some((d) => /^SCAN (m|imessage_messages)\b/.test(d))).toBe(false);
  expect(details.filter((d) => d.startsWith('LIST SUBQUERY'))).toHaveLength(1);
});

// Value: protects=Drafts and Sent walk each stream's own index in order and stop at the page, and resolve Apple Mail's role mailboxes once per account per page from the covering mailbox index; fails_when=a stream sorts in a temporary B-tree, scans the account's messages, or the mailbox lookup runs per row or sorts; why_new=consolidate-inbox-filters Drafts & Sent; seam=EXPLAIN QUERY PLAN
it('walks each Drafts and Sent stream down its own index without sorting', async () => {
  for (const labels of [['SENT'], ['DRAFT']])
    seedRecord(db, 'gmail', labels[0]!, {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = labels;
      },
    });
  for (const [key, mailbox] of [
    ['as', 'imap://a/Sent'],
    ['as2', 'imap://a/Sent'],
    ['ad', 'imap://a/Drafts'],
    ['ai', 'imap://a/INBOX'],
  ] as const)
    seedRecord(db, 'apple-mail', key, {
      edit: (p) => {
        if (p.source === 'apple-mail') p.mailboxKey = mailbox;
      },
    });
  for (const source of ['whatsapp', 'imessage'] as const)
    seedRecord(db, source, 'o', {
      edit: (p) => {
        if (p.source === source) p.direction = 'outgoing';
      },
    });
  const t = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
  t.send([
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: slackTs(1_790_000_000),
      from: party('U0ME'),
      to: [party('U1')],
    }),
  ]);
  const r = db.prepare("SELECT account_id FROM imessage_messages WHERE record_id='imessage:o'").pluck().get() as string;
  const { saveChatDraft } = await import('./chat/chatDrafts');
  saveChatDraft(
    db,
    {
      target: { source: 'imessage', accountId: r, nativeConversationId: 'chat', parentId: null, recipients: [] },
      revision: 0,
      body: 'x',
    },
    1,
  );
  const { listInboxDrafts, listInboxSent } = await import('./inbox/inboxOutbox');
  const indexes =
    /INDEXED BY (gmail_messages_(sent|draft)|apple_mail_messages_mailbox_time|\w+_messages_outgoing|chat_drafts_updated)\b/;
  const roleLookups = (sql: string) => sql.includes('WITH RECURSIVE mailboxes');
  const seen = statements(
    (sql) => (indexes.test(sql) && sql.includes('ORDER BY')) || roleLookups(sql),
    () => {
      expect(listInboxSent(db, { choice: { kind: 'all' } }).total).toBe(6);
      expect(listInboxDrafts(db, { choice: { kind: 'all' } }).total).toBe(3);
    },
  );
  const walks = seen.filter((s) => !roleLookups(s.sql)),
    lookups = seen.filter((s) => roleLookups(s.sql));
  // Sent: Gmail, the Apple Mail Sent mailbox, three chats; Drafts: Gmail, the Apple Mail Drafts mailbox, local drafts.
  expect(walks).toHaveLength(8);
  for (const s of walks) {
    const details = plan(s).map((l) => l.detail);
    expect(details.filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
    expect(outerLoop(plan(s))[0]).toMatch(new RegExp(`USING (COVERING )?INDEX ${indexes.exec(s.sql)![1]} `));
  }
  // A Teams draft's pending mark seeks the account's pending attempts (teams_pending), and a new Teams chat's key and
  // people seek their rows: each draft row adds seeks only, never a scan of attempts, accounts or recipients.
  const drafts = walks.find((s) => s.sql.includes('INDEXED BY chat_drafts_updated'))!;
  // The aliases: `a` is teams_attempts, then source_accounts; `p` is chat_draft_recipients.
  const inner = plan(drafts)
    .map((l) => l.detail)
    .filter((d) => /^(SEARCH|SCAN) (a|p)\b/.test(d));
  expect(inner).toEqual([
    'SEARCH a USING INDEX teams_pending (account_id=?)',
    expect.stringMatching(/^SEARCH a USING (COVERING )?INDEX \w+ \(id=\?\)$/),
    expect.stringMatching(/^SEARCH p USING (COVERING )?INDEX \w+ \(draft_id=\?\)$/),
  ]);
  // One role lookup per Apple Mail account per page (two pages here): a skip-scan of the covering mailbox index,
  // one seek per distinct key (the first at account_id=?, each next past the last key), never a walk of the
  // account's messages and no temporary B-tree.
  expect(lookups).toHaveLength(2);
  for (const s of lookups) {
    const details = plan(s).map((l) => l.detail);
    expect(details.filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
    const searches = details.filter((d) => /apple_mail_messages\b/.test(d));
    expect(searches).toEqual([
      'SEARCH apple_mail_messages USING COVERING INDEX apple_mail_messages_mailbox (account_id=?)',
      'SEARCH apple_mail_messages USING COVERING INDEX apple_mail_messages_mailbox (account_id=? AND mailbox_key>?)',
    ]);
  }
});

// Value: protects=the sidebar's filter counts (R12, consolidate-inbox-filters 8.4) count each Gmail account's Inbox and unread members in one walk of 070's covering gmail_messages_inbox and Slack's members in one walk of its covering slack_messages_incoming, never the account's time index or a row read per unread message, and test every count's held rows against the few records pending deletion (070's source_records_deleted) instead of a source_records lookup per row; fails_when=gmail_messages_inbox or source_records_deleted is dropped or no longer covers, the Gmail pass splits back into an all and an unread count, a count reverts to the per-row EXISTS, or slack_messages_outgoing stops covering Slack's held Sent rows; why_new=8.3 measured R12 at ~250 ms warm and 1.4 s cold on the real profile, 1.2 s of it the Gmail Inbox count; seam=EXPLAIN QUERY PLAN over the count statements inboxFilterCounts runs
it('counts Gmail Inbox and unread members in one covering walk, and checks every count’s held rows against the records pending deletion', async () => {
  for (const [key, account, labels] of [
    ['i1', 'gmail-1', ['INBOX', 'UNREAD']],
    ['i2', 'gmail-1', ['INBOX']],
    ['s1', 'gmail-1', ['SENT']],
    ['i3', 'gmail-2', ['INBOX', 'UNREAD']],
  ] as const)
    seedRecord(db, 'gmail', key, {
      accountKey: account,
      edit: (p) => {
        if (p.source === 'gmail') {
          p.labels = [...labels];
          p.timestamp = Date.now();
        }
      },
    });
  for (const [key, direction] of [
    ['wi', 'incoming'],
    ['wo', 'outgoing'],
  ] as const)
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source === 'whatsapp') p.direction = direction;
      },
    });
  const t = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
  t.send([
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: slackTs(1_790_000_000),
      from: party('U0ME'),
      to: [party('U1')],
    }),
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts: slackTs(1_790_000_100),
      from: party('U1'),
      to: [party('U0ME')],
    }),
  ]);
  const { inboxFilterCounts } = await import('./inbox/inboxFilterCounts');
  const seen = statements(
    (sql) =>
      /^SELECT count\(\*\) n\b/.test(sql) && /FROM (gmail|apple_mail|imessage|whatsapp|slack)_messages m\b/.test(sql),
    () => {
      const rows = inboxFilterCounts(db);
      expect(rows.filter((r) => r.source === 'gmail').map((r) => [r.all, r.unread])).toEqual(
        expect.arrayContaining([
          [2, 1],
          [1, 1],
        ]),
      );
    },
  );
  const gmailMembers = seen.filter((s) => /FROM gmail_messages m\b/.test(s.sql) && s.sql.includes('provider_inbox=1'));
  // One statement per Gmail account counts both its Inbox members and its unread ones.
  expect(gmailMembers).toHaveLength(2);
  for (const s of gmailMembers) {
    const lines = plan(s);
    expect(outerLoop(lines)).toEqual(['SEARCH m USING COVERING INDEX gmail_messages_inbox (account_id=?)']);
    expect(
      lines.some((l) => l.detail.startsWith('SEARCH active USING') && l.detail.includes('gmail_messages_account_time')),
    ).toBe(true);
    expect(lines.some((l) => /sqlite_autoindex_gmail_messages_1/.test(l.detail))).toBe(false);
  }
  // Slack's Inbox members: one covering walk of the account's incoming rows (070's slack_messages_incoming).
  const slackMembers = seen.filter((s) =>
    /FROM slack_messages m WHERE m\.account_id=@account AND m\.direction='incoming'/.test(s.sql),
  );
  expect(slackMembers).toHaveLength(1);
  expect(outerLoop(plan(slackMembers[0]!))).toEqual([
    'SEARCH m USING COVERING INDEX slack_messages_incoming (account_id=?)',
  ]);
  const slackSent = seen.filter((s) => s.sql.includes('INDEXED BY slack_messages_outgoing'));
  expect(slackSent).toHaveLength(1);
  expect(outerLoop(plan(slackSent[0]!))).toEqual([
    'SEARCH m USING COVERING INDEX slack_messages_outgoing (account_id=?)',
  ]);
  // Held rows: the records pending deletion are read once from their partial index, never one lookup per row.
  expect(seen.length).toBeGreaterThan(gmailMembers.length + slackSent.length);
  for (const s of seen) {
    const details = plan(s).map((l) => l.detail);
    expect(
      details.filter((d) => /^(SCAN|SEARCH) source_records USING COVERING INDEX source_records_deleted\b/.test(d)),
    ).toHaveLength(1);
    expect(details.filter((d) => /^SEARCH sr\b/.test(d))).toEqual([]);
  }
});

// Value: protects=Outlook Mail's Inbox reads use its own partial indexes, the held=1 term included so the planner can (outlook_mail_messages_inbox for members, outlook_mail_messages_unread for the Unread walk), and its conversations and reader history seek outlook_mail_thread_history; fails_when=an Outlook predicate drops `held=1` or is reshaped so SQLite walks the account's time index or scans the message table; why_new=add-microsoft-outlook-mail 7.1 (copies the Gmail cases); seam=EXPLAIN QUERY PLAN over the statements the reads run
it("reads Outlook Mail's Inbox, Unread and history from its own indexes", async () => {
  for (let i = 0; i < 510; i++)
    seedRecord(db, 'outlook-mail', `o${i}`, {
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.threadId = `conv-${i}`;
          p.timestamp = 1000 + i;
          p.isRead = i % 3 !== 0;
        }
      },
    });
  const account = db.prepare("SELECT id FROM source_accounts WHERE source='outlook-mail'").pluck().get() as string;
  const outlook = (sql: string) => /\boutlook_mail_messages\b/.test(sql);
  // Members: one walk of the partial outlook_mail_messages_inbox, never the account's time index.
  const { inboxFilterCounts } = await import('./inbox/inboxFilterCounts');
  const counts = statements(
    (sql) => /^SELECT count\(\*\) n\b/.test(sql) && outlook(sql),
    () => {
      expect(inboxFilterCounts(db, 2000).map((r) => [r.source, r.all, r.unread])).toEqual([['outlook-mail', 510, 170]]);
    },
  );
  const members = counts.filter((s) => s.sql.includes('provider_inbox=1') && !s.sql.includes('provider_unread=1'));
  expect(members).toHaveLength(1);
  expect(outerLoop(plan(members[0]!))).toEqual([
    'SEARCH m USING COVERING INDEX outlook_mail_messages_inbox (account_id=?)',
  ]);
  // Drafts and Sent each walk their partial index, never the account's time index. Drafts fetch message_id to
  // exclude a committed private draft, so only Sent remains covering.
  for (const [flag, index] of [
    ['provider_draft=1', 'outlook_mail_messages_draft'],
    ['provider_sent=1', 'outlook_mail_messages_sent'],
  ] as const) {
    const outbox = counts.filter((s) => s.sql.includes(flag));
    expect(outbox).toHaveLength(1);
    expect(outerLoop(plan(outbox[0]!))).toEqual([
      `SEARCH m USING ${flag === 'provider_draft=1' ? '' : 'COVERING '}INDEX ${index} (account_id=?)`,
    ]);
    if (flag === 'provider_draft=1') expect(outbox[0]!.sql).toContain('email_compose_drafts');
  }
  // Unread: the feed walks the account's unread rows down outlook_mail_messages_unread, sorting nothing.
  const { listInboxFeed } = await import('./inbox/inboxFeed');
  const walks = statements(
    (sql) =>
      sql.startsWith('SELECT m.record_id id,m.timestamp FROM') &&
      sql.includes('INDEXED BY outlook_mail_messages_unread'),
    () => {
      listInboxFeed(db, { limit: 2, unread: true });
    },
  );
  expect(walks.length).toBeGreaterThan(0);
  for (const s of walks) {
    const details = plan(s).map((l) => l.detail);
    expect(details[0]).toMatch(
      /^SEARCH m USING COVERING INDEX outlook_mail_messages_unread \(account_id=\? AND timestamp/,
    );
    expect(details.filter((d) => /TEMP B-TREE FOR ORDER BY/.test(d))).toEqual([]);
  }
  // Conversations: 510 threads are walked newest first down the time index, each seeking its thread's history.
  const { listInboxConversations, inboxConversationOfRecord } = await import('./inbox/inboxConversations');
  const walked = statements(
    (sql) => sql.startsWith('SELECT w.') && sql.includes('INDEXED BY outlook_mail_messages_account_time'),
    () => {
      expect(listInboxConversations(db, { limit: 50 }).rows).toHaveLength(50);
    },
  );
  expect(walked).toHaveLength(1);
  const lines = plan(walked[0]!);
  expect(lines.find((l) => l.parent === 0)!.detail).toBe(
    'SEARCH w USING INDEX outlook_mail_messages_account_time (account_id=?)',
  );
  expect(lines.map((l) => l.detail).filter((d) => /TEMP B-TREE/.test(d))).toEqual([]);
  // Covering, like Gmail's: `held` is in the index (072), so a newer member's held test reads no message row.
  expect(lines.map((l) => l.detail)).toContain(
    'SEARCH n USING COVERING INDEX outlook_mail_thread_history (account_id=? AND thread_id=? AND held=? AND <expr>>?)',
  );
  // Reader history: the count and the windows around the pivot seek the conversation's rows from
  // outlook_mail_thread_history; only the pivot itself is read by its record id.
  const { readHeldEmailHistory } = await import('./inbox/heldThreadHistory');
  const recordId = 'outlook-mail:o7',
    conversation = inboxConversationOfRecord(db, recordId)!;
  expect(conversation.accountId).toBe(account);
  const history = statements(
    (sql) => outlook(sql) && sql.includes('thread_id=@identity'),
    () => {
      expect(readHeldEmailHistory(db, { recordId, conversation }, { limit: 25 }).rows.map((r) => r.id)).toEqual([
        recordId,
      ]);
    },
  );
  expect(history.length).toBeGreaterThan(0);
  for (const s of history) {
    const details = plan(s).map((l) => l.detail);
    expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
    if (s.sql.includes('m.record_id=@record')) continue;
    expect(details[0]).toMatch(
      /^SEARCH m USING (COVERING )?INDEX outlook_mail_thread_history \(account_id=\? AND thread_id=\? AND held=\?/,
    );
  }
  expect(history.filter((s) => !s.sql.includes('m.record_id=@record')).length).toBeGreaterThan(0);
});

// Value: protects=the sidebar's Starred count (R12, 8.4) groups the starred conversations' rows without testing each row's unread state (three correlated lookups per Slack message), which the count never shows; fails_when=inboxGroupCounts reads unreadCount or names the groups again; why_new=8.4 measured Slack's starred grouping at ~23 ms of R12, most of it the per-row unread rule; seam=the statements inboxFilterCounts runs
it('counts starred conversations without reading any message’s unread state', async () => {
  const t = slackHarness([catalogEntry('C1', 'channel', { starred: true, lastRead: slackTs(1_789_999_000) })], db);
  t.send([
    slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_000), from: party('U1') }),
    slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_100), from: party('U2') }),
  ]);
  seedRecord(db, 'gmail', 'st', {
    edit: (p) => {
      if (p.source === 'gmail') p.labels = ['INBOX', 'STARRED'];
    },
  });
  const { inboxFilterCounts } = await import('./inbox/inboxFilterCounts');
  const seen = statements(
    (sql) => sql.startsWith('WITH groups AS MATERIALIZED'),
    () => {
      expect(inboxFilterCounts(db).map((r) => [r.source, r.starred])).toEqual(
        expect.arrayContaining([
          ['gmail', 1],
          ['slack', 1],
        ]),
      );
    },
  );
  expect(seen).toHaveLength(2);
  for (const s of seen) {
    expect(s.sql).not.toMatch(/record_read_state|unreadCount/);
    expect(plan(s).some((l) => /^(SEARCH|SCAN) (rs|st|sc)\b/.test(l.detail))).toBe(false);
  }
});

// Value: protects=Outlook's Starred grouping starts from its star evidence (the flag's partial index and, for Brief stars, mailStarSql's seek of outlook_mail_thread_history) and its Drafts and Sent lists walk their own partial indexes in order; fails_when=the Outlook starred filter loses its flag arm or mailStarSql, a held test stops matching a partial index, or a list sorts in a temporary B-tree; why_new=add-microsoft-outlook-mail 7.2 review; seam=EXPLAIN QUERY PLAN over the statements the reads run
it("reads Outlook Mail's Starred, Drafts and Sent from their own indexes", async () => {
  const folders = {
    archive: { id: 'f-archive', role: 'archive', name: 'Archive', held: true },
    sent: { id: 'f-sent', role: 'sentitems', name: 'Sent Items', held: true },
    drafts: { id: 'f-drafts', role: 'drafts', name: 'Drafts', held: true },
  } as const;
  for (let i = 0; i < 40; i++)
    seedRecord(db, 'outlook-mail', `o${i}`, {
      folder: i % 4 === 1 ? folders.sent : i % 4 === 2 ? folders.drafts : folders.archive,
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.threadId = `conv-${i}`;
          p.timestamp = 1000 + i;
          p.flagged = i % 10 === 0;
          p.isDraft = i % 4 === 2;
        }
      },
    });
  const account = db.prepare("SELECT id FROM source_accounts WHERE source='outlook-mail'").pluck().get() as string;
  const { setMailStar } = await import('./inbox/inboxMailStars');
  setMailStar(db, { source: 'outlook-mail', accountId: account, identity: { kind: 'native', id: 'conv-3' } }, true, 1);
  const { listInboxStarred } = await import('./inbox/inboxStarred');
  const starred = statements(
    (sql) => sql.includes('WITH groups AS MATERIALIZED') && sql.includes('FROM outlook_mail_messages m'),
    () => {
      expect(listInboxStarred(db, { choice: { kind: 'all' } }).rows).toHaveLength(5);
    },
  );
  expect(starred).toHaveLength(1);
  const lines = plan(starred[0]!),
    details = lines.map((l) => l.detail);
  expect(details.some((d) => /^SCAN m\b/.test(d))).toBe(false);
  expect(outerLoop(lines).some((d) => /_account_time \(account_id=\?\)$/.test(d))).toBe(false);
  expect(details.filter((d) => /TEMP B-TREE FOR ORDER BY/.test(d))).toEqual([]);
  expect(details).toContain('SEARCH s USING COVERING INDEX outlook_mail_messages_starred (account_id=?)');
  expect(
    details.some((d) =>
      /^SEARCH t USING COVERING INDEX outlook_mail_thread_history \(account_id=\? AND thread_id=\?\)$/.test(d),
    ),
  ).toBe(true);
  const { listInboxDrafts, listInboxSent } = await import('./inbox/inboxOutbox');
  const lists = statements(
    (sql) => /INDEXED BY outlook_mail_messages_(sent|draft)\b/.test(sql) && sql.includes('ORDER BY'),
    () => {
      expect(listInboxSent(db, { choice: { kind: 'all' } }).total).toBe(10);
      expect(listInboxDrafts(db, { choice: { kind: 'all' } }).total).toBe(10);
    },
  );
  expect(lists).toHaveLength(2);
  for (const s of lists) {
    const index = /INDEXED BY (outlook_mail_messages_(sent|draft))\b/.exec(s.sql)![1]!;
    expect(
      plan(s)
        .map((l) => l.detail)
        .filter((d) => /TEMP B-TREE/.test(d)),
    ).toEqual([]);
    expect(outerLoop(plan(s))[0]).toMatch(new RegExp(`^SEARCH m USING (COVERING )?INDEX ${index} \\(account_id=\\?`));
  }
});

// Value: protects=main's Check again and startup recovery (up to four unknown attempts per account per launch) match a
// lost Gmail send by a closed two-sided walk of the account's Sent index around the dispatch time, never the account's
// whole mail since dispatch or a scan of messages or headers; fails_when=the upper bound is dropped, the walk leaves
// gmail_messages_sent or the header probe stops seeking by record; why_new=BUG-016 fix round 1 (WS-08 1.2a review,
// Important 1); seam=EXPLAIN QUERY PLAN over the statement acquiredGmailSentEvidence runs
it("bounds a lost Gmail send's Sent-evidence read to the account's Sent index around the dispatch, never a scan", async () => {
  const { activateAccount } = await import('./source/sourceRepositoryHelpers');
  const { createEmailDraft } = await import('./email-compose/drafts');
  const { recordProviderRevision } = await import('./email-compose/revisions');
  const { authorizeEmailAttempt, consumeEmailAuthorization, recordEmailOutcome } =
    await import('./email-compose/attempts');
  const { acquiredGmailSentEvidence } = await import('./email-compose/sentEvidence');
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const draft = createEmailDraft(db, {
    accountId: active.account.id,
    provider: 'gmail',
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Lost', markdown: 'Hello' },
    now: 100,
  });
  const message = {
    from: 'me@example.test',
    to: ['ana@example.test'],
    cc: [],
    bcc: [],
    subject: 'Lost',
    html: '<p>Hello</p>',
    text: 'Hello',
    semanticFingerprint: 'a'.repeat(64),
    files: [],
    thread: null,
  };
  recordProviderRevision(db, {
    draftId: draft.id,
    localRevision: 1,
    operationId: 'save',
    snapshot: {
      binding: {
        provider: 'gmail',
        accountId: draft.accountId,
        generation: draft.generation,
        draftId: 'd',
        messageId: 'm',
        rfcMessageId: '<lost@mail.example.test>',
      },
      revision: { provider: 'gmail', token: 'm', semanticFingerprint: 'a'.repeat(64) },
      message,
    },
    stage: 'committed',
    now: 101,
  });
  const attempt = authorizeEmailAttempt(db, draft.id, 1, 102);
  expect(consumeEmailAuthorization(db, attempt.id, attempt.authorizationId, 5_102)).toBe(true);
  recordEmailOutcome(db, attempt.id, { kind: 'unknown' }, 5_103);
  for (const [key, labels] of [
    ['sent', ['SENT']],
    ['inbox', ['INBOX']],
  ] as const)
    seedRecord(db, 'gmail', key, {
      accountId: active.account.id,
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.labels = [...labels];
        p.timestamp = 5_200;
        p.headers.push({ name: 'Message-ID', value: '<lost@mail.example.test>' });
      },
    });
  const seen = statements(
    (sql) => sql.includes('gmail_message_headers'),
    () => expect(acquiredGmailSentEvidence(db, draft, attempt.id, 6_000)?.nativeMessageId).toBe('sent'),
  );
  expect(seen).toHaveLength(1);
  const lines = plan(seen[0]!),
    details = lines.map((l) => l.detail);
  expect(details.filter((d) => /^SCAN /.test(d))).toEqual([]);
  // Both ends of the window are index bounds: the walk is closed, whatever the attempt's age.
  expect(outerLoop(lines)).toEqual([
    expect.stringMatching(/^SEARCH m USING INDEX gmail_messages_sent \(account_id=\? AND <expr>>\? AND <expr><\?\)$/),
  ]);
  expect(details.some((d) => /^SEARCH h (EXISTS )?USING (COVERING )?INDEX \S+ \(record_id=\?\)$/.test(d))).toBe(true);
});

it('keeps the timestamp walk for a mixed Ask listing with future series selection', async () => {
  await seed();
  const [read] = statements(
    (sql) => sql.includes('row_number() OVER') && sql.includes('ORDER BY d.timestamp DESC'),
    () => {
      listRecords(db, {
        limit: 20,
        meetings: { at: Date.UTC(2026, 11, 4), zone: 'UTC', intent: 'unresolved', expand: false },
      });
    },
  );
  expect(read).toBeDefined();
  const details = plan(read!).map((row) => row.detail);
  expect(details.some((line) => line.includes('rag_documents_timestamp'))).toBe(true);
  expect(details.some((line) => line.includes('CORRELATED LIST SUBQUERY'))).toBe(false);
});

// Value: protects=the Teams channel membership rule finds an earlier reason of a discussion by the thread key (its
// replies by parent over teams_thread, its root by the unique message key) and the Teams thread count reads the
// account's mentions and own messages over their partial indexes; fails_when=the rule seeks only on (account_id,
// conversation) and walks the channel per candidate, or the count walks every Teams message of the account;
// why_new=review D4; seam=EXPLAIN QUERY PLAN over the statements the reads run
it('seeks the Teams discussion reason by the thread key and counts Teams threads over partial indexes', async () => {
  const at = 1_790_000_000_000;
  const account = commitTeamsPage(db, 'tenant:alex@example.org', {
    conversations: [{ kind: 'channel', id: 'general', teamId: 'team', name: 'General' }],
    messages: [
      teamsTestMessage('general', 'root', at, { mentionsSelf: true }),
      teamsTestMessage('general', 'reply', at + 1, { parent: 'root' }),
      teamsTestMessage('general', 'own', at + 2, { own: true }),
      teamsTestMessage('general', 'own-reply', at + 3, { parent: 'own' }),
    ],
  });
  const membership = statements(
    (sql) => sql.includes('FROM teams_messages earlier'),
    () => {
      inboxAccountCounts(db);
      listInboxSource(db, { source: 'teams', accountId: account, limit: 50 });
    },
  );
  expect(membership.length).toBeGreaterThan(0);
  for (const statement of membership) {
    const details = plan(statement).map((l) => l.detail);
    // Replies of the discussion by their parent, and the root by its unique key: both seek past the conversation.
    expect(
      details.some((d) =>
        /^SEARCH earlier USING INDEX teams_thread \(account_id=\? AND conversation=\? AND parent=\?/.test(d),
      ),
    ).toBe(true);
    expect(
      details.some((d) =>
        /^SEARCH earlier USING INDEX sqlite_autoindex_teams_messages_\d \(account_id=\? AND conversation=\? AND message=\?\)$/.test(
          d,
        ),
      ),
    ).toBe(true);
    // Never a seek on the conversation alone, which walks the whole channel per candidate.
    expect(
      details.filter((d) => /^SEARCH earlier USING \S* ?INDEX \S+ \(account_id=\? AND conversation=\?\)$/.test(d)),
    ).toEqual([]);
  }
  const { countChatThreads } = await import('./chat/chatThreads');
  const counts = statements(
    (sql) => sql.includes('FROM teams_messages m') && sql.includes('chat_follow_overrides'),
    () => {
      expect(countChatThreads(db, { scope: { sources: ['teams'], accountIds: [] } })).toBe(2);
    },
  );
  expect(counts).toHaveLength(1);
  const details = plan(counts[0]!).map((l) => l.detail);
  // No arm walks the account's Teams messages: mentions and own messages each read their partial index.
  expect(details.filter((d) => /^SCAN (m|reply|o|u|teams_messages|chat_follow_overrides)\b/.test(d))).toEqual([]);
  expect(
    details.filter((d) =>
      /^SEARCH m USING (COVERING )?INDEX (teams_chat_history|teams_history|teams_thread|sqlite_autoindex_teams_messages_\d) \(account_id=\?\)$/.test(
        d,
      ),
    ),
  ).toEqual([]);
  expect(
    details.some((d) => /^SEARCH m USING (COVERING )?INDEX teams_messages_mentions \(account_id=\?\)$/.test(d)),
  ).toBe(true);
  expect(
    details.some((d) => /^SEARCH m USING (COVERING )?INDEX teams_messages_outgoing \(account_id=\?\)$/.test(d)),
  ).toBe(true);
});

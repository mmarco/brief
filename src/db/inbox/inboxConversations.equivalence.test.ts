/**
 * The grouped Inbox page (refactoring-roadmap-2026-10 R3) against v1.63's read,
 * kept here as the oracle: one grouping statement per account that looked up
 * every group's representative, and one latest-qualifying statement per row.
 * Where Focus leaves the legacy row contract in place, every page must have
 * the same groups, order, representatives, targets, counts, totals and generation, and a
 * next page exactly where the oracle has one. The fixture holds more than 500
 * Gmail threads, so the newest-first mail walk runs, beside a mail account
 * with few threads, chats, Slack, archived and deleted newer messages,
 * undated and thread-less mail, equal timestamps and the user's read choices.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import {
  INBOX_NATIVE_COLUMN,
  inboxConversationGeneration,
  inboxConversationScopeKey,
  inboxGroupCondition,
  inboxHeldWhere,
  inboxMicroSql,
  inboxOrderSql,
  inboxQualification,
  inboxTimeSql,
  listInboxConversations,
} from './inboxConversations';
import { INBOX_TABLE, visibleInboxAccounts, type InboxAccount } from './inboxMembership';
import { decorateAttentionRows, setMessageAttention } from './inboxAttention';
import { setRecordRead, UNREAD_SQL } from './recordReadState';
import { setDefaultLevels } from '../contacts/contactGroups';
import { inspectionRowsForIds } from '../source/sourceInspection';
import { decodeInboxGroupCursor, encodeInboxGroupCursor, type InboxGroupPosition } from '../_cursor';
import type {
  InboxConversationPage,
  InboxConversationRef,
  InboxConversationRequest,
  InboxConversationRow,
  InboxConversationScope,
} from '../../shared/web/inboxConversations';
import type { InboxSource, InspectionItem } from '../../shared/web/sourceInspection';

// ---- v1.63's read (src/db/inbox/inboxConversations.ts before R3), unchanged apart from its imports. ----
function oracleAccounts(db: Db, scope: InboxConversationScope): InboxAccount[] {
  return visibleInboxAccounts(db).filter(
    (a) => (!scope.source || a.source === scope.source) && (!scope.accountId || a.id === scope.accountId),
  );
}
function groupCte(db: Db, account: InboxAccount, scope: InboxConversationScope, now: number) {
  const source = account.source,
    native = INBOX_NATIVE_COLUMN[source],
    table = INBOX_TABLE[source],
    q = inboxQualification(db, account, scope, now);
  const kind = `CASE WHEN nullif(m.${native},'') IS NULL THEN 'record' ELSE 'native' END`;
  const identity = `coalesce(nullif(m.${native},''),m.record_id)`;
  return {
    sql: `WITH groups AS MATERIALIZED (SELECT ${kind} kind,${identity} identity,count(*) messageCount,sum(${UNREAD_SQL[source]}) unreadCount
  FROM ${table} m WHERE ${q.where} GROUP BY ${kind},${identity})`,
    params: { ...q.params, account: account.id, source },
  };
}
interface GroupHeader extends InboxGroupPosition {
  kind: 'native' | 'record';
  identity: string;
  representativeId: string;
  messageCount: number;
  unreadCount: number;
  source: InboxSource;
  accountId: string;
  conversationCount: number;
  totalMessages: number;
}
function pageHeaders(
  db: Db,
  account: InboxAccount,
  scope: InboxConversationScope,
  now: number,
  position: InboxGroupPosition | null,
  limit: number,
): GroupHeader[] {
  const source = account.source,
    table = INBOX_TABLE[source],
    native = INBOX_NATIVE_COLUMN[source],
    cte = groupCte(db, account, scope, now);
  const eligible =
    scope.mode === 'prioritized' ? inboxQualification(db, account, scope, now).where : inboxHeldWhere(source);
  const representative = `CASE WHEN g.kind='record' THEN g.identity ELSE (SELECT m.record_id FROM ${table} m WHERE m.account_id=@account AND m.${native}=g.identity AND ${eligible} ORDER BY ${inboxOrderSql(source)} LIMIT 1) END`;
  return db
    .prepare(
      `${cte.sql}, representatives AS (SELECT g.*,${representative} representativeId FROM groups g), ordered AS (
  SELECT g.*,${inboxTimeSql(source)} timestamp,${inboxMicroSql(source)} micro,json_array(@source,@account,g.kind,g.identity) key
  FROM representatives g JOIN ${table} m ON m.record_id=g.representativeId)
  SELECT *,@source source,@account accountId,(SELECT count(*) FROM groups) conversationCount,(SELECT coalesce(sum(messageCount),0) FROM groups) totalMessages FROM ordered ${position ? 'WHERE (timestamp<@afterTime OR (timestamp=@afterTime AND (micro<@afterMicro OR (micro=@afterMicro AND key<@afterKey))))' : ''}
  ORDER BY timestamp DESC,micro DESC,key DESC LIMIT @limit`,
    )
    .all({
      ...cte.params,
      limit,
      ...(position ? { afterTime: position.timestamp, afterMicro: position.micro, afterKey: position.key } : {}),
    }) as GroupHeader[];
}
function groupTotals(db: Db, account: InboxAccount, scope: InboxConversationScope, now: number) {
  const cte = groupCte(db, account, scope, now);
  return db
    .prepare(`${cte.sql} SELECT count(*) conversationCount,coalesce(sum(messageCount),0) messageCount FROM groups`)
    .get(cte.params) as { conversationCount: number; messageCount: number };
}
function latestQualifying(db: Db, ref: InboxConversationRef, scope: InboxConversationScope, now: number) {
  const q = inboxQualification(db, { id: ref.accountId, source: ref.source }, scope, now);
  return (
    (db
      .prepare(
        `SELECT m.record_id FROM ${INBOX_TABLE[ref.source]} m WHERE ${q.where} AND ${inboxGroupCondition(ref)} ORDER BY ${inboxOrderSql(ref.source)} LIMIT 1`,
      )
      .pluck()
      .get({ ...q.params, account: ref.accountId, identity: ref.identity.id }) as string | undefined) ?? null
  );
}
function oracle(db: Db, request: InboxConversationRequest, now: number): InboxConversationPage {
  return db.transaction(() => {
    const { limit, cursor, ...scope } = request,
      accounts = oracleAccounts(db, scope),
      generation = inboxConversationGeneration(db, scope, now),
      scopeKey = inboxConversationScopeKey(scope);
    const position = cursor ? decodeInboxGroupCursor(cursor, scopeKey, generation) : null;
    let conversationCount = 0,
      messageCount = 0;
    const headers: GroupHeader[] = [];
    for (const account of accounts) {
      const page = pageHeaders(db, account, scope, now, position, limit + 1);
      const totals = page.length
        ? { conversationCount: page[0]!.conversationCount, messageCount: page[0]!.totalMessages }
        : groupTotals(db, account, scope, now);
      conversationCount += totals.conversationCount;
      messageCount += totals.messageCount;
      headers.push(...page);
    }
    headers.sort(
      (a, b) => b.timestamp - a.timestamp || b.micro - a.micro || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0),
    );
    const kept = headers.slice(0, limit),
      items = new Map<string, InspectionItem>();
    for (const account of accounts) {
      const ids = kept.filter((h) => h.accountId === account.id).map((h) => h.representativeId);
      for (const row of inspectionRowsForIds(db, account.source, account.id, ids, now)) items.set(row.id, row);
    }
    const rows: InboxConversationRow[] = kept.map((h) => {
      const conversation: InboxConversationRef = {
        source: h.source,
        accountId: h.accountId,
        identity: { kind: h.kind, id: h.identity },
      };
      const targetId = latestQualifying(db, conversation, scope, now)!;
      // Added after v1.63 (speed-inbox-and-unread): the target's own unread state, by the count's rule.
      const targetUnread =
        db
          .prepare(`SELECT ${UNREAD_SQL[h.source]} FROM ${INBOX_TABLE[h.source]} m WHERE m.record_id=@record`)
          .pluck()
          .get({
            ...inboxQualification(db, { id: h.accountId, source: h.source }, scope, now).params,
            record: targetId,
          }) === 1;
      return {
        key: h.key,
        conversation,
        representative: items.get(h.representativeId)!,
        targetId,
        targetUnread,
        messageCount: h.messageCount,
        unreadCount: h.unreadCount,
        // v1.63 had no stars; this corpus holds none (inboxStarred.test.ts covers them).
        stars: [],
        starred: false,
        // The historical oracle predates the Always group in Prioritized.
        priorityGroup: null,
      };
    });
    if (scope.mode === 'prioritized') {
      const targets = [];
      for (const account of accounts) {
        const ids = rows.filter((row) => row.conversation.accountId === account.id).map((row) => row.targetId);
        targets.push(...inspectionRowsForIds(db, account.source, account.id, ids, now));
      }
      const attention = new Map(decorateAttentionRows(db, targets).map((row) => [row.id, row.attention!]));
      for (const row of rows) row.targetAttention = attention.get(row.targetId)!;
    }
    const last = kept.at(-1);
    return {
      rows,
      conversationCount,
      messageCount,
      generation,
      nextCursor: headers.length > limit && last ? encodeInboxGroupCursor(scopeKey, generation, last) : null,
    };
  })();
}
// ---- end of v1.63's read ----

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, 1);
});
afterEach(() => db.close());
const now = 2_000_000;

function gmail(key: string, threadId: string | null, timestamp: number | null, labels: string[], accountKey = 'gmail') {
  return seedRecord(db, 'gmail', key, {
    accountKey,
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = threadId;
        p.timestamp = timestamp;
        p.labels = labels;
      }
    },
  });
}
function chat(source: 'imessage' | 'whatsapp', key: string, chatKey: string, timestamp: number, incoming = true) {
  return seedRecord(db, source, key, {
    edit: (p) => {
      if (p.source === 'imessage' || p.source === 'whatsapp') {
        p.chatKey = chatKey;
        p.timestamp = timestamp;
        p.direction = incoming ? 'incoming' : 'outgoing';
      }
    },
  });
}
const deleted = (id: string) => db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(id);

function seed(): void {
  // 520 one-message Inbox threads, every seventh unread, thirteen at one timestamp. Thread ids sort opposite to
  // record ids, so the walk's (timestamp, record id) order differs from the groups' (timestamp, key) order at ties.
  for (let i = 0; i < 520; i++)
    gmail(
      `one-${String(i).padStart(3, '0')}`,
      `t-${String(999 - i).padStart(3, '0')}`,
      i % 40 === 0 ? 900_000 : 1_000 + i * 10,
      i % 7 === 0 ? ['INBOX', 'UNREAD'] : ['INBOX'],
    );
  // Threads whose newest message is archived (the representative does not qualify) or deleted (not held).
  for (let i = 0; i < 20; i++) {
    gmail(`long-${i}-a`, `long-${i}`, 3_000 + i, ['INBOX', 'UNREAD']);
    gmail(`long-${i}-b`, `long-${i}`, 3_100 + i, ['INBOX']);
    const newest = gmail(`long-${i}-c`, `long-${i}`, 950_000 + i, i % 2 ? [] : ['INBOX']);
    if (i % 3 === 0) deleted(newest.id);
  }
  // A thread whose only Inbox message is deleted, archived threads, thread-less and undated mail.
  deleted(gmail('gone', 'gone-thread', 960_000, ['INBOX']).id);
  for (let i = 0; i < 5; i++) gmail(`archived-${i}`, `archived-${i}`, 970_000 + i, []);
  for (let i = 0; i < 6; i++) gmail(`loose-${i}`, i % 2 ? null : '', 5_000 + i, ['INBOX', 'UNREAD']);
  for (let i = 0; i < 3; i++) gmail(`undated-${i}`, `undated-${i}`, null, ['INBOX']);
  // A second mailbox with few threads (named groups), one sharing a thread id with the first.
  for (let i = 0; i < 4; i++) gmail(`second-${i}`, i ? `s-${i}` : 't-1', 7_000 + i, ['INBOX', 'UNREAD'], 'second');
  // Chats: incoming members, newer outgoing context, a deleted newest message.
  for (let i = 0; i < 8; i++) chat('imessage', `im-${i}`, `chat-${i % 3}`, 900_100 + i, i % 4 !== 3);
  deleted(chat('imessage', 'im-gone', 'chat-0', 990_000).id);
  for (let i = 0; i < 6; i++) chat('whatsapp', `wa-${i}`, `wa-chat-${i % 2}`, 1_999_000 + i * 1000, i !== 5);
  // Slack: an ordinary message, a mention, a system message.
  seedRecord(db, 'slack', 'ordinary');
  seedRecord(db, 'slack', 'mention', {
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') p.mentionsSelf = true;
    },
  });
  seedRecord(db, 'slack', 'system', {
    edit: (p) => {
      if (p.source === 'slack' && p.type === 'message') p.system = true;
    },
  });
  // The user's own read choices win over the provider's.
  setRecordRead(db, 'gmail:one-007', true, now);
  setRecordRead(db, 'gmail:one-003', false, now);
  setRecordRead(db, 'imessage:im-1', true, now);
  // Muted messages for the Prioritized buckets.
  setMessageAttention(db, 'mentions', 'slack', 'never');
}

/** Every page of `scope` from both reads, compared page by page with each read's own cursor. */
function comparePages(scope: InboxConversationScope, limit: number): number {
  let ours: string | undefined, theirs: string | undefined;
  let pages = 0,
    groups = 0;
  do {
    const expected = oracle(db, { ...scope, limit, ...(theirs ? { cursor: theirs } : {}) }, now);
    const actual = listInboxConversations(db, { ...scope, limit, ...(ours ? { cursor: ours } : {}) }, now);
    const { nextCursor: expectedNext, ...expectedPage } = expected;
    const { nextCursor: actualNext, ...actualPage } = actual;
    // The old oracle owns grouping/paging, while inboxEmailNames.test.ts pins
    // the intentional Inbox-only sender-name policy with literal expectations.
    const groupingPage = (page: typeof actualPage) => ({
      ...page,
      rows: page.rows.map((row) => {
        const item = row.representative,
          who = item.who;
        if (
          (item.source !== 'gmail' && item.source !== 'apple-mail' && item.source !== 'outlook-mail') ||
          !who ||
          who.kind !== 'person' ||
          who.to ||
          who.shared ||
          who.contact?.verified
        )
          return row;
        return { ...row, representative: { ...item, who: { ...who, name: '<Inbox sender label>' } } };
      }),
    });
    // Focus always groups waiting rows under Always, including when matching is off.
    // Compare the historical fields while the dedicated group tests own that new label.
    const legacyPage = (page: typeof actualPage) => {
      const grouped = groupingPage(page);
      return {
        ...grouped,
        rows: grouped.rows.map((row) => ({
          ...row,
          priorityGroup: scope.mode === 'prioritized' && scope.bucket === 'attention' ? null : row.priorityGroup,
        })),
      };
    };
    expect(legacyPage(actualPage), `${JSON.stringify(scope)} page ${pages + 1}`).toEqual(legacyPage(expectedPage));
    expect(actualNext === null).toBe(expectedNext === null);
    ours = actualNext ?? undefined;
    theirs = expectedNext ?? undefined;
    pages++;
    groups += actual.rows.length;
  } while (ours && pages < 100);
  expect(groups).toBe(oracle(db, { ...scope, limit: 1 }, now).conversationCount);
  return groups;
}

/** Every page of `scope` at `limit`, and the rows in page order. */
function everyPage(scope: InboxConversationScope, limit: number) {
  const pages: InboxConversationPage[] = [];
  let cursor: string | undefined;
  do {
    const page = listInboxConversations(db, { ...scope, limit, ...(cursor ? { cursor } : {}) }, now);
    expect(page.rows.length).toBeLessThanOrEqual(limit);
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && pages.length < 200);
  expect(cursor).toBeUndefined();
  return { pages, rows: pages.flatMap((p) => p.rows) };
}

/** The oracle's conversation identities, independent of its obsolete waiting-row order and preview. */
function oracleKeys(scope: InboxConversationScope, limit: number): string[] {
  const keys: string[] = [];
  let cursor: string | undefined;
  do {
    const page = oracle(db, { ...scope, limit, ...(cursor ? { cursor } : {}) }, now);
    keys.push(...page.rows.map((row) => row.key));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return keys;
}
/**
 * Oldest first and Unread first (harmonize-inbox-view-controls D4) against Newest first:
 * Oldest first is its exact reverse; Unread first is its groups with an unread qualifying message, then
 * the others, each part in its order. The rows and every page's totals are Newest first's.
 */
function compareSorted(scope: InboxConversationScope, limit: number): void {
  const newest = everyPage(scope, 50),
    totals = { conversationCount: newest.pages[0]!.conversationCount, messageCount: newest.pages[0]!.messageCount };
  const expected = {
    oldest: [...newest.rows].reverse(),
    unread: [...newest.rows.filter((r) => r.unreadCount > 0), ...newest.rows.filter((r) => r.unreadCount === 0)],
  };
  // Unread first is on All only.
  for (const sort of scope.unread ? (['oldest'] as const) : (['oldest', 'unread'] as const)) {
    const sorted = everyPage({ ...scope, sort }, limit),
      label = `${JSON.stringify(scope)} ${sort} by ${limit}`;
    expect(new Set(sorted.rows.map((r) => r.key)).size, label).toBe(sorted.rows.length);
    expect(sorted.rows, label).toEqual(expected[sort]);
    for (const page of sorted.pages)
      expect({ conversationCount: page.conversationCount, messageCount: page.messageCount }, label).toEqual(totals);
  }
}

it('preserves legacy page fields through the mail walk and named groups', () => {
  seed();
  const accounts = visibleInboxAccounts(db);
  // Value: protects=each mailbox alone (the >500-thread walk and the few-thread named groups) pages as v1.63 did; fails_when=a single-account walk or named page differs; why_new=account ids are random UUIDs, so the old substring pick chose either mailbox at random; seam=none
  const gmailAccounts = accounts.filter((a) => a.source === 'gmail');
  expect(gmailAccounts).toHaveLength(2);
  const scopes: InboxConversationScope[] = [
    {},
    { unread: true },
    { mode: 'prioritized', bucket: 'attention' },
    { mode: 'prioritized', bucket: 'caught-up' },
    { mode: 'prioritized', bucket: 'muted' },
    { mode: 'prioritized', bucket: 'attention', unread: true },
    { source: 'gmail' },
    ...gmailAccounts.flatMap((a): InboxConversationScope[] => [
      { source: 'gmail', accountId: a.id },
      { source: 'gmail', accountId: a.id, unread: true },
    ]),
    { source: 'imessage' },
    { source: 'slack', mode: 'prioritized', bucket: 'muted' },
  ];
  const all = comparePages({}, 50);
  expect(all).toBeGreaterThan(500);
  for (const scope of scopes) for (const limit of [7, 50]) comparePages(scope, limit);
  // Value: protects=Oldest first and Unread first page every group once in their order, through the >500-thread mail
  // walk, the named groups and both Prioritized buckets; fails_when=a direction, a phase or the merge is wrong;
  // why_new=6.2 and 6.3 (harmonize-inbox-view-controls); seam=none
  for (const scope of [{}, ...scopes]) for (const limit of [7, 25]) compareSorted(scope, limit);
});

/** How many times listInboxConversations walks a mailbox's time index while `run` runs. */
function walks(run: () => void): number {
  const prepare = db.prepare.bind(db);
  let n = 0;
  db.prepare = ((sql: string) => {
    if (sql.startsWith('SELECT w.')) n++;
    return prepare(sql);
  }) as typeof db.prepare;
  try {
    run();
  } finally {
    db.prepare = prepare;
  }
  return n;
}

// Value: protects=the >500-thread mail walk under Unread and Prioritized filters returns v1.63's pages; fails_when=the walk loses the filter's params, tests the filter on the representative instead of any thread message, or mis-pages ties; why_new=the first fixture walks only unfiltered scopes (its unread scopes hold 110 groups, the named path); seam=none
it('pages more than 500 unread threads through legacy and grouped paths', () => {
  const pad = (i: number) => String(i).padStart(3, '0');
  // 540 threads with an unread Inbox message; thread ids sort opposite to record ids. Every third has a newer read
  // message (the representative, which does not qualify under Unread), every fourth a newer archived one, every
  // fifth a newer unread message that is deleted (not held), and every 25th from 2 ties at one timestamp.
  for (let i = 0; i < 540; i++) {
    const thread = `u-${pad(999 - i)}`;
    gmail(`old-${pad(i)}`, thread, i % 25 === 2 ? 800_000 : 1_000 + i * 10, ['INBOX', 'UNREAD']);
    if (i % 3 === 0) gmail(`read-${pad(i)}`, thread, 500_000 + i, ['INBOX']);
    if (i % 4 === 0) gmail(`arch-${pad(i)}`, thread, 600_000 + i, []);
    if (i % 5 === 0) deleted(gmail(`gone-${pad(i)}`, thread, 700_000 + i, ['INBOX', 'UNREAD']).id);
  }
  // Threads read entirely, undated and thread-less unread mail, and the user's read choices both ways.
  for (let i = 0; i < 10; i++) gmail(`seen-${i}`, `seen-${i}`, 900_000 + i, ['INBOX']);
  for (let i = 0; i < 3; i++) gmail(`undated-${i}`, `undated-${i}`, null, ['INBOX', 'UNREAD']);
  for (let i = 0; i < 4; i++) gmail(`loose-${i}`, i % 2 ? null : '', 5_000 + i, ['INBOX', 'UNREAD']);
  setRecordRead(db, 'gmail:old-007', true, now);
  setRecordRead(db, 'gmail:seen-3', false, now);
  setRecordRead(db, 'gmail:read-009', false, now);
  // A second mailbox with few threads and a chat, so pages merge accounts.
  for (let i = 0; i < 3; i++) gmail(`second-${i}`, `s-${i}`, 800_000, ['INBOX', 'UNREAD'], 'second');
  chat('imessage', 'im-0', 'chat-0', now - 1_000);
  const big = visibleInboxAccounts(db).find(
    (a) =>
      a.source === 'gmail' &&
      (db.prepare('SELECT count(*) FROM gmail_messages WHERE account_id=?').pluck().get(a.id) as number) > 500,
  )!;
  // Under the default policy the unknown senders are By priority, so their featured messages are in Caught up
  // (prioritized-attention-by-turn: By priority alone never waits).
  const unreadScopes: InboxConversationScope[] = [
    { unread: true },
    { mode: 'prioritized', bucket: 'caught-up', unread: true },
    { source: 'gmail', accountId: big.id, unread: true },
  ];
  for (const scope of unreadScopes) {
    expect(
      walks(() => listInboxConversations(db, { ...scope, limit: 50 }, now)),
      JSON.stringify(scope),
    ).toBe(scope.mode === 'prioritized' ? 0 : 1);
    for (const limit of [7, 50]) expect(comparePages(scope, limit)).toBeGreaterThan(500);
    compareSorted(scope, 25);
  }
  compareSorted({}, 25);
  // With unknown senders on Always, the same unanswered incoming threads wait: Needs your attention walks them as well.
  setDefaultLevels(db, { unknown: 'forward' }, now);
  const waitingScopes: InboxConversationScope[] = [
    { mode: 'prioritized', bucket: 'attention' },
    { mode: 'prioritized', bucket: 'attention', unread: true },
  ];
  for (const scope of waitingScopes) {
    // Focus uses the named group path for waiting rows, even with no active priority.
    expect(
      walks(() => listInboxConversations(db, { ...scope, limit: 50 }, now)),
      JSON.stringify(scope),
    ).toBe(0);
    for (const limit of [7, 50]) {
      const { pages, rows } = everyPage(scope, limit);
      const keys = rows.map((row) => row.key);
      expect(keys.length).toBeGreaterThan(500);
      expect(new Set(keys).size).toBe(keys.length);
      expect([...keys].sort()).toEqual(oracleKeys(scope, limit).sort());
      expect(rows.every((row) => row.priorityGroup?.id === 'always')).toBe(true);
      expect(rows.every((row) => row.representative.id === row.targetId)).toBe(true);
      expect(rows.every((row) => row.targetAttention?.bucket === 'attention')).toBe(true);
      if (scope.unread) expect(rows.every((row) => row.targetUnread)).toBe(true);
      for (const page of pages) {
        expect(page.conversationCount).toBe(rows.length);
        expect(page.messageCount).toBe(rows.reduce((count, row) => count + row.messageCount, 0));
      }
    }
    compareSorted(scope, 25);
  }
  // The corpus is unknown under the current recognition policy. Choose its default explicitly.
  setDefaultLevels(db, { unknown: 'quiet' }, now);
  const mutedScopes: InboxConversationScope[] = [
    { mode: 'prioritized', bucket: 'muted' },
    { mode: 'prioritized', bucket: 'muted', unread: true },
  ];
  for (const scope of mutedScopes) {
    expect(
      walks(() => listInboxConversations(db, { ...scope, limit: 50 }, now)),
      JSON.stringify(scope),
    ).toBe(scope.mode === 'prioritized' ? 0 : 1);
    for (const limit of [7, 50]) expect(comparePages(scope, limit)).toBeGreaterThan(500);
    compareSorted(scope, 25);
  }
});

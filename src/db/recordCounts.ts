/**
 * `count_records` (broaden-ask-tools): counts of eligible current indexed
 * records in a scope, grouped by source, account, local day, week or month,
 * counterpart Contact or thread. Read from the index over the shared scope
 * predicate (`recordScopeWhere`), so its eligibility is exactly
 * `list_records`'. Returns no record text.
 *
 * Periods are the Mac's local calendar in the injected zone (SQLite's
 * `localtime` is the process's zone, not the one Brief was given): rows are
 * bucketed in code, one civil-date lookup per distinct day. An all-day record
 * counts on its own date. Weeks start on Monday.
 *
 * A Contact group counts each record once per distinct non-self,
 * non-resource Contact among its parties: the association rule of
 * contactRelations.ts (`partyOfContactSql`), written as a LEFT JOIN so one
 * pass also finds the records with no Contact.
 *
 * Heavy by nature (about 530 ms by Contact over everything on the owner's
 * profile, docs/validation/hot-reads.md), so Ask runs it on the reader worker
 * (READS in src/main/workers/reader-protocol.ts); the read is pure and read-only.
 */
import type { Db } from './index';
import {
  recordScopeWhere,
  scopeIndex,
  scopePurpose,
  scopeTerms,
  unreadAccounts,
  unreadDrives,
  unreadWalkBounds,
  type RecordScope,
} from './recordListing';
import { readStateParams } from './inbox/recordReadState';
import { unreadInboxWalks } from './inbox/inboxMembership';
import { contactKindSql } from './contacts/contactEntityKind';
import { civilDateAt, nextCivilDate, zonedMidnightMs } from '../shared/node/time';
import { dateOfAllDayKey } from '../shared/web/allDayDate';
import { threadNames, type ThreadKind } from './threadListing';

export const COUNT_GROUP_BY = ['source', 'account', 'day', 'week', 'month', 'contact', 'thread'] as const;
export type CountGroupBy = (typeof COUNT_GROUP_BY)[number];
export const COUNT_GROUPS_MAX = 50;

export interface CountGroup {
  /** The group's value: a source kind, an account ID, a date (YYYY-MM-DD; a week by its Monday), a month (YYYY-MM), a Contact ID or a thread key; null for "none". */
  key: string | null;
  count: number;
  /** An account's label, a Contact's name. */
  name?: string | null;
  /** A thread group's name came from this record (retain-deleted-source-records: it owns the name in Ask's evidence). */
  nameRecordId?: string;
  /** A Contact's kind, or a thread's (mail, direct, group or a Slack channel). */
  kind?: 'person' | 'service' | ThreadKind;
}

export interface RecordCounts {
  /** Each record once, current and retained Deleted at source alike (the attention filters count current ones only). */
  total: number;
  /** How many of `total` are retained Deleted at source: historical records, not current activity. */
  deletedAtSource: number;
  groups: CountGroup[];
  groupsNotShown: number;
}

const JOINS = `CROSS JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision
    CROSS JOIN source_connections c ON c.account_id=r.account_id`;

/**
 * Where a count reads from, its filter and its parameters (positional, then named). Documents first, through the
 * scope's own index (recordListing.ts `scopeIndex`), then the record and its connection. Under `unread` alone
 * (add-ask-attention-filters), the union of every visible Inbox account's unread rows comes first instead
 * (inboxMembership.ts `unreadInboxWalks`, each account's `@account` numbered), then their documents: each account
 * reads only its own unread rows, never a walk of the corpus.
 */
function countSource(db: Db, scope: RecordScope): { from: string; filter: string; params: unknown[] } {
  if (!unreadDrives(scope)) {
    const { where, params } = recordScopeWhere(db, scope);
    return {
      from: `FROM rag_documents d INDEXED BY ${scopeIndex(scope)}
    ${JOINS}`,
      filter: where.join(' AND '),
      params,
    };
  }
  const { where, params } = scopeTerms(db, scope);
  const bounds = unreadWalkBounds(scope);
  // Each account's `@account` is numbered; a chat walk reads that account's unread start through it.
  const named: Record<string, unknown> = { ...readStateParams(''), ...bounds.named };
  const walks = unreadAccounts(db, scope).flatMap((account, i) => {
    named[`account${i}`] = account.id;
    return unreadInboxWalks(account.source, { from: bounds.named.from !== undefined }).map(
      (walk) =>
        `SELECT m.record_id FROM ${walk.table} m${walk.index ? ` INDEXED BY ${walk.index}` : ''} WHERE ${walk.where.replace(/@account\b/g, `@account${i}`)} AND ${bounds.sql}`,
    );
  });
  const unread = walks.length ? walks.join(' UNION ') : 'SELECT NULL record_id WHERE 0';
  return {
    from: `FROM (${unread}) u
    CROSS JOIN rag_documents d ON d.record_id=u.record_id
    ${JOINS}`,
    filter: where.join(' AND '),
    params: [...params, named],
  };
}

/** Throws ContactNotFoundError (recordListing.ts) on an unknown Contact in the scope. */
export function countRecords(
  db: Db,
  scope: RecordScope,
  groupBy: CountGroupBy,
  limit: number,
  zone: string,
): RecordCounts {
  const cap = Math.max(1, Math.min(COUNT_GROUPS_MAX, Math.floor(limit)));
  const { from: FROM, filter, params } = countSource(db, scope);
  // Each grouping's own pass also yields the total, so the scope is read once.
  let total: number;
  let groups: CountGroup[];
  const sum = (list: readonly CountGroup[]): number => list.reduce((n, g) => n + g.count, 0);
  switch (groupBy) {
    case 'source':
      groups = db
        .prepare(`SELECT d.kind key, count(*) count ${FROM} WHERE ${filter} GROUP BY d.kind`)
        .all(...params) as CountGroup[];
      total = sum(groups);
      break;
    case 'account':
      groups = db
        .prepare(
          `SELECT d.account_id key, count(*) count, (SELECT COALESCE(a.label,a.account_key) FROM source_accounts a WHERE a.id=d.account_id) name
        ${FROM} WHERE ${filter} GROUP BY d.account_id`,
        )
        .all(...params) as CountGroup[];
      total = sum(groups);
      break;
    case 'thread':
      // Records outside any thread group under a null key.
      groups = db
        .prepare(`SELECT d.thread_key key, count(*) count ${FROM} WHERE ${filter} GROUP BY d.thread_key`)
        .all(...params) as CountGroup[];
      total = sum(groups);
      break;
    case 'contact': {
      // One pass over (record, Contact) pairs: a record with no Contact party comes back once with a null Contact.
      const pairs = db
        .prepare(
          `SELECT d.record_id rid, ci.contact_id cid ${FROM}
        LEFT JOIN source_participant_identifiers cp ON cp.record_id=r.id AND cp.source_revision=r.revision AND cp.identity_kind IS NOT NULL AND cp.self=0 AND cp.resource=0
        LEFT JOIN contact_identity_holders ci ON ci.identity_kind=cp.identity_kind AND ci.identity_value=cp.identity_value
        WHERE ${filter}`,
        )
        .raw()
        .iterate(...params) as Iterable<[string, string | null]>;
      const perContact = new Map<string, Set<string>>();
      const withContact = new Set<string>();
      const all = new Set<string>();
      for (const [rid, cid] of pairs) {
        all.add(rid);
        if (cid === null) continue;
        withContact.add(rid);
        let records = perContact.get(cid);
        if (!records) perContact.set(cid, (records = new Set()));
        records.add(rid);
      }
      total = all.size;
      groups = [...perContact].map(([key, records]) => ({ key, count: records.size }));
      if (total > withContact.size) groups.push({ key: null, count: total - withContact.size });
      break;
    }
    case 'day':
    case 'week':
    case 'month': {
      // Undated records count toward the total but fall in no period.
      const rows = db
        .prepare(`SELECT d.timestamp ts, d.all_day all_day ${FROM} WHERE ${filter} ORDER BY d.timestamp DESC`)
        .all(...params) as { ts: number | null; all_day: number }[];
      total = rows.length;
      groups = periodGroups(
        rows.filter((r): r is { ts: number; all_day: number } => r.ts !== null),
        groupBy,
        zone,
      );
      break;
    }
  }
  // Periods newest first; every other grouping largest first, ties by key.
  const ordered =
    groupBy === 'day' || groupBy === 'week' || groupBy === 'month'
      ? groups.sort((a, b) => (b.key ?? '').localeCompare(a.key ?? ''))
      : groups.sort((a, b) => b.count - a.count || (a.key ?? '￿').localeCompare(b.key ?? '￿'));
  const shown = ordered.slice(0, cap);
  if (groupBy === 'contact') nameContacts(db, shown);
  if (groupBy === 'thread') {
    const names = threadNames(
      db,
      shown.flatMap((g) => (g.key === null ? [] : [g.key])),
    );
    for (const group of shown)
      if (group.key !== null) {
        const n = names.get(group.key);
        group.name = n?.name ?? null;
        if (n?.nameRecordId) group.nameRecordId = n.nameRecordId;
        if (n) group.kind = n.kind;
      }
  }
  return {
    total,
    deletedAtSource: deletedAtSource(db, scope),
    groups: shown,
    groupsNotShown: ordered.length - shown.length,
  };
}

/**
 * The scope's retained Deleted at source records, read from their lifecycle rows (migration 079's partial state
 * index) into the same documents and filter, so the subtotal costs a pass over retained records, not the scope. An
 * attention scope (`scopePurpose` active) holds none.
 */
function deletedAtSource(db: Db, scope: RecordScope): number {
  if (scopePurpose(scope) === 'active') return 0;
  const { where, params } = recordScopeWhere(db, scope);
  return (
    db
      .prepare(
        `SELECT count(*) n FROM source_record_lifecycle h CROSS JOIN rag_documents d ON d.record_id=h.record_id
    ${JOINS}
    WHERE h.state='deleted-at-source' AND ${where.join(' AND ')}`,
      )
      .get(...params) as { n: number }
  ).n;
}

function nameContacts(db: Db, groups: CountGroup[]): void {
  const read = db.prepare(`SELECT c.display_name name, ${contactKindSql('c', db)} kind FROM contacts c WHERE c.id=?`);
  for (const group of groups) {
    if (group.key === null) continue;
    const row = read.get(group.key) as { name: string; kind: 'person' | 'service' } | undefined;
    group.name = row?.name ?? null;
    group.kind = row?.kind ?? 'person';
  }
}

/** The Monday on or before a civil date. */
function mondayOf(date: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  const back = (new Date(ms).getUTCDay() + 6) % 7;
  return new Date(ms - back * 86_400_000).toISOString().slice(0, 10);
}

/** Rows newest first; one civil-date lookup per distinct local day of timed rows. */
function periodGroups(
  rows: readonly { ts: number; all_day: number }[],
  groupBy: 'day' | 'week' | 'month',
  zone: string,
): CountGroup[] {
  const counts = new Map<string, number>();
  // One period key per distinct date: a week's Monday is date arithmetic, worth doing once per day, not per row.
  const keys = new Map<string, string>();
  let dayStart = Infinity,
    dayEnd = -Infinity,
    day = '';
  for (const row of rows) {
    let date: string;
    try {
      if (row.all_day === 1) date = dateOfAllDayKey(row.ts);
      else {
        if (row.ts < dayStart || row.ts >= dayEnd) {
          day = civilDateAt(row.ts, zone);
          dayStart = zonedMidnightMs(day, zone);
          const next = nextCivilDate(day);
          dayEnd = next === null ? Infinity : zonedMidnightMs(next, zone);
        }
        date = day;
      }
    } catch (err) {
      // A source can carry a placeholder date no calendar date names (an Apple Note dated year 1 on the
      // owner's profile): it counts toward the total, like an undated record, but in no period.
      if (err instanceof RangeError) {
        dayStart = Infinity;
        dayEnd = -Infinity;
        continue;
      }
      throw err;
    }
    let key = keys.get(date);
    if (key === undefined)
      keys.set(date, (key = groupBy === 'day' ? date : groupBy === 'week' ? mondayOf(date) : date.slice(0, 7)));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => ({ key, count }));
}

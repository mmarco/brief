/**
 * `list_threads` (broaden-ask-tools): mail threads, chats and Slack
 * conversations with eligible current indexed records in a scope, most
 * recently active first.
 *
 * Read from the index alone: `rag_documents.thread_key` (threads.ts owns the
 * key) grouped over the shared scope predicate (`recordScopeWhere`), so the
 * listing, the counts and `list_records` agree on eligibility. Names and
 * member counts come from each returned thread's newest record through
 * searchPlace.ts (`attachPlaces`), the one owner of how a chat is named, for
 * at most one page of threads.
 *
 * Kept apart from threads.ts because searchPlace.ts reads the rag indexer,
 * which reads threads.ts.
 */
import type { Db } from './index';
import { recordScopeWhere, scopePurpose, type RecordScope } from './recordListing';
import { attachPlaces } from './searchPlace';
import { resolvePeople } from './contacts/personResolution';
import { contactPartySql } from './contacts/contactRelations';
import { sourceEligibleSql } from './source/sourceRetrieval';
import { retainedDeletedSql } from './source/sourceRecords';
import { escapeLike } from '../shared/node/escapeSearch';
import type { RetrievalMetadata } from '../shared/web/sourceRetrieval';
import type { SearchHitPlace } from '../shared/web/types';

export const LIST_THREADS_MAX = 50;
/** The source kinds that have threads (threads.ts). */
export const THREAD_SOURCES = [
  'gmail',
  'apple-mail',
  'outlook-mail',
  'imessage',
  'whatsapp',
  'slack',
] as const satisfies readonly RetrievalMetadata['source'][];
export type ThreadSource = (typeof THREAD_SOURCES)[number];
/** Sources whose threads are conversations with people (a Slack channel included), not mail threads. */
const CHAT_SOURCES: ReadonlySet<string> = new Set(['imessage', 'whatsapp', 'slack']);
/** Contacts a query may name before their chats are added to the matches. */
const QUERY_PEOPLE = 8;
/** An undated thread sorts after every dated one. */
const UNDATED = -1;

/** `channel`: a Slack channel or private channel; a Slack DM is `direct` and a group DM `group`. */
export type ThreadKind = 'mail' | 'direct' | 'group' | 'channel';

export interface ListedThread {
  threadKey: string;
  source: ThreadSource;
  accountId: string;
  accountLabel: string | null;
  name: string | null;
  /** The record the name was derived from (retain-deleted-source-records: it owns the name in Ask's evidence). */
  nameRecordId: string | null;
  kind: ThreadKind;
  /** People in a chat, the user included; a Slack channel's when Slack reported it; null for mail threads. */
  memberCount: number | null;
  /** Eligible indexed records of the thread within the scope, each once. */
  records: number;
  /**
   * How many of `records` are retained Deleted at source (historical, not current activity; their original source
   * times, never the deletion's, date the thread).
   */
  deletedAtSource: number;
  /** The newest such record's time, null when undated; `newestAllDay` marks a date key. */
  newest: number | null;
  newestAllDay: boolean;
}

export interface ListThreadsQuery {
  scope: RecordScope;
  /** Words matched against the thread's name, its records' titles and the people of a chat. */
  query?: string | undefined;
  /** Keyset position after which to continue: the previous page's last thread. */
  after?: { newest: number; threadKey: string } | undefined;
  limit: number;
  region: string;
  now: number;
}

export interface ListThreadsPage {
  threads: ListedThread[];
  next: { newest: number; threadKey: string } | null;
}

interface Row {
  thread_key: string;
  newest: number;
  record_id: string;
  account_id: string;
  kind: ThreadSource;
  title: string;
  all_day: number;
  thread_name: string | null;
  records: number;
  deleted_at_source: number;
  label: string | null;
}

/**
 * Each word of `query` as a prefix of a word of `column` (case-insensitive);
 * empty when there are no words. A `#` starts a word on both sides, so
 * "design" and "#design" both find a Slack channel named `#design`.
 */
function wordsSql(column: string, words: readonly string[]): { sql: string; params: string[] } {
  if (!words.length) return { sql: '', params: [] };
  return {
    sql: words.map(() => `(' ' || replace(${column}, '#', ' ')) LIKE ? ESCAPE '\\' COLLATE NOCASE`).join(' AND '),
    params: words.map((word) => `% ${escapeLike(word)}%`),
  };
}

/** Thread keys of the chats a Contact the query names takes part in (bounded: chats only). */
function chatsOfNamedPeople(db: Db, query: string, region: string, now: number, scope: RecordScope): string[] {
  const people = resolvePeople(db, query, region, { limit: QUERY_PEOPLE, now }).people;
  const keys = new Set<string>();
  const sources = (scope.sources ?? THREAD_SOURCES).filter((s) => CHAT_SOURCES.has(s));
  if (!sources.length) return [];
  const read = db.prepare(`SELECT DISTINCT d.thread_key FROM rag_documents d
    JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision
    JOIN source_connections c ON c.account_id=r.account_id
    WHERE d.thread_key IS NOT NULL AND d.kind IN (${sources.map(() => '?').join(',')}) AND ${sourceEligibleSql('r', 'c', scopePurpose(scope))} AND ${contactPartySql('r')}`);
  for (const person of people) {
    for (const row of read.all(...sources, person.contactId) as { thread_key: string }[]) keys.add(row.thread_key);
  }
  return [...keys];
}

/** Throws ContactNotFoundError (recordListing.ts) on an unknown Contact in the scope. */
export function listThreads(db: Db, q: ListThreadsQuery): ListThreadsPage {
  const limit = Math.max(1, Math.min(LIST_THREADS_MAX, Math.floor(q.limit)));
  const scope: RecordScope = {
    ...q.scope,
    sources: q.scope.sources?.length
      ? q.scope.sources.filter((s) => (THREAD_SOURCES as readonly string[]).includes(s))
      : [...THREAD_SOURCES],
  };
  if (!scope.sources?.length) return { threads: [], next: null };
  const { where, params } = recordScopeWhere(db, scope);
  where.push('d.thread_key IS NOT NULL');
  const having: string[] = [];
  const havingParams: unknown[] = [];
  const words = (q.query ?? '')
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/^#+/u, ''))
    .filter(Boolean);
  if (words.length) {
    // Any name the chat carried in scope (a renamed chat keeps matching its current and earlier names), or any title.
    const name = wordsSql('d.thread_name', words);
    const title = wordsSql('d.title', words);
    const people = chatsOfNamedPeople(db, q.query ?? '', q.region, q.now, scope);
    const alternatives = [
      `max(CASE WHEN ${name.sql} THEN 1 ELSE 0 END)=1`,
      `max(CASE WHEN ${title.sql} THEN 1 ELSE 0 END)=1`,
    ];
    havingParams.push(...name.params, ...title.params);
    if (people.length) {
      alternatives.push(`d.thread_key IN (${people.map(() => '?').join(',')})`);
      havingParams.push(...people);
    }
    having.push(`(${alternatives.join(' OR ')})`);
  }
  if (q.after) {
    having.push('(newest < ? OR (newest = ? AND d.thread_key > ?))');
    havingParams.push(q.after.newest, q.after.newest, q.after.threadKey);
  }
  // One max() aggregate: SQLite takes the bare columns (record_id, title, ...) from the newest record of each thread.
  const rows = db
    .prepare(
      `SELECT d.thread_key, max(coalesce(d.timestamp, ${UNDATED})) newest, d.record_id, d.account_id, d.kind, d.title, d.all_day,
      d.thread_name, count(*) records, sum(${retainedDeletedSql('d.record_id')}) deleted_at_source, a.label
    FROM rag_documents d INDEXED BY rag_documents_thread
    CROSS JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision
    CROSS JOIN source_connections c ON c.account_id=r.account_id
    CROSS JOIN source_accounts a ON a.id=r.account_id
    WHERE ${where.join(' AND ')}
    GROUP BY d.thread_key
    ${having.length ? `HAVING ${having.join(' AND ')}` : ''}
    ORDER BY newest DESC, d.thread_key ASC
    LIMIT ?`,
    )
    .all(...params, ...havingParams, limit + 1) as Row[];
  const page = rows.slice(0, limit);
  const named = nameThreads(db, page);
  const threads = page.map((row): ListedThread => ({
    threadKey: row.thread_key,
    source: row.kind,
    accountId: row.account_id,
    accountLabel: row.label,
    ...named.get(row.thread_key)!,
    records: row.records,
    deletedAtSource: row.deleted_at_source,
    newest: row.newest === UNDATED ? null : row.newest,
    newestAllDay: row.all_day === 1,
  }));
  const last = page.at(-1);
  return { threads, next: rows.length > limit && last ? { newest: last.newest, threadKey: last.thread_key } : null };
}

/** What names a thread: its newest record (any eligible one) and the stored chat name. */
interface NamingRow {
  thread_key: string;
  record_id: string;
  account_id: string;
  kind: ThreadSource;
  title: string;
  thread_name: string | null;
}
export interface ThreadName {
  name: string | null;
  /** The record the name was derived from (its newest one); null without a name. */
  nameRecordId: string | null;
  kind: ThreadKind;
  memberCount: number | null;
}

/**
 * A thread's name, kind and member count from its newest record: a mail
 * thread by that record's subject, a chat by its stored name, else the group's
 * first names or the other person, as searchPlace.ts names a chat. A Slack
 * channel is its `#name`; a Slack DM is the other person and a group DM the
 * first names of its other members, by their Contact names (searchPlace.ts),
 * else the name stored at import.
 */
function nameThreads(db: Db, rows: readonly NamingRow[]): Map<string, ThreadName> {
  const places = new Map(
    attachPlaces(
      db,
      rows.map((r) => ({ recordId: r.record_id, accountId: r.account_id })),
    ).map((p) => [p.recordId, p.place]),
  );
  return new Map(
    rows.map((row) => {
      const place = places.get(row.record_id) ?? null;
      const where = place?.where ?? null;
      if (row.kind === 'slack') {
        const slack = slackThreadName(row, place);
        return [row.thread_key, { ...slack, nameRecordId: slack.name === null ? null : row.record_id }];
      }
      const chat = CHAT_SOURCES.has(row.kind);
      const kind: ThreadKind = !chat ? 'mail' : where?.kind === 'group' ? 'group' : 'direct';
      const stored = row.thread_name?.trim() || null;
      const name = !chat
        ? row.title || null
        : where?.kind === 'group'
          ? (stored ?? where.name ?? (where.firstNames.length ? where.firstNames.join(', ') : null))
          : (stored ??
            (where?.kind === 'dm' ? where.with : null) ??
            (place?.sender && !place.sender.self ? place.sender.name || null : null));
      return [
        row.thread_key,
        {
          name,
          nameRecordId: name === null ? null : row.record_id,
          kind,
          memberCount: !chat ? null : where?.kind === 'group' ? where.members : 2,
        },
      ];
    }),
  );
}

/** A Slack conversation's name, kind and member count (see nameThreads). */
function slackThreadName(row: NamingRow, place: SearchHitPlace | null): Omit<ThreadName, 'nameRecordId'> {
  const where = place?.where ?? null;
  const stored = row.thread_name?.trim() || null;
  // A channel's place is its `#name` (" › thread" added for a reply), labelled, or named with Slack's member count.
  const placed = where?.kind === 'label' ? where.label : where?.kind === 'group' ? where.name : null;
  if (placed !== null || (!where && stored?.startsWith('#')))
    return {
      name: stored ?? placed?.replace(/ › thread$/u, '') ?? null,
      kind: 'channel',
      memberCount: where?.kind === 'group' ? where.members : null,
    };
  if (where?.kind === 'group') {
    const rest = where.members - 1 - where.firstNames.length;
    const firstNames = where.firstNames.length ? `${where.firstNames.join(', ')}${rest > 0 ? ` +${rest}` : ''}` : null;
    return { name: firstNames ?? stored, kind: 'group', memberCount: where.members };
  }
  const other = where?.kind === 'dm' ? where.with : null;
  return {
    name: other ?? (place?.sender && !place.sender.self ? place.sender.name || null : null) ?? stored,
    kind: 'direct',
    memberCount: 2,
  };
}

/** Names of the given threads (count_records' thread groups), from each one's newest indexed record. */
export function threadNames(db: Db, threadKeys: readonly string[]): Map<string, ThreadName> {
  const keys = [...new Set(threadKeys)];
  if (!keys.length) return new Map();
  // Named from its newest ELIGIBLE current document, as listThreads does: never from a deleted or stale one.
  const rows = db
    .prepare(
      `SELECT d.thread_key, max(coalesce(d.timestamp, ${UNDATED})) newest, d.record_id, d.account_id, d.kind, d.title, d.thread_name
    FROM rag_documents d INDEXED BY rag_documents_thread
    CROSS JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision
    CROSS JOIN source_connections c ON c.account_id=r.account_id
    WHERE d.thread_key IN (${keys.map(() => '?').join(',')}) AND ${sourceEligibleSql('r', 'c', 'retrieval')} GROUP BY d.thread_key`,
    )
    .all(...keys) as NamingRow[];
  return nameThreads(db, rows);
}

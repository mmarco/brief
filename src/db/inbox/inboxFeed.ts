/**
 * Inbox's "All sources" feed (inbox-all-sources): every account of the
 * INBOX_FEED_SOURCES merged into one newest-first list, paged like any other.
 *
 * Every source's list orders `coalesce(timestamp,MIN) DESC, record_id DESC`
 * and pages after a (timestamp, id) cursor in that same order
 * (inspectionHelpers.ts), so one cursor is valid for all of them. Each account
 * walks only its record ids after the cursor (refactoring-roadmap-2026-10 R3),
 * by the same membership its own list reads (listWhere): the Inbox rows down
 * the account's time index, or, under `unread` (inbox-unread-filter), its
 * unread walks (recordReadState.ts `unreadWalks`, each newest first from its
 * own index, merged as Ask's `listUnreadByAccount` merges them). The ids merge,
 * the first `limit` are the page, and only those rows are read
 * (`inspectionRowsForIds`), each keeping its own source's reading, Contact
 * names and read state, as on its own list. A hidden account (being deleted or
 * disconnected) lists nothing, as it does on its own.
 */
import type { Db } from '../index';
import {
  INBOX_FEED_SOURCES,
  type InboxSource,
  type InspectionItem,
  type InspectionPage,
} from '../../shared/web/sourceInspection';
import { inspectionRowsForIds } from '../source/sourceInspection';
import { MAX_LIMIT, decodeCursor, encodeCursor } from '../_cursor';
import {
  MIN_TIMESTAMP,
  afterTimestampCursor,
  afterTimestampCursorArgs,
  timestampCursorOf,
  type TimestampCursor as Cursor,
} from '../source/inspectionHelpers';
import { decorateAttentionRows, prioritizedFilter, unwrapAttentionCursor, wrapAttentionCursor } from './inboxAttention';
import { INBOX_TABLE, INBOX_WHERE, listWhere, type InboxFilter } from './inboxMembership';
import { readStateParams, unreadWalks } from './recordReadState';
import { getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { currentRecordSql } from '../source/sourceRecords';
import type { InboxMode, AttentionBucket } from '../../shared/web/attention';
import { requireSource } from '../../source/contract';

export interface InboxFeedRequest {
  cursor?: string;
  limit: number;
  unread?: boolean;
  mode?: InboxMode;
  bucket?: AttentionBucket;
}

/** One listed id, with what orders it. */
interface Listed {
  id: string;
  timestamp: number | null;
  accountId: string;
  source: InboxSource;
}

/** The feed's order, the same as each source's: newest first, then the larger id. */
function newestFirst(a: { timestamp: number | null; id: string }, b: { timestamp: number | null; id: string }): number {
  const at = a.timestamp ?? MIN_TIMESTAMP,
    bt = b.timestamp ?? MIN_TIMESTAMP;
  if (at !== bt) return bt - at;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Mail lists by `coalesce(timestamp,MIN)` (its time index holds that); chats and Slack by `timestamp`, NULLs last. */
const MAIL: ReadonlySet<InboxSource> = new Set(['gmail', 'apple-mail', 'outlook-mail']);
const listOrder = (source: InboxSource): string =>
  MAIL.has(source)
    ? `coalesce(m.timestamp,${MIN_TIMESTAMP}) DESC,m.record_id DESC`
    : 'm.timestamp DESC,m.record_id DESC';
/**
 * Every account's Inbox list reads current records only (`currentRecordSql` active, the predicate its own list and the
 * hydration use, so walk and hydration agree): a mail message retained Deleted at source keeps its typed row but is
 * never an Inbox member, and a chat message whose Delete from Brief was accepted keeps its typed row until the
 * purge's records phase runs (retain-deleted-source-records). A WhatsApp tombstone is also excluded by INBOX_WHERE.
 */
const current = ` AND ${currentRecordSql('m', '@account', 'active')}`;

/** The account's first `n` ids after `cursor` of its Inbox (or bucket) list, as its own list walks them. */
function inboxIds(
  db: Db,
  source: InboxSource,
  params: Record<string, string | number>,
  filter: InboxFilter,
  cursor: Cursor | null,
  n: number,
): Array<{ id: string; timestamp: number | null }> {
  if (cursor && cursor.timestamp < MIN_TIMESTAMP) return [];
  return db
    .prepare(
      `SELECT m.record_id id,m.timestamp FROM ${INBOX_TABLE[source]} m
  WHERE ${listWhere(source, filter)}${current} ${afterTimestampCursor(cursor, 'm.timestamp', 'm.record_id')}
  ORDER BY ${listOrder(source)} LIMIT ?`,
    )
    .all(params, ...afterTimestampCursorArgs(cursor), n) as Array<{ id: string; timestamp: number | null }>;
}

/**
 * The account's first `n` unread ids after `cursor`: each unread walk newest
 * first (dated rows by its own index, then undated ones), the walks merged.
 * Together the walks hold exactly the rows `listWhere(source, {unread: true})`
 * holds (recordReadState.ts).
 */
function unreadIds(
  db: Db,
  source: InboxSource,
  params: Record<string, string | number>,
  filter: InboxFilter,
  cursor: Cursor | null,
  n: number,
): Array<{ id: string; timestamp: number | null }> {
  if (cursor && cursor.timestamp < MIN_TIMESTAMP) return [];
  const member = filter.where ?? INBOX_WHERE[source];
  const seen = new Map<string, { id: string; timestamp: number | null }>();
  for (const walk of unreadWalks(source)) {
    const read = (keyset: string, args: Array<string | number>, max: number, order: string) =>
      db
        .prepare(
          `SELECT m.record_id id,m.timestamp FROM ${INBOX_TABLE[source]} m${walk.index ? ` INDEXED BY ${walk.index}` : ''}
  WHERE ${walk.where} AND ${member}${current} AND ${keyset} ORDER BY ${order} LIMIT ?`,
        )
        .all(params, ...args, max) as Array<{ id: string; timestamp: number | null }>;
    let rows: Array<{ id: string; timestamp: number | null }> = [];
    // Every dated row comes before an undated cursor.
    if (cursor?.timestamp !== MIN_TIMESTAMP)
      rows = read(
        cursor
          ? 'm.timestamp IS NOT NULL AND (m.timestamp<? OR (m.timestamp=? AND m.record_id<?))'
          : 'm.timestamp IS NOT NULL',
        cursor ? [cursor.timestamp, cursor.timestamp, cursor.id] : [],
        n,
        'm.timestamp DESC,m.record_id DESC',
      );
    if (rows.length < n)
      rows = rows.concat(
        read(
          cursor?.timestamp === MIN_TIMESTAMP ? 'm.timestamp IS NULL AND m.record_id<?' : 'm.timestamp IS NULL',
          cursor?.timestamp === MIN_TIMESTAMP ? [cursor.id] : [],
          n - rows.length,
          'm.record_id DESC',
        ),
      );
    for (const row of rows) seen.set(row.id, row);
  }
  return [...seen.values()];
}

function feedRows(db: Db, request: InboxFeedRequest, now: number): InspectionPage {
  requireSource(
    Number.isInteger(request.limit) &&
      request.limit > 0 &&
      request.limit <= (request.mode === 'prioritized' ? Math.min(MAX_LIMIT, 50) : MAX_LIMIT),
    'invalid-limit',
  );
  requireSource(request.unread === undefined || typeof request.unread === 'boolean', 'invalid-inbox-filter');
  // The checks each source's own Inbox list makes (listInboxSourceRows).
  requireSource(
    request.mode === undefined || request.mode === 'standard' || request.mode === 'prioritized',
    'invalid-inbox-mode',
  );
  requireSource(
    request.bucket === undefined ||
      (request.mode === 'prioritized' &&
        (request.bucket === 'attention' || request.bucket === 'caught-up' || request.bucket === 'muted')),
    'invalid-inbox-bucket',
  );
  let cursor: Cursor | null = null;
  if (request.cursor !== undefined) {
    cursor = decodeCursor(request.cursor);
    requireSource(
      encodeCursor(cursor.timestamp, cursor.id) === request.cursor && Number.isSafeInteger(cursor.timestamp),
      'invalid-cursor',
    );
  }
  const accounts = db
    .prepare(
      `SELECT id,source FROM source_accounts WHERE source IN (${INBOX_FEED_SOURCES.map(() => '?').join(',')}) ORDER BY source,id`,
    )
    .all(...INBOX_FEED_SOURCES) as Array<{ id: string; source: InboxSource }>;
  const unread = request.unread === true,
    n = request.limit + 1,
    filters = new Map<InboxSource, InboxFilter>();
  const listed: Listed[] = [];
  for (const account of accounts) {
    if (phaseHidden(getSourceConnection(db, account.id).phase)) continue;
    let filter = filters.get(account.source);
    if (!filter) {
      filter =
        request.mode === 'prioritized'
          ? prioritizedFilter(db, account.source, request.bucket ?? 'attention', unread, now)
          : { unread };
      filters.set(account.source, filter);
    }
    const params = { ...readStateParams(account.id, now), ...filter.params };
    const ids = (unread ? unreadIds : inboxIds)(db, account.source, params, filter, cursor, n);
    for (const row of ids) listed.push({ ...row, accountId: account.id, source: account.source });
  }
  listed.sort(newestFirst);
  const kept = listed.slice(0, request.limit);
  // Only the kept rows are read, each by its own source.
  const items = new Map<string, InspectionItem>();
  for (const account of accounts) {
    const ids = kept.filter((row) => row.accountId === account.id).map((row) => row.id);
    for (let i = 0; i < ids.length; i += 50)
      for (const row of inspectionRowsForIds(db, account.source, account.id, ids.slice(i, i + 50), now))
        items.set(row.id, row);
  }
  const rows = kept.map((row) => items.get(row.id)!);
  requireSource(
    rows.every((row) => row !== undefined),
    'source-registry-inconsistent',
  );
  const last = rows.at(-1);
  return {
    rows: request.mode === 'prioritized' ? decorateAttentionRows(db, rows, now) : rows,
    nextCursor: listed.length > request.limit && last ? timestampCursorOf(last) : null,
  };
}

export function listInboxFeed(db: Db, request: InboxFeedRequest, now = Date.now()): InspectionPage {
  return db.transaction(() => {
    if (request.mode !== 'prioritized') return feedRows(db, request, now);
    const cursor = unwrapAttentionCursor(db, request, now),
      raw = { ...request };
    delete raw.cursor;
    if (cursor !== undefined) raw.cursor = cursor;
    const result = feedRows(db, raw, now);
    return { ...result, nextCursor: wrapAttentionCursor(db, request, result.nextCursor, now) };
  })();
}

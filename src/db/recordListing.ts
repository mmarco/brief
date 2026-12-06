/**
 * Newest-first listing of live source records (openspec mcp-tool-ask, the
 * `list_records` tool). Reads the search engine's documents, so a record is
 * listed once it is indexed; the caller reports `ragIndexing` alongside.
 *
 * Eligibility is sourceEligibleSql, the rule Search uses, for the scope's
 * purpose (`scopePurpose`): retained Deleted at source records are listed
 * with their provenance unless an attention filter asks for current activity.
 * A document only counts at the record's current revision. A participant filter reads the one
 * association rule (`contactPartySql`): a party whose identity the Contact
 * holds, card or not, after following a merge redirect.
 */
import { accountModeSql } from './accountMode';
import type { Db } from './index';
import { decodeCursor, encodeCursor, MalformedCursorError } from './_cursor';
import { retrievalProvenance, sourceEligibleSql, type EligibilityPurpose } from './source/sourceRetrieval';
import type { RetrievalProvenance } from '../shared/web/sourceLifecycle';
import { snippet } from './rag/search';
import { resolveContactId } from './contacts/contactClustering';
import { contactPartySql, peoplePartySql } from './contacts/contactRelations';
import { recordBoundsSql, type RecordBounds } from './recordBounds';
import type { ContentContext } from '../shared/web/context';
import type { ContentBodyStatus } from '../shared/web/types';
import type { RetrievalMetadata } from '../shared/web/sourceRetrieval';
import type { MediaKind } from '../shared/web/ragSearch';
import { attachmentKindFilterParams, attachmentKindFilterSql } from './source/sourceAttachments';
import { sourceParticipantRoles, type ParticipantRole } from './contacts/participantRoles';
import { unaskedCardsSql } from './cardRecords';
import {
  inboxMemberSql,
  unreadInboxWalks,
  unreadMemberSql,
  visibleInboxAccounts,
  type InboxAccount,
} from './inbox/inboxMembership';
import { readStateParams } from './inbox/recordReadState';
import { mentionsMeSql } from './inbox/recordMentions';

import { CALENDAR_KINDS_SQL, meetingBounds, meetingPredicate } from './source/meetingSelection';
export const LIST_RECORDS_MAX = 50;

/** How a Contact took part in a record. `any` matches every role. */
export type { ParticipantRole } from './contacts/participantRoles';

/**
 * The scope every record read of Ask shares (list_records, list_threads,
 * count_records; broaden-ask-tools). Date bounds are paired (recordBounds.ts):
 * timed records by start instant, all-day records by start date.
 */
export interface RecordScope extends RecordBounds {
  meetings?: import('../shared/web/meetingSelection').MeetingSelection;
  sources?: readonly RetrievalMetadata['source'][];
  participant?: { contactId: string; role?: ParticipantRole };
  /** Only records with a party in this group or with this relationship to the user (add-contact-management); `role` applies when there is no participant. */
  people?: { group?: string; relationship?: string; role?: ParticipantRole };
  /** A thread's key (threads.ts). */
  threadKey?: string;
  mediaKind?: MediaKind;
  /** A Slack reply chain's key (threads.ts `replyThreadOf`; add-ask-attention-filters). */
  replyThreadKey?: string;
  /** Only Brief's Inbox members, by the Inbox page's own rule (inboxMembership.ts `inboxMemberSql`). */
  inbox?: boolean;
  /** Only the Inbox items Inbox shows as unread (the unread rule, `UNREAD_SQL`, read per account by `unreadInboxWalks` or per row by `unreadMemberSql`); implies `inbox`. */
  unread?: boolean;
  /** Only records whose source reports a direct mention of the user (recordMentions.ts). */
  mentionsMe?: boolean;
}

export interface ListRecordsQuery extends RecordScope {
  cursor?: string;
  limit: number;
}

/** One listed record, with its provenance (`version`, `sourceStatus`: retain-deleted-source-records). */
export interface ListedRecord extends RetrievalProvenance {
  recordId: string;
  accountId: string;
  accountLabel: string | null;
  source: RetrievalMetadata['source'];
  revision: number;
  title: string | null;
  timestamp: number | null;
  context: ContentContext;
  bodyStatus: ContentBodyStatus;
  /** An all-day calendar occurrence: `timestamp` is its all-day date key, not an instant. */
  allDay: boolean;
  /** The record's thread (threads.ts), or null outside a mail thread or chat. */
  threadKey: string | null;
  /** The record's Slack reply chain (threads.ts `replyThreadOf`), or null outside one. */
  replyThreadKey: string | null;
  snippet: string;
}

export interface ListRecordsPage {
  records: ListedRecord[];
  nextCursor: string | null;
}

/** The participant filter named a Contact that does not exist, even after redirects. */
export class ContactNotFoundError extends Error {
  constructor(readonly contactId: string) {
    super('contact-not-found');
  }
}

/** Undated records sort after every dated one; the cursor carries -1 for them. */
const UNDATED = -1;

interface Row {
  record_id: string;
  account_id: string;
  label: string | null;
  kind: RetrievalMetadata['source'];
  revision: number;
  title: string;
  timestamp: number | null;
  all_day: number;
  context: ContentContext;
  body_status: ContentBodyStatus;
  thread_key: string | null;
  reply_thread_key: string | null;
  version_id: string | null;
  text: string | null;
}

/**
 * Which records a scope reads (retain-deleted-source-records): the attention filters (`inbox`, `unread`,
 * `mentionsMe`) ask about current activity, so they read `active` records only; every other scope is discovery and
 * also reads records retained Deleted at source (`retrieval`).
 */
export function scopePurpose(scope: Pick<RecordScope, 'inbox' | 'unread' | 'mentionsMe'>): EligibilityPurpose {
  return scope.inbox || scope.unread || scope.mentionsMe ? 'active' : 'retrieval';
}

/**
 * The scope's terms other than `unread`, as SQL over `d`, `r` and `c`, with
 * their positional parameters. Throws ContactNotFoundError on an unknown Contact.
 */
export function scopeTerms(db: Db, scope: RecordScope): { where: string[]; params: unknown[] } {
  const where: string[] = [sourceEligibleSql('r', 'c', scopePurpose(scope))];
  const params: unknown[] = [];
  // The account mode shows whole accounts (add-account-modes D4): every record list, count and thread list.
  const mode = accountModeSql(db, 'd.account_id');
  if (mode) {
    where.push(mode.sql);
    params.push(...mode.params);
  }
  if (scope.sources?.length) {
    where.push(`d.kind IN (${scope.sources.map(() => '?').join(',')})`);
    params.push(...scope.sources);
  }
  // Slack's profile cards are records only when a card source is named (D117); with no sources, Slack means its messages.
  const cards = unaskedCardsSql('r', scope.sources);
  if (cards) where.push(cards);
  const dated = recordBoundsSql('d', scope);
  if (dated) {
    where.push(dated.sql);
    params.push(...dated.params);
  }
  if (scope.participant) {
    const role = scope.participant.role ?? 'any';
    const roles = sourceParticipantRoles(role);
    const contactId = resolveContactId(db, scope.participant.contactId);
    if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(contactId))
      throw new ContactNotFoundError(scope.participant.contactId);
    where.push(contactPartySql('r', roles.length));
    params.push(contactId, ...roles);
  }
  if (scope.people) {
    const people = peoplePartySql(db, 'r', {
      ...scope.people,
      ...(scope.participant ? { contactId: scope.participant.contactId } : {}),
    });
    if (people) {
      where.push(people.sql);
      params.push(...people.params);
    }
  }
  if (scope.threadKey) {
    where.push('d.thread_key = ?');
    params.push(scope.threadKey);
  }
  if (scope.mediaKind) {
    where.push(attachmentKindFilterSql('d'));
    params.push(...attachmentKindFilterParams(scope.mediaKind));
  }
  // The attention filters (add-ask-attention-filters) reuse each rule's one owner. `unread` implies Inbox
  // membership: its rule carries INBOX_WHERE (recordScopeWhere, unreadInboxWalks).
  if (scope.inbox && !scope.unread) where.push(inboxMemberSql('d'));
  if (scope.mentionsMe) where.push(mentionsMeSql('d'));
  if (scope.replyThreadKey) {
    where.push('d.reply_thread_key = ?');
    params.push(scope.replyThreadKey);
  }
  if (
    scope.meetings &&
    (!scope.sources?.length || scope.sources.some((s) => s === 'apple-calendar' || s === 'google-calendar'))
  ) {
    const period = meetingBounds(scope.meetings);
    const candidates = [...where, `d.kind IN (${CALENDAR_KINDS_SQL})`];
    if (period) candidates.push(period.sql);
    if (scope.unread) candidates.push(unreadMemberSql('d'));
    const selected = meetingPredicate(scope.meetings, {
      sql: `SELECT d.record_id FROM rag_documents d ${LISTED_JOINS} WHERE ${candidates.join(' AND ')}`,
      params: [...params, ...(period?.params ?? [])],
    });
    where.push(selected.sql);
    params.push(...selected.params);
  }
  return { where, params };
}

/**
 * The ONE scoped predicate over current eligible documents, as SQL terms over
 * `d` (rag_documents), `r` (source_records at the document's revision) and
 * `c` (source_connections), with positional parameters only: under `unread`
 * the rule reads each row's own account's chat unread start, so it binds no
 * clock. Throws ContactNotFoundError on an unknown Contact.
 */
export function recordScopeWhere(db: Db, scope: RecordScope): { where: string[]; params: unknown[] } {
  const terms = scopeTerms(db, scope);
  if (!scope.unread) return terms;
  return { where: [...terms.where, unreadMemberSql('d')], params: terms.params };
}

/**
 * Whether a read under `unread` reads each Inbox account's unread rows instead
 * of a rag_documents index (add-ask-attention-filters, design decision 2):
 * unless a sparser filter drives it (a reply chain, mentions, a thread), whose
 * rows are then tested one by one (`unreadMemberSql`).
 */
export function unreadDrives(scope: RecordScope): boolean {
  return !!scope.unread && !scope.replyThreadKey && !scope.mentionsMe && !scope.threadKey;
}

/**
 * rag_documents' primary-key index: SQLite names it after 030's `record_id TEXT
 * PRIMARY KEY` (the table's first UNIQUE constraint), so a rebuild that changes
 * that key renames it. hotReadPlans.test.ts pins the plans that use it.
 */
const RAG_DOCUMENTS_KEY_INDEX = 'sqlite_autoindex_rag_documents_1';

/**
 * The rag_documents index a scoped read walks (`INDEXED BY`), so no read
 * starts from every source record (hotReadPlans.test.ts pins each): one reply
 * chain's own index; for mentions the primary key, looked up from their
 * candidates and sorted, never a newest-first walk of the whole corpus; one
 * thread's own index; else the newest-first walk, which the dense `inbox`
 * test rides with a primary-key lookup per row. `unread` alone reads no
 * rag_documents index first (`unreadDrives`).
 */
export function scopeIndex(scope: RecordScope): string {
  if (scope.replyThreadKey) return 'rag_documents_reply_thread';
  if (scope.mentionsMe) return RAG_DOCUMENTS_KEY_INDEX;
  if (scope.threadKey) return 'rag_documents_thread';
  return 'rag_documents_timestamp';
}

/**
 * The visible Inbox accounts a scope reads under `unread`, each with its
 * source's walks over `m` (inboxMembership.ts `unreadInboxWalks`).
 */
export function unreadAccounts(db: Db, scope: RecordScope): InboxAccount[] {
  return visibleInboxAccounts(db).filter((a) => !scope.sources?.length || scope.sources.includes(a.source));
}

/**
 * The scope's dates as seek terms on an unread walk's source row (`m.timestamp`, the document's timestamp), named
 * `@from`/`@to`, so a dated walk reads only the rows in range instead of an account's whole unread backlog. Inbox
 * sources hold no all-day records; the documents' own bounds (recordBoundsSql) still apply exactly.
 */
export function unreadWalkBounds(scope: RecordScope): { sql: string; named: { from?: number; to?: number } } {
  const terms: string[] = [];
  const named: { from?: number; to?: number } = {};
  if (scope.from !== undefined) {
    terms.push('m.timestamp >= @from');
    named.from = scope.from;
  }
  if (scope.to !== undefined) {
    terms.push('m.timestamp < @to');
    named.to = scope.to;
  }
  return { sql: terms.length ? terms.join(' AND ') : '1', named };
}

const LISTED_COLUMNS = `d.record_id,d.account_id,a.label,d.kind,d.revision,d.title,d.timestamp,d.all_day,d.context,d.body_status,d.thread_key,d.reply_thread_key,d.version_id,
      (SELECT ch.text FROM rag_chunks ch WHERE ch.record_id=d.record_id ORDER BY ch.seq LIMIT 1) text`;
const LISTED_JOINS = `CROSS JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision
    CROSS JOIN source_connections c ON c.account_id=r.account_id
    CROSS JOIN source_accounts a ON a.id=r.account_id`;

/** Newest first, then the smaller record id; undated records last (list_records' order). */
function listedOrder(a: Row, b: Row): number {
  if (a.timestamp !== b.timestamp)
    return a.timestamp === null ? 1 : b.timestamp === null ? -1 : b.timestamp - a.timestamp;
  return a.record_id < b.record_id ? -1 : a.record_id > b.record_id ? 1 : 0;
}

/**
 * `unread` alone (add-ask-attention-filters, design decision 2): each visible
 * Inbox account's unread rows newest first, after the cursor, at most limit+1
 * per walk, joined to their current documents and every other scope term; the
 * accounts' pages are merged, as Inbox's All sources feed merges its accounts'.
 * Mail and chats walk an index of their unread rows in time order, so a page
 * stops at its LIMIT however many unread rows an account holds. A source row's
 * timestamp is its document's (each Inbox repository stores the payload's), so
 * the walks' order and keyset are the listing's. Dated rows first, then undated
 * ones by id, as list_records orders them.
 */
function listUnreadByAccount(
  db: Db,
  query: ListRecordsQuery,
  limit: number,
  after: { timestamp: number; id: string } | null,
): Row[] {
  const { where, params } = scopeTerms(db, query);
  const bounds = unreadWalkBounds(query);
  const n = limit + 1;
  const seen = new Map<string, Row>();
  for (const account of unreadAccounts(db, query)) {
    const named = { ...readStateParams(account.id), ...bounds.named };
    for (const walk of unreadInboxWalks(account.source, { from: bounds.named.from !== undefined })) {
      const read = (keyset: string, keysetParams: unknown[], max: number): Row[] =>
        db
          .prepare(
            `SELECT ${LISTED_COLUMNS}
    FROM ${walk.table} m${walk.index ? ` INDEXED BY ${walk.index}` : ''}
    CROSS JOIN rag_documents d ON d.record_id=m.record_id
    ${LISTED_JOINS}
    WHERE ${walk.where} AND ${bounds.sql} AND ${keyset} AND ${where.join(' AND ')}
    ORDER BY m.timestamp DESC, m.record_id ASC
    LIMIT ?`,
          )
          .all(...keysetParams, ...params, max, named) as Row[];
      let rows: Row[] = [];
      if (after === null || after.timestamp !== UNDATED) {
        rows =
          after === null
            ? read('m.timestamp IS NOT NULL', [], n)
            : read(
                'm.timestamp <= ? AND (m.timestamp < ? OR m.record_id > ?)',
                [after.timestamp, after.timestamp, after.id],
                n,
              );
      }
      // Undated rows come last, and never under a date bound (recordBoundsSql leaves them out).
      if (rows.length < n && bounds.sql === '1')
        rows = rows.concat(
          read(
            'm.timestamp IS NULL AND m.record_id > ?',
            [after?.timestamp === UNDATED ? after.id : ''],
            n - rows.length,
          ),
        );
      for (const row of rows) seen.set(row.record_id, row);
    }
  }
  return [...seen.values()].sort(listedOrder).slice(0, n);
}

/** Throws MalformedCursorError on a cursor this module did not issue, ContactNotFoundError on an unknown Contact. */
export function listRecords(db: Db, query: ListRecordsQuery): ListRecordsPage {
  const limit = Math.max(1, Math.min(LIST_RECORDS_MAX, Math.floor(query.limit)));
  let after: { timestamp: number; id: string } | null = null;
  if (query.cursor !== undefined) {
    after = decodeCursor(query.cursor);
    if (after.timestamp < UNDATED) throw new MalformedCursorError(query.cursor);
  }
  let rows: Row[];
  if (unreadDrives(query)) rows = listUnreadByAccount(db, query, limit, after);
  else {
    const { where, params } = recordScopeWhere(db, query);
    if (after) {
      if (after.timestamp === UNDATED) {
        where.push('d.timestamp IS NULL AND d.record_id > ?');
        params.push(after.id);
      } else {
        where.push('(d.timestamp < ? OR (d.timestamp = ? AND d.record_id > ?) OR d.timestamp IS NULL)');
        params.push(after.timestamp, after.timestamp, after.id);
      }
    }
    // The forced order walks rag_documents_timestamp, which IS the ORDER BY, and stops at limit+1 matches; left to
    // itself (no planner statistics) SQLite scanned every source record and sorted them. A thread or a reply chain
    // walks its own (key, timestamp DESC, record_id) index, the same order within it; mentions read their
    // candidates by primary key and sort only those (scopeIndex). hotReadPlans.test.ts pins each.
    rows = db
      .prepare(
        `SELECT ${LISTED_COLUMNS}
    FROM rag_documents d INDEXED BY ${scopeIndex(query)}
    ${LISTED_JOINS}
    WHERE ${where.join(' AND ')}
    ORDER BY d.timestamp DESC, d.record_id ASC
    LIMIT ?`,
      )
      .all(...params, limit + 1) as Row[];
  }
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const provenance = retrievalProvenance(db, new Map(page.map((row) => [row.record_id, row.version_id])));
  return {
    records: page.flatMap((row) => {
      const known = provenance.get(row.record_id);
      return known ? [{ ...listed(row), ...known }] : [];
    }),
    nextCursor: rows.length > limit && last ? encodeCursor(last.timestamp ?? UNDATED, last.record_id) : null,
  };
}

function listed(row: Row): Omit<ListedRecord, keyof RetrievalProvenance> {
  return {
    recordId: row.record_id,
    accountId: row.account_id,
    accountLabel: row.label,
    source: row.kind,
    revision: row.revision,
    title: row.title || null,
    timestamp: row.timestamp,
    allDay: row.all_day === 1,
    context: row.context,
    bodyStatus: row.body_status,
    threadKey: row.thread_key,
    replyThreadKey: row.reply_thread_key,
    snippet: row.text ? snippet(row.text) : '',
  };
}

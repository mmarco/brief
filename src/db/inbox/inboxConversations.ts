import { createHash } from 'node:crypto';
import type { Db } from '../index';
import type { InboxSource } from '../../shared/web/sourceInspection';
import {
  FILTERED_VIEWS,
  INBOX_GROUP_SOURCES,
  inboxChoiceKey,
  inboxChoiceScope,
  type InboxSourceChoice,
  type InboxConversationRef,
  type InboxConversationScope,
  type InboxConversationRequest,
  type InboxConversationRow,
  type InboxConversationPage,
  type InboxPriorityGroup,
  type InboxTargetRequest,
  type InboxConversationTarget,
} from '../../shared/web/inboxConversations';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import {
  chatUnreadBoundaries,
  listWhere,
  visibleInboxAccounts,
  accountHeldWhere,
  INBOX_HISTORY_INDEX,
  type InboxFilter,
} from './inboxMembership';
import {
  INBOX_NATIVE_COLUMN,
  INBOX_TABLE,
  inboxHeldWhere,
  inboxIdentitySql as identitySql,
  type InboxAccount,
} from './inboxIdentity';
import { inboxViewFilter, type FilteredInboxView } from './inboxViews';
import { starGroupKey, starOrigins } from './inboxStarEvidence';
import { attentionCursorScope, prioritizedFilter, recordAttention, decorateAttentionRows } from './inboxAttention';
import type { RecordAttention } from '../../shared/web/attention';
import { UNREAD_SQL, readStateParams, setRecordRead } from './recordReadState';
import { inspectionRowsForIds } from '../source/sourceInspection';
import { withInboxEmailSenderNames } from './inboxEmailNames';
import { getSourceRecord } from '../source/sourceRecords';
import { getSourceAccount } from '../source/sourceAccounts';
import { MIN_TIMESTAMP } from '../source/inspectionHelpers';
import {
  decodeInboxGroupCursor,
  decodeUnreadSnapshotCursor,
  encodeInboxGroupCursor,
  encodeUnreadSnapshotCursor,
  type InboxGroupParts,
  type InboxGroupPhase,
  type InboxGroupPosition,
} from '../_cursor';
import { ALWAYS_GROUP_RANK, listPriorities, priorityGroupRankSql, priorityGroupsInUse } from './priorities';
import { stmt } from '../statements';
import { readMemo } from '../readMemo';
import { requireSource } from '../../source/contract';
import { conversationsOfContact, conversationsOfFavorites, favoriteContactIds } from '../contacts/contactRelations';
import { conversationsWithAttachments } from '../source/sourceAttachments';
import { isPriorityRowSummaryPage } from '../../shared/web/priorityRowSummary';
import { priorityRowSummaryVersion } from './priorityRowSummaryVersion';

export { INBOX_NATIVE_COLUMN, inboxHeldWhere } from './inboxMembership';
const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
export const inboxConversationKey = (ref: InboxConversationRef): string =>
  JSON.stringify([ref.source, ref.accountId, ref.identity.kind, ref.identity.id]);
/**
 * The cursor scope of a list. `priorityGroups`: Needs your attention is grouped (add-inbox-priorities D7), so a cursor
 * minted in the other state is refused; absent or false keeps the key of a list that is not grouped.
 */
export function inboxConversationScopeKey(scope: InboxConversationScope, priorityGroups = false): string {
  return digest(
    JSON.stringify([
      scope.source ?? null,
      scope.accountId ?? null,
      scope.mode ?? 'standard',
      scope.bucket ?? 'attention',
      scope.unread === true,
      scope.group ?? null,
      // All and Unread stay keyed by `unread`, so an explicit `view: 'all'` equals none.
      scope.view && scope.view !== 'all' && scope.view !== 'unread' ? scope.view : null,
      // A cursor from another order is refused (D4); absent is Newest first.
      scope.sort ?? 'newest',
      // A cursor from another Contact, or from no People filter, is refused (D5).
      scope.contactId ?? null,
      // A cursor from Favorites, or from another People choice, is refused (compact-inbox-density-and-controls D5).
      scope.favorites === true,
      // A cursor from another Attachments state is refused (D6).
      scope.attachments === true,
      scope.dateBounds?.from ?? null,
      scope.dateBounds?.before ?? null,
      ...(scope.priorityWindow ? [scope.priorityWindow] : []),
      ...(priorityGroups ? ['priority-groups'] : []),
    ]),
  );
}
/** Needs your attention of Prioritized, the one list that priority groups can order (add-inbox-priorities D7). */
const groupableScope = (scope: InboxConversationScope): boolean =>
  scope.mode === 'prioritized' &&
  (scope.bucket ?? 'attention') === 'attention' &&
  !(scope.view && FILTERED_VIEWS.has(scope.view));
/** The list is grouped by priority: Needs your attention while groups are in use (D7). */
const priorityGrouped = (db: Db, scope: InboxConversationScope): boolean =>
  groupableScope(scope) && priorityGroupsInUse(db);
export function inboxConversationGeneration(db: Db, scope: InboxConversationScope, now = Date.now()): string {
  // Each chat account's fixed unread start; no time term (complete-uat-ws02 D5): chat unread state changes only
  // with a commit. Attention still has its own time (a finite mute's end).
  const boundaries = chatUnreadBoundaries(db, accountsFor(db, scope), now);
  // Under Favorites, the Favorites membership: a cursor from before a Favorite is added, removed or hidden is refused.
  const favorites = scope.favorites ? favoriteContactIds(db) : null;
  return digest(
    JSON.stringify([
      inboxConversationScopeKey(scope, priorityGrouped(db, scope)),
      attentionCursorScope(db, scope, now),
      boundaries,
      favorites,
    ]),
  );
}
function accountsFor(db: Db, scope: InboxConversationScope): InboxAccount[] {
  requireSource(INBOX_SCHEMA.scope.safeParse(scope).success, 'invalid-inbox-scope');
  if (scope.accountId) requireSource(getSourceAccount(db, scope.accountId).source === scope.source, 'account-mismatch');
  const group = scope.group ? new Set<InboxSource>(INBOX_GROUP_SOURCES[scope.group]) : null;
  return visibleInboxAccounts(db).filter(
    (a) =>
      (!scope.source || a.source === scope.source) &&
      (!scope.accountId || a.id === scope.accountId) &&
      (!group || group.has(a.source)),
  );
}
/** The visible Inbox accounts a scope covers (source, account or Email/Messaging group). */
export const inboxScopeAccounts = accountsFor;
export function inboxTimeSql(source: InboxSource, alias = 'm'): string {
  if (source === 'slack')
    return `CAST(substr(${alias}.ts,1,instr(${alias}.ts,'.')-1) AS INTEGER)*1000+CAST(substr(${alias}.ts,instr(${alias}.ts,'.')+1,3) AS INTEGER)`;
  return `coalesce(${alias}.timestamp,${MIN_TIMESTAMP})`;
}
export function inboxMicroSql(source: InboxSource, alias = 'm'): string {
  return source === 'slack' ? `CAST(substr(${alias}.ts,instr(${alias}.ts,'.')+4,3) AS INTEGER)` : '0';
}
function inboxDatesWhere(source: InboxSource, bounds: InboxConversationScope['dateBounds'], alias = 'm'): string {
  if (!bounds) return '';
  const time = inboxTimeSql(source, alias);
  return ` AND ${time}>=@inboxDateFrom AND ${time}<@inboxDateBefore`;
}

function inboxDateParams(bounds: InboxConversationScope['dateBounds']): Record<string, number> {
  return bounds ? { inboxDateFrom: bounds.from, inboxDateBefore: bounds.before } : {};
}
export function inboxOrderSql(source: InboxSource, alias = 'm'): string {
  return source === 'slack'
    ? `${alias}.ts DESC,${alias}.record_id DESC`
    : `coalesce(${alias}.timestamp,${MIN_TIMESTAMP}) DESC,${alias}.record_id DESC`;
}
export function inboxGroupCondition(ref: InboxConversationRef, alias = 'm'): string {
  return `${alias}.account_id=@account AND ${alias}.${ref.identity.kind === 'record' ? 'record_id' : INBOX_NATIVE_COLUMN[ref.source]}=@identity`;
}
export function inboxQualification(
  db: Db,
  account: InboxAccount,
  scope: InboxConversationScope,
  now: number,
  sets?: ConversationSets,
): {
  where: string;
  params: Record<string, string | number>;
  listed: string;
  dateBounds: InboxConversationScope['dateBounds'];
} {
  const { source } = account;
  // A filtered view (Starred, Threads, Drafts, Sent) replaces membership with its own eligibility; All and Unread keep it.
  const filter: InboxFilter =
    scope.view && FILTERED_VIEWS.has(scope.view)
      ? inboxViewFilter(db, account, scope.view as FilteredInboxView, scope.unread === true)
      : scope.mode === 'prioritized'
        ? prioritizedFilter(db, source, scope.bucket ?? 'attention', scope.unread === true, now)
        : { unread: scope.unread === true };
  // People (D5) and Attachments (D6): one condition each on the message's conversation identity, so a listed
  // conversation keeps every message that qualifies without the filter; with both, it must be in both sets. A set comes
  // from the Contact's identities or the source's attachment rows, never an EXISTS per record.
  const own = sets ?? conversationSets(db, scope, [account]);
  const narrowing: Array<[string, ReadonlySet<string> | undefined]> = [];
  if (scope.contactId || scope.favorites) narrowing.push(['peopleConversations', own.people?.get(account.id)]);
  if (scope.attachments) narrowing.push(['attachmentConversations', own.attachments?.get(account.id)]);
  const listed =
    [
      listWhere(source, filter),
      ...narrowing.map(([name]) => `${identitySql(source)} IN (SELECT value FROM json_each(@${name}))`),
    ].join(' AND ') + inboxDatesWhere(source, scope.dateBounds);
  return {
    where: `${listed} AND ${inboxHeldWhere(source)}`,
    listed,
    dateBounds: scope.dateBounds,
    params: {
      ...readStateParams('', now),
      ...filter.params,
      ...inboxDateParams(scope.dateBounds),
      ...Object.fromEntries(narrowing.map(([name, set]) => [name, JSON.stringify([...(set ?? [])])])),
    },
  };
}
/**
 * The People and Attachments filters' conversation sets per account (D5, D6); a filter that is off has none. `people` is
 * the chosen Contact's set, or under Favorites the union of every Favorite's set (compact-inbox-density-and-controls D5).
 */
interface ConversationSets {
  people?: ReadonlyMap<string, ReadonlySet<string>>;
  attachments?: ReadonlyMap<string, ReadonlySet<string>>;
}
/**
 * The filters' conversation sets of every account in scope, read once per request (D5, D6). The Attachments set walks
 * each source's whole attachment table, so it is also held per committed state (readMemo): page 2, the other
 * Prioritized bucket and a repeat reuse it, and any commit reads it again.
 */
function conversationSets(db: Db, scope: InboxConversationScope, accounts: readonly InboxAccount[]): ConversationSets {
  return {
    ...(scope.contactId
      ? { people: conversationsOfContact(db, scope.contactId, accounts) }
      : scope.favorites
        ? { people: conversationsOfFavorites(db, accounts) }
        : {}),
    ...(scope.attachments
      ? {
          attachments: readMemo(
            db,
            'conversationsWithAttachments',
            JSON.stringify(accounts.map((a) => [a.id, a.source])),
            () => conversationsWithAttachments(db, accounts),
          ),
        }
      : {}),
  };
}
/*
 * The grouped page, per account (refactoring-roadmap-2026-10 R3). v1.63 grouped
 * every qualifying row and then looked up every group's representative (twice,
 * as the CTE was read twice) to order the groups: about 21,000 lookups on a
 * profile whose two Gmail accounts hold mostly one-message threads. Now:
 *  1. one statement groups the qualifying rows for the totals, and names the
 *     groups when there are few: always for chats and Slack, whose groups are
 *     conversations, with each one's counts from the same pass; for mail up to
 *     FEW_MAIL_GROUPS, whose threads are small;
 *  2. the page's groups: with the names, one statement seeks each group's
 *     representative; without them (mail, many threads), the account's
 *     newest-first time index is walked from the cursor, and a message is kept
 *     when it is the newest held message of its thread and the thread
 *     qualifies, until the page and its timestamp ties are full;
 *  3. one statement over the kept groups (json_each) reads each one's newest
 *     qualifying message and, for mail, its qualifying and unread counts.
 * The order, the cursor and the counts are unchanged.
 */
const FEW_MAIL_GROUPS = 500;
type Qualification = ReturnType<typeof inboxQualification>;
const MAIL_SOURCES: ReadonlySet<InboxSource> = new Set(['gmail', 'apple-mail', 'outlook-mail']);
/** inboxOrderSql's order as INBOX_HISTORY_INDEX holds it (NULL timestamps sort last either way). */
function historyOrderSql(source: InboxSource, alias = 'm'): string {
  if (source === 'slack') return `${alias}.ts DESC,${alias}.record_id DESC`;
  if (MAIL_SOURCES.has(source)) return `coalesce(${alias}.timestamp,${MIN_TIMESTAMP}) DESC,${alias}.record_id DESC`;
  return `${alias}.timestamp DESC,${alias}.record_id DESC`;
}
/** The identity kind of the source row `alias`: 'native' with a native conversation value, else 'record'. */
export const inboxKindSql = (source: InboxSource, alias = 'm'): string =>
  `CASE WHEN nullif(${alias}.${INBOX_NATIVE_COLUMN[source]},'') IS NULL THEN 'record' ELSE 'native' END`;
const kindSql = inboxKindSql;
/**
 * A named conversation's representative, the newest held message of the conversation (the record itself for a
 * 'record' identity), over the row `g` with `kind` and `identity`, for the account `@account`.
 */
export function inboxRepresentativeSql(source: InboxSource, dateBounds?: InboxConversationScope['dateBounds']): string {
  return `CASE WHEN g.kind='record' THEN g.identity ELSE (SELECT m.record_id FROM ${INBOX_TABLE[source]} m INDEXED BY ${INBOX_HISTORY_INDEX[source]}
  WHERE m.account_id=@account AND m.${INBOX_NATIVE_COLUMN[source]}=g.identity AND ${inboxHeldWhere(source)}${inboxDatesWhere(source, dateBounds)} ORDER BY ${historyOrderSql(source)} LIMIT 1) END`;
}
/** SQLite's BINARY order (UTF-8 bytes), which the statements' `key DESC` uses. */
const compareKeys = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
/** `group` and `phase` (InboxGroupParts) lead the order when the list has them. */
interface GroupHeader extends InboxGroupPosition, InboxGroupParts {
  kind: 'native' | 'record';
  identity: string;
  representativeId: string;
  targetUnread?: number;
  source: InboxSource;
  accountId: string;
  /** From step 1 for chats and Slack; step 3 reads them for mail. */
  messageCount: number | null;
  unreadCount: number | null;
}
/**
 * A named group: [kind, identity], and for chats and Slack [.., messageCount, unreadCount]. A grouped list (D7) names
 * [kind, identity, messageCount, unreadCount, group rank] (null counts for mail), and Unread first adds its part's rank.
 */
type NamedGroup = ['native' | 'record', string, (number | null)?, (number | null)?, number?, number?, string?];
interface AccountGroups {
  conversationCount: number;
  messageCount: number;
  /** Every group, or null when a mail account has more than FEW_MAIL_GROUPS. */
  named: NamedGroup[] | null;
}
/**
 * Step 1: the account's qualifying groups, counted, and named when few. `countsOnly` (the sidebar's counts,
 * inboxGroupCounts) only counts them: no group is named, so no row's unread state is read. `nameAll` (a grouped list,
 * D7) names every group, so a mail account never walks; `ranked` adds each group's rank, the smallest among its
 * qualifying messages.
 */
function accountGroups(
  db: Db,
  account: InboxAccount,
  qualification: Qualification,
  countsOnly = false,
  nameAll = false,
  ranked = nameAll,
  activePriorities = true,
): AccountGroups {
  const source = account.source,
    mail = MAIL_SOURCES.has(source),
    q = { where: `${qualification.listed} AND ${accountHeldWhere(source)}`, params: qualification.params };
  if (ranked && !countsOnly) {
    // Pick the representative from the winning priority before ordering or paging conversations.
    const rank = activePriorities ? priorityGroupRankSql() : String(ALWAYS_GROUP_RANK);
    const groups = db
      .prepare(
        `WITH waiting AS MATERIALIZED (
      SELECT ${kindSql(source)} kind, ${identitySql(source)} identity, m.record_id id,
        ${UNREAD_SQL[source]} unread, ${rank} grp, ${inboxTimeSql(source)} time, ${inboxMicroSql(source)} micro
      FROM ${INBOX_TABLE[source]} m WHERE ${q.where}
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY kind,identity ORDER BY grp,time DESC,micro DESC,id DESC) pos,
        count(*) OVER (PARTITION BY kind,identity) messages, sum(unread) OVER (PARTITION BY kind,identity) unreads
      FROM waiting
    ) SELECT kind,identity,messages,unreads,grp,0,id FROM ranked WHERE pos=1`,
      )
      .raw()
      .all({ ...q.params, account: account.id }) as NamedGroup[];
    return {
      conversationCount: groups.length,
      messageCount: groups.reduce((n, g) => n + (g[2] ?? 0), 0),
      named: groups,
    };
  }
  // Mail counts only the page's threads (step 3): reading every row's unread state would cost more than they do.
  const unread = !mail && !countsOnly;
  const counts = mail ? '' : ',messageCount,unreadCount';
  const named = countsOnly
    ? ''
    : `,
  CASE WHEN count(*)<=@few THEN (SELECT json_group_array(json_array(kind,identity${counts})) FROM groups) END named`;
  const row = db
    .prepare(
      `WITH groups AS MATERIALIZED (SELECT ${kindSql(source)} kind,${identitySql(source)} identity,count(*) messageCount${unread ? `,sum(${UNREAD_SQL[source]}) unreadCount` : ''}
  FROM ${INBOX_TABLE[source]} m WHERE ${q.where} GROUP BY 1,2)
  SELECT count(*) conversationCount,coalesce(sum(messageCount),0) messageCount${named} FROM groups`,
    )
    .get({
      ...q.params,
      account: account.id,
      ...(countsOnly ? {} : { few: mail && !nameAll ? FEW_MAIL_GROUPS : Number.MAX_SAFE_INTEGER }),
    }) as { conversationCount: number; messageCount: number; named?: string | null };
  return {
    conversationCount: row.conversationCount,
    messageCount: row.messageCount,
    named: row.named == null ? null : (JSON.parse(row.named) as AccountGroups['named']),
  };
}
/** Unread first's parts in their order (harmonize-inbox-view-controls D4). */
const PART_RANK: Record<InboxGroupPhase, number> = { unread: 0, read: 1 };
/** The parts that lead a grouped list's order (D7): the group rank, then Unread first's part; 0 when a list has none. */
const byParts = (a: InboxGroupParts, b: InboxGroupParts): number =>
  (a.group ?? 0) - (b.group ?? 0) || (a.phase ? PART_RANK[a.phase] : 0) - (b.phase ? PART_RANK[b.phase] : 0);
/** Newest first by the representative's time, then its sub-millisecond order, then the key (the statements' order). */
export const inboxNewestFirst = (a: InboxGroupPosition, b: InboxGroupPosition): number =>
  b.timestamp - a.timestamp || b.micro - a.micro || compareKeys(b.key, a.key);
const newestFirst = inboxNewestFirst;
/** The groups' order: Newest first, or its exact reverse for Oldest first (D4). */
const groupOrder =
  (ascending: boolean) =>
  (a: InboxGroupPosition, b: InboxGroupPosition): number =>
    ascending ? newestFirst(b, a) : newestFirst(a, b);
/** Whether `h` comes after the cursor's position in the order. */
const afterPosition = (h: InboxGroupPosition, position: InboxGroupPosition | null, ascending: boolean): boolean =>
  !position || groupOrder(ascending)(h, position) > 0;
/**
 * Step 2 with named groups: each one's representative, by one seek of its conversation. `ranked` (a grouped list, D7):
 * the named group rank and Unread first's part rank (0 unread, 1 read; 0 when absent) lead the order, always
 * ascending, and the position; each header carries `group` and its `partRank`.
 */
function namedHeaders(
  db: Db,
  account: InboxAccount,
  named: NonNullable<AccountGroups['named']>,
  position: (InboxGroupPosition & InboxGroupParts) | null,
  limit: number,
  ascending: boolean,
  dateBounds: InboxConversationScope['dateBounds'],
  ranked = false,
  now = Date.now(),
): Array<GroupHeader & { partRank?: number }> {
  if (!named.length) return [];
  const source = account.source,
    table = INBOX_TABLE[source];
  const representative = inboxRepresentativeSql(source, dateBounds);
  const dir = ascending ? 'ASC' : 'DESC',
    after = ascending ? '>' : '<';
  if (ranked) {
    const time = `(timestamp${after}@afterTime OR (timestamp=@afterTime AND (micro${after}@afterMicro OR (micro=@afterMicro AND key${after}@afterKey))))`;
    return db
      .prepare(
        `WITH g AS (SELECT j.value->>0 kind,j.value->>1 identity,j.value->>2 messageCount,j.value->>3 unreadCount,
    j.value->>4 grp,coalesce(j.value->>5,0) partRank,j.value->>6 representativeId FROM json_each(@groups) j),
  ordered AS (SELECT r.kind,r.identity,r.representativeId,r.messageCount,r.unreadCount,r.grp,r.partRank,${UNREAD_SQL[source]} targetUnread,${inboxTimeSql(source)} timestamp,${inboxMicroSql(source)} micro,
  json_array(@source,@account,r.kind,r.identity) key FROM g r JOIN ${table} m ON m.record_id=r.representativeId)
  SELECT kind,identity,representativeId,messageCount,unreadCount,grp "group",partRank,targetUnread,timestamp,micro,key,@source source,@account accountId FROM ordered
  ${position ? `WHERE (grp>@afterGroup OR (grp=@afterGroup AND (partRank>@afterPart OR (partRank=@afterPart AND ${time}))))` : ''}
  ORDER BY grp ASC,partRank ASC,timestamp ${dir},micro ${dir},key ${dir} LIMIT @limit`,
      )
      .all({
        groups: JSON.stringify(named),
        ...readStateParams(account.id, now),
        source,
        limit,
        ...inboxDateParams(dateBounds),
        ...(position
          ? {
              afterGroup: position.group ?? 0,
              afterPart: position.phase ? PART_RANK[position.phase] : 0,
              afterTime: position.timestamp,
              afterMicro: position.micro,
              afterKey: position.key,
            }
          : {}),
      }) as Array<GroupHeader & { partRank: number }>;
  }
  return db
    .prepare(
      `WITH g AS (SELECT j.value->>0 kind,j.value->>1 identity,j.value->>2 messageCount,j.value->>3 unreadCount FROM json_each(@groups) j),
  representatives AS MATERIALIZED (SELECT g.*,${representative} representativeId FROM g),
  ordered AS (SELECT r.kind,r.identity,r.representativeId,r.messageCount,r.unreadCount,${inboxTimeSql(source)} timestamp,${inboxMicroSql(source)} micro,
  json_array(@source,@account,r.kind,r.identity) key FROM representatives r JOIN ${table} m ON m.record_id=r.representativeId)
  SELECT *,@source source,@account accountId FROM ordered ${position ? `WHERE (timestamp${after}@afterTime OR (timestamp=@afterTime AND (micro${after}@afterMicro OR (micro=@afterMicro AND key${after}@afterKey))))` : ''}
  ORDER BY timestamp ${dir},micro ${dir},key ${dir} LIMIT @limit`,
    )
    .all({
      groups: JSON.stringify(named),
      account: account.id,
      source,
      limit,
      ...inboxDateParams(dateBounds),
      ...(position ? { afterTime: position.timestamp, afterMicro: position.micro, afterKey: position.key } : {}),
    }) as GroupHeader[];
}
/**
 * Step 2 for a mail account with many threads: its messages newest first (oldest
 * first for Oldest first) from the cursor's time; a message is its thread's
 * representative when no newer held message of the thread exists, and the
 * thread is a group when one of its messages qualifies and, with `exclude`
 * (Unread first's second part), none of its messages qualifies by `exclude`.
 * Mail has no sub-millisecond order, so `micro` is 0.
 */
function walkedHeaders(
  db: Db,
  account: InboxAccount,
  q: Qualification,
  position: InboxGroupPosition | null,
  limit: number,
  ascending: boolean,
  exclude: Qualification | null = null,
): GroupHeader[] {
  const source = account.source,
    table = INBOX_TABLE[source],
    native = INBOX_NATIVE_COLUMN[source];
  const time = (alias: string): string => `coalesce(${alias}.timestamp,${MIN_TIMESTAMP})`;
  const record = (where: string) => `EXISTS (SELECT 1 FROM ${table} m WHERE m.record_id=w.record_id AND ${where})`,
    thread = (where: string) =>
      `EXISTS (SELECT 1 FROM ${table} m INDEXED BY ${INBOX_HISTORY_INDEX[source]} WHERE m.account_id=@account AND m.${native}=w.${native} AND ${where})`;
  const dir = ascending ? 'ASC' : 'DESC';
  const walk = db.prepare(
    `SELECT w.record_id representativeId,${kindSql(source, 'w')} kind,${identitySql(source, 'w')} identity,NULL messageCount,NULL unreadCount,${time('w')} timestamp,0 micro,
  json_array(@source,@account,${kindSql(source, 'w')},${identitySql(source, 'w')}) key
  FROM ${table} w INDEXED BY ${table}_account_time
  WHERE w.account_id=@account${position ? ` AND ${time('w')}${ascending ? '>=' : '<='}@afterTime` : ''} AND ${inboxHeldWhere(source, 'w')}${inboxDatesWhere(source, q.dateBounds, 'w')}
  AND CASE WHEN nullif(w.${native},'') IS NULL
    THEN ${record(q.where)}${exclude ? ` AND NOT ${record(exclude.where)}` : ''}
    ELSE NOT EXISTS (SELECT 1 FROM ${table} n INDEXED BY ${INBOX_HISTORY_INDEX[source]} WHERE n.account_id=@account AND n.${native}=w.${native}
        AND (${time('n')}>${time('w')} OR (${time('n')}=${time('w')} AND n.record_id>w.record_id)) AND ${inboxHeldWhere(source, 'n')}${inboxDatesWhere(source, q.dateBounds, 'n')})
      AND ${thread(q.where)}${exclude ? ` AND NOT ${thread(exclude.where)}` : ''} END
  ORDER BY ${time('w')} ${dir},w.record_id ${dir}`,
  );
  const kept: GroupHeader[] = [];
  for (const row of walk.iterate({
    ...exclude?.params,
    ...q.params,
    account: account.id,
    source,
    ...(position ? { afterTime: position.timestamp } : {}),
  }) as IterableIterator<Omit<GroupHeader, 'source' | 'accountId'>>) {
    // Full, and past the last kept timestamp: no later row can rank above a kept one.
    const last = kept.at(-1)?.timestamp;
    if (kept.length >= limit && (ascending ? row.timestamp > last! : row.timestamp < last!)) break;
    if (afterPosition(row, position, ascending)) kept.push({ ...row, source, accountId: account.id });
  }
  return kept.sort(groupOrder(ascending)).slice(0, limit);
}
interface GroupFacts {
  messageCount: number | null;
  unreadCount: number | null;
  targetId: string | null;
  /** UNREAD_SQL of the target: 1 or 0, null without a target. */
  targetUnread: number | null;
  targetTimestamp: number | null;
}
/**
 * Step 3: the kept groups' newest qualifying message, whether it is unread (by the counts' own UNREAD_SQL) and, for
 * mail, their qualifying and unread counts, in one statement.
 */
function groupFacts(
  db: Db,
  account: InboxAccount,
  q: Qualification,
  groups: readonly GroupHeader[],
): Map<string, GroupFacts> {
  const facts = new Map<string, GroupFacts>();
  if (!groups.length) return facts;
  const source = account.source,
    table = INBOX_TABLE[source],
    native = INBOX_NATIVE_COLUMN[source];
  const target = `(SELECT m.record_id FROM ${table} m INDEXED BY ${INBOX_HISTORY_INDEX[source]}
    WHERE m.account_id=@account AND m.${native}=j.value AND ${q.where} ORDER BY ${historyOrderSql(source)} LIMIT 1)`;
  // A chat or Slack conversation can be long: its counts come from step 1, and only its newest qualifying message is sought.
  const natives = MAIL_SOURCES.has(source)
    ? `SELECT 'native' kind,j.value identity,count(*) messageCount,coalesce(sum(${UNREAD_SQL[source]}),0) unreadCount,${target} targetId
  FROM json_each(@natives) j CROSS JOIN ${table} m INDEXED BY ${INBOX_HISTORY_INDEX[source]} ON m.account_id=@account AND m.${native}=j.value
  WHERE ${q.where} GROUP BY j.value`
    : `SELECT 'native' kind,j.value identity,NULL messageCount,NULL unreadCount,${target} targetId FROM json_each(@natives) j`;
  // A group's target may be read while an older message is unread (read on choosing marks only an unread target).
  const rows = db
    .prepare(
      `SELECT f.*,(SELECT m.timestamp FROM ${table} m WHERE m.record_id=f.targetId) targetTimestamp,(SELECT ${UNREAD_SQL[source]} FROM ${table} m WHERE m.record_id=f.targetId) targetUnread FROM (${natives}
  UNION ALL SELECT 'record',j.value,count(*),coalesce(sum(${UNREAD_SQL[source]}),0),max(m.record_id)
  FROM json_each(@records) j CROSS JOIN ${table} m ON m.record_id=j.value WHERE ${q.where} GROUP BY j.value) f`,
    )
    .all({
      ...q.params,
      account: account.id,
      natives: JSON.stringify(groups.filter((g) => g.kind === 'native').map((g) => g.identity)),
      records: JSON.stringify(groups.filter((g) => g.kind === 'record').map((g) => g.identity)),
    }) as Array<GroupFacts & { kind: string; identity: string }>;
  for (const { kind, identity, ...fact } of rows) facts.set(`${kind}\u0000${identity}`, fact);
  return facts;
}
const refOf = (h: GroupHeader): InboxConversationRef => ({
  source: h.source,
  accountId: h.accountId,
  identity: { kind: h.kind, id: h.identity },
});
function latestQualifying(
  db: Db,
  ref: InboxConversationRef,
  scope: InboxConversationScope,
  now: number,
): string | null {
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
/** The group of each rank while groups are in use (D7): the active priority at its group position, or Always. */
export function priorityGroupOfRank(db: Db): (rank: number) => InboxPriorityGroup {
  const active = new Map(
    listPriorities(db)
      .filter((p) => p.groupPosition !== null)
      .map((p) => [p.groupPosition!, { id: p.id, text: p.text, today: p.todayMarkedAt !== null }]),
  );
  return (rank) => {
    if (rank === ALWAYS_GROUP_RANK) return { id: 'always' };
    const priority = active.get(rank);
    requireSource(priority, 'source-registry-inconsistent');
    return priority;
  };
}
/** A page row before hydration: what each list reads by its own rule for one conversation. */
export interface InboxRowParts {
  key: string;
  conversation: InboxConversationRef;
  representativeId: string;
  targetId: string;
  targetUnread: boolean;
  targetTimestamp?: number | null;
  messageCount: number;
  unreadCount: number;
  priorityGroup: InboxPriorityGroup | null;
}
/**
 * A page's rows from their parts, in their order: each representative's inspection row (with mail sender names), the
 * star state and, in Prioritized, the target's attention facts. One statement per account with rows on the page, never
 * one per row. The conversation list and the done list (add-inbox-priorities D8) share it, so their rows have one shape.
 */
export function inboxConversationRows(
  db: Db,
  accounts: readonly InboxAccount[],
  parts: readonly InboxRowParts[],
  prioritized: boolean,
  now: number,
): InboxConversationRow[] {
  const items = new Map<string, import('../../shared/web/sourceInspection').InspectionItem>();
  for (const account of accounts) {
    const own = parts.filter((p) => p.conversation.accountId === account.id);
    if (!own.length) continue;
    for (const row of withInboxEmailSenderNames(
      db,
      account.source,
      inspectionRowsForIds(
        db,
        account.source,
        account.id,
        own.map((p) => p.representativeId),
        now,
      ),
    ))
      items.set(row.id, row);
  }
  const rows: InboxConversationRow[] = parts.map((p) => {
    const representative = items.get(p.representativeId);
    requireSource(representative, 'source-registry-inconsistent');
    return {
      key: p.key,
      conversation: p.conversation,
      representative,
      targetId: p.targetId,
      targetUnread: p.targetUnread,
      targetTimestamp: p.targetId === p.representativeId ? representative.timestamp : (p.targetTimestamp ?? null),
      messageCount: p.messageCount,
      unreadCount: p.unreadCount,
      stars: [],
      starred: false,
      priorityGroup: p.priorityGroup,
    };
  });
  // Star state on every row, in every view: one statement per account with rows on the page, never one per row.
  for (const account of accounts) {
    const own = rows.filter((row) => row.conversation.accountId === account.id);
    if (!own.length) continue;
    const stars = starOrigins(
      db,
      account,
      own.map((r) => ({ kind: r.conversation.identity.kind, identity: r.conversation.identity.id })),
    );
    for (const row of own) {
      const group = stars.get(starGroupKey(row.conversation.identity.kind, row.conversation.identity.id));
      row.stars = group?.stars ?? [];
      row.starred = group?.starred ?? false;
      if (group?.hidden.length) row.hiddenStars = group.hidden;
    }
  }
  if (prioritized) {
    const targets = [];
    for (const account of accounts) {
      const ids = rows.filter((row) => row.conversation.accountId === account.id).map((row) => row.targetId);
      targets.push(...inspectionRowsForIds(db, account.source, account.id, ids, now));
    }
    const attention = new Map(decorateAttentionRows(db, targets, now).map((row) => [row.id, row.attention!]));
    for (const row of rows) row.targetAttention = attention.get(row.targetId)!;
  }
  return rows;
}
export function listInboxConversations(
  db: Db,
  request: InboxConversationRequest,
  now = Date.now(),
): InboxConversationPage {
  requireSource(INBOX_SCHEMA.page.safeParse(request).success, 'invalid-inbox-request');
  return db.transaction(() => {
    const { limit, cursor, countsOnly, ...scope } = request,
      accounts = accountsFor(db, scope),
      generation = inboxConversationGeneration(db, scope, now);
    // An unchanged repeat (same request, generation and committed state) is answered from memory (D5).
    return readMemo(db, 'listInboxConversations', JSON.stringify([request, generation]), () => {
      // Needs your attention while priority groups are in use (D7): the group rank leads the order and the cursor.
      const grouped = groupableScope(scope),
        activePriorities = grouped && priorityGroupsInUse(db),
        scopeKey = inboxConversationScopeKey(scope, activePriorities),
        sort = scope.sort ?? 'newest',
        ascending = sort === 'oldest';
      const decode = (value: string): InboxGroupPosition & InboxGroupParts => {
        try {
          return decodeInboxGroupCursor(value, scopeKey, generation);
        } catch (error) {
          // A cursor minted while groups were in the other state predates a priorities write, which moves the
          // generation: it is refused as stale, as a cursor from an older generation is. decodeInboxGroupCursor throws a
          // plain Error whose message is the code.
          const code = (e: unknown): string => (e instanceof Error ? e.message : '');
          if (groupableScope(scope) && code(error) === 'invalid-inbox-conversation-cursor')
            try {
              decodeInboxGroupCursor(value, inboxConversationScopeKey(scope, !activePriorities), generation);
            } catch (other) {
              if (code(other) === 'inbox-conversations-changed') throw other;
            }
          throw error;
        }
      };
      const position = cursor ? decode(cursor) : null;
      // Unread first's cursor names its part; no other order has parts. A grouped list's cursor names its group.
      if (
        position &&
        ((sort === 'unread') !== (position.phase !== undefined) || grouped !== (position.group !== undefined))
      )
        throw new Error('invalid-inbox-conversation-cursor');
      let conversationCount = 0,
        messageCount = 0;
      const qualification = new Map<string, ReturnType<typeof inboxQualification>>(),
        step1 = new Map<string, AccountGroups>(),
        unreadStep1 = new Map<string, { q: Qualification; groups: AccountGroups }>(),
        sets = conversationSets(db, scope, accounts);
      const ranks = new Map<number, { count: number; unreadCount: number }>();
      const qualifyingPreview = scope.mode === 'prioritized';
      const { priorityWindow, ...membershipScope } = scope;
      const membershipGeneration = priorityWindow ? inboxConversationGeneration(db, membershipScope, now) : null;
      const groupOf = grouped ? priorityGroupOfRank(db) : null;
      for (const account of accounts) {
        const q = inboxQualification(db, account, scope, now, sets);
        qualification.set(account.id, q);
        const readGroups = () =>
          accountGroups(
            db,
            account,
            q,
            !!countsOnly && !scope.priorityWindow,
            qualifyingPreview,
            qualifyingPreview,
            activePriorities,
          );
        const groups = membershipGeneration
          ? readMemo(db, 'priorityWindowMembership', JSON.stringify([membershipGeneration, account.id]), readGroups)
          : readGroups();
        if (scope.priorityWindow) {
          for (const entry of groups.named ?? []) {
            const rank = entry[4]!;
            const totals = ranks.get(rank) ?? { count: 0, unreadCount: 0 };
            totals.count++;
            if (entry[3]) totals.unreadCount++;
            ranks.set(rank, totals);
          }
        }
        step1.set(account.id, groups);
        // Unread first's parts share these totals: they are Newest first's.
        conversationCount += groups.conversationCount;
        messageCount += groups.messageCount;
      }
      const priorityGroups = [...ranks]
        .sort(([a], [b]) => a - b)
        .map(([rank, totals]) => ({ group: groupOf!(rank), rank, ...totals }));
      const window = scope.priorityWindow;
      const selected =
        window === 'first'
          ? priorityGroups[0]
          : window
            ? priorityGroups.find((entry) => entry.group.id === window.groupId)
            : undefined;
      if (window && window !== 'first') {
        conversationCount = selected?.count ?? 0;
        messageCount = 0;
      }
      // The parts lead (D7): the group rank, then Unread first's part; a list that is not grouped merges one part.
      const byPosition = (a: GroupHeader, b: GroupHeader): number =>
        byParts(a, b) ||
        (ascending ? -1 : 1) *
          (b.timestamp - a.timestamp || b.micro - a.micro || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
      // The groups with an unread qualifying message are the Unread read's groups (D4), read once for both parts.
      const unreadGroups = (account: InboxAccount): { q: Qualification; groups: AccountGroups } => {
        if (!unreadStep1.has(account.id)) {
          const unreadQ = inboxQualification(db, account, { ...scope, unread: true }, now, sets);
          unreadStep1.set(account.id, {
            q: unreadQ,
            groups: accountGroups(db, account, unreadQ, false, grouped, false),
          });
        }
        return unreadStep1.get(account.id)!;
      };
      const name = (g: NamedGroup) => `${g[0]}\u0000${g[1]}`;
      /**
       * A grouped list's headers from `from` (D7): every account's named groups, each with its group rank and, under
       * Unread first, its part's rank, in one order. Every group is named, so no account walks its time index.
       */
      const groupedHeaders = (from: (InboxGroupPosition & InboxGroupParts) | null): GroupHeader[] => {
        const part: GroupHeader[] = [];
        for (const account of accounts) {
          const groups = step1.get(account.id)!;
          if (!groups.conversationCount) continue;
          requireSource(groups.named, 'source-registry-inconsistent');
          let named = window ? groups.named.filter((entry) => entry[4] === selected?.rank) : groups.named;
          if (window && window !== 'first') messageCount += named.reduce((n, entry) => n + (entry[2] ?? 0), 0);
          if (sort === 'unread') {
            named = named.map((group): NamedGroup => {
              const entry: NamedGroup = [...group];
              entry[5] = group[3] ? 0 : 1;
              return entry;
            });
          }
          for (const { partRank, ...h } of namedHeaders(
            db,
            account,
            named,
            from && !grouped ? { ...from, group: ALWAYS_GROUP_RANK } : from,
            limit + 1,
            ascending,
            scope.dateBounds,
            true,
            now,
          ))
            part.push(sort === 'unread' ? { ...h, phase: partRank === 0 ? 'unread' : 'read' } : h);
        }
        return part.sort(byPosition);
      };
      /** One part's headers from `from`: every group, or Unread first's groups with or without an unread one. */
      const partHeaders = (phase: InboxGroupPhase | null, from: InboxGroupPosition | null): GroupHeader[] => {
        const part: GroupHeader[] = [];
        for (const account of accounts) {
          const groups = step1.get(account.id)!,
            q = qualification.get(account.id)!;
          if (!groups.conversationCount) continue;
          if (!phase) {
            part.push(
              ...(groups.named
                ? namedHeaders(db, account, groups.named, from, limit + 1, ascending, q.dateBounds)
                : walkedHeaders(db, account, q, from, limit + 1, ascending)),
            );
            continue;
          }
          const { q: unreadQ, groups: unread } = unreadGroups(account);
          if (groups.named && unread.named) {
            // Keep Newest first's named entries: a chat's counts are the whole conversation's, not its unread part's.
            const unreadNames = new Set(unread.named.map(name)),
              named = groups.named.filter((g) => unreadNames.has(name(g)) === (phase === 'unread'));
            part.push(...namedHeaders(db, account, named, from, limit + 1, false, q.dateBounds));
          } else if (phase === 'unread') {
            if (!unread.conversationCount) continue;
            // A mail account's named entries carry no counts, so the Unread read's own are Newest first's.
            part.push(
              ...(unread.named
                ? namedHeaders(db, account, unread.named, from, limit + 1, false, q.dateBounds)
                : walkedHeaders(db, account, unreadQ, from, limit + 1, false)),
            );
          } else part.push(...walkedHeaders(db, account, q, from, limit + 1, false, unreadQ));
        }
        return part.sort(byPosition);
      };
      const headers: GroupHeader[] = [];
      if (countsOnly) {
        /* Counts use the same snapshot without hydrating a representative. */
      } else if (qualifyingPreview) headers.push(...groupedHeaders(position));
      else if (sort !== 'unread') headers.push(...partHeaders(null, position));
      else
        for (const phase of position?.phase === 'read' ? (['read'] as const) : (['unread', 'read'] as const)) {
          // A part after the cursor's own starts at its first group.
          const from = position?.phase === phase ? position : null;
          headers.push(...partHeaders(phase, from).map((h) => ({ ...h, phase })));
          if (headers.length > limit) break;
        }
      const kept = headers.slice(0, limit),
        facts = new Map<string, GroupFacts>();
      for (const account of qualifyingPreview ? [] : accounts) {
        const own = kept.filter((h) => h.accountId === account.id);
        if (!own.length) continue;
        for (const [key, fact] of groupFacts(db, account, qualification.get(account.id)!, own))
          facts.set(`${account.id}\u0000${key}`, fact);
      }
      // Each grouped row names its group (D7): the active priority at its rank, or Always.
      const parts = kept.map((h): InboxRowParts => {
        const fact = qualifyingPreview
          ? { ...h, targetId: h.representativeId }
          : facts.get(`${h.accountId}\u0000${h.kind}\u0000${h.identity}`);
        const counts = h.messageCount === null ? fact : h;
        requireSource(
          fact?.targetId &&
            fact.targetUnread != null &&
            counts?.messageCount != null &&
            counts.unreadCount != null &&
            (!groupOf || h.group !== undefined),
          'source-registry-inconsistent',
        );
        return {
          key: h.key,
          conversation: refOf(h),
          representativeId: h.representativeId,
          targetId: fact.targetId,
          targetUnread: fact.targetUnread === 1,
          targetTimestamp: 'targetTimestamp' in fact ? fact.targetTimestamp : null,
          messageCount: counts.messageCount,
          unreadCount: counts.unreadCount,
          priorityGroup: groupOf && h.group !== undefined ? groupOf(h.group) : null,
        };
      });
      const rows = inboxConversationRows(db, accounts, parts, scope.mode === 'prioritized', now);
      if (isPriorityRowSummaryPage(request))
        for (const row of rows) row.summaryVersion = priorityRowSummaryVersion(db, row, now);
      const last = kept.at(-1);
      const nextChangeAt =
        scope.mode === 'prioritized' && accounts.some((account) => account.source === 'whatsapp')
          ? (
              db
                .prepare(
                  `SELECT min(mute_until) at FROM whatsapp_chats
          WHERE account_id IN (SELECT value FROM json_each(?)) AND mute_state='until' AND mute_until>?`,
                )
                .get(
                  JSON.stringify(
                    accounts.filter((account) => account.source === 'whatsapp').map((account) => account.id),
                  ),
                  now,
                ) as { at: number | null }
            ).at
          : null;
      return {
        rows,
        conversationCount,
        messageCount,
        generation,
        ...(window ? { priorityGroups } : {}),
        ...(scope.mode === 'prioritized' && nextChangeAt !== null ? { nextChangeAt } : {}),
        nextCursor:
          headers.length > limit && last
            ? encodeInboxGroupCursor(scopeKey, generation, {
                ...(grouped && last.group !== undefined ? { group: last.group } : {}),
                timestamp: last.timestamp,
                micro: last.micro,
                key: last.key,
                ...(last.phase ? { phase: last.phase } : {}),
              })
            : null,
      };
    });
  })();
}
/** Step 1 only, per account in scope: qualifying conversations and messages (Starred's count unit is conversations). */
export function inboxGroupCounts(
  db: Db,
  scope: InboxConversationScope,
  now = Date.now(),
): Array<{ accountId: string; conversationCount: number; messageCount: number }> {
  const accounts = accountsFor(db, scope),
    sets = conversationSets(db, scope, accounts);
  return accounts.map((account) => {
    const groups = accountGroups(db, account, inboxQualification(db, account, scope, now, sets), true);
    return { accountId: account.id, conversationCount: groups.conversationCount, messageCount: groups.messageCount };
  });
}
/** Resolve identity from native tables; no retrieval projection or provider lookup. */
export function inboxConversationOfRecord(db: Db, id: string): InboxConversationRef | null {
  const record = getSourceRecord(db, id);
  if (
    !record ||
    record.state !== 'live' ||
    !visibleInboxAccounts(db).some((a) => a.id === record.account_id && a.source === record.kind)
  )
    return null;
  const source = record.kind as InboxSource;
  const native = db
    .prepare(
      `SELECT nullif(m.${INBOX_NATIVE_COLUMN[source]},'') native FROM ${INBOX_TABLE[source]} m WHERE m.record_id=? AND ${inboxHeldWhere(source)}`,
    )
    .get(id) as { native: string | null } | undefined;
  return native
    ? {
        source,
        accountId: record.account_id,
        identity: { kind: native.native ? 'native' : 'record', id: native.native ?? id },
      }
    : null;
}
export function resolveInboxConversationTarget(
  db: Db,
  request: InboxTargetRequest,
  now = Date.now(),
): InboxConversationTarget | null {
  requireSource(INBOX_SCHEMA.target.safeParse(request).success, 'invalid-inbox-target');
  return db.transaction(() => {
    const ref = inboxConversationOfRecord(db, request.recordId);
    if (
      !ref ||
      !accountsFor(db, request.scope).some((a) => a.id === ref.accountId) ||
      (request.conversation && inboxConversationKey(request.conversation) !== inboxConversationKey(ref))
    )
      return null;
    // Only a Prioritized target reads attention facts, once: its bucket when none was sent, and its reason.
    const prioritized = request.scope.mode === 'prioritized';
    let own: RecordAttention | null | undefined;
    const ownAttention = (): RecordAttention | null =>
      own === undefined ? (own = recordAttention(db, ref.source, request.recordId, now)) : own;
    // A done message that would wait is in no section (add-inbox-priorities D6): read it as Needs your attention, as
    // a target with no attention facts.
    const placed = prioritized && !request.scope.bucket ? (ownAttention()?.bucket ?? 'attention') : null;
    const scope: InboxConversationScope = placed
      ? { ...request.scope, bucket: placed === 'done' ? 'attention' : placed }
      : request.scope;
    const { unread: _unread, ...membershipScope } = scope;
    const account: InboxAccount = { id: ref.accountId, source: ref.source };
    const eligibility = inboxQualification(db, account, membershipScope, now),
      params = { ...eligibility.params, account: ref.accountId, identity: ref.identity.id, record: request.recordId };
    const table = INBOX_TABLE[ref.source],
      group = inboxGroupCondition(ref);
    const qualifying = !!db
      .prepare(`SELECT 1 FROM ${table} m WHERE ${eligibility.where} AND ${group} AND m.record_id=@record`)
      .get(params);
    if (!qualifying && !request.context) return null;
    const latest = latestQualifying(db, ref, membershipScope, now);
    if (!latest) return null;
    const q = inboxQualification(db, account, scope, now),
      qp = { ...q.params, account: ref.accountId, identity: ref.identity.id, record: request.recordId };
    const order = ref.source === 'slack' ? 'm.ts' : `coalesce(m.timestamp,${MIN_TIMESTAMP})`;
    const pivot = db
      .prepare(`SELECT ${order} value FROM ${table} m WHERE m.record_id=@record AND ${group}`)
      .get(params) as { value: string | number };
    const neighbor = (older: boolean): string | null =>
      (db
        .prepare(
          `SELECT m.record_id FROM ${table} m WHERE ${q.where} AND ${group} AND (${order}${older ? '<' : '>'}@pivot OR (${order}=@pivot AND m.record_id${older ? '<' : '>'}@record)) ORDER BY ${order} ${older ? 'DESC' : 'ASC'},m.record_id ${older ? 'DESC' : 'ASC'} LIMIT 1`,
        )
        .pluck()
        .get({ ...qp, pivot: pivot.value }) as string | undefined) ?? null;
    const latestId = db
      .prepare(
        `SELECT m.record_id FROM ${table} m WHERE ${group} AND ${inboxHeldWhere(ref.source)} ORDER BY ${inboxOrderSql(ref.source)} LIMIT 1`,
      )
      .pluck()
      .get(params) as string;
    const messageCount = db
      .prepare(`SELECT count(*) FROM ${table} m WHERE ${q.where} AND ${group}`)
      .pluck()
      .get(qp) as number;
    const starState = starOrigins(db, { id: ref.accountId, source: ref.source }, [
      { kind: ref.identity.kind, identity: ref.identity.id },
    ]).get(starGroupKey(ref.identity.kind, ref.identity.id));
    return {
      scope,
      conversation: ref,
      key: inboxConversationKey(ref),
      recordId: request.recordId,
      qualifying,
      // The attention facts of a Prioritized target (prioritized-attention-by-turn): a row whose page cannot be re-read
      // after a write shows the fact that decides now. A kept row whose target no longer qualifies takes the facts of
      // the newest message that qualifies in the section, never a stale reason. Standard and Starred carry none.
      attention: !prioritized ? null : qualifying ? ownAttention() : recordAttention(db, ref.source, latest, now),
      latestId,
      previousId: neighbor(true),
      nextId: neighbor(false),
      messageCount,
      stars: starState?.stars ?? [],
      starred: starState?.starred ?? false,
      ...(starState?.hidden.length ? { hiddenStars: starState.hidden } : {}),
    };
  })();
}
/** The most record ids one Unread snapshot page returns (Mark all read pages it through the reader). */
/**
 * A row's Mark as read on a mail thread (harmonize-inbox-view-controls D7): Brief's read choice for every unread message
 * of the conversation that the row's view lists (All's membership in any bucket, or Starred's eligibility), chosen at
 * invocation in one transaction. A message
 * that arrives later stays unread; a message already read is not written again. Chats read through their Mark read job.
 */
export function markConversationRead(
  db: Db,
  ref: InboxConversationRef,
  now = Date.now(),
  view: 'all' | 'starred' = 'all',
): { marked: number } {
  requireSource(INBOX_SCHEMA.conversation.safeParse(ref).success, 'invalid-inbox-conversation');
  requireSource(MAIL_SOURCES.has(ref.source), 'inbox-conversation-not-mail');
  const account = visibleInboxAccounts(db).find((a) => a.id === ref.accountId && a.source === ref.source);
  requireSource(account !== undefined, 'inbox-account-unavailable');
  return db.transaction(() => {
    // A Starred row reads what Starred lists (archived starred mail included); All and Unread read Inbox membership.
    const q =
      view === 'starred'
        ? inboxQualification(db, account, { source: ref.source, accountId: ref.accountId, view: 'starred' }, now)
        : inboxQualification(db, account, { source: ref.source, accountId: ref.accountId, unread: true }, now);
    const unread = view === 'starred' ? ` AND ${UNREAD_SQL[ref.source]}=1` : '';
    const ids = db
      .prepare(
        `SELECT m.record_id FROM ${INBOX_TABLE[ref.source]} m WHERE ${q.where}${unread} AND ${inboxGroupCondition(ref)}`,
      )
      .pluck()
      .all({ ...q.params, account: ref.accountId, identity: ref.identity.id }) as string[];
    return { marked: ids.filter((id) => setRecordRead(db, id, true, now)).length };
  })();
}
const UNREAD_SNAPSHOT_LIMIT = 500;
/**
 * Mark all read's snapshot (Decision 9): every unread qualifying message under the choice at invocation, by the
 * Unread list's own rule (its qualification and held rows), ordered by (account id, record id) so a page boundary
 * resumes exactly. Deleting and disconnecting accounts are not visible Inbox accounts, so they contribute nothing.
 *
 * One point in time across pages (Review Focus 6): the first page fixes a watermark, the newest `source_records` row
 * (a rowid table; `putSourceRecord` upserts in place, so a record keeps its rowid), and every page keeps only records
 * at or below it. A new record takes a rowid above the newest one, so a message that arrives after invocation is never
 * in a later page. If the watermark row is gone (its account deleted, letting SQLite reuse rowids, or the profile
 * rewritten), the bound no longer holds and the page throws `inbox-snapshot-changed` instead of guessing.
 */
export function inboxUnreadSnapshot(
  db: Db,
  req: { choice: InboxSourceChoice; cursor?: string; limit?: number },
  now = Date.now(),
): { recordIds: string[]; next: string | null } {
  const limit = req.limit ?? UNREAD_SNAPSHOT_LIMIT;
  requireSource(
    INBOX_SCHEMA.choice.safeParse(req.choice).success &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= UNREAD_SNAPSHOT_LIMIT,
    'invalid-inbox-request',
  );
  const scopeKey = `unread-snapshot:${inboxChoiceKey(req.choice)}`;
  const position = req.cursor ? decodeUnreadSnapshotCursor(req.cursor, scopeKey) : null;
  return db.transaction(() => {
    let watermark: { rowid: number; id: string } | undefined;
    if (position) {
      const held = stmt(db, 'SELECT id FROM source_records WHERE rowid=?').get(position.watermark) as
        { id: string } | undefined;
      if (held?.id !== position.watermarkId) throw new Error('inbox-snapshot-changed');
      watermark = { rowid: position.watermark, id: position.watermarkId };
    } else
      watermark = stmt(db, 'SELECT rowid,id FROM source_records ORDER BY rowid DESC LIMIT 1').get() as
        { rowid: number; id: string } | undefined;
    if (!watermark) return { recordIds: [], next: null };
    const scope: InboxConversationScope = { ...inboxChoiceScope(req.choice), unread: true };
    const accounts = accountsFor(db, scope).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const out: Array<{ accountId: string; id: string }> = [];
    for (const account of accounts) {
      if (position && account.id < position.accountId) continue;
      const after = position && account.id === position.accountId ? position.recordId : '';
      const q = inboxQualification(db, account, scope, now);
      const rows = stmt(
        db,
        `SELECT m.record_id id FROM ${INBOX_TABLE[account.source]} m
  WHERE ${q.listed} AND ${accountHeldWhere(account.source)} AND m.record_id>@after
    AND (SELECT sr.rowid FROM source_records sr WHERE sr.id=m.record_id)<=@watermark
  ORDER BY m.record_id LIMIT @limit`,
      ).all({
        ...q.params,
        account: account.id,
        after,
        watermark: watermark.rowid,
        limit: limit + 1 - out.length,
      }) as Array<{ id: string }>;
      out.push(...rows.map((r) => ({ accountId: account.id, id: r.id })));
      if (out.length > limit) break;
    }
    const page = out.slice(0, limit),
      last = page.at(-1);
    return {
      recordIds: page.map((r) => r.id),
      next:
        out.length > limit && last
          ? encodeUnreadSnapshotCursor(scopeKey, {
              accountId: last.accountId,
              recordId: last.id,
              watermark: watermark.rowid,
              watermarkId: watermark.id,
            })
          : null,
    };
  })();
}

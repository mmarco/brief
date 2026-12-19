/**
 * The done reads (add-inbox-priorities D8): what each "N done" button counts and lists. A message is done-hidden when it
 * is in the Prioritized candidates, not muted, and would wait in Needs your attention without the Done mark that covers
 * it (D6). A conversation is done in a group when it has a done-hidden message and its Done row's `updated_at` (the time
 * the user chose Done) is at or after `reset_at`. Its group is the smallest group rank among its done-hidden messages
 * (D7), and it counts once. While groups are not in use (matching off, or no active priority), every done conversation
 * counts in the Always group. The counts and the list take the section's source, account and Unread selection. One
 * statement per account, never one per conversation.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import type {
  InboxConversationPage,
  InboxConversationScope,
  InboxPriorityDoneCount,
  InboxPriorityDoneRequest,
  InboxPriorityDoneScope,
} from '../../shared/web/inboxConversations';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import { requireSource } from '../../source/contract';
import { accountHeldWhere, listWhere, visibleInboxAccounts } from './inboxMembership';
import { INBOX_TABLE, inboxIdentitySql, type InboxAccount } from './inboxIdentity';
import { prioritizedFilter } from './inboxAttention';
import { conversationDoneAtSql } from './conversationDone';
import {
  ALWAYS_GROUP_RANK,
  listPriorities,
  priorityGroupRankSql,
  priorityGroupsInUse,
  priorityState,
} from './priorities';
import { readStateParams, UNREAD_SQL } from './recordReadState';
import {
  inboxConversationGeneration,
  inboxConversationRows,
  inboxKindSql,
  inboxMicroSql,
  inboxNewestFirst,
  inboxRepresentativeSql,
  inboxScopeAccounts,
  inboxTimeSql,
  priorityGroupOfRank,
  type InboxRowParts,
} from './inboxConversations';
import { decodeInboxGroupCursor, encodeInboxGroupCursor, type InboxGroupPosition } from '../_cursor';

/** The group rank of row `m`: its D7 rank while groups are in use, else the Always group's. */
const rankSql = (grouped: boolean): string => (grouped ? priorityGroupRankSql('m') : String(ALWAYS_GROUP_RANK));

/**
 * The account's done conversations as two CTEs: `d`, each counted done-hidden message (its conversation, order, group
 * rank and unread state), and `c`, each conversation with its group (the smallest rank), message and unread counts.
 * `where` narrows the counted messages further (the prompt's day bound).
 */
function doneCte(
  db: Db,
  account: InboxAccount,
  unread: boolean,
  grouped: boolean,
  now: number,
  where = '',
): { sql: string; params: Record<string, string | number> } {
  const { source } = account,
    filter = prioritizedFilter(db, source, 'done', unread, now);
  return {
    sql: `d AS MATERIALIZED (SELECT ${inboxKindSql(source)} kind,${inboxIdentitySql(source)} identity,m.record_id id,
    ${inboxTimeSql(source)} t,${inboxMicroSql(source)} micro,${rankSql(grouped)} grp,${UNREAD_SQL[source]} unread
    FROM ${INBOX_TABLE[source]} m WHERE ${conversationDoneAtSql(source)}>=@resetAt
    AND ${listWhere(source, filter)} AND ${accountHeldWhere(source)}${where}),
  c AS MATERIALIZED (SELECT kind,identity,min(grp) grp,count(*) messageCount,coalesce(sum(unread),0) unreadCount
    FROM d GROUP BY kind,identity)`,
    params: { ...filter.params, ...readStateParams(account.id, now), resetAt: priorityState(db).resetAt },
  };
}

interface GroupTotals {
  conversations: number;
  messages: number;
}
/** Every group's done conversations and their done messages over the scope's accounts, by group rank. */
function groupTotals(db: Db, accounts: readonly InboxAccount[], unread: boolean, grouped: boolean, now: number) {
  const totals = new Map<number, GroupTotals>();
  for (const account of accounts) {
    const cte = doneCte(db, account, unread, grouped, now);
    const rows = db
      .prepare(`WITH ${cte.sql} SELECT grp,count(*) conversations,sum(messageCount) messages FROM c GROUP BY grp`)
      .all(cte.params) as Array<GroupTotals & { grp: number }>;
    for (const { grp, conversations, messages } of rows) {
      const held = totals.get(grp) ?? { conversations: 0, messages: 0 };
      totals.set(grp, { conversations: held.conversations + conversations, messages: held.messages + messages });
    }
  }
  return totals;
}

function requireScope(scope: InboxPriorityDoneScope, now: number): void {
  requireSource(INBOX_SCHEMA.priorityDoneScope.safeParse(scope).success, 'invalid-inbox-request');
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-inbox-request');
}

/** The scope as the Needs your attention list takes it, for the accounts it covers and its attention generation. */
const listScope = (scope: InboxPriorityDoneScope): InboxConversationScope => ({
  ...scope,
  mode: 'prioritized',
  bucket: 'attention',
});

/** Each group's "N done", in group order; a group with no done conversation is left out. */
export function listPriorityDoneCounts(
  db: Db,
  scope: InboxPriorityDoneScope,
  now = Date.now(),
): InboxPriorityDoneCount[] {
  requireScope(scope, now);
  return db.transaction(() => {
    const grouped = priorityGroupsInUse(db),
      groupOf = priorityGroupOfRank(db);
    const totals = groupTotals(db, inboxScopeAccounts(db, listScope(scope)), scope.unread === true, grouped, now);
    return [...totals]
      .sort(([a], [b]) => a - b)
      .map(([rank, { conversations }]) => ({ groupId: groupOf(rank).id, count: conversations }));
  })();
}

/** The rank of a group id while the done reads run, or null for a priority that is not active (or no group in use). */
function rankOf(db: Db, groupId: string, grouped: boolean): number | null {
  if (groupId === 'always') return ALWAYS_GROUP_RANK;
  if (!grouped) return null;
  return listPriorities(db).find((p) => p.id === groupId)?.groupPosition ?? null;
}

/**
 * The done conversations of one group, newest first by each conversation's latest held message, with the conversation
 * list's row shape. Each row's target is its newest counted done-hidden message, and it carries the group. The cursor's
 * scope names the group, and its generation is the Needs your attention list's, so a cursor is refused after a
 * priorities, matches or Done change.
 */
export function listPriorityDoneConversations(
  db: Db,
  request: InboxPriorityDoneRequest,
  now = Date.now(),
): InboxConversationPage {
  requireSource(INBOX_SCHEMA.priorityDonePage.safeParse(request).success, 'invalid-inbox-request');
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-inbox-request');
  return db.transaction((): InboxConversationPage => {
    const { groupId, limit, cursor, ...scope } = request,
      unread = scope.unread === true,
      accounts = inboxScopeAccounts(db, listScope(scope)),
      generation = inboxConversationGeneration(db, listScope(scope), now),
      scopeKey = createHash('sha256')
        .update(
          JSON.stringify([
            'priority-done',
            scope.source ?? null,
            scope.accountId ?? null,
            scope.group ?? null,
            unread,
            groupId,
          ]),
        )
        .digest('hex');
    // The list has one order and no parts: its cursor names only the time position.
    const position = cursor ? decodeInboxGroupCursor(cursor, scopeKey, generation) : null;
    const grouped = priorityGroupsInUse(db),
      rank = rankOf(db, groupId, grouped);
    if (rank === null) return { rows: [], nextCursor: null, generation, conversationCount: 0, messageCount: 0 };
    const totals = groupTotals(db, accounts, unread, grouped, now).get(rank) ?? { conversations: 0, messages: 0 };
    type Header = InboxGroupPosition & {
      kind: 'native' | 'record';
      identity: string;
      representativeId: string;
      targetId: string;
      targetUnread: number;
      targetTimestamp: number | null;
      messageCount: number;
      unreadCount: number;
      accountId: string;
      source: InboxAccount['source'];
    };
    const headers: Header[] = [];
    for (const account of accounts) {
      const { source } = account,
        cte = doneCte(db, account, unread, grouped, now);
      const after = position
        ? 'WHERE (timestamp<@afterTime OR (timestamp=@afterTime AND (micro<@afterMicro OR (micro=@afterMicro AND key<@afterKey))))'
        : '';
      const rows = db
        .prepare(
          `WITH ${cte.sql},
  g AS (SELECT c.kind,c.identity,c.messageCount,c.unreadCount,(SELECT d.id FROM d WHERE d.kind=c.kind AND d.identity=c.identity
    ORDER BY d.t DESC,d.micro DESC,d.id DESC LIMIT 1) targetId FROM c WHERE c.grp=@grp),
  r AS MATERIALIZED (SELECT g.*,${inboxRepresentativeSql(source)} representativeId FROM g),
  o AS (SELECT r.*,${inboxTimeSql(source)} timestamp,${inboxMicroSql(source)} micro,
    json_array(@source,@account,r.kind,r.identity) key FROM r JOIN ${INBOX_TABLE[source]} m ON m.record_id=r.representativeId)
  SELECT o.*,(SELECT d.t FROM d WHERE d.id=o.targetId) targetTimestamp,(SELECT d.unread FROM d WHERE d.id=o.targetId) targetUnread,@source source,@account accountId FROM o ${after}
  ORDER BY timestamp DESC,micro DESC,key DESC LIMIT @limit`,
        )
        .all({
          ...cte.params,
          grp: rank,
          source,
          limit: limit + 1,
          ...(position ? { afterTime: position.timestamp, afterMicro: position.micro, afterKey: position.key } : {}),
        }) as Header[];
      headers.push(...rows);
    }
    headers.sort(inboxNewestFirst);
    const kept = headers.slice(0, limit),
      group = priorityGroupOfRank(db)(rank),
      last = kept.at(-1);
    const parts = kept.map((h): InboxRowParts => ({
      key: h.key,
      conversation: { source: h.source, accountId: h.accountId, identity: { kind: h.kind, id: h.identity } },
      representativeId: h.representativeId,
      targetId: h.targetId,
      targetUnread: h.targetUnread === 1,
      targetTimestamp: h.targetTimestamp,
      messageCount: h.messageCount,
      unreadCount: h.unreadCount,
      priorityGroup: group,
    }));
    return {
      rows: inboxConversationRows(db, accounts, parts, true, now),
      nextCursor:
        headers.length > limit && last
          ? encodeInboxGroupCursor(scopeKey, generation, {
              timestamp: last.timestamp,
              micro: last.micro,
              key: last.key,
            })
          : null,
      generation,
      conversationCount: totals.conversations,
      messageCount: totals.messages,
    };
  })();
}

/**
 * The done half of the new-day prompt (design D10): true when a conversation that some group counts, over every visible
 * Inbox account and not narrowed to unread, has a Done row chosen before `startOfDay` (and at or after `reset_at`). A
 * Done row that covers no done-hidden message does not ask. Reads only; main combines it with priorityDayPrompt.
 */
export function hasCountedDoneBefore(db: Db, startOfDay: number, now = Date.now()): boolean {
  requireSource(Number.isSafeInteger(startOfDay) && startOfDay >= 0, 'invalid-priority-time');
  requireSource(Number.isSafeInteger(now) && now >= 0, 'invalid-priority-time');
  return db.transaction((): boolean =>
    visibleInboxAccounts(db).some((account) => {
      // Any group counts, so the group rank is not read.
      const cte = doneCte(db, account, false, false, now, ` AND ${conversationDoneAtSql(account.source)}<@startOfDay`);
      return (
        db
          .prepare(`WITH ${cte.sql} SELECT EXISTS(SELECT 1 FROM d)`)
          .pluck()
          .get({ ...cte.params, startOfDay }) === 1
      );
    }),
  )();
}

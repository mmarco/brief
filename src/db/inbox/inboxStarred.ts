/**
 * Inbox Starred (inbox-filters "Starred lists conversations starred in a source or in Brief"): the grouped
 * conversations of a source choice with a source or Brief star, inside Inbox membership or not. It is the grouped
 * read under `view: 'starred'`, so order, paging, cursors and generations are that read's (migration 067's
 * per-account revision, moved by 070's star triggers).
 */
import type { Db } from '../index';
import {
  INBOX_PAGE_SIZE,
  inboxChoiceScope,
  type InboxConversationRef,
  type InboxConversationScope,
  type InboxStarredPage,
  type InboxStarredPageRequest,
} from '../../shared/web/inboxConversations';
import { INBOX_FEED_SOURCES, type InboxSource } from '../../shared/web/sourceInspection';
import { MESSAGE_STAR_BATCH, type StarredMessagesPage } from '../../shared/web/messageStars';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import { requireSource } from '../../source/contract';
import {
  inboxConversationKey,
  inboxGroupCondition,
  inboxScopeAccounts,
  listInboxConversations,
} from './inboxConversations';
import { INBOX_TABLE, visibleInboxAccounts, type InboxAccount } from './inboxMembership';
import {
  slackStarsKnown,
  starGroupKey,
  starHeldWhere,
  starredGroupFacts,
  starredMessageRecordsSql,
} from './inboxStarEvidence';
import { whatsappStarredKnown } from '../whatsapp/whatsappStarred';
import { inspectionRowsForIds } from '../source/sourceInspection';
import { MIN_TIMESTAMP } from '../source/inspectionHelpers';
import { messageStarStates } from '../stars/messageStars';
import { decodeChatCursor, encodeChatCursor, MalformedCursorError } from '../_cursor';

/** The sources among `accounts` whose stars were never acquired: unknown, never "none" (in INBOX_FEED_SOURCES order). */
export function unknownStarSources(db: Db, accounts: readonly InboxAccount[]): InboxSource[] {
  const unknown = new Set<InboxSource>();
  for (const a of accounts) {
    if (a.source === 'whatsapp' && !whatsappStarredKnown(db, a.id)) unknown.add('whatsapp');
    if (a.source === 'slack' && !slackStarsKnown(db, a.id)) unknown.add('slack');
  }
  return INBOX_FEED_SOURCES.filter((s) => unknown.has(s));
}

export function listInboxStarred(db: Db, req: InboxStarredPageRequest, now = Date.now()): InboxStarredPage {
  requireSource(INBOX_SCHEMA.starredPage.safeParse(req).success, 'invalid-inbox-request');
  // Unread narrows Starred to the conversations with an unread qualifying message (move-unread-starred-to-filters D2):
  // part of the scope, so its cursors are apart from the full list's.
  const scope: InboxConversationScope = {
    ...inboxChoiceScope(req.choice),
    view: 'starred',
    ...(req.unread ? { unread: true } : {}),
    ...(req.dateBounds ? { dateBounds: req.dateBounds } : {}),
  };
  return db.transaction(() => {
    const page = listInboxConversations(
      db,
      { ...scope, limit: req.limit ?? INBOX_PAGE_SIZE, ...(req.cursor ? { cursor: req.cursor } : {}) },
      now,
    );
    // A Starred row names its origins on line 3 (they are the row's stars), how many of its messages are starred and
    // whether one of those stars is Not synced: one statement per account with rows on the page, never one per row.
    const facts = new Map<string, { starredMessageCount: number; notSynced: boolean }>();
    for (const account of inboxScopeAccounts(db, scope)) {
      const own = page.rows.filter((row) => row.conversation.accountId === account.id);
      if (!own.length) continue;
      for (const [key, fact] of starredGroupFacts(
        db,
        account,
        own.map((r) => ({ kind: r.conversation.identity.kind, identity: r.conversation.identity.id })),
      ))
        facts.set(`${account.id}\u0000${key}`, fact);
    }
    return {
      ...page,
      rows: page.rows.map((row) => {
        const fact = facts.get(
          `${row.conversation.accountId}\u0000${starGroupKey(row.conversation.identity.kind, row.conversation.identity.id)}`,
        );
        return {
          ...row,
          origins: row.stars,
          starredMessageCount: fact?.starredMessageCount ?? 0,
          notSynced: fact?.notSynced ?? false,
        };
      }),
      unknownSources: unknownStarSources(db, inboxScopeAccounts(db, scope)),
    };
  })();
}

/**
 * One Starred conversation's starred messages (inbox-filters delta, complete-uat-ws03 D8), newest first, at most 50
 * a page, read on demand when its row discloses them: each with its Inbox row item (sender, time, excerpt) and its
 * star, for the reader to open at that exact record. The same messages `starredMessageCount` counts; a removing or
 * hidden account reads `inbox-account-removing`.
 */
export function inboxStarredMessages(
  db: Db,
  ref: InboxConversationRef,
  cursor?: string,
  now = Date.now(),
): StarredMessagesPage {
  requireSource(INBOX_SCHEMA.conversation.safeParse(ref).success, 'invalid-inbox-request');
  const account: InboxAccount | undefined = visibleInboxAccounts(db).find((a) => a.id === ref.accountId);
  requireSource(account, 'inbox-account-removing');
  requireSource(account.source === ref.source, 'account-mismatch');
  const source = ref.source,
    table = INBOX_TABLE[source],
    scope = `starred-messages:${inboxConversationKey(ref)}`;
  // Slack orders by its exact ts string; every other source by its timestamp (NULL last).
  const order = source === 'slack' ? 'm.ts' : `coalesce(m.timestamp,${MIN_TIMESTAMP})`;
  let after: { order: string | number; id: string } | null = null;
  if (cursor) {
    const position = decodeChatCursor(cursor, scope);
    const value = source === 'slack' ? position.order : Number(position.order);
    if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new MalformedCursorError(cursor);
    after = { order: value, id: position.id };
  }
  const rows = db
    .prepare(
      `WITH starred(record_id) AS MATERIALIZED (${starredMessageRecordsSql(source)})
      SELECT DISTINCT m.record_id id,${order} ord FROM starred s CROSS JOIN ${table} m ON m.record_id=s.record_id
      WHERE ${inboxGroupCondition(ref)} AND ${starHeldWhere(source)}
        ${after ? `AND (${order}<@afterOrder OR (${order}=@afterOrder AND m.record_id<@afterId))` : ''}
      ORDER BY ord DESC,id DESC LIMIT @limit`,
    )
    .all({
      account: ref.accountId,
      identity: ref.identity.id,
      limit: MESSAGE_STAR_BATCH + 1,
      ...(after ? { afterOrder: after.order, afterId: after.id } : {}),
    }) as Array<{ id: string; ord: string | number }>;
  const kept = rows.slice(0, MESSAGE_STAR_BATCH);
  const ids = kept.map((r) => r.id);
  const items = new Map(inspectionRowsForIds(db, source, ref.accountId, ids, now).map((item) => [item.id, item]));
  const states = new Map(messageStarStates(db, ids).map((state) => [state.recordId, state]));
  const last = kept.at(-1);
  return {
    items: ids.flatMap((id) => {
      const item = items.get(id),
        state = states.get(id);
      return item && state ? [{ item, state }] : [];
    }),
    nextCursor: rows.length > MESSAGE_STAR_BATCH && last ? encodeChatCursor(scope, String(last.ord), last.id) : null,
  };
}

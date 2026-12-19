import { createHash } from 'node:crypto';
import type { Db } from '../index';
import type { InboxChatHistory, InboxEmailHistory, InboxReplyCount } from '../../shared/web/inboxConversations';
import type {
  HeldThreadSelection,
  HeldThreadTarget,
  ThreadChatWindow,
  ThreadEmailWindow,
} from '../../shared/web/askThreadReader';
import { isChatSource, type SourceConversationRef } from '../../shared/web/chat';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import { INBOX_TABLE } from './inboxMembership';
import {
  inboxConversationKey,
  inboxConversationOfRecord,
  inboxGroupCondition,
  inboxHeldWhere,
  inboxOrderSql,
} from './inboxConversations';
import { readChatHistory, readSelectedChatMessages, chatConversation } from '../chat/chatConversations';
import { chatRecordTarget, chatNativeRecord } from '../chat/chatTargets';
import { imessageDiscussion } from '../chat/chatImessage';
import { inspectionRowsForIds } from '../source/sourceInspection';
import { MIN_TIMESTAMP } from '../source/inspectionHelpers';
import { decodeChatCursor, encodeChatCursor } from '../_cursor';
import { requireSource } from '../../source/contract';
interface Header {
  id: string;
  timestamp: number;
}
interface HeldHistoryFilter {
  where: string;
  params: Record<string, string | number>;
}

export function readHeldChatHistory(
  db: Db,
  selection: HeldThreadSelection,
  window: ThreadChatWindow,
  now = Date.now(),
): InboxChatHistory {
  const { limit, cursor, direction, aroundId, parentId, ids } = window;
  const request = {
    recordId: selection.recordId,
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(direction !== undefined ? { direction } : {}),
    ...(aroundId !== undefined ? { aroundId } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    ...(ids !== undefined ? { ids } : {}),
  };
  requireSource(INBOX_SCHEMA.chatHistory.safeParse({ ...request, scope: {} }).success, 'invalid-inbox-history');
  return db.transaction(() => {
    const { limit, cursor, direction, aroundId, parentId, ids } = window;
    const group = selection.conversation;
    requireSource(isChatSource(group.source) && group.identity.kind === 'native', 'invalid-inbox-source');
    const ref: SourceConversationRef = {
      source: group.source,
      accountId: group.accountId,
      nativeConversationId: group.identity.id,
    };
    const target = chatRecordTarget(db, request.recordId);
    requireSource(target, 'inbox-target-missing');
    const originalId = target.parentId ? chatNativeRecord(db, ref, target.parentId) : null;
    const discussion = target.parentId ? { parentId: target.parentId, originalId } : null;
    const anchorId =
      aroundId ??
      (parentId
        ? target.parentId === parentId && request.recordId !== originalId
          ? request.recordId
          : null
        : target.parentId
          ? originalId
          : request.recordId);
    const history = ids
      ? {
          conversation: chatConversation(db, ref, now),
          messages: readSelectedChatMessages(db, ref, ids, now).filter((m) => {
            if (m.detail?.source === 'slack' && m.detail.system) return false;
            if (parentId) {
              const t = chatRecordTarget(db, m.id);
              return t?.parentId === parentId && m.nativeId !== parentId;
            }
            return ref.source === 'whatsapp' || !m.parentId || m.parentId === m.nativeId;
          }),
          total: 0,
          olderCursor: null,
          newerCursor: null,
          parentImported: true,
          incompleteContext: false,
        }
      : readChatHistory(
          db,
          {
            conversation: ref,
            limit,
            ...(cursor ? { cursor } : {}),
            ...(direction ? { direction } : {}),
            ...(parentId ? { parentId } : {}),
            ...(!cursor && anchorId ? { aroundId: anchorId } : {}),
          },
          now,
          { excludeSlackSystem: true, excludeOriginal: !!parentId, excludeReplies: !parentId },
        );
    const parentRecord = parentId ? chatNativeRecord(db, ref, parentId) : null;
    if (parentId) {
      history.parentImported = !!parentRecord;
      history.incompleteContext = history.incompleteContext || !history.parentImported;
    }
    const replies: Record<string, InboxReplyCount> = {};
    if (ref.source === 'slack' && history.messages.length) {
      const nativeIds = history.messages.map((m) => m.nativeId);
      const counts = db
        .prepare(
          `SELECT m.thread_ts parentId,count(*) held FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
    WHERE m.account_id=? AND m.conversation_id=? AND m.system=0 AND m.thread_ts<>m.ts AND m.thread_ts IN (SELECT value FROM json_each(?)) GROUP BY m.thread_ts`,
        )
        .all(ref.accountId, ref.nativeConversationId, JSON.stringify(nativeIds)) as Array<{
        parentId: string;
        held: number;
      }>;
      const held = new Map(counts.map((c) => [c.parentId, c.held]));
      for (const message of history.messages) {
        const n = held.get(message.nativeId) ?? 0;
        replies[message.id] = {
          held: n,
          reported: message.replyCount,
          incomplete: message.replyCount === null || n < message.replyCount,
        };
      }
    } else if (ref.source === 'imessage') {
      for (const message of history.messages) {
        const d = imessageDiscussion(db, ref, message.nativeId);
        // Only native originals own disclosures. Replies retain the original's GUID ancestry.
        if (d.args[0] !== message.nativeId) continue;
        const held = db
          .prepare(
            `SELECT count(*) FROM imessage_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=? AND m.chat_guid=? AND ${d.clause} AND m.guid<>?`,
          )
          .pluck()
          .get(ref.accountId, ref.nativeConversationId, ...d.args, message.nativeId) as number;
        replies[message.id] = { held, reported: null, incomplete: d.incomplete };
      }
    }
    // A Slack or Teams thread shows its original beside the replies (the thread pane's root).
    const original =
      parentRecord && (ref.source === 'slack' || ref.source === 'teams')
        ? readSelectedChatMessages(db, ref, [parentRecord], now)[0]
        : undefined;
    return { history, discussion, anchorId, replies, ...(original ? { original } : {}) };
  })();
}

export function readHeldEmailHistory(
  db: Db,
  selection: HeldThreadSelection,
  window: ThreadEmailWindow,
  now = Date.now(),
  filter?: HeldHistoryFilter,
): InboxEmailHistory {
  const { limit, cursor, direction, ids } = window;
  const request = {
    recordId: selection.recordId,
    limit,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(direction !== undefined ? { direction } : {}),
    ...(ids !== undefined ? { ids } : {}),
  };
  requireSource(INBOX_SCHEMA.emailHistory.safeParse({ ...request, scope: {} }).success, 'invalid-inbox-history');
  return db.transaction(() => {
    const { cursor, direction, limit, ids } = window;
    const ref = selection.conversation;
    requireSource(
      ref.source === 'gmail' || ref.source === 'apple-mail' || ref.source === 'outlook-mail',
      'invalid-inbox-source',
    );
    const table = INBOX_TABLE[ref.source],
      scope = `inbox-email:${createHash('sha256')
        .update(inboxConversationKey(ref))
        .update(filter ? JSON.stringify(filter.params) : '')
        .digest('hex')}`;
    const params = { account: ref.accountId, identity: ref.identity.id, ...filter?.params };
    const base = `FROM ${table} m WHERE ${inboxGroupCondition(ref)} AND ${inboxHeldWhere(ref.source)}
      ${filter ? `AND (${filter.where})` : ''}`;
    const date = `coalesce(m.timestamp,${MIN_TIMESTAMP})`,
      columns = `m.record_id id,${date} timestamp`;
    const count = db.prepare(`SELECT count(*) ${base}`).pluck().get(params) as number;
    const position = cursor ? decodeChatCursor(cursor, scope) : null;
    if (position)
      requireSource(
        Number.isSafeInteger(Number(position.order)) && String(Number(position.order)) === position.order,
        'invalid-inbox-history-cursor',
      );
    const condition = (newer: boolean) =>
      `(${date}${newer ? '>' : '<'}@time OR (${date}=@time AND m.record_id${newer ? '>' : '<'}@id))`;
    let rows: Header[];
    if (ids) {
      requireSource(!cursor, 'invalid-inbox-history');
      rows = db
        .prepare(
          `SELECT ${columns} ${base} AND m.record_id IN (SELECT value FROM json_each(@ids)) ORDER BY ${date},m.record_id`,
        )
        .all({ ...params, ids: JSON.stringify(ids) }) as Header[];
    } else if (position) {
      const newer = direction === 'newer';
      rows = db
        .prepare(
          `SELECT ${columns} ${base} AND ${condition(newer)} ORDER BY ${date} ${newer ? 'ASC' : 'DESC'},m.record_id ${newer ? 'ASC' : 'DESC'} LIMIT @limit`,
        )
        .all({ ...params, time: Number(position.order), id: position.id, limit }) as Header[];
      if (!newer) rows.reverse();
    } else {
      const pivot = db
        .prepare(`SELECT ${columns} ${base} AND m.record_id=@record`)
        .get({ ...params, record: request.recordId }) as Header | undefined;
      requireSource(pivot, 'inbox-target-missing');
      const before = db
        .prepare(`SELECT ${columns} ${base} AND ${condition(false)} ORDER BY ${inboxOrderSql(ref.source)} LIMIT @limit`)
        .all({ ...params, time: pivot.timestamp, id: pivot.id, limit: Math.floor((limit - 1) / 2) }) as Header[];
      const after = db
        .prepare(`SELECT ${columns} ${base} AND ${condition(true)} ORDER BY ${date},m.record_id LIMIT @limit`)
        .all({ ...params, time: pivot.timestamp, id: pivot.id, limit: limit - before.length - 1 }) as Header[];
      rows = [...before.reverse(), pivot, ...after];
    }
    const headers = new Map(
      inspectionRowsForIds(
        db,
        ref.source,
        ref.accountId,
        rows.map((r) => r.id),
        now,
      ).map((r) => [r.id, r]),
    );
    const boundary = (row: Header | undefined, newer: boolean): string | null =>
      row &&
      db.prepare(`SELECT 1 ${base} AND ${condition(newer)} LIMIT 1`).get({ ...params, time: row.timestamp, id: row.id })
        ? encodeChatCursor(scope, String(row.timestamp), row.id)
        : null;
    return {
      rows: rows.flatMap((row) => {
        const item = headers.get(row.id);
        return item ? [item] : [];
      }),
      total: count,
      olderCursor: boundary(rows[0], false),
      newerCursor: boundary(rows.at(-1), true),
    };
  })();
}

/**
 * The held thread a full reader shows for `recordId`, opened from `anchorId` (the cited or listed record): the two must
 * share one Inbox conversation. Not bound to Inbox membership: an archived message's thread is held too. Shared by
 * Ask's thread pane and the Contact email pane (native-email-rendering D11); callers check their own authority and
 * account visibility first.
 */
export function heldThreadTarget(
  db: Db,
  anchorId: string,
  recordId: string,
  filter?: HeldHistoryFilter,
): HeldThreadTarget | null {
  const anchor = inboxConversationOfRecord(db, anchorId);
  const ref = inboxConversationOfRecord(db, recordId);
  if (!anchor || !ref || inboxConversationKey(anchor) !== inboxConversationKey(ref)) return null;
  const table = INBOX_TABLE[ref.source],
    group = inboxGroupCondition(ref),
    held = inboxHeldWhere(ref.source),
    base = `FROM ${table} m WHERE ${group} AND ${held} ${filter ? `AND (${filter.where})` : ''}`;
  const params = { account: ref.accountId, identity: ref.identity.id, record: recordId, ...filter?.params };
  const order = ref.source === 'slack' ? 'm.ts' : `coalesce(m.timestamp,${MIN_TIMESTAMP})`;
  const pivot = db.prepare(`SELECT ${order} value ${base} AND m.record_id=@record`).get(params) as
    { value: string | number } | undefined;
  if (!pivot) return null;
  const neighbor = (older: boolean): string | null =>
    (db
      .prepare(
        `SELECT m.record_id ${base}
      AND (${order}${older ? '<' : '>'}@pivot OR (${order}=@pivot AND m.record_id${older ? '<' : '>'}@record))
      ORDER BY ${order} ${older ? 'DESC' : 'ASC'},m.record_id ${older ? 'DESC' : 'ASC'} LIMIT 1`,
      )
      .pluck()
      .get({ ...params, pivot: pivot.value }) as string | undefined) ?? null;
  const latestId = db
    .prepare(
      `SELECT m.record_id ${base}
    ORDER BY ${inboxOrderSql(ref.source)} LIMIT 1`,
    )
    .pluck()
    .get(params) as string;
  const messageCount = db.prepare(`SELECT count(*) ${base}`).pluck().get(params) as number;
  return {
    recordId,
    conversation: ref,
    key: inboxConversationKey(ref),
    latestId,
    messageCount,
    previousId: neighbor(true),
    nextId: neighbor(false),
    accountLabel: db
      .prepare('SELECT coalesce(label,account_key) FROM source_accounts WHERE id=?')
      .pluck()
      .get(ref.accountId) as string,
  };
}

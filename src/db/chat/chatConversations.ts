import { createHash } from 'node:crypto';
import { chatDescriptor } from './chatLabels';
/** Bounded native history reads. These run in the reader's consistent, readonly snapshot. */
import type { Db } from '../index';
import { chatScopeAccounts, requireConversation } from './chatLocalState';
import { getSourceConnection } from '../source/sourceAccounts';
import { cleanText } from '../source/inspectionHelpers';
import { decodeChatCursor, encodeChatCursor } from '../_cursor';
import { readStateParams } from '../inbox/recordReadState';
import { recordContacts, rowPerson } from '../contacts/recordContacts';
import { CHAT_ADAPTERS } from './adapters/index';
import { attachChatDetails } from './chatMessageDetails';
import { addSlackThreadSummaries } from './chatSlackSummary';
import { retainedDeletedContent } from '../source/sourceVersions';
import type { InspectionSummary } from '../../shared/web/sourceInspection';
import {
  CHAT_PAGE_SIZE,
  CHAT_RECENT_DIRECT_LIMIT,
  CHAT_SOURCES,
  type ChatConversationPageRequest,
  type ChatScope,
  type ChatHistory,
  type ChatHistoryRequest,
  type ChatMessage,
  type ChatPage,
  type ChatPageRequest,
  type SourceConversation,
  type SourceConversationRef,
} from '../../shared/web/chat';

export { CHAT_ADAPTERS } from './adapters/index';
export const chatScopeKey = (request: ChatPageRequest['scope']): string =>
  JSON.stringify([[...new Set(request.sources)].sort(), [...new Set(request.accountIds)].sort()]);
export function chatLimit(limit: number | undefined): number {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > CHAT_PAGE_SIZE))
    throw new Error('invalid-chat-limit');
  return limit ?? CHAT_PAGE_SIZE;
}
export function chatConversation(
  db: Db,
  ref: SourceConversationRef,
  now: number,
  cachedCoverage?: InspectionSummary | null,
): SourceConversation {
  requireConversation(db, ref);
  const adapter = CHAT_ADAPTERS[ref.source];
  const counts = db
    .prepare(
      `SELECT count(*) count,max(m.timestamp) newest,sum(${adapter.unreadSql}) unread FROM ${adapter.table} m
    JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=@account AND m.${adapter.conversation}=@conversation`,
    )
    .get({ ...readStateParams(ref.accountId, now), conversation: ref.nativeConversationId }) as {
    count: number;
    newest: number | null;
    unread: number | null;
  };
  const catalog = chatDescriptor(db, ref);
  const coverage =
    cachedCoverage !== undefined
      ? cachedCoverage
      : (adapter.coverage(db, now).find((s) => s.accountId === ref.accountId) ?? null);
  const refusal = adapter.refusal(db, ref);
  const nativeService =
    ref.source === 'imessage'
      ? (
          db
            .prepare('SELECT service FROM imessage_chats WHERE account_id=? AND chat_guid=?')
            .get(ref.accountId, ref.nativeConversationId) as { service: string | null } | undefined
        )?.service?.toLowerCase()
      : undefined;
  return {
    ...(ref.source === 'imessage'
      ? { imessageService: nativeService === 'imessage' || nativeService === 'sms' ? nativeService : null }
      : {}),
    ...(refusal ? { refusal } : {}),
    ...(catalog.meeting ? { meeting: true as const } : {}),
    ...ref,
    label: catalog.label,
    ...(catalog.headingParticipants ? { headingParticipants: catalog.headingParticipants } : {}),
    ...(catalog.headingTail ? { headingTail: catalog.headingTail } : {}),
    mute: catalog.mute,
    kind: catalog.kind === 'im' ? 'direct' : catalog.kind === 'mpim' ? 'group' : catalog.kind,
    newest: counts.newest,
    count: counts.count,
    unread: counts.unread ?? 0,
    archived: !!catalog.archived,
    selected: !!catalog.selected,
    unavailable: catalog.unavailable !== null,
    enabled: !!getSourceConnection(db, ref.accountId).enabled,
    coverage,
  };
}
export function listChatConversations(
  db: Db,
  request: ChatConversationPageRequest,
  now = Date.now(),
): ChatPage<SourceConversation> {
  const scope = `conversations:${chatScopeKey(request.scope)}:${request.order ?? 'alphabetical'}:${JSON.stringify(request.kinds ? [...new Set(request.kinds)].sort() : null)}`,
    limit = chatLimit(request.limit);
  const cursor = request.cursor ? decodeChatCursor(request.cursor, scope) : null;
  const accounts = chatScopeAccounts(db, request.scope);
  if (!accounts.length) {
    if (cursor) throw new Error('chat-cursor-stale');
    return { items: [], total: 0, nextCursor: null };
  }
  const queries: string[] = [],
    args: string[] = [];
  for (const a of accounts) {
    const adapter = CHAT_ADAPTERS[a.source];
    const table = adapter.catalogTable,
      column = adapter.catalogNative;
    const label = adapter.catalogLabel,
      kind = adapter.catalogKind;
    const filter = request.kinds ? ` AND (${kind}) IN (${request.kinds.map(() => '?').join(',') || 'NULL'})` : '';
    queries.push(
      `SELECT '${a.source}' source,account_id accountId,${column} nativeConversationId,lower(substr(coalesce(nullif(${label},''),${column}),1,512)) sortLabel,json_array('${a.source}',account_id,${column}) key FROM ${table} WHERE account_id=?${filter}`,
    );
    args.push(a.id, ...(request.kinds ?? []));
  }
  const union = queries.join(' UNION ALL ');
  const total = db
    .prepare(`SELECT count(*) FROM (${union})`)
    .pluck()
    .get(...args) as number;
  if (request.order === 'recent') {
    if (request.cursor) throw new Error('invalid-chat-cursor');
    return {
      items: listRecentChatConversations(
        db,
        request.scope,
        request.kinds,
        now,
        Math.min(limit, CHAT_RECENT_DIRECT_LIMIT),
      ),
      total,
      nextCursor: null,
    };
  }
  const candidates = (db.prepare(`SELECT * FROM (${union})`).all(...args) as SourceConversationRef[])
    .map((ref) => ({ ...ref, sortLabel: chatDescriptor(db, ref).label.toLocaleLowerCase(), key: conversationKey(ref) }))
    .sort((a, b) =>
      a.sortLabel < b.sortLabel ? -1 : a.sortLabel > b.sortLabel ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
    );
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(candidates.map((r) => [r.key, r.sortLabel])))
    .digest('hex');
  if (cursor && cursor.order !== fingerprint) throw new Error('chat-cursor-stale');
  const position = cursor ? candidates.findIndex((r) => r.key === cursor.id) : -1;
  if (cursor && position < 0) throw new Error('invalid-chat-cursor');
  const page = candidates.slice(position + 1, position + 1 + limit + 1);
  const coverage = CHAT_SOURCES.filter((source) => request.scope.sources.includes(source)).flatMap((source) =>
    CHAT_ADAPTERS[source].coverage(db, now),
  );
  const items = page
    .slice(0, limit)
    .map((r) =>
      chatConversation(
        db,
        { source: r.source, accountId: r.accountId, nativeConversationId: r.nativeConversationId },
        now,
        coverage.find((s) => s.accountId === r.accountId) ?? null,
      ),
    );
  return {
    items,
    total,
    nextCursor: page.length > limit ? encodeChatCursor(scope, fingerprint, conversationKey(items.at(-1)!)) : null,
  };
}
export const conversationKey = (ref: SourceConversationRef): string =>
  JSON.stringify([ref.source, ref.accountId, ref.nativeConversationId]);
/** Latest live held messages rank globally before the bounded label/count/coverage hydration. */
export function listRecentChatDirects(db: Db, scope: ChatScope, now = Date.now()): SourceConversation[] {
  return listRecentChatConversations(db, scope, ['direct', 'group'], now);
}
export function listRecentChatConversations(
  db: Db,
  scope: ChatScope,
  kinds: SourceConversation['kind'][] | undefined,
  now = Date.now(),
  limit = CHAT_RECENT_DIRECT_LIMIT,
): SourceConversation[] {
  const accounts = chatScopeAccounts(db, scope);
  if (!accounts.length) return [];
  const queries: string[] = [],
    args: string[] = [];
  for (const account of accounts) {
    const adapter = CHAT_ADAPTERS[account.source];
    const catalog = adapter.catalogTable,
      native = adapter.catalogNative;
    // Slack's fixed six-digit ts retains microseconds; other sources store milliseconds.
    const order = adapter.recentOrder;
    queries.push(`SELECT '${account.source}' source,c.account_id accountId,c.${native} nativeConversationId,json_array('${account.source}',c.account_id,c.${native}) key,
      (SELECT ${order} FROM ${adapter.table} m INDEXED BY ${account.source}_chat_history JOIN source_records r ON r.id=m.record_id AND r.state='live'
       WHERE m.account_id=c.account_id AND m.${adapter.conversation}=c.${native} AND NOT (${adapter.deleted})${adapter.liveSystemWhere}
       ORDER BY m.${adapter.order} DESC,m.record_id DESC LIMIT 1) newestOrder FROM ${catalog} c WHERE c.account_id=? AND ${kinds ? `(${adapter.recentKind}) IN (${kinds.map(() => '?').join(',') || 'NULL'})` : '1'}`);
    args.push(account.id, ...(kinds ?? []));
  }
  const candidates = db
    .prepare(
      `SELECT * FROM (${queries.join(' UNION ALL ')}) WHERE newestOrder IS NOT NULL ORDER BY newestOrder DESC,key ASC LIMIT ?`,
    )
    .all(...args, limit) as SourceConversationRef[];
  const coverage = CHAT_SOURCES.filter((source) => scope.sources.includes(source)).flatMap((source) =>
    CHAT_ADAPTERS[source].coverage(db, now),
  );
  return candidates.map((ref) =>
    chatConversation(
      db,
      { source: ref.source, accountId: ref.accountId, nativeConversationId: ref.nativeConversationId },
      now,
      coverage.find((s) => s.accountId === ref.accountId) ?? null,
    ),
  );
}
export type MessageRow = {
  id: string;
  nativeId: string;
  timestamp: number;
  order: string;
  context: ChatMessage['context'];
  direction: ChatMessage['direction'];
  preview: string;
  bodyMd: string;
  bodyLength?: number;
  deleted: number;
  unread: number;
  parentId: string | null;
  replyCount: number | null;
};
export function chatMessagesFromRows(
  db: Db,
  ref: SourceConversationRef,
  rows: MessageRow[],
  conversation: SourceConversation,
): ChatMessage[] {
  const contacts = recordContacts(
    db,
    rows.map((r) => r.id),
  );
  // A message deleted at source after retained versions existed shows the text Brief kept; one deleted before has none.
  const retained = retainedDeletedContent(
    db,
    rows.filter((r) => r.deleted).map((r) => r.id),
  );
  return rows.map((r) => {
    const kept = r.deleted ? retained.get(r.id) : undefined;
    const body = kept ? kept.body : r.deleted ? null : r.bodyMd;
    return {
      id: r.id,
      nativeId: r.nativeId,
      timestamp: r.timestamp,
      order: r.order,
      context: r.context,
      direction: r.direction,
      parentId: r.parentId,
      conversation: ref,
      preview: kept ? cleanText(kept.preview).slice(0, 4096) : r.deleted ? '' : cleanText(r.preview).slice(0, 4096),
      bodyMd: body === null ? null : body.slice(0, 16384),
      abbreviated: body !== null && (kept ? body.length : (r.bodyLength ?? r.bodyMd.length)) > 16384,
      deleted: !!r.deleted,
      unread: !!r.unread,
      who: rowPerson(contacts.get(r.id), {
        chat: { kind: conversation.kind === 'direct' ? 'direct' : 'group', name: conversation.label },
      }),
      replyCount: r.replyCount,
      detail: null,
    };
  });
}
export function chatMessageColumns(source: SourceConversationRef['source']): string {
  const adapter = CHAT_ADAPTERS[source];
  return `m.record_id id,m.${adapter.native} nativeId,m.timestamp,CAST(m.${adapter.order} AS TEXT) 'order',m.context,${adapter.directionSql} direction,
    substr(m.normalized_preview,1,4096) preview,substr(m.normalized_body,1,16384) bodyMd,length(m.normalized_body) bodyLength,(${adapter.deleted}) deleted,${adapter.unreadSql} unread,${adapter.parentColumn} parentId,${adapter.replyCount} replyCount`;
}
export function readSelectedChatMessages(
  db: Db,
  ref: SourceConversationRef,
  ids: string[],
  now: number,
  options: { withoutSlackSummary?: true } = {},
): ChatMessage[] {
  if (ids.length > CHAT_PAGE_SIZE) throw new Error('invalid-chat-limit');
  if (!ids.length) return [];
  const conversation = chatConversation(db, ref, now),
    adapter = CHAT_ADAPTERS[ref.source];
  const rows = db
    .prepare(
      `SELECT ${chatMessageColumns(ref.source)} FROM ${adapter.table} m JOIN source_records r ON r.id=m.record_id AND r.state='live'
    WHERE m.account_id=@account AND m.${adapter.conversation}=@conversation AND m.record_id IN (${ids.map(() => '?').join(',')})`,
    )
    .all({ ...readStateParams(ref.accountId, now), conversation: ref.nativeConversationId }, ...ids) as MessageRow[];
  const messages = attachChatDetails(db, conversation, chatMessagesFromRows(db, ref, rows, conversation));
  if (!options.withoutSlackSummary) addSlackThreadSummaries(db, ref, messages);
  return messages;
}
export function readChatHistory(
  db: Db,
  request: ChatHistoryRequest,
  now = Date.now(),
  options: {
    excludeSlackSystem?: boolean;
    excludeOriginal?: boolean;
    excludeReplies?: boolean;
    filter?: { where: string; params: Record<string, string | number> };
  } = {},
): ChatHistory {
  const ref = request.conversation,
    conversation = chatConversation(db, ref, now),
    adapter = CHAT_ADAPTERS[ref.source],
    limit = chatLimit(request.limit);
  if (request.parentId && !adapter.discussionSupported) throw new Error('chat-discussion-unsupported');
  const discussion = request.parentId ? adapter.discussion(db, ref, request.parentId) : null;
  const scope = `history:${conversationKey(ref)}:${request.parentId ?? ''}${
    options.filter ? ':' + JSON.stringify(options.filter.params) : ''
  }`;
  const cursor = request.cursor ? decodeChatCursor(request.cursor, scope) : null;
  if (cursor && !adapter.historyCursorValid(cursor.order)) throw new Error('invalid-chat-cursor');
  const mainClause = adapter.historyMainClause(!!options.excludeReplies);
  const base = `FROM ${adapter.table} m JOIN source_records r ON r.id=m.record_id AND r.state='live'
    WHERE m.account_id=@account AND m.${adapter.conversation}=@conversation ${options.excludeSlackSystem ? adapter.liveSystemWhere : ''}
    ${options.excludeOriginal && request.parentId ? `AND m.${adapter.native}<>@inboxParent` : ''}
    ${discussion ? `AND ${discussion.clause}` : mainClause}
    ${options.filter ? `AND (${options.filter.where})` : ''}`;
  // Bind positional discussion arguments separately from named main scope parameters.
  const params = {
    ...readStateParams(ref.accountId, now),
    conversation: ref.nativeConversationId,
    ...(options.excludeOriginal && request.parentId ? { inboxParent: request.parentId } : {}),
    ...options.filter?.params,
  };
  const discussionArgs = discussion?.args ?? [];
  const cols = chatMessageColumns(ref.source);
  const order = `m.${adapter.order}`,
    id = 'm.record_id';
  const total = db
    .prepare(`SELECT count(*) ${base}`)
    .pluck()
    .get(params, ...discussionArgs) as number;
  let rows: MessageRow[];
  const positionArgs = (p: { order: string; id: string }) => [
    adapter.historyCursorValue(p.order),
    adapter.historyCursorValue(p.order),
    p.id,
  ];
  const condition = (comparison: '<' | '>' | '>=') =>
    `(${order}${comparison === '>=' ? '>' : comparison}? OR (${order}=? AND ${id}${comparison}?))`;
  if (request.aroundId) {
    if (cursor) throw new Error('invalid-chat-window');
    const target = db
      .prepare(`SELECT ${cols} ${base} AND m.record_id=?`)
      .get(params, ...discussionArgs, request.aroundId) as MessageRow | undefined;
    if (!target) throw new Error('chat-message-missing');
    const before = db
      .prepare(`SELECT ${cols} ${base} AND ${condition('<')} ORDER BY ${order} DESC,${id} DESC LIMIT ?`)
      .all(params, ...discussionArgs, ...positionArgs(target), Math.floor((limit - 1) / 2)) as MessageRow[];
    const after = db
      .prepare(`SELECT ${cols} ${base} AND ${condition('>')} ORDER BY ${order},${id} LIMIT ?`)
      .all(params, ...discussionArgs, ...positionArgs(target), limit - before.length - 1) as MessageRow[];
    rows = [...before.reverse(), target, ...after];
  } else {
    const newer = request.direction === 'newer';
    rows = db
      .prepare(
        `SELECT ${cols} ${base} ${cursor ? `AND ${condition(newer ? '>' : '<')}` : ''}
      ORDER BY ${order} ${newer ? 'ASC' : 'DESC'},${id} ${newer ? 'ASC' : 'DESC'} LIMIT ?`,
      )
      .all(params, ...discussionArgs, ...(cursor ? positionArgs(cursor) : []), limit) as MessageRow[];
    if (!newer) rows.reverse();
  }
  const boundary = (row: MessageRow | undefined, comparison: '<' | '>'): string | null =>
    row &&
    db
      .prepare(`SELECT 1 ${base} AND ${condition(comparison)} LIMIT 1`)
      .get(params, ...discussionArgs, ...positionArgs(row))
      ? encodeChatCursor(scope, row.order, row.id)
      : null;
  const messages = attachChatDetails(db, conversation, chatMessagesFromRows(db, ref, rows, conversation));
  if (!request.parentId && !options.filter) addSlackThreadSummaries(db, ref, messages);
  return {
    conversation,
    messages,
    total,
    olderCursor: boundary(rows[0], '<'),
    newerCursor: boundary(rows.at(-1), '>'),
    parentImported: discussion?.parentImported ?? true,
    incompleteContext: discussion?.incomplete ?? false,
  };
}

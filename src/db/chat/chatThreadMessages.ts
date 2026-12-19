/** Bounded feed reads. Authorization and interval witnesses use narrow native evidence only. */
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import type {
  ChatThreadExcerpt,
  ChatThreadExcerptsRequest,
  ChatThreadReplies,
  ChatThreadRepliesRequest,
  SourceDiscussionRef,
  ChatScope,
  SourceConversation,
  ChatMessage,
} from '../../shared/web/chat';
import { chatScopeAccounts } from './chatLocalState';
import { CHAT_ADAPTERS } from './adapters/index';
import type { ThreadMember } from './adapters/types';
import {
  chatConversation,
  chatMessagesFromRows,
  chatMessageColumns,
  chatScopeKey,
  conversationKey,
  type MessageRow,
} from './chatConversations';
import { attachChatDetails } from './chatMessageDetails';
import { readStateParams } from '../inbox/recordReadState';
import { decodeChatCursor, encodeChatCursor } from '../_cursor';
type Member = ThreadMember;
function members(
  db: Db,
  scope: ChatScope,
  ref: SourceDiscussionRef,
): { rows: Member[]; root: string; incomplete: boolean } {
  if (
    !chatScopeAccounts(db, scope).some((a) => a.id === ref.accountId && a.source === ref.source) ||
    !CHAT_ADAPTERS[ref.source].discussionSupported
  )
    throw new Error('chat-thread-ineligible');
  return CHAT_ADAPTERS[ref.source].threadMembers(db, ref);
}
const compare = (ref: SourceDiscussionRef, a: Member, b: Member): number =>
  CHAT_ADAPTERS[ref.source].threadCompareOrder(a, b) || Buffer.compare(Buffer.from(a.id), Buffer.from(b.id));
function partition(db: Db, scope: ChatScope, ref: SourceDiscussionRef) {
  const held = members(db, scope, ref),
    original = held.rows.find((m) => m.native === held.root) ?? null;
  const replies = held.rows.filter((m) => m.native !== held.root).sort((a, b) => compare(ref, a, b));
  const latest = replies.slice(-2),
    middle = replies.slice(0, Math.max(0, replies.length - 2));
  const key = JSON.stringify([chatScopeKey(scope), ref.source, ref.accountId, ref.nativeConversationId, ref.parentId]);
  const generation = createHash('sha256')
    .update(
      JSON.stringify([
        key,
        held.root,
        held.rows
          .slice()
          .sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id)))
          .map((m) => [m.id, m.revision, m.order]),
      ]),
    )
    .digest('base64url');
  return { ...held, original, replies, latest, middle, generation, key };
}
/** Invocation-local metadata reuse, no hidden bodies. */
function hydrate(
  db: Db,
  ref: SourceDiscussionRef,
  ids: string[],
  now: number,
  cache: Map<string, SourceConversation>,
): ChatMessage[] {
  if (!ids.length) return [];
  const key = conversationKey(ref);
  let conversation = cache.get(key);
  if (!conversation) {
    conversation = chatConversation(db, ref, now);
    cache.set(key, conversation);
  }
  const adapter = CHAT_ADAPTERS[ref.source],
    table = adapter.table,
    native = adapter.conversation;
  const rows = db
    .prepare(
      `SELECT ${chatMessageColumns(ref.source)} FROM ${table} m JOIN source_records r ON r.id=m.record_id AND r.state='live'
    WHERE m.account_id=@account AND m.${native}=@conversation AND m.record_id IN (SELECT value FROM json_each(@ids))`,
    )
    .all({
      ...readStateParams(ref.accountId, now),
      conversation: ref.nativeConversationId,
      ids: JSON.stringify(ids),
    }) as MessageRow[];
  const messages = attachChatDetails(db, conversation, chatMessagesFromRows(db, ref, rows, conversation));
  const byId = new Map(messages.map((m) => [m.id, m]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}
export function readChatThreadExcerpts(
  db: Db,
  request: ChatThreadExcerptsRequest,
  now = Date.now(),
): ChatThreadExcerpt[] {
  const refs = request.discussions;
  if (
    !refs.length ||
    refs.length > 16 ||
    new Set(refs.map((r) => JSON.stringify([r.source, r.accountId, r.nativeConversationId, r.parentId]))).size !==
      refs.length
  )
    throw new Error('invalid-chat-limit');
  const cache = new Map<string, SourceConversation>();
  return refs.map((discussion) => {
    const p = partition(db, request.scope, discussion),
      ids = [...(p.original ? [p.original.id] : []), ...p.latest.map((m) => m.id)];
    const messages = hydrate(db, discussion, ids, now, cache);
    return {
      discussion,
      original: p.original ? (messages.find((m) => m.id === p.original!.id) ?? null) : null,
      latest: messages.filter((m) => m.id !== p.original?.id),
      hidden: p.middle.length,
      replies: p.replies.length,
      generation: p.generation,
      incomplete: p.incomplete,
    };
  });
}
export function readChatThreadReplies(db: Db, request: ChatThreadRepliesRequest, now = Date.now()): ChatThreadReplies {
  const p = partition(db, request.scope, request.discussion),
    limit = request.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('invalid-chat-limit');
  if (request.excerptGeneration !== p.generation) throw new Error('chat-thread-stale');
  const cursorScope = `thread-middle-v1:${p.key}:${p.generation}`,
    cursor = request.cursor ? decodeChatCursor(request.cursor, cursorScope) : null;
  if (cursor && !p.middle.some((m) => m.id === cursor.id && m.order === cursor.order))
    throw new Error('invalid-chat-cursor');
  const end = cursor ? p.middle.findIndex((m) => m.id === cursor.id) : p.middle.length;
  const start = Math.max(0, end - limit),
    rows = p.middle.slice(start, end);
  return {
    messages: hydrate(
      db,
      request.discussion,
      rows.map((m) => m.id),
      now,
      new Map(),
    ),
    total: p.middle.length,
    olderCursor: start > 0 ? encodeChatCursor(cursorScope, rows[0]!.order, rows[0]!.id) : null,
  };
}

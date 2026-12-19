/** Imported discussions plus local choices. Counts never hydrate discussion rows. */
import type { Db } from '../index';
import type {
  ChatPageRequest,
  ChatThreadCountRequest,
  ChatThreadPage,
  ChatThread,
  SourceConversation,
  SourceConversationRef,
  ChatSource,
  ThreadReason,
} from '../../shared/web/chat';
import { chatScopeAccounts } from './chatLocalState';
import { chatConversation, chatScopeKey, conversationKey } from './chatConversations';
import { decodeChatCursor, encodeChatCursor } from '../_cursor';
import { cleanText } from '../source/inspectionHelpers';
import { readStateParams } from '../inbox/recordReadState';
import { CHAT_ADAPTERS } from './adapters/index';

/** Native root SQL stays exported for the read-plan and discussion tests. */
export { slackRelevantRoots } from './adapters/slack';
export { imessageRoots } from './adapters/imessage';

/** Roots per unread-count statement: bounds the bound JSON and each statement's work. */
const UNREAD_COUNT_BATCH = 200;

/**
 * The Threads feed's size, or with `unreadReplies` the number of its destinations whose feed `unread` is above
 * zero: the same roots (`threadRoots`), native root (`discussionRoot`) and detail SQL as `listChatThreads`, counted
 * in SQL without the parent preview, follow or subscription columns. A source without discussions (WhatsApp) issues
 * no statement.
 */
export function countChatThreads(db: Db, request: ChatThreadCountRequest, now = Date.now()): number {
  let total = 0;
  for (const a of chatScopeAccounts(db, request.scope)) {
    const adapter = CHAT_ADAPTERS[a.source];
    const sql = adapter.threadCountSql;
    if (!sql) continue;
    if (!request.unreadReplies) {
      total += db.prepare(sql).pluck().get({ account: a.id }) as number;
      continue;
    }
    const roots = adapter.threadRoots(db, a.id);
    for (let i = 0; i < roots.length; i += UNREAD_COUNT_BATCH)
      total += unreadRootCount(
        db,
        a.source,
        a.id,
        roots.slice(i, i + UNREAD_COUNT_BATCH).map((r) => ({
          native: r.nativeConversationId,
          parentId: r.parentId,
          root: adapter.discussionRoot(
            db,
            { source: a.source, accountId: a.id, nativeConversationId: r.nativeConversationId },
            r.parentId,
          ),
          members: r.members ?? [],
        })),
        now,
      );
  }
  return total;
}

/** SQLite's BINARY tie order is UTF-8 byte order, including non-ASCII native keys. */
const compareKeys = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
interface Root extends SourceConversationRef {
  parentId: string;
  newest: number;
  key: string;
  /** iMessage: the live member record ids. */
  members?: string[];
}
const live = (alias: string): string => `JOIN source_records live ON live.id=${alias}.record_id AND live.state='live'`;
interface PageFacts {
  /** `[preview]` when the parent is held, null when it is not imported. */
  parent: string | null;
  followed: number | null;
  rootFollowed: number | null;
  subscribed: number | null;
  /** `[replies, unread]`. */
  detail: string;
  /** `[mention, broadcastMask, replied, authored]`, or null for a follow-only source. */
  reasons: string | null;
}
/**
 * The page's roots of one account, in one statement: each parent's preview,
 * the local follow choice (iMessage also the resolved root's), Slack's
 * subscription, and the replies and unread count of its held members (Slack:
 * the parent and its replies; iMessage: the members and the resolved root).
 */
type FactRoots = ReadonlyArray<{ native: string; parentId: string; root: string; members: string[] }>;
/** The facts statements' bindings: each root is `j.value` = `[native, parentId, root, members]`. */
const factParams = (source: ChatSource, accountId: string, roots: FactRoots, now: number) => ({
  ...readStateParams(accountId, now),
  source,
  roots: JSON.stringify(roots.map((r) => [r.native, r.parentId, r.root, r.members])),
});
/** How many of one account's roots the feed shows with `unread` above zero: the page's own detail SQL, counted. */
function unreadRootCount(db: Db, source: ChatSource, accountId: string, roots: FactRoots, now: number): number {
  const row = db
    .prepare(`SELECT count(*) n FROM json_each(@roots) j WHERE (${CHAT_ADAPTERS[source].threadPageDetailSql})->>1 > 0`)
    .get(factParams(source, accountId, roots, now)) as { n: number };
  return row.n;
}
function pageFacts(db: Db, source: ChatSource, accountId: string, roots: FactRoots, now: number): PageFacts[] {
  const adapter = CHAT_ADAPTERS[source];
  const table = adapter.table,
    native = adapter.conversation,
    id = adapter.native;
  const follow = (parent: string) =>
    `(SELECT followed FROM chat_follow_overrides WHERE account_id=@account AND source=@source AND conversation_id=j.value->>0 AND parent_id=${parent})`;
  return db
    .prepare(
      `SELECT (SELECT json_array(substr(p.normalized_preview,1,4096)) FROM ${table} p ${live('p')}
    WHERE p.account_id=@account AND p.${native}=j.value->>0 AND p.${id}=j.value->>2${adapter.threadPageSystemSql}) parent,
  ${follow('j.value->>1')} followed,${follow('j.value->>2')} rootFollowed,${adapter.threadPageSubscribedSql} subscribed,${adapter.threadPageDetailSql} detail,
  ${adapter.threadPageReasonsSql} reasons
  FROM json_each(@roots) j ORDER BY j.key`,
    )
    .all(factParams(source, accountId, roots, now)) as PageFacts[];
}

/** A listed root's reasons, in display order (followed, mention, broadcasts, replied, authored). */
function threadReasons(followed: boolean, facts: string | null): ThreadReason[] {
  const reasons: ThreadReason[] = followed ? ['followed'] : [];
  if (facts === null) return reasons;
  const [mention, mask, replied, authored] = JSON.parse(facts) as [number, number, number, number];
  if (mention) reasons.push('mention');
  if (mask & 1) reasons.push('broadcast-channel');
  if (mask & 2) reasons.push('broadcast-here');
  if (mask & 4) reasons.push('broadcast-everyone');
  if (replied) reasons.push('replied');
  if (authored) reasons.push('authored');
  return reasons;
}

export function listChatThreads(db: Db, request: ChatPageRequest, now = Date.now()): ChatThreadPage {
  const scope = `relevant-threads-v1:${chatScopeKey(request.scope)}`,
    limit = request.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('invalid-chat-limit');
  const cursor = request.cursor ? decodeChatCursor(request.cursor, scope) : null;
  if (cursor && !Number.isSafeInteger(Number(cursor.order))) throw new Error('invalid-chat-cursor');
  const candidates: Root[] = [];
  for (const a of chatScopeAccounts(db, request.scope)) {
    for (const r of CHAT_ADAPTERS[a.source].threadRoots(db, a.id))
      candidates.push({
        ...r,
        source: a.source,
        accountId: a.id,
        key: JSON.stringify([a.source, a.id, r.nativeConversationId, r.parentId]),
      });
  }
  candidates.sort((a, b) => b.newest - a.newest || compareKeys(b.key, a.key));
  const rows = candidates
    .filter(
      (r) =>
        !cursor ||
        r.newest < Number(cursor.order) ||
        (r.newest === Number(cursor.order) && compareKeys(r.key, cursor.id) < 0),
    )
    .slice(0, limit + 1);
  const page = rows.slice(0, limit);
  const coverage = [...new Set(page.map((r) => r.source))].flatMap((source) => CHAT_ADAPTERS[source].coverage(db, now));
  // Each listed root's native root, then one facts statement per account.
  const roots = page.map((r) => CHAT_ADAPTERS[r.source].discussionRoot(db, r, r.parentId));
  const facts = new Map<Root, PageFacts>();
  for (const accountId of new Set(page.map((r) => r.accountId))) {
    const own = page.flatMap((r, i) => (r.accountId === accountId ? [{ r, root: roots[i]! }] : []));
    const read = pageFacts(
      db,
      own[0]!.r.source,
      accountId,
      own.map(({ r, root }) => ({
        native: r.nativeConversationId,
        parentId: r.parentId,
        root,
        members: r.members ?? [],
      })),
      now,
    );
    own.forEach(({ r }, i) => facts.set(r, read[i]!));
  }
  const conversations = new Map<string, SourceConversation>();
  const items = page.map((r, i): ChatThread => {
    const ref: SourceConversationRef = {
      source: r.source,
      accountId: r.accountId,
      nativeConversationId: r.nativeConversationId,
    };
    const key = conversationKey(ref);
    let conversation = conversations.get(key);
    if (!conversation) {
      conversation = chatConversation(db, ref, now, coverage.find((s) => s.accountId === ref.accountId) ?? null);
      conversations.set(key, conversation);
    }
    const fact = facts.get(r)!;
    const [replies, unread] = JSON.parse(fact.detail) as [number, number];
    const parent = fact.parent === null ? undefined : (JSON.parse(fact.parent) as [string | null])[0];
    const choice = (value: number | null): boolean | null => (value === null ? null : value === 1);
    const local = choice(fact.followed) ?? choice(fact.rootFollowed);
    return {
      ...ref,
      parentId: roots[i]!,
      ...(CHAT_ADAPTERS[r.source].threadFollowTarget ? { followTargetId: r.parentId } : {}),
      conversation,
      newest: r.newest,
      replies,
      unread,
      followed: local ?? !!fact.subscribed,
      followState: local === null ? null : local ? 'followed' : 'unfollowed',
      reasons: threadReasons(local === true, fact.reasons),
      parentImported: fact.parent !== null,
      preview: cleanText(parent ?? 'Parent not imported'),
    };
  });
  return {
    items,
    mentionCoverage: chatScopeAccounts(db, request.scope).flatMap((a) => {
      const coverage = CHAT_ADAPTERS[a.source].threadMentionCoverage(db, a.id);
      return coverage ? [coverage] : [];
    }),
    total: candidates.length,
    nextCursor:
      rows.length > limit ? encodeChatCursor(scope, String(rows[limit - 1]!.newest), rows[limit - 1]!.key) : null,
  };
}

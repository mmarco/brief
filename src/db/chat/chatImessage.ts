import type { Db } from '../index';
import type { SourceConversationRef } from '../../shared/web/chat';
export const IMESSAGE_CHAT = {
  table: 'imessage_messages',
  conversation: 'chat_guid',
  native: 'guid',
  order: 'timestamp',
  parent: 'coalesce(m.thread_originator_guid,m.reply_to_guid)',
  deleted: '0',
} as const;
export const IMESSAGE_ANCESTRY_LIMIT = 100;
/** Walk only native evidence in this chat. Missing ancestors, cycles and depth stops remain explicit. */
export function imessageDiscussionRoot(
  db: Db,
  ref: SourceConversationRef,
  nativeId: string,
): { root: string; parentImported: boolean; incomplete: boolean } {
  const seen = new Set<string>();
  let root = nativeId;
  const lookup = db.prepare(
    'SELECT reply_to_guid reply,thread_originator_guid origin FROM imessage_messages WHERE account_id=? AND chat_guid=? AND guid=?',
  );
  for (let depth = 0; depth < IMESSAGE_ANCESTRY_LIMIT; depth++) {
    if (seen.has(root)) return { root: nativeId, parentImported: true, incomplete: true };
    seen.add(root);
    const row = lookup.get(ref.accountId, ref.nativeConversationId, root) as
      { reply: string | null; origin: string | null } | undefined;
    if (!row) return { root, parentImported: false, incomplete: true };
    const next = row.origin && row.origin !== root ? row.origin : row.reply;
    if (!next || next === root) return { root, parentImported: true, incomplete: next === root };
    root = next;
  }
  return { root, parentImported: !!lookup.get(ref.accountId, ref.nativeConversationId, root), incomplete: true };
}
export function imessageDiscussion(
  db: Db,
  ref: SourceConversationRef,
  parentId: string,
): { clause: string; args: Array<string | number>; parentImported: boolean; incomplete: boolean } {
  const result = imessageDiscussionRoot(db, ref, parentId);
  // UNION deduplicates the native GUIDs, and the bounded depth prevents malformed graphs looping.
  const clause = `m.guid IN (WITH RECURSIVE held(guid,depth) AS (
    SELECT ?,0 UNION SELECT child.guid,held.depth+1 FROM imessage_messages child JOIN held ON child.reply_to_guid=held.guid OR child.thread_originator_guid=held.guid
    WHERE child.account_id=? AND child.chat_guid=? AND held.depth<? AND child.guid<>held.guid
  ) SELECT DISTINCT guid FROM held)`;
  return {
    clause,
    args: [result.root, ref.accountId, ref.nativeConversationId, IMESSAGE_ANCESTRY_LIMIT],
    parentImported: result.parentImported,
    incomplete: result.incomplete,
  };
}

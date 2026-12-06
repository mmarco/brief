import type { Db } from '../index';
import type { InboxChatHistoryRequest, InboxChatHistory } from '../../shared/web/inboxConversations';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import { resolveInboxConversationTarget } from './inboxConversations';
import { readHeldChatHistory } from './heldThreadHistory';
import { requireSource } from '../../source/contract';
export function readInboxChatHistory(db: Db, request: InboxChatHistoryRequest, now = Date.now()): InboxChatHistory {
  requireSource(INBOX_SCHEMA.chatHistory.safeParse(request).success, 'invalid-inbox-history');
  return db.transaction(() => {
    const { limit, cursor, direction, aroundId, parentId, ids, ...selection } = request;
    const target = resolveInboxConversationTarget(db, selection, now);
    requireSource(target, 'inbox-target-missing');
    return readHeldChatHistory(
      db,
      target,
      {
        limit,
        ...(cursor ? { cursor } : {}),
        ...(direction ? { direction } : {}),
        ...(aroundId ? { aroundId } : {}),
        ...(parentId ? { parentId } : {}),
        ...(ids ? { ids } : {}),
      },
      now,
    );
  })();
}

/**
 * Exact-message stars' reader reads (src/db/readerReads.ts; complete-uat-ws03-chat-threads-stars D5): the Star
 * control's states, batched per frame at most 50 ids, and one Starred conversation's starred messages, a page of at
 * most 50 read on demand. Both are pure forwards in the IPC contract; main runs no display SQL for stars.
 */
import type { Db } from '../index';
import { page, type ReaderReads } from '../readerReads';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import { messageStarStates } from './messageStars';
import { inboxStarredMessages } from '../inbox/inboxStarred';

export const starReads = {
  messageStarStates: page((db: Db, recordIds: string[]) => messageStarStates(db, recordIds)),
  // Drops the optional `now`, so the reader answers on its own clock.
  inboxStarredMessages: page((db: Db, ref: InboxConversationRef, cursor?: string) =>
    inboxStarredMessages(db, ref, cursor),
  ),
} satisfies ReaderReads;

import type { Db } from '../index.js';
import { stmt } from '../statements.js';
import { chatNativeRecord, chatRecordTarget } from '../chat/chatTargets.js';
import { readChatHistory, readSelectedChatMessages } from '../chat/chatConversations.js';
import { getSourceConnection } from '../source/sourceAccounts.js';
import type { ContactSlackThread, ContactSlackThreadRequest } from '../../shared/web/contactSlackThread.js';
import { resolveContactId } from './contactClustering.js';
import { contactExchangeRecordSql, contactHasRecord } from './contactRelations.js';

/** An eligible record opens its exact Slack discussion with the same scope as the Contact timeline. */
export function readContactSlackThread(db: Db, request: ContactSlackThreadRequest): ContactSlackThread | null {
  return db.transaction(() => {
    const contactId = resolveContactId(db, request.contactId);
    if (!contactHasRecord(db, contactId, request.recordId, 'exchanges')) return null;
    const target = chatRecordTarget(db, request.recordId);
    if (target?.conversation.source !== 'slack') return null;
    const conversation = target.conversation;
    const generation = getSourceConnection(db, conversation.accountId).generation;
    if (request.generation !== undefined && request.generation !== generation) return null;
    const native = stmt(db, 'SELECT ts FROM slack_messages WHERE record_id=?').pluck().get(request.recordId) as string;
    const parentId = target.parentId ?? native;
    const originalId = chatNativeRecord(db, conversation, parentId);
    const original =
      originalId && contactHasRecord(db, contactId, originalId, 'exchanges')
        ? (readSelectedChatMessages(db, conversation, [originalId], Date.now(), { withoutSlackSummary: true })[0] ??
          null)
        : null;
    const history = readChatHistory(
      db,
      {
        conversation,
        parentId,
        limit: request.limit,
        ...(request.cursor ? { cursor: request.cursor } : {}),
        ...(request.direction ? { direction: request.direction } : {}),
        ...(!request.cursor && target.parentId ? { aroundId: request.recordId } : {}),
      },
      undefined,
      {
        excludeSlackSystem: true,
        excludeOriginal: true,
        filter: {
          where: contactExchangeRecordSql(db, 'm.record_id', '@contactId'),
          params: { contactId, contactGeneration: generation },
        },
      },
    );
    history.parentImported = original !== null;
    history.incompleteContext ||= original === null;
    return {
      discussion: { ...conversation, parentId },
      generation,
      history,
      original,
      focusedRecordId: request.recordId,
    };
  })();
}

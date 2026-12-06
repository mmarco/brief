import { readHeldEmailHistory } from './heldThreadHistory';
import type { Db } from '../index';
import type {
  InboxEmailHistoryRequest,
  InboxEmailHistory,
  InboxTargetRequest,
} from '../../shared/web/inboxConversations';
import { INBOX_SCHEMA } from '../../shared/web/ipc/inboxSchema';
import { resolveInboxConversationTarget } from './inboxConversations';
import { inspectContent } from '../source/sourceInspection';
import { requireSource } from '../../source/contract';
import type { InspectionDetail } from '../../shared/web/sourceInspection';
/** Selected/context detail authorization stays separate from legacy Inbox eligibility. */
export function inboxContextDetail(db: Db, request: InboxTargetRequest): InspectionDetail | null {
  const target = resolveInboxConversationTarget(db, request);
  return target ? inspectContent(db, request.recordId) : null;
}
export function readInboxEmailHistory(db: Db, request: InboxEmailHistoryRequest, now = Date.now()): InboxEmailHistory {
  requireSource(INBOX_SCHEMA.emailHistory.safeParse(request).success, 'invalid-inbox-history');
  return db.transaction(() => {
    const { limit, cursor, direction, ids, ...selection } = request;
    const target = resolveInboxConversationTarget(db, selection, now);
    requireSource(target, 'inbox-target-missing');
    return readHeldEmailHistory(
      db,
      target,
      { limit, ...(cursor ? { cursor } : {}), ...(direction ? { direction } : {}), ...(ids ? { ids } : {}) },
      now,
    );
  })();
}

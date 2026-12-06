/**
 * The Contact page's email pane (native-email-rendering D11): an email in a Contact's conversation opens as its held
 * thread, in the same reader as Inbox's reading pane. Authority is the Contact's history: the opened email must be in
 * it now, and every read names that email, so the pane reads only threads the Contact's conversation reaches. The
 * thread itself is not bound to Inbox membership (an archived email opens too), as Ask's thread pane is not.
 */
import type { Db } from '../index';
import type { ContactEmailThreadTarget, ThreadEmailWindow } from '../../shared/web/askThreadReader';
import type { InboxEmailHistory } from '../../shared/web/inboxConversations';
import type { InspectionDetail } from '../../shared/web/sourceInspection';
import { getSourceRecord } from '../source/sourceRecords';
import { isContentBrowsable } from '../source/sourceLifecycle';
import { visibleInboxAccounts } from '../inbox/inboxMembership';
import { heldThreadTarget, readHeldEmailHistory } from '../inbox/heldThreadHistory';
import { inboxConversationKey, inboxConversationOfRecord } from '../inbox/inboxConversations';
import { inspectContent } from '../source/sourceInspection';
import { contactExchangeRecordSql, contactHasRecord, type ContactHistoryScope } from './contactRelations';
import { resolveContactId } from './contactClustering';
import { getSourceConnection } from '../source/sourceAccounts';

const MAIL = new Set(['gmail', 'apple-mail', 'outlook-mail']);
const emailFilter = (db: Db, contactId: string, generation: number) => ({
  where: contactExchangeRecordSql(db, 'm.record_id', '@contactId'),
  params: { contactId: resolveContactId(db, contactId), generation },
});

export interface ContactEmailSelection {
  contactId: string;
  /** The email the Contact's conversation opened. */
  recordId: string;
  scope?: ContactHistoryScope | undefined;
  generation?: number | undefined;
}

/** The held thread of a live email in the Contact's history, selected on that email; null otherwise. */
export function contactEmailThread(db: Db, selection: ContactEmailSelection): ContactEmailThreadTarget | null {
  return db.transaction(() => {
    const { contactId, recordId } = selection;
    if (!contactHasRecord(db, contactId, recordId, selection.scope)) return null;
    const record = getSourceRecord(db, recordId);
    if (!record || record.state !== 'live' || !MAIL.has(record.kind) || !isContentBrowsable(db, record)) return null;
    if (!visibleInboxAccounts(db).some((a) => a.id === record.account_id && a.source === record.kind)) return null;
    if (selection.scope !== 'exchanges') return heldThreadTarget(db, recordId, recordId);
    const generation = getSourceConnection(db, record.account_id).generation;
    if (selection.generation !== undefined && selection.generation !== generation) return null;
    const target = heldThreadTarget(db, recordId, recordId, emailFilter(db, contactId, generation));
    return target ? { ...target, generation } : null;
  })();
}

/** A window of the opened email's thread history; empty once the email is no longer in the Contact's history. */
export function readContactEmailHistory(db: Db, request: ContactEmailSelection & ThreadEmailWindow): InboxEmailHistory {
  return db.transaction(() => {
    const target = contactEmailThread(db, request);
    if (!target) return { rows: [], total: 0, olderCursor: null, newerCursor: null };
    const filter = target.generation === undefined ? undefined : emailFilter(db, request.contactId, target.generation);
    return readHeldEmailHistory(db, target, request, undefined, filter);
  })();
}

/** One message of the opened email's thread: the opened email or another message of the same conversation. */
export function inspectContactEmail(
  db: Db,
  request: ContactEmailSelection & { messageId: string },
): InspectionDetail | null {
  return db.transaction(() => {
    const target = contactEmailThread(db, request);
    if (!target) return null;
    if (request.scope === 'exchanges' && !contactHasRecord(db, request.contactId, request.messageId, request.scope))
      return null;
    const message = inboxConversationOfRecord(db, request.messageId);
    if (!message || inboxConversationKey(message) !== inboxConversationKey(target.conversation)) return null;
    return inspectContent(db, request.messageId);
  })();
}

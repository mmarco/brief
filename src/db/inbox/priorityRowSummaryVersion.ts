import type { Db } from '../index';
import type { InboxConversationRow } from '../../shared/web/inboxConversations';
import { getSourceRecord } from '../source/sourceRecords';
import { readProvenancedRetrievalSource } from '../source/sourceRetrieval';
import { isPriorityMatchCandidate } from './priorityAnswers';
import { prioritySummaryBody, prioritySummaryVersion } from './priorityRowSummaryBody';

/** The version of an authorized held row. The background input reader checks body eligibility. */
export function priorityRowSummaryVersion(db: Db, row: InboxConversationRow, now: number): string | null {
  if (!row.priorityGroup || row.representative.id !== row.targetId) return null;
  const record = getSourceRecord(db, row.targetId);
  if (
    !record ||
    record.state !== 'live' ||
    record.account_id !== row.conversation.accountId ||
    record.kind !== row.conversation.source ||
    !isPriorityMatchCandidate(db, record.account_id, record.id, now)
  )
    return null;
  const current = db
    .prepare(
      `SELECT l.state,v.id version FROM source_record_lifecycle l
      LEFT JOIN source_record_versions v ON v.id=l.current_version_id AND v.record_id=l.record_id
      WHERE l.record_id=?`,
    )
    .get(record.id) as { state: string; version: string | null } | undefined;
  if (current && current.state !== 'current') return null;
  if (current?.version) return current.version;
  const read = readProvenancedRetrievalSource(db, record);
  if (!read || read.sourceStatus.state !== 'current') return null;
  if (prioritySummaryBody(read) === null) return null;
  return prioritySummaryVersion(read);
}

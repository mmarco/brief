import type { Db } from '../index';
import type { InboxConversationRequest, InboxConversationRow } from '../../shared/web/inboxConversations';
import { isPriorityRowSummaryPage, type PriorityRowSummaryInput } from '../../shared/web/priorityRowSummary';
import { getSourceRecord } from '../source/sourceRecords';
import { readProvenancedRetrievalSource } from '../source/sourceRetrieval';
import { isPriorityMatchCandidate } from './priorityAnswers';
import { listInboxConversations } from './inboxConversations';
import { prioritySummaryBody, prioritySummaryVersion } from './priorityRowSummaryBody';

function inputForRow(
  db: Db,
  row: InboxConversationRow,
  priorityId: string,
  now: number,
): PriorityRowSummaryInput | null {
  if (row.priorityGroup?.id !== priorityId || row.representative.id !== row.targetId) return null;
  const id = row.targetId;
  if (!isPriorityMatchCandidate(db, row.conversation.accountId, id, now)) return null;
  const record = getSourceRecord(db, id);
  if (!record || record.account_id !== row.conversation.accountId || record.kind !== row.conversation.source)
    return null;
  const read = readProvenancedRetrievalSource(db, record);
  if (!read || read.sourceStatus.state !== 'current') return null;
  const body = prioritySummaryBody(read);
  return body === null ? null : { id, version: prioritySummaryVersion(read), priorityId, body };
}

export function priorityRowSummaryInputs(
  db: Db,
  request: InboxConversationRequest,
  expectedGeneration: string,
  priorityId: string,
  now = Date.now(),
): PriorityRowSummaryInput[] {
  const page = summaryInputsForPage(db, request, priorityId, now);
  return page.generation === expectedGeneration ? page.rows : [];
}

/** Validate a completed provider batch against the current page, even if its generation changed in flight. */
export function currentPriorityRowSummaryInputs(
  db: Db,
  request: InboxConversationRequest,
  priorityId: string,
  now = Date.now(),
): { generation: string; rows: PriorityRowSummaryInput[] } {
  return summaryInputsForPage(db, request, priorityId, now);
}

function summaryInputsForPage(
  db: Db,
  request: InboxConversationRequest,
  priorityId: string,
  now: number,
): { generation: string; rows: PriorityRowSummaryInput[] } {
  if (!isPriorityRowSummaryPage(request) || !priorityId) return { generation: '', rows: [] };
  const page = listInboxConversations(db, request, now);
  const inputs: PriorityRowSummaryInput[] = [];
  for (const row of page.rows) {
    const input = inputForRow(db, row, priorityId, now);
    if (input) inputs.push(input);
  }
  return { generation: page.generation, rows: inputs };
}

export function getInboxPriorityRowOriginal(
  db: Db,
  request: InboxConversationRequest,
  expectedGeneration: string,
  priorityId: string,
  id: string,
  version: string,
  now = Date.now(),
): string | null {
  if (!isPriorityRowSummaryPage(request) || !priorityId || !id || !version) return null;
  const page = listInboxConversations(db, request, now);
  if (page.generation !== expectedGeneration) return null;
  const row = page.rows.find((candidate) => candidate.targetId === id && candidate.priorityGroup?.id === priorityId);
  if (!row) return null;
  const input = inputForRow(db, row, priorityId, now);
  return input?.version === version ? input.body : null;
}

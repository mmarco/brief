import type { InboxConversationRequest } from './inboxConversations';

/** True only for a waiting page that may request optional row summaries. */
export function isPriorityRowSummaryPage(request: InboxConversationRequest): boolean {
  return (
    request.mode === 'prioritized' &&
    (request.bucket ?? 'attention') === 'attention' &&
    (request.view === undefined || request.view === 'all' || request.view === 'unread') &&
    !request.countsOnly
  );
}

/** One authorized, locally held message prepared for an optional Inbox row subline. */
export interface PriorityRowSummaryInput {
  id: string;
  version: string;
  priorityId: string;
  body: string;
}

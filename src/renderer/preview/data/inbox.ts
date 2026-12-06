/** Inbox and Content lists over the preview's records. */
import type { PreviewHandlers } from '../bridge.js';
import {
  INBOX_GROUP_SOURCES,
  inboxChoiceScope,
  type InboxConversationRow,
} from '../../../shared/web/inboxConversations.js';
import type { InboxAccountCount } from '../../../shared/web/sourceInspection.js';
import { HAS_THREAD_REPLY, INBOX_ROWS, RECORDS } from './records.js';

interface Scope {
  source?: string | undefined;
  accountId?: string | undefined;
  group?: 'email' | 'messaging' | undefined;
  view?: string | undefined;
  unread?: boolean | undefined;
}

function inScope(row: InboxConversationRow, scope: Scope): boolean {
  const { source, accountId } = row.conversation;
  if (scope.source && scope.source !== source) return false;
  if (scope.accountId && scope.accountId !== accountId) return false;
  if (scope.group && !(INBOX_GROUP_SOURCES[scope.group] as readonly string[]).includes(source)) return false;
  if (scope.unread && row.unreadCount === 0) return false;
  if (scope.view === 'threads' && !HAS_THREAD_REPLY.has(row.targetId)) return false;
  if (scope.view === 'starred' && row.stars.length === 0) return false;
  return true;
}

function counts(rows: InboxConversationRow[], unread: boolean): InboxAccountCount[] {
  const byAccount = new Map<string, InboxAccountCount>();
  for (const row of rows) {
    const { source, accountId } = row.conversation;
    const entry = byAccount.get(accountId) ?? { source, accountId, count: 0 };
    entry.count += unread ? row.unreadCount : row.messageCount;
    byAccount.set(accountId, entry);
  }
  return [...byAccount.values()];
}

export const inboxHandlers: PreviewHandlers = {
  listInboxConversations: (scope) => {
    const matching = INBOX_ROWS.filter((row) => inScope(row, scope));
    return {
      rows: matching.slice(0, scope.limit),
      nextCursor: null,
      generation: 'preview',
      conversationCount: matching.length,
      messageCount: matching.reduce((sum, row) => sum + row.messageCount, 0),
      nextChangeAt: null,
    };
  },
  // The done counts and done lists of Needs your attention (add-inbox-priorities D8): the preview's rows are not
  // grouped and none is done, so no group counts a done conversation.
  listPriorityDoneCounts: () => [],
  listPriorityDoneConversations: () => ({
    rows: [],
    nextCursor: null,
    generation: 'preview',
    conversationCount: 0,
    messageCount: 0,
  }),
  inboxAccountCounts: (filter) => counts(INBOX_ROWS, filter?.unread ?? false),
  // Starred (move-unread-starred-to-filters): every starred conversation of the choice, newest first; `unread` keeps
  // those with an unread message.
  inboxStarred: ({ choice, limit, unread }) => {
    const matching = INBOX_ROWS.filter((row) => inScope(row, { ...inboxChoiceScope(choice), view: 'starred', unread }));
    return {
      rows: matching.slice(0, limit ?? 25).map((row) => ({
        ...row,
        origins: row.stars,
        starredMessageCount: 0,
        notSynced: false,
      })),
      nextCursor: null,
      generation: 'preview',
      conversationCount: matching.length,
      messageCount: matching.reduce((sum, row) => sum + row.messageCount, 0),
      unknownSources: [],
    };
  },
  listInspectedContent: ({ source, accountId, limit }) => ({
    rows: RECORDS.filter((r) => r.source === source && (!accountId || r.accountId === accountId))
      .sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
      .slice(0, limit),
    nextCursor: null,
  }),
};

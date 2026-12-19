/** Conversations behind Inbox rows and a person's page: email threads, chat histories and interactions. */
import type { PreviewHandlers } from '../bridge.js';
import type { ChatMessage } from '../../../shared/web/chat.js';
import type { InboxConversationRow } from '../../../shared/web/inboxConversations.js';
import type { InspectionItem } from '../../../shared/web/sourceInspection.js';
import type { ContactInteraction, ContactSourceCounts } from '../../../shared/web/types.js';
import { HOUR, MINUTE } from './cast.js';
import { INBOX_ROWS, RECORDS } from './records.js';

/** Earlier turns of a conversation, oldest first, ending with its newest (the row's) message. */
const EARLIER_TURNS = [
  { mine: true, text: 'Thanks — sending this over now.' },
  { mine: false, text: 'Got it, I’ll take a look this afternoon.' },
  { mine: true, text: 'One more thing: can we keep the old layout as a fallback for a week?' },
  { mine: false, text: 'Yes, that’s easy. I’ll leave a toggle in for now.' },
  { mine: true, text: 'Perfect. Let’s check in on Thursday.' },
];

function rowOf(conversationId: string, accountId: string): InboxConversationRow | undefined {
  return INBOX_ROWS.find(
    (r) => r.conversation.identity.id === conversationId && r.conversation.accountId === accountId,
  );
}

/** The conversation's messages: its newest record last, and made-up earlier turns before it. */
function threadOf(row: InboxConversationRow): InspectionItem[] {
  const newest = row.representative;
  const earlier = Math.min(row.messageCount - 1, EARLIER_TURNS.length);
  const turns = EARLIER_TURNS.slice(EARLIER_TURNS.length - earlier).map((turn, i): InspectionItem => ({
    ...newest,
    id: `${newest.id}-earlier-${i}`,
    preview: turn.text,
    timestamp: (newest.timestamp ?? 0) - (earlier - i) * (newest.source === 'gmail' ? 5 * HOUR : 4 * MINUTE),
    unread: false,
    direction: turn.mine ? 'outgoing' : 'incoming',
    ...(newest.source === 'gmail' && { from: turn.mine ? 'Me' : (newest.from ?? null) }),
    // The user's own message names who it went to (RowPerson.to).
    who: newest.who ? { ...newest.who, to: turn.mine } : null,
  }));
  return [...turns, newest];
}

/** Any message the preview shows: a record, or an earlier turn of its conversation. */
export function findMessage(id: string): InspectionItem | undefined {
  return RECORDS.find((r) => r.id === id) ?? INBOX_ROWS.flatMap(threadOf).find((m) => m.id === id);
}

const chatMessage = (row: InboxConversationRow, item: InspectionItem, index: number): ChatMessage => ({
  id: item.id,
  nativeId: item.id,
  conversation: {
    source: row.conversation.source as ChatMessage['conversation']['source'],
    accountId: row.conversation.accountId,
    nativeConversationId: row.conversation.identity.id,
  },
  timestamp: item.timestamp ?? 0,
  order: String(index).padStart(6, '0'),
  direction: item.direction ?? 'incoming',
  context: item.context,
  preview: item.preview,
  bodyMd: item.preview,
  abbreviated: false,
  deleted: false,
  unread: item.unread ?? false,
  who: item.who ?? null,
  parentId: null,
  replyCount: null,
  detail: null,
});

function interaction(item: InspectionItem, contactId: string): ContactInteraction | null {
  if (
    item.accountId === null ||
    item.source === 'obsidian' ||
    item.source === 'google-drive' ||
    item.source === 'teams'
  )
    return null;
  const outgoing = item.direction === 'outgoing';
  return {
    recordId: item.id,
    accountId: item.accountId,
    source: item.source,
    timestamp: item.timestamp,
    allDay: false,
    title: item.title,
    preview: item.preview,
    parties: [],
    sender:
      outgoing || item.who?.to
        ? { kind: 'self', name: 'Me', identity: null }
        : {
            kind: item.who?.contact?.id === contactId ? 'contact' : 'other',
            name: item.who?.name ?? null,
            identity: item.who?.identity ?? null,
          },
    excerpt: item.preview,
    excerptTruncated: false,
    bodyStatus: 'ok',
    // The preview stands in for the stored plain-text body.
    bodyFormat: 'text',
    conversation:
      item.source === 'imessage' || item.source === 'slack'
        ? { key: item.id, name: item.label ?? item.title ?? '', kind: 'direct', memberCount: 2 }
        : null,
    event: null,
    attachments: { coverage: 'complete', attachments: [] },
  };
}

const involving = (contactId: string): InspectionItem[] =>
  RECORDS.filter((r) => r.who?.contact?.id === contactId).flatMap((r) => {
    const row = INBOX_ROWS.find((x) => x.targetId === r.id);
    return row ? threadOf(row) : [r];
  });

export const threadHandlers: PreviewHandlers = {
  inboxEmailHistory: ({ recordId, conversation }) => {
    const row = conversation
      ? rowOf(conversation.identity.id, conversation.accountId)
      : INBOX_ROWS.find((r) => r.targetId === recordId);
    const rows = row ? threadOf(row) : [];
    return { rows, total: rows.length, olderCursor: null, newerCursor: null };
  },
  inboxChatHistory: ({ recordId, conversation }) => {
    const row =
      (conversation && rowOf(conversation.identity.id, conversation.accountId)) ??
      INBOX_ROWS.find((r) => r.targetId === recordId);
    if (!row) throw new Error('preview: no such conversation');
    const messages = threadOf(row).map((item, i) => chatMessage(row, item, i));
    const newest = row.representative;
    return {
      history: {
        conversation: {
          source: row.conversation.source as ChatMessage['conversation']['source'],
          accountId: row.conversation.accountId,
          nativeConversationId: row.conversation.identity.id,
          label: newest.label ?? newest.who?.name ?? 'Conversation',
          kind: newest.source === 'slack' ? 'channel' : 'direct',
          newest: newest.timestamp,
          count: messages.length,
          unread: row.unreadCount,
          archived: false,
          selected: true,
          unavailable: false,
          enabled: true,
          coverage: null,
          ...(newest.source === 'imessage' && { imessageService: 'imessage' as const }),
        },
        messages,
        olderCursor: null,
        newerCursor: null,
        total: messages.length,
        parentImported: true,
        incompleteContext: false,
      },
      discussion: null,
      anchorId: recordId,
      replies: {},
    };
  },
  chatFavoriteState: () => false,
  listContactInteractions: (contactId, { limit }) => ({
    items: involving(contactId)
      .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
      .flatMap((item) => interaction(item, contactId) ?? [])
      .slice(-limit),
    nextCursor: null,
  }),
  listContactUpcomingEvents: () => ({ items: [], nextCursor: null }),
  getContactSourceCounts: (contactId) => {
    const counts: ContactSourceCounts = {};
    for (const item of involving(contactId)) {
      const entry = interaction(item, contactId);
      if (entry) counts[entry.source] = (counts[entry.source] ?? 0) + 1;
    }
    return counts;
  },
};

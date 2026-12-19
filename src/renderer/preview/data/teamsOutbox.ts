import type { PreviewHandlers } from '../bridge';
import type { ChatDraft } from '../../../shared/web/chat';
import type { InboxOutboxRow } from '../../../shared/web/inboxConversations';
import type { TeamsMessage, TeamsView } from '../../../shared/web/teamsView';

export type TeamsOutboxPreviewKind = 'uncertain' | 'not-sent' | 'sent';
const morning = new Date().setHours(10, 27, 0, 0);
const account = 'preview-teams';

/**
 * A Teams draft or sent message as the ordinary Drafts and Sent row it is (unify-teams-shared-surfaces 5.6): a local
 * chat draft by its draft id, a sent message by its record and conversation.
 */
const outboxRow = (
  id: string,
  kind: 'local-draft' | 'sent',
  native: string,
  timestamp: number,
  to: string,
  excerpt: string,
): InboxOutboxRow => ({
  id: kind === 'sent' ? `record:${id}` : `draft:${id}`,
  source: 'teams',
  kind,
  accountId: account,
  recordId: kind === 'sent' ? id : null,
  draftId: kind === 'sent' ? null : id,
  timestamp,
  to,
  excerpt,
  subject: null,
  conversation:
    kind === 'sent' ? { source: 'teams', accountId: account, identity: { kind: 'native', id: native } } : null,
});
const message = (id: string, author: string, body: string, sentAt: number): TeamsMessage => ({
  id,
  author,
  body,
  sentAt,
  replies: 0,
  files: [],
  reactions: [],
});
const launchDraft = outboxRow(
  'preview-teams-uncertain',
  'local-draft',
  'preview-launch',
  morning,
  'Launch · Thread',
  'Yes, I’ll move it to Thursday morning.',
);
const jonasDraft = outboxRow(
  'preview-teams-not-sent',
  'local-draft',
  'preview-jonas',
  morning - 660000,
  'Jonas Berg',
  'I’ll check the launch guide.',
);
const launchSent = outboxRow(
  'preview-teams-sent',
  'sent',
  'preview-launch',
  morning - 600000,
  'Launch · Thread',
  'I can move the announcement to 9 AM.',
);
const groupSent = outboxRow(
  'preview-group-sent',
  'sent',
  'preview-group',
  morning - 720000,
  'Maya & Jonas',
  'Thanks! I’ll send the updated invite.',
);
const launchMessages = [
  message(
    'preview-post',
    'Maya Chen',
    'Can we move the launch to Thursday? Support needs one more day to finish the guide.',
    morning - 1140000,
  ),
  message('preview-reply', 'Maya Chen', '@Alex, can you also update the calendar invite?', morning - 180000),
];
const jonasMessages = [
  message('preview-jonas-message', 'Jonas Berg', 'Can you check the guide before I send it?', morning - 1020000),
];

/** A Teams draft row as the chat draft it opens: the destination's composer in the shared Drafts reader. */
const chatDraft = (row: InboxOutboxRow, native: string, parentId: string | null): ChatDraft => ({
  id: row.draftId!,
  source: 'teams',
  accountId: account,
  nativeConversationId: native,
  parentId,
  recipients: [],
  body: row.excerpt,
  revision: 1,
  createdAt: row.timestamp,
  updatedAt: row.timestamp,
  files: [],
});
const drafts = [chatDraft(launchDraft, 'preview-launch', 'preview-post'), chatDraft(jonasDraft, 'preview-jonas', null)];

/** Isolated preview responses for the Teams Drafts and Sent reader examples. */
export function teamsOutboxPreviewHandlers(kind: TeamsOutboxPreviewKind): PreviewHandlers {
  const sent = kind === 'sent';
  // The uncertain example's draft row carries the pending mark, as the Drafts read sets it.
  const draftRows = [kind === 'uncertain' ? { ...launchDraft, pending: true as const } : launchDraft, jonasDraft];
  const sentRows = [launchSent, groupSent];
  return {
    inboxDrafts: () => ({ rows: sent ? [] : draftRows, total: sent ? 0 : draftRows.length, next: null }),
    chatDraft: (id) => drafts.find((draft) => draft.id === id) ?? drafts[0]!,
    inboxSent: () => ({ rows: sent ? sentRows : [], total: sent ? sentRows.length : 0, next: null }),
    readTeamsView: ({ conversation }) => {
      const direct = conversation === 'preview-jonas';
      const group = conversation === 'preview-group';
      const messages = direct
        ? jonasMessages
        : group
          ? [message('preview-group-sent', 'You', groupSent.excerpt, groupSent.timestamp)]
          : sent
            ? [launchMessages[0]!, message('preview-teams-sent', 'You', launchSent.excerpt, launchSent.timestamp)]
            : launchMessages;
      const view: TeamsView = {
        accounts: [{ key: account, address: 'alex@northwind.example' }],
        conversations: [
          {
            id: conversation ?? 'preview-launch',
            name: direct ? 'Jonas Berg' : group ? 'Maya & Jonas' : 'Launch',
            kind: direct ? 'direct' : group ? 'group' : 'channel',
          },
        ],
        messages,
        older: false,
        more: false,
        permissions: { send: !(kind === 'not-sent' && direct), owned: [] },
      };
      return view;
    },
    getTeamsDraft: ({ conversation }) => ({
      account,
      conversation,
      root: conversation === 'preview-jonas' ? null : 'preview-post',
      body: conversation === 'preview-jonas' ? jonasDraft.excerpt : launchDraft.excerpt,
      version: 1,
      generation: 1,
      ...(kind === 'uncertain' && conversation === 'preview-launch' ? { pending: true } : {}),
    }),
  };
}

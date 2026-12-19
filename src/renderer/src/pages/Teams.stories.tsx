import { userEvent, waitFor, within } from 'storybook/test';
import { teamsOutboxPreviewHandlers } from '../../preview/data/teamsOutbox';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';
import { CURRENT_SOURCE_STATUS } from '../../../shared/web/sourceLifecycle';
import type { PreviewHandlers } from '../../preview/bridge';
import { teamsMessage } from '../../preview/data/chatExamples';
import { countsByGroup } from '../../../shared/web/searchGroups';
import type { TeamsMessage, TeamsConversation } from '../../../shared/web/teamsView';
import type { InboxConversationRow } from '../../../shared/web/inboxConversations';
const meta = { title: 'Screens/Teams', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;
const account = 'north';
const address = 'alex@northwind.example';
const conversations: TeamsConversation[] = [
  { id: 'c', kind: 'channel', teamId: 'northwind', name: 'Launch', favorite: true },
  { id: 'm', kind: 'meeting', name: 'Design review' },
  { id: 'g', kind: 'group', name: 'Maya & Jonas' },
  { id: 'r', kind: 'channel', name: 'Release testing', teamId: 'northwind', private: true },
  { id: 'd', kind: 'direct', name: 'Jonas Berg' },
].map((row) => ({ ...row, account })) as TeamsConversation[];
const today = new Date();
today.setHours(10, 8, 0, 0);
const sentAt = today.getTime();
function message(id: string, author: string, body: string, offset: number, reactions: string[] = []): TeamsMessage {
  const date = new Date(sentAt);
  date.setMinutes(date.getMinutes() + offset);
  return { id, author, body, sentAt: date.getTime(), files: [], replies: 0, reactions, revision: 1 };
}
const maya = 'Maya Chen',
  berg = 'Jonas Berg',
  lena = 'Lena Ortiz';
const post = {
  ...message('p', maya, 'Can we move the launch to Thursday? Support needs one more day to finish the guide.', 0),
  starred: true,
  replies: 3,
  thread: { held: 3, people: ['You', berg, maya], lastReplyAt: sentAt + 16 * 60000 },
};
const mine = message('a', 'You', 'I can move the announcement to 9 AM.', 9);
const reply = message('b', maya, '@Alex, can you also update the calendar invite?', 16);
const jonas = message('j', berg, 'Thursday works for engineering.', 4);
const file = {
  ...message('f', lena, 'The launch guide is attached.', -1056),
  files: ['Launch guide.pdf'],
  fileIds: ['guide'],
};
const checklist = message('a', 'You', 'I’ve updated the launch checklist. Just waiting on the support guide.', -50);
const channel = [
  message('l', lena, 'The final walkthrough is in the release folder. I’ve added captions to the video.', -1056),
  message('j', berg, 'Tested the new sign-up flow on mobile. All clear here.', -1042),
  { ...checklist, reactions: ['👍', '👍'] },
  post,
];
const direct = [
  message('start', berg, 'I’ve finished testing the sign-up flow. Do you need anything else from me?', -1041),
  message('link', 'You', 'Could you double-check the link in the welcome email?', -1036),
  message('both', berg, 'The link works on both phones. I also checked the password reset email.', -46, ['👍']),
  message('j', berg, 'What time should I join the launch call on Thursday?', 21),
  message('a', 'You', 'Let’s meet at 9 AM. I’ll send the invite.', 24),
];
function history(n: number, conversation?: string, root?: string): TeamsMessage[] {
  if (!conversation) return [];
  if (root)
    return n === 27
      ? [message('b', maya, 'Can we test the tablet layout too?', 4), message('j', berg, 'Yes. I’ll take that one.', 8)]
      : [post, jonas, mine, reply];
  if (n === 28) return [checklist];
  if (n === 27) return [message('j', berg, 'The Android build passed.', -42)];
  if (conversation === 'm') return [file, message('b', maya, 'Please use the final copy of the guide.', -53)];
  if (conversation === 'g')
    return [
      message('b', maya, 'The support guide is ready for review.', 4),
      message('a', 'You', 'Thanks! I’ll send the updated invite.', 7),
      message('j', berg, 'I’ve checked both mobile layouts.', 11, ['👍', '👍']),
    ];
  if (conversation === 'd') return direct;
  return channel;
}
const SHARED_ACCOUNT = 'teams-north';
/** A story conversation as the shared Chat reads answer it. */
function sharedConversation(native: string) {
  const row = conversations.find((c) => c.id === native) ?? conversations[0]!;
  return {
    source: 'teams' as const,
    accountId: SHARED_ACCOUNT,
    nativeConversationId: row.id,
    label: row.name,
    kind:
      row.kind === 'meeting'
        ? ('group' as const)
        : row.kind === 'channel' && row.private
          ? ('private' as const)
          : row.kind,
    ...(row.kind === 'meeting' ? { meeting: true as const } : {}),
    newest: sentAt,
    count: 4,
    unread: 0,
    archived: false,
    selected: true,
    unavailable: false,
    enabled: true,
    coverage: null,
  };
}
/** A story message as the shared Chat reads answer it. */
function sharedMessage(native: string, m: TeamsMessage, root: string | null) {
  const own = m.author === 'You';
  return teamsMessage({
    id: `teams-record-${m.id}`,
    nativeId: m.id,
    conversation: { source: 'teams', accountId: SHARED_ACCOUNT, nativeConversationId: native },
    parentId: root && m.id !== root ? root : null,
    replyCount: m.replies || null,
    timestamp: m.sentAt,
    direction: own ? 'outgoing' : 'incoming',
    bodyMd: m.body,
    preview: m.body,
    author: m.author,
    files: m.files,
  });
}
/** A story conversation as a row of the shared Inbox list, its newest message as the representative. */
function sharedInboxRow(native: string, m: TeamsMessage, root: string | null, unread = false, starred = false) {
  const id = `teams-record-${m.id}`;
  const row: InboxConversationRow = {
    key: `teams:${SHARED_ACCOUNT}:${native}`,
    conversation: { source: 'teams', accountId: SHARED_ACCOUNT, identity: { kind: 'native', id: native } },
    representative: {
      id,
      source: 'teams',
      accountId: SHARED_ACCOUNT,
      title: null,
      preview: m.body,
      timestamp: m.sentAt,
      context: 'work',
      label: sharedConversation(native).label,
      thread: root ? 'reply' : null,
      from: m.author,
      unread,
    },
    targetId: id,
    targetUnread: unread,
    messageCount: 4,
    unreadCount: unread ? 1 : 0,
    stars: starred ? ['brief'] : [],
    starred,
    priorityGroup: null,
  };
  return row;
}
function example(name: string, briefRoute: string, n: number): Story {
  const briefHandlers: PreviewHandlers = {
    chatNavigation: () => ({
      mode: 'brief',
      sources: ['slack', 'teams', 'whatsapp'],
      accountIds: [],
      hiddenAccountIds: [],
    }),
    chatThreads: () => ({ items: [], nextCursor: null, total: 0, mentionCoverage: [] }),
    chatConversations: () => ({ items: [], nextCursor: null, total: 0 }),
    chatFavorites: () => ({
      items: [maya, berg].map((label, i) => ({
        id: String(i),
        label,
        target: { kind: 'contact' as const, contactId: i ? 'preview-contact-jonas' : 'preview-contact-maya' },
        createdAt: null,
        available: true,
      })),
      nextCursor: null,
      total: 2,
    }),
    inboxNavigation: () => ({ choice: { kind: 'all' }, filtersShown: true, filtersRowShown: n === 21, sort: 'newest' }),
    inboxFilterCounts: () => [
      {
        accountId: 'work',
        source: 'outlook-mail',
        all: 12,
        unread: 8,
        threadsWithNewReplies: 2,
        starred: 2,
        drafts: 2,
        sent: 2,
      },
    ],
    listConnectorStatus: () => [
      {
        id: 'outlook-mail',
        status: 'connected',
        accounts: [
          {
            id: 'work',
            key: account,
            label: address,
            count: 14,
            state: 'connected',
            microsoft: { accountType: 'work', tenantDomain: 'northwind.example' },
          },
        ],
      },
    ],
    getTeamsSourceStates: () => [
      {
        accountKey: account,
        state: n === 14 ? 'reconnect-needed' : 'off',
        enabled: n === 14,
        generation: 1,
        lastSuccessAt: null,
        errorCode: null,
        conversationCount: 5,
        messageCount: 8,
        selectedCount: 2,
        completeCount: 0,
        historyReady: true,
      },
    ],
    getTeamsImportSettings: () => ({ selected: ['c', 'd'], windowDays: 180 }),
    getTeamsRecipients: () =>
      n === 25
        ? []
        : [
            { id: 'maya', name: 'Maya Chen' },
            { id: 'jonas', name: 'Jonas Berg' },
          ],
    getTeamsDraft: (target) => ({
      ...target,
      version: 1,
      generation: 1,
      body:
        target.root && [2, 4, 7].includes(n)
          ? 'Yes, I’ll move it to Thursday morning.'
          : n === 25
            ? '@Maya, is this the final version?'
            : n === 23
              ? 'I can move the announcement to 9 AM.'
              : '',
      ...(n === 23 ? { pending: true as const } : {}),
    }),
    // The People views read Teams through the shared Chat reads (unify-teams-shared-surfaces task 4.5).
    chatTeamsLink: (link) => ({
      conversation: { source: 'teams', accountId: SHARED_ACCOUNT, nativeConversationId: link.nativeConversationId },
      messageId: link.message === null ? null : `teams-record-${link.message}`,
      accountKey: account,
    }),
    chatHistory: (request) => {
      const native = request.conversation.nativeConversationId;
      const rows = history(n, native, request.parentId);
      return {
        conversation: sharedConversation(native),
        messages: rows.map((m) => sharedMessage(native, m, request.parentId ?? null)),
        olderCursor: null,
        newerCursor: null,
        total: rows.length,
        parentImported: true,
        incompleteContext: false,
      };
    },
    chatNativeRecord: (_ref, native) => `teams-record-${native}`,
    chatDiscussionState: (ref) => ({ parentId: ref.parentId, followed: true }),
    teamsMessagePermissions: (_account, _conversation, _root, shown) => ({
      send: n !== 27,
      owned: shown.filter((m) => m.id === 'a').map((m) => ({ id: m.id, revision: 1, edit: true, delete: true })),
      ...(n === 26 ? { reactions: [{ id: 'j', revision: 1, choices: ['👍', '❤️'], current: '👍' }] } : {}),
    }),
    readTeamsView: (q) => ({
      hasMessages: true,
      accounts: [{ key: account, address }],
      conversations:
        q.catalog === 'favorites'
          ? []
          : q.catalog === 'recent'
            ? conversations.slice(0, 4)
            : conversations.filter((row) => !q.query || row.name.toLowerCase().includes(q.query.toLowerCase())),
      messages: history(n, q.conversation, q.root),
      older: false,
      more: false,
      permissions: {
        send: n !== 27,
        owned: [{ id: 'a', revision: 1, edit: true, delete: true }],
        mentions: n === 25,
        recipients: true,
        ...(n === 26 ? { reactions: [{ id: 'j', revision: 1, choices: ['👍', '❤️'], current: '👍' }] } : {}),
      },
    }),
    // Teams rows are rows of the one shared Inbox list (unify-teams-shared-surfaces 5.6).
    listInboxConversations: (scope) => {
      const rows = [
        sharedInboxRow('c', reply, 'p', true, true),
        sharedInboxRow('d', direct[3]!, null, false, false),
        ...(n === 22
          ? []
          : [sharedInboxRow('m', message('b', maya, 'The recording is in the meeting chat.', -53), null)]),
      ].filter((row) => scope.view !== 'starred' || row.starred);
      return {
        rows: scope.countsOnly ? [] : rows,
        nextCursor: null,
        generation: 'preview',
        conversationCount: rows.length,
        messageCount: rows.reduce((sum, row) => sum + row.messageCount, 0),
        nextChangeAt: null,
      };
    },
    resolveAskThreadTarget: () => ({
      kind: 'teams',
      target: {
        account,
        conversation: 'c',
        name: 'Launch',
        message: 'a',
        parent: 'p',
        revision: 1,
        messages: [post, jonas, mine, reply],
        conversationRef: { source: 'teams', accountId: 'teams-north', nativeConversationId: 'c' },
        history: [post, jonas, mine, reply].map((m) =>
          teamsMessage({
            id: `teams-record-${m.id}`,
            nativeId: m.id,
            parentId: m.id === 'p' ? null : 'p',
            bodyMd: m.body,
            preview: m.body,
            timestamp: m.sentAt,
            author: m.author,
            conversation: { source: 'teams', accountId: 'teams-north', nativeConversationId: 'c' },
          }),
        ),
        recordId: 'teams-record-a',
      },
    }),
    getPriorityContextSettings: () => ({
      historyEnabled: false,
      includeSentReplies: false,
      modeRevision: 0,
      teamsHistoryEnabled: false,
      teamsIncludeSentReplies: false,
      teamsModeRevision: 0,
    }),
    ...(n === 11
      ? {
          getSetup: () => ({
            status: 'pending' as const,
            checked: ['outlook-mail' as const],
            importWindow: 180,
            updatedAt: 1,
            startedFrom: 'first-run' as const,
          }),
        }
      : {}),
    ...(n === 15
      ? {
          searchCounts: () => ({ ...countsByGroup({ teams: 1 }), indexing: false }),
          search: () => ({
            contacts: [],
            contentStatus: 'ok' as const,
            // A Teams message is an ordinary record of the shared index: one row, opened in its conversation.
            sourceHits: [
              {
                recordId: 'teams-record-p',
                accountId: 'teams-north',
                source: 'teams' as const,
                kind: 'content' as const,
                revision: 1,
                title: null,
                timestamp: sentAt,
                context: 'work' as const,
                bodyStatus: 'ok' as const,
                allDay: false,
                snippet: post.body,
                score: 1,
                matchedBy: 'lexical' as const,
                version: null,
                sourceStatus: CURRENT_SOURCE_STATUS,
                place: { sender: null, where: { kind: 'label' as const, label: 'Launch' }, people: null },
                chatTarget: { nativeConversationId: 'launch', parentId: null },
              },
            ],
          }),
        }
      : {}),
    ...(n === 23
      ? teamsOutboxPreviewHandlers('uncertain')
      : n === 30
        ? teamsOutboxPreviewHandlers('not-sent')
        : n === 31
          ? teamsOutboxPreviewHandlers('sent')
          : {}),
  };
  return {
    name,
    parameters: { briefRoute, briefHandlers },
    play: async ({ canvasElement }) => {
      const canvas = within(canvasElement);
      const button = (name: string) => canvas.findByRole('button', { name });
      await waitFor(() => {
        if (!canvasElement.querySelector('[data-testid="app-shell"]')) throw new Error('Loading Brief');
      });
      const expand = canvas.queryByRole('button', { name: 'Expand navigation' });
      if (expand) {
        await userEvent.click(expand);
        (await button('Collapse navigation')).blur();
      }
      if (n === 6) {
        await canvas.findByRole('option', { name: /Microsoft Teams/ });
        await userEvent.selectOptions(await canvas.findByLabelText('Send via'), account);
        await userEvent.click(await button(maya));
        const body = await canvas.findByRole('textbox', { name: 'Message' });
        await userEvent.type(
          body,
          'Hi Maya,{Enter}{Enter}Thursday at 9 AM works for everyone. Could you send me the final support guide before I update the invite?',
          { delay: null },
        );
        body.blur();
      }
      if ([7, 9, 10, 28].includes(n)) {
        const text = n === 7 ? mine.body : n === 28 ? checklist.body : direct[4]!.body;
        const row = (await canvas.findByText(text)).closest<HTMLElement>('[data-chat-record]');
        if (!row) throw new Error('Expected the saved Teams message.');
        const actions = within(row).getByRole('button', { name: 'Show more' });
        await userEvent.click(actions);
        if (n === 10 || n === 28) {
          const item = await within(canvasElement.ownerDocument.body).findByRole('menuitem', {
            name: n === 10 ? /Edit message/ : /Delete post/,
          });
          await userEvent.click(item);
        }
      }
      if (n === 8) await userEvent.click(await button('Manage sources'));
      if (n === 13) await userEvent.click(await button('Choose chats and channels'));
      if (n === 14) await userEvent.click(await button('Disconnect…'));
      if (n === 20) await userEvent.click(await button('Show all conversations'));
      if (n === 25) await userEvent.click(await button('Mention'));
      if (n === 26) await userEvent.click(await button('React'));
      if (n === 29) (await canvas.findByTestId('ai-priority-teams-history-switch')).scrollIntoView({ block: 'center' });
    },
  };
}
export const View01: Story = example('01 · Inbox · Channel mention', '/inbox?teamsAccount=north&teamsChat=c', 1);
export const View02: Story = example(
  '02 · Inbox · Reply in thread',
  '/inbox?teamsAccount=north&teamsChat=c&parent=p',
  2,
);
export const View03: Story = example('03 · People · Channel history', '/chat/conversation/north/c?source=teams', 3);
export const View04: Story = example(
  '04 · People · Contact and thread',
  '/chat/conversation/north/c?source=teams&parent=p',
  4,
);
export const View05: Story = example('05 · Inbox · Threads across sources', '/inbox/threads', 5);
export const View06: Story = example('06 · New message · Teams chat', '/chat/new?compose=message', 6);
export const View07: Story = example(
  '07 · People · Channel thread and reply actions',
  '/chat/conversation/north/c?source=teams&parent=p',
  7,
);
export const View08: Story = example('08 · People · Manage sources', '/chat/conversation/north/c?source=teams', 8);
export const View09: Story = example('09 · People · Teams direct chat', '/chat/conversation/north/d?source=teams', 9);
export const View10: Story = example('10 · People · Edit sent message', '/chat/conversation/north/d?source=teams', 10);
export const View11: Story = example('11 · Setup · Microsoft apps', '/setup', 11);
export const View12: Story = example('12 · Settings · Microsoft', '/settings/microsoft', 12);
export const View13: Story = example('13 · Teams · Choose conversations', '/settings/microsoft', 13);
export const View14: Story = example('14 · Teams · Storage and reconnect', '/settings/microsoft', 14);
export const View15: Story = example('15 · Search · Messages', '/search?q=launch&in=messages', 15);
export const View16: Story = example('16 · Assistant · Cited thread', '/cited/preview-chat?thread=preview-source', 16);
export const View17: Story = example('17 · Priorities · Evidence', '/', 17);
export const View18: Story = example('18 · People · Identities', '/contact/preview-contact-maya', 18);
export const View19: Story = example('19 · People · Group attention', '/contacts?view=attention', 19);
export const View20: Story = example(
  '20 · People · All conversations',
  '/chat/conversation/north/c?source=teams&message=p',
  20,
);
export const View21: Story = example('21 · Inbox · Filters and mentions', '/inbox?teamsAccount=north&teamsChat=c', 21);
export const View22: Story = example(
  '22 · Starred · Saved messages',
  '/inbox/starred?teamsAccount=north&teamsChat=c',
  22,
);
export const View23: Story = example(
  '23 · Drafts & Sent · Delivery unknown',
  '/inbox/drafts?draft=preview-teams-uncertain',
  23,
);
export const View24: Story = example(
  '24 · Content · File preview',
  '/chat/conversation/north/m?source=teams&message=f',
  24,
);
export const View25: Story = example('25 · Meeting chat · Mentions', '/chat/conversation/north/m?source=teams', 25);
export const View26: Story = example('26 · Group chat · Reactions', '/chat/conversation/north/g?source=teams', 26);
export const View27: Story = example(
  '27 · Private channel · Partial thread',
  '/chat/conversation/north/r?source=teams&parent=p',
  27,
);
export const View28: Story = example('28 · Channel · Delete post', '/chat/conversation/north/c?source=teams', 28);
export const View29: Story = example(
  '29 · Priorities · Context consent',
  '/settings/search-and-assistant?tab=ai-provider&section=matching',
  29,
);
export const View30: Story = example(
  '30 · Drafts & Sent · Sending unavailable',
  '/inbox/drafts?draft=preview-teams-not-sent',
  30,
);
export const View31: Story = example('31 · Drafts & Sent · Sent messages', '/inbox/sent', 31);

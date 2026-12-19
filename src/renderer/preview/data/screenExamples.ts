import type { PreviewHandlers } from '../bridge';
import type { ChatView } from '../../../shared/web/types/chats';
import type { KnowledgeRow, KnowledgeFileKey } from '../../../shared/web/knowledge';
import { DEFAULT_EMBEDDING_MODEL } from '../../../shared/web/embeddingModels';
import { DEFAULT_GROUP_SUGGESTION_SETTINGS } from '../../../shared/web/contactGroupSuggestions';
import { INBOX_ROWS } from './records';
import { threadHandlers } from './threads';
import { NOW } from './cast';
import { appleCard, googleCard } from './sourceCardExamples';
import { detailHandlers } from './details';
import { exampleGroupSuggestion } from './groupSuggestionExample';

export const fileRow = {
  key: { kind: 'added', id: 'preview-file' },
  title: 'Meeting notes.txt',
  source: 'added',
  accountId: null,
  accountLabel: null,
  timestamp: NOW,
  from: null,
  detail: 'Meeting notes',
  fileType: 'document',
  availability: 'local',
  starred: false,
  sizeBytes: 380,
} satisfies KnowledgeRow & { key: KnowledgeFileKey };

export const attachmentRow = {
  ...fileRow,
  key: { kind: 'attachment', recordId: 'preview-handoff', attachmentId: 'preview-agenda' },
  heading: 'Friday handoff',
  title: 'agenda.pdf',
  source: 'gmail',
  accountId: 'preview-work',
  accountLabel: 'Northwind',
  from: 'Sam Okafor',
  detail: null,
  availability: 'online',
  sizeBytes: 28_000_000,
} satisfies KnowledgeRow & { key: KnowledgeFileKey };

const chat: ChatView = {
  chat: {
    id: 'preview-chat',
    title: 'Roadmap review',
    titleIsCustom: true,
    lastActiveAt: NOW,
    messageCount: 1,
    hasRemovedSources: false,
    streaming: false,
    draft: '',
    viewAnchorMessageId: null,
    headMessageId: 'preview-question',
  },
  messages: [
    {
      id: 'preview-question',
      chatId: 'preview-chat',
      parentId: null,
      siblingIndex: 0,
      siblingCount: 1,
      role: 'user',
      content: 'What changed in the roadmap?',
      status: 'complete',
      finish: 'stop',
      error: null,
      provider: null,
      modelId: null,
      tier: null,
      downgradeReason: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      citationsRemoved: false,
      notice: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ],
  items: [
    {
      id: 'preview-source',
      chatId: 'preview-chat',
      messageId: 'preview-question',
      contentId: 'preview-gmail-roadmap',
      entry: {
        contentId: 'preview-gmail-roadmap',
        source: 'gmail',
        context: 'work',
        timestamp: NOW,
        title: 'Roadmap review',
        threadId: 'thread-roadmap',
        bodyStatus: 'ok',
        deepLink: null,
        participants: [],
        metadataLines: [],
        topics: [],
        bodyMd: 'The team moved the roadmap review to Friday.',
      },
      origin: 'manual',
      attachedAt: NOW,
      sourceRemoved: false,
      toolCallId: null,
      sentAs: 'whole',
    },
  ],
  toolCalls: [],
};

export const screenHandlers: PreviewHandlers = {
  getContactGroupSuggestion: exampleGroupSuggestion,
  contactNameReviewRevision: () => 'preview-name-1',
  previewContactMerge: (left, right) => ({
    left: { id: left, displayName: 'Maya Chen', identityCount: 2, itemCount: 12, revision: 'maya-1' },
    right: { id: right, displayName: 'Maya C.', identityCount: 1, itemCount: 2, revision: 'card-1' },
    survivorId: left,
    digest: 'preview-merge',
  }),
  contactEmailThread: ({ recordId }) => {
    const row = INBOX_ROWS.find((r) => r.targetId === recordId);
    return row
      ? {
          recordId,
          conversation: row.conversation,
          key: row.key,
          previousId: null,
          nextId: null,
          latestId: recordId,
          messageCount: row.messageCount,
          accountLabel: 'Work',
        }
      : null;
  },
  readContactSlackThread: async () => {
    const row = INBOX_ROWS.find((r) => r.conversation.source === 'slack')!;
    const { history } = await threadHandlers.inboxChatHistory!({
      scope: {},
      recordId: row.targetId,
      conversation: row.conversation,
      limit: 25,
    });
    return {
      discussion: { ...history.conversation, parentId: row.targetId },
      generation: 1,
      history,
      original: history.messages[0] ?? null,
      focusedRecordId: row.targetId,
    };
  },
  listContactUpcomingEvents: () => ({
    items: [
      {
        recordId: 'preview-event',
        source: 'google-calendar',
        accountId: 'preview-calendar',
        accountLabel: 'Work calendar',
        accountEnabled: true,
        accountPhase: 'idle',
        lastError: null,
        title: 'Roadmap review',
        start: NOW + 86400000,
        end: NOW + 90000000,
        allDay: false,
        startDate: null,
        endDate: null,
        floating: false,
        location: 'Design studio',
        attendeeParties: [],
        attendees: [],
      },
    ],
    nextCursor: null,
  }),
  chatDiscussionState: (ref) => ({ parentId: ref.parentId, followed: false }),
  readContactEmailHistory: async ({ recordId, limit }) =>
    threadHandlers.inboxEmailHistory!({ scope: {}, recordId, limit }),
  inspectContactEmail: ({ messageId }) => detailHandlers.inspectContent!(messageId),
  emailOriginal: () => null,
  inboxSent: () => ({ rows: [], total: 0, next: null }),
  inboxDrafts: () => ({ rows: [], total: 0, next: null }),
  chatReadJobs: () => [],
  chatFavorites: () => ({ items: [], nextCursor: null, total: 0 }),
  chatHistory: async ({ conversation, limit }) => {
    const row = INBOX_ROWS.find(
      (r) =>
        r.conversation.accountId === conversation.accountId &&
        r.conversation.identity.id === conversation.nativeConversationId,
    );
    if (!row) throw new Error('Missing fictional conversation');
    return (
      await threadHandlers.inboxChatHistory!({
        scope: {},
        recordId: row.targetId,
        conversation: row.conversation,
        limit: limit ?? 25,
      })
    ).history;
  },
  slackSendAttempts: () => ({ items: [], nextCursor: null }),
  getChat: (id) => (id === chat.chat.id ? chat : null),
  resolveAskThreadTarget: ({ itemId }) => {
    const item = chat.items.find((item) => item.id === itemId);
    const row = INBOX_ROWS.find((row) => row.targetId === item?.contentId);
    return row
      ? {
          kind: 'thread',
          target: {
            recordId: row.targetId,
            conversation: row.conversation,
            key: row.key,
            previousId: null,
            nextId: null,
            latestId: row.targetId,
            messageCount: row.messageCount,
            accountLabel: 'Work',
          },
        }
      : { kind: 'copy' };
  },
  readAskThreadEmailHistory: (request) =>
    threadHandlers.inboxEmailHistory!({ scope: {}, recordId: 'preview-gmail-roadmap', limit: request.limit ?? 25 }),
  inspectAskThreadContent: ({ recordId }) => detailHandlers.inspectContent!(recordId),
  listAppleSourceCards: () => ({ items: [appleCard], nextCursor: null }),
  getAppleSourceCard: (id) => (id === appleCard.id ? appleCard : null),
  googleCardAccounts: () => [
    {
      accountId: googleCard.accountId,
      accountLabel: 'Work',
      count: 1,
      enabled: true,
      importStatus: 'completed',
      lastSuccessAt: NOW,
      removalCoverage: 'verified',
      lastError: null,
    },
  ],
  listGoogleSourceCards: (accountId) => ({
    items: accountId === googleCard.accountId ? [googleCard] : [],
    nextCursor: null,
  }),
  getGoogleSourceCard: (accountId, id) =>
    accountId === googleCard.accountId && id === googleCard.id ? googleCard : null,
  getContactForSourceCard: () => 'preview-contact-maya',
  listIdentitiesPage: () => ({ items: [], nextCursor: null, updating: false }),
  knowledgeSources: () => [
    { source: 'added', accountId: null, label: 'Added files', count: 1, status: null, checkedAt: null },
    {
      source: 'gmail',
      accountId: attachmentRow.accountId,
      label: attachmentRow.accountLabel,
      count: 1,
      status: null,
      checkedAt: null,
    },
  ],
  listKnowledge: (request) => {
    const rows =
      request.view === 'attachments'
        ? [attachmentRow]
        : request.view === 'all'
          ? [attachmentRow, fileRow]
          : request.view === 'files'
            ? [fileRow]
            : [];
    const groups = rows.map((row) => ({
      key: row.title,
      label: row.key.kind === 'attachment' ? 'Friday handoff' : 'Without a message',
      source: row.source,
      accountId: row.accountId,
      accountLabel: row.accountLabel,
      count: 1,
    }));
    const visible = request.groupKey ? rows.filter((row) => row.title === request.groupKey) : rows;
    return {
      ...(request.layout === 'conversations' && !request.groupKey ? { groups, rows: [] } : { rows: visible }),
      selected: rows.find((row) => JSON.stringify(row.key) === JSON.stringify(request.selectedKey)) ?? null,
      nextCursor: null,
      generation: 'story',
      total: visible.length,
    };
  },
  inspectKnowledgeFile: (key) =>
    key.kind === 'attachment'
      ? {
          row: attachmentRow,
          mime: 'application/pdf',
          state: 'on-demand',
          reason: 'This file needs a local copy.',
          progress: null,
          actions: ['download'],
          origin: {
            subject: attachmentRow.heading,
            excerpt: 'Please check the agenda before our Friday handoff.',
            sender: attachmentRow.from,
            accountLabel: attachmentRow.accountLabel,
            timestamp: NOW,
          },
          pdf: false,
          version: '1',
        }
      : {
          row: fileRow,
          mime: 'text/plain',
          state: 'local',
          reason: null,
          progress: null,
          actions: ['reveal', 'save'],
          origin: null,
          pdf: false,
          version: '1',
        },
  sourceSearchPreviewEnabled: () => false,
  getStats: () => ({ contacts: 3, contactIdentities: 6, sourceRecords: 25, calendarOccurrences: 2 }),
  getGroupSuggestionSettings: () => ({
    ...DEFAULT_GROUP_SUGGESTION_SETTINGS,
    defaultInstructions: DEFAULT_GROUP_SUGGESTION_SETTINGS.instructions,
    backend: 'anthropic',
    modelId: null,
    routeFingerprint: 'preview',
  }),
  getSourceEmbeddings: () => ({
    selected: DEFAULT_EMBEDDING_MODEL,
    active: null,
    pending: null,
    enabled: false,
    sequence: 0,
    phase: 'off',
    progress: null,
    error: null,
  }),
  sourceSearchStatus: () => ({ accounts: [], indexing: false, semantic: 'disabled' }),
  sourceVersionBackfillStatus: () => ({ complete: true, phase: null, examined: 0, skipped: 0 }),
  getSetup: () => ({ status: 'pending', checked: [], importWindow: null, updatedAt: NOW, startedFrom: 'settings' }),
  drivePreview: () => ({ kind: 'unavailable', reason: 'No preview is available for this file' }),
  getRecentEmoji: () => [],
  addRecentEmoji: (emoji) => [emoji],
  openDriveFile: () => false,
  openExternal: () => undefined,
};

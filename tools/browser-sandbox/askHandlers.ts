import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type { ChatMessage, ChatSummary, ChatView, ContextItem } from '../../src/shared/web/types';
import { sampleQuestions, selectSampleAnswer } from './ask';
import { visibleRecords } from './records';
import type { SandboxRuntime } from './runtime';
import type { SandboxWorkspace } from './workspace';

const STORAGE = 'ask-chats';

function message(
  id: string,
  chatId: string,
  parentId: string | null,
  role: 'user' | 'assistant',
  content: string,
  at: number,
): ChatMessage {
  return {
    id,
    chatId,
    parentId,
    siblingIndex: 0,
    siblingCount: 1,
    role,
    content,
    status: 'complete',
    finish: 'stop',
    error: null,
    provider: null,
    modelId: role === 'assistant' ? 'sandbox-sample' : null,
    tier: null,
    downgradeReason: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    citationsRemoved: false,
    notice: null,
    createdAt: at,
    updatedAt: at,
  };
}

function sourceItem(workspace: SandboxWorkspace, chatId: string, messageId: string, recordId: string): ContextItem {
  const record = workspace.records.find((item) => item.id === recordId)!;
  const account = workspace.accounts.find((item) => item.id === record.accountId);
  return {
    id: `sandbox-citation-${crypto.randomUUID()}`,
    chatId,
    messageId,
    contentId: recordId,
    reference: { kind: 'source', source: record.source, accountId: record.accountId!, recordId },
    entry: {
      contentId: recordId,
      source: record.source,
      sentRevision: 1,
      context: record.context,
      timestamp: record.timestamp,
      title: record.title,
      threadId: workspace.recordConversationKeys[recordId] ?? null,
      bodyStatus: 'ok',
      deepLink: null,
      participants: (workspace.recordContacts[recordId] ?? []).flatMap((id) => {
        const contact = workspace.contacts.find((item) => item.id === id);
        return contact ? [{ name: contact.displayName, identifiers: [] }] : [];
      }),
      metadataLines: account ? [`Account: ${account.label}`, 'Revision: 1'] : ['Revision: 1'],
      topics: [],
      bodyMd: workspace.bodies[recordId] ?? record.preview,
      bodyFormat:
        record.source === 'obsidian' ? 'markdown' : record.id === 'sandbox-pricing-anna-email' ? 'html' : 'text',
    },
    origin: 'retrieval',
    attachedAt: workspace.now,
    sourceRemoved: false,
    toolCallId: null,
    sentAs: 'whole',
  };
}

function purgedView(
  view: ChatView,
  runtime: SandboxRuntime,
  event?: { recordIds: string[]; accountIds: string[] },
): ChatView {
  const removed = new Set([...runtime.read('removedRecordIds', [] as string[]), ...(event?.recordIds ?? [])]);
  const removedAccounts = new Set([...runtime.read('removedAccountIds', [] as string[]), ...(event?.accountIds ?? [])]);
  return {
    ...view,
    chat: {
      ...view.chat,
      hasRemovedSources: view.items.some(
        (item) =>
          item.sourceRemoved || removed.has(item.contentId) || removedAccounts.has(item.reference?.accountId ?? ''),
      ),
    },
    items: view.items.map((item) => {
      const purged = removed.has(item.contentId) || removedAccounts.has(item.reference?.accountId ?? '');
      if (!purged) return item;
      return {
        ...item,
        sourceRemoved: true,
        lifecycle: 'deleted-from-brief' as const,
        entry: {
          ...item.entry,
          title: null,
          timestamp: null,
          bodyMd: '',
          participants: [],
          metadataLines: [],
          topics: [],
        },
      };
    }),
  };
}

export function createAskHandlers(workspace: SandboxWorkspace, runtime: SandboxRuntime): PreviewHandlers {
  const chats = (): ChatView[] => runtime.read(STORAGE, [] as ChatView[]);
  const branches = (): Record<string, ChatView[]> => runtime.read('ask-branches', {} as Record<string, ChatView[]>);
  const save = (view: ChatView) => {
    runtime.write(STORAGE, [...chats().filter((item) => item.chat.id !== view.chat.id), view]);
    runtime.emit('onChatsChanged', { seq: runtime.write('ask-chat-seq', runtime.read('ask-chat-seq', 0) + 1) });
  };
  const get = (id: string) => {
    const view = chats().find((item) => item.chat.id === id);
    return view ? purgedView(view, runtime) : null;
  };
  runtime.subscribe('onSourceEvidencePurged', (event) => {
    runtime.write(
      STORAGE,
      chats().map((view) => purgedView(view, runtime, event)),
    );
    runtime.write(
      'ask-branches',
      Object.fromEntries(
        Object.entries(branches()).map(([id, views]) => [id, views.map((view) => purgedView(view, runtime, event))]),
      ),
    );
  });
  return {
    askSend: ({ chatId, parentMessageId, question, contactId, contextRecordIds }) => {
      const id = chatId ?? `sandbox-ask-${crypto.randomUUID()}`;
      const prior = chatId ? get(chatId) : null;
      if (chatId && !prior) throw new Error('The sample chat no longer exists.');
      const at = workspace.now + chats().length * 1000;
      const userMessageId = `sandbox-question-${crypto.randomUUID()}`;
      const assistantMessageId = `sandbox-answer-${crypto.randomUUID()}`;
      const selection = selectSampleAnswer(workspace, question, prior?.chat.contactId ?? contactId);
      const visibleIds = new Set(visibleRecords(workspace, runtime).map((record) => record.id));
      const scopedContactId = prior?.chat.contactId ?? contactId;
      const available =
        selection &&
        selection.recordIds.every(
          (recordId) =>
            visibleIds.has(recordId) &&
            (!scopedContactId || workspace.recordContacts[recordId]?.includes(scopedContactId)),
        )
          ? selection
          : null;
      const content =
        available?.text ??
        `This question is outside the prepared sample set, or its source was removed. Try one of these samples: ${sampleQuestions.map((item) => `“${item}”`).join(', ')}. Reset the sandbox to restore removed fixtures.`;
      const parentIndex = prior?.messages.findIndex((item) => item.id === parentMessageId) ?? -1;
      const prefix = prior ? prior.messages.slice(0, parentIndex >= 0 ? parentIndex + 1 : prior.messages.length) : [];
      if (prior && parentMessageId !== prior.chat.headMessageId) {
        const values = branches();
        values[id] = [...(values[id] ?? []), prior];
        runtime.write('ask-branches', values);
      }
      const user = message(userMessageId, id, parentMessageId, 'user', question, at);
      const assistant = message(assistantMessageId, id, userMessageId, 'assistant', content, at + 1);
      const contact = workspace.contacts.find((item) => item.id === (prior?.chat.contactId ?? contactId));
      const summary: ChatSummary = {
        id,
        title: prior?.chat.title ?? question.slice(0, 60),
        titleIsCustom: false,
        lastActiveAt: at,
        messageCount: prefix.length + 2,
        hasRemovedSources: false,
        streaming: false,
        ...(contact ? { contactId: contact.id, contactName: contact.displayName } : {}),
        openingQuestion: prior?.chat.openingQuestion ?? question,
        answerPreview: content.replace(/\{\{cite:[^}]+\}\}/g, '').slice(0, 180),
      };
      const view: ChatView = {
        chat: { ...summary, draft: '', viewAnchorMessageId: null, headMessageId: assistantMessageId },
        messages: [...prefix, user, assistant],
        items: [
          ...(prior?.items.filter((item) => prefix.some((part) => part.id === item.messageId)) ?? []),
          ...[...new Set([...(contextRecordIds ?? []), ...(available?.recordIds ?? [])])]
            .filter(
              (recordId) => visibleIds.has(recordId) && workspace.records.some((record) => record.id === recordId),
            )
            .map((recordId) => sourceItem(workspace, id, userMessageId, recordId)),
        ],
        toolCalls: [],
      };
      save(view);
      runtime.emit('onChatState', { chatId: id, message: assistant, seq: runtime.read('ask-chat-seq', 0) });
      return { chatId: id, userMessageId, assistantMessageId };
    },
    getChat: get,
    listChats: () => ({
      rows: chats()
        .map((view) => purgedView(view, runtime).chat)
        .sort((a, b) => b.lastActiveAt - a.lastActiveAt),
      nextCursor: null,
    }),
    deleteChat: (id) => {
      runtime.write(
        STORAGE,
        chats().filter((item) => item.chat.id !== id),
      );
      runtime.emit('onChatsChanged', { seq: runtime.write('ask-chat-seq', runtime.read('ask-chat-seq', 0) + 1) });
    },
    askRegenerate: ({ userMessageId }) => {
      const view = chats().find((item) => item.messages.some((part) => part.id === userMessageId));
      const user = view?.messages.find((part) => part.id === userMessageId);
      if (!view || !user) throw new Error('The sample question is unavailable.');
      const answer = selectSampleAnswer(workspace, user.content, view.chat.contactId);
      const visibleIds = new Set(visibleRecords(workspace, runtime).map((record) => record.id));
      const available =
        answer &&
        answer.recordIds.every(
          (recordId) =>
            visibleIds.has(recordId) &&
            (!view.chat.contactId || workspace.recordContacts[recordId]?.includes(view.chat.contactId)),
        )
          ? answer
          : null;
      const next = message(
        `sandbox-answer-${crypto.randomUUID()}`,
        view.chat.id,
        user.id,
        'assistant',
        available?.text ?? 'This source is no longer in the sample workspace. Reset the sandbox to restore it.',
        workspace.now,
      );
      const values = branches();
      const siblings = [
        ...new Map(
          [...(values[view.chat.id] ?? []), view]
            .filter((saved) =>
              saved.messages.some((part) => part.id === saved.chat.headMessageId && part.parentId === user.id),
            )
            .map((saved) => [saved.chat.headMessageId, saved]),
        ).values(),
      ];
      next.siblingIndex = siblings.length;
      next.siblingCount = siblings.length + 1;
      values[view.chat.id] = [
        ...new Map([...(values[view.chat.id] ?? []), view].map((saved) => [saved.chat.headMessageId, saved])).values(),
      ].map((saved) => ({
        ...saved,
        messages: saved.messages.map((part) =>
          part.parentId === user.id && part.role === 'assistant' ? { ...part, siblingCount: next.siblingCount } : part,
        ),
      }));
      runtime.write('ask-branches', values);
      const updated = {
        ...view,
        chat: { ...view.chat, headMessageId: next.id },
        messages: [...view.messages.filter((part) => part.parentId !== user.id || part.role !== 'assistant'), next],
      };
      save(updated);
      runtime.emit('onChatState', { chatId: view.chat.id, message: next, seq: runtime.read('ask-chat-seq', 0) });
      return { assistantMessageId: next.id };
    },
    askCancel: () => undefined,
    switchBranch: ({ chatId, messageId, delta }) => {
      const current = chats().find((view) => view.chat.id === chatId);
      if (!current) return null;
      const active = current.messages.find((part) => part.id === messageId);
      if (!active) return purgedView(current, runtime);
      const alternatives = [...(branches()[chatId] ?? []), current].filter((view) =>
        view.messages.some((part) => part.id === view.chat.headMessageId && part.parentId === active.parentId),
      );
      const index = alternatives.findIndex((view) => view.chat.headMessageId === messageId);
      const selected = alternatives[index + delta];
      if (!selected) return purgedView(current, runtime);
      runtime.write(STORAGE, [...chats().filter((view) => view.chat.id !== chatId), selected]);
      runtime.emit('onChatsChanged', { seq: runtime.write('ask-chat-seq', runtime.read('ask-chat-seq', 0) + 1) });
      return purgedView(selected, runtime);
    },
    resolveAskThreadTarget: ({ chatId, itemId, headMessageId, recordId }) => {
      const view = get(chatId);
      const item = view?.items.find((entry) => entry.id === itemId);
      if (
        !item ||
        view?.chat.headMessageId !== headMessageId ||
        !view.messages.some((part) => part.id === item.messageId)
      )
        return { kind: 'unavailable', reason: 'selection-unavailable' };
      const targetId = recordId ?? item.contentId;
      const originalKey = workspace.recordConversationKeys[item.contentId];
      if (targetId !== item.contentId && (!originalKey || workspace.recordConversationKeys[targetId] !== originalKey))
        return { kind: 'unavailable', reason: 'selection-unavailable' };
      if (item.sourceRemoved || !visibleRecords(workspace, runtime).some((record) => record.id === targetId))
        return { kind: 'unavailable', reason: 'record-purged' };
      const record = visibleRecords(workspace, runtime).find((entry) => entry.id === targetId)!;
      const rowKey = workspace.recordConversationKeys[targetId];
      const row = workspace.conversations.find((entry) => entry.key === rowKey);
      if (row && rowKey) {
        const ids = workspace.conversationMessages[rowKey] ?? [];
        const index = ids.indexOf(targetId);
        return {
          kind: 'thread',
          target: {
            recordId: targetId,
            conversation: row.conversation,
            key: row.key,
            previousId: ids[index - 1] ?? null,
            nextId: ids[index + 1] ?? null,
            latestId: ids.at(-1) ?? targetId,
            messageCount: ids.length,
            accountLabel: workspace.accounts.find((account) => account.id === record.accountId)?.label ?? '',
          },
        };
      }
      return {
        kind: 'content',
        target: {
          recordId: targetId,
          source: record.source,
          accountId: record.accountId!,
          accountLabel: workspace.accounts.find((account) => account.id === record.accountId)?.label ?? '',
        },
      };
    },
  };
}

import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import {
  INBOX_GROUP_SOURCES,
  inboxChoiceScope,
  type InboxConversationRow,
} from '../../src/shared/web/inboxConversations';
import type { InspectionItem } from '../../src/shared/web/sourceInspection';
import type { ComposeSession, ComposeFields } from '../../src/shared/web/emailCompose';
import type {
  ChatMessage,
  SourceConversation,
  ChatScope,
  ChatNavigationState,
  ChatDraft,
  ChatFavoriteTarget,
  ChatFavorite,
  ChatThread,
} from '../../src/shared/web/chat';
import { CHAT_SOURCES, type ChatSource } from '../../src/shared/web/chat';
import type { SourceConversationRef, ChatRecipient } from '../../src/shared/web/chatRecipient';
import type { InboxConversationRef } from '../../src/shared/web/inboxConversationRef';
import type { MessageStarState } from '../../src/shared/web/messageStars';
import { isStarSource } from '../../src/shared/web/messageStars';
import { STAR_CAPABILITY } from '../../src/shared/web/messageStarCapability';
import type { SlackSendAttempt } from '../../src/shared/web/slackSend';
import type { WhatsappBatch } from '../../src/shared/web/whatsappSend';
import type { ImessageBatch } from '../../src/shared/web/imessageSend';
import type { ContentMediaManifest, ContentMediaDescriptor } from '../../src/shared/web/contentMedia';
import type { SandboxRuntime } from './runtime';
import { identityForContact, type SandboxWorkspace } from './workspace';
import { fixturePriorities } from './priorities';
import { effectiveBucket } from './attention';
import { visibleRecords } from './records';

const MAIL = new Set(['gmail', 'apple-mail', 'outlook-mail']);
const CHAT = new Set<string>(CHAT_SOURCES);
const EMPTY_FIELDS: ComposeFields = { to: '', cc: '', bcc: '', subject: '', markdown: '' };
type PageScope = Parameters<NonNullable<PreviewHandlers['listInboxConversations']>>[0];

export function createMessagingHandlers(workspace: SandboxWorkspace, runtime: SandboxRuntime): PreviewHandlers {
  const readIds = () => new Set(runtime.read<string[]>('read-record-ids', []));
  const starIds = () => new Set(runtime.read<string[]>('starred-record-ids', []));
  const starChoices = () =>
    runtime.read<Record<string, Pick<MessageStarState, 'sync' | 'failure'>>>('message-star-choices', {});
  const starGrants = () => new Set(runtime.read<string[]>('star-sync-granted-account-ids', []));
  const reactions = () => runtime.read<Record<string, string[]>>('message-reactions', {});
  const conversationStars = () => new Set(runtime.read<string[]>('starred-conversation-keys', []));
  const done = () =>
    runtime.read<Record<string, { through: number; previous: number | null }>>('done-conversations', {});
  const sent = () => runtime.read<InspectionItem[]>('sent-records', []);
  const sentRecipients = () => runtime.read<Record<string, string[]>>('sent-recipient-addresses', {});
  const saveSentRecord = (record: InspectionItem, contactIds: string[]) => {
    runtime.write('sent-records', sent().some((item) => item.id === record.id) ? sent() : [...sent(), record]);
    runtime.write('sent-record-contacts', {
      ...runtime.read<Record<string, string[]>>('sent-record-contacts', {}),
      [record.id]: [...new Set(contactIds)],
    });
    workspace.bodies[record.id] = record.preview;
  };
  const drafts = () => runtime.read<Record<string, ComposeSession>>('mail-drafts', {});
  const sendTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const chatDrafts = () => runtime.read<Record<string, ChatDraft>>('chat-drafts', {});
  const slackAttempts = () => runtime.read<Record<string, SlackSendAttempt>>('slack-send-attempts', {});
  const whatsappBatches = () => runtime.read<Record<string, WhatsappBatch>>('whatsapp-batches', {});
  const imessageBatches = () => runtime.read<Record<string, ImessageBatch>>('imessage-batches', {});
  const favoriteKeys = () => new Set(runtime.read<string[]>('chat-favorite-keys', []));
  const favoriteTargets = () => runtime.read<Record<string, ChatFavoriteTarget>>('chat-favorite-targets', {});
  const contactProfiles = () =>
    runtime.read<Record<string, { favorite?: boolean; displayName?: string }>>('contact-profiles', {});
  const allContacts = () => [...workspace.contacts, ...runtime.read<typeof workspace.contacts>('created-contacts', [])];
  const contactFavorite = (id: string) =>
    contactProfiles()[id]?.favorite ?? allContacts().find((person) => person.id === id)?.favorite ?? false;
  const followedKeys = () => new Set(runtime.read<string[]>('chat-followed-keys', []));
  const chatKey = (ref: SourceConversationRef) => `${ref.source}:${ref.accountId}:${ref.nativeConversationId}`;
  const favoriteKey = (target: ChatFavoriteTarget) =>
    target.kind === 'conversation'
      ? chatKey(target.conversation)
      : target.kind === 'contact'
        ? `contact:${target.contactId}`
        : `search:${target.contactId ?? ''}:${target.query}`;
  const accountMode = () => runtime.read<'all' | 'work' | 'personal'>('account-mode', 'all');
  const accountKinds = () => runtime.read<Record<string, 'work' | 'personal' | 'both'>>('account-kinds', {});
  const visibleAccount = (id: string) => {
    const account = workspace.accounts.find((value) => value.id === id);
    if (!account) return false;
    if (runtime.read<string[]>('removedAccountIds', []).includes(id)) return false;
    const kind = accountKinds()[id] ?? account.kind;
    return accountMode() === 'all' || kind === 'both' || kind === accountMode();
  };
  const allRecords = () => visibleRecords(workspace, runtime);
  const rowRecords = (row: InboxConversationRow) =>
    allRecords()
      .filter(
        (record) =>
          record.accountId === row.conversation.accountId &&
          (workspace.conversationMessages[row.key]?.includes(record.id) ||
            record.id === row.targetId ||
            workspace.recordConversationKeys[record.id] === row.key ||
            record.id.startsWith(`${row.key}:`)),
      )
      .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  const rowOf = (ref: InboxConversationRef) =>
    workspace.conversations.find(
      (row) =>
        row.conversation.source === ref.source &&
        row.conversation.accountId === ref.accountId &&
        row.conversation.identity.kind === ref.identity.kind &&
        row.conversation.identity.id === ref.identity.id,
    );
  const chatRow = (ref: SourceConversationRef) =>
    workspace.conversations.find(
      (row) =>
        row.conversation.source === ref.source &&
        row.conversation.accountId === ref.accountId &&
        row.conversation.identity.id === ref.nativeConversationId,
    );
  const chatSendPeople = (draft: ChatDraft, row: InboxConversationRow) => {
    const ids = [
      ...new Set([
        ...draft.recipients.flatMap((recipient) => (recipient.contactId ? [recipient.contactId] : [])),
        ...rowRecords(row).flatMap((record) => workspace.recordContacts[record.id] ?? []),
        ...(row.representative.who?.contact?.id ? [row.representative.who.contact.id] : []),
      ]),
    ];
    return {
      ids,
      who: row.representative.who ? { ...row.representative.who, to: true, more: Math.max(0, ids.length - 1) } : null,
    };
  };
  const rowForRecord = (id: string) =>
    workspace.conversations.find(
      (row) => row.targetId === id || row.representative.id === id || rowRecords(row).some((item) => item.id === id),
    );
  const readRow = (row: InboxConversationRow): InboxConversationRow => {
    const records = rowRecords(row);
    const unreadCount = records.length
      ? records.filter((record) => record.unread && !readIds().has(record.id)).length
      : readIds().has(row.targetId)
        ? 0
        : row.unreadCount;
    const newest = records.at(-1) ?? row.representative;
    const starred =
      row.starred || conversationStars().has(row.key) || records.some((record) => starIds().has(record.id));
    return {
      ...row,
      representative: newest,
      unreadCount,
      targetUnread: !!row.targetUnread && !readIds().has(row.targetId),
      starred,
      stars: starred && row.stars.length === 0 ? ['brief'] : row.stars,
    };
  };
  const priorityOf = (row: InboxConversationRow) => {
    const body = `${row.key} ${row.representative.title ?? ''} ${row.representative.preview}`.toLowerCase();
    const key = /renew|refund|legacy/.test(body)
      ? 'renewal'
      : /migrat|on.call|rollout/.test(body)
        ? 'migration'
        : /pric|tier|quote|offsite/.test(body)
          ? 'pricing'
          : /research|interview|discovery/.test(body)
            ? 'research'
            : null;
    if (!key) return null;
    const priority = runtime
      .read('priorities', fixturePriorities)
      .find((item) => item.id === `sandbox-priority-${key}` && item.groupPosition !== null);
    return priority ? { id: priority.id, text: priority.text, today: priority.todayMarkedAt !== null } : null;
  };
  const scopedRows = (scope: PageScope) =>
    workspace.conversations
      .filter((base) => {
        if (!rowRecords(base).length) return false;
        const row = readRow(base);
        const { source, accountId } = row.conversation;
        if (
          !visibleAccount(accountId) ||
          (scope.source && scope.source !== source) ||
          (scope.accountId && scope.accountId !== accountId)
        )
          return false;
        if (scope.group && !(INBOX_GROUP_SOURCES[scope.group] as readonly string[]).includes(source)) return false;
        if (scope.unread && row.unreadCount === 0) return false;
        if (scope.contactId && row.representative.who?.contact?.id !== scope.contactId) return false;
        if (scope.attachments && !/attach|pdf|file/i.test(row.representative.preview)) return false;
        if (
          scope.dateBounds &&
          row.representative.timestamp != null &&
          (row.representative.timestamp < scope.dateBounds.from ||
            row.representative.timestamp >= scope.dateBounds.before)
        )
          return false;
        if (scope.view === 'starred' && !row.starred) return false;
        if (scope.mode === 'prioritized') {
          const isDone =
            done()[row.key]?.through != null && (row.representative.timestamp ?? 0) <= done()[row.key]!.through;
          const bucket = effectiveBucket(workspace, runtime, row, !!priorityOf(row), !!isDone);
          if (scope.bucket && scope.bucket !== bucket) return false;
          if (!scope.bucket && bucket === 'done') return false;
        }
        return true;
      })
      .map(readRow)
      .map((row) => ({
        ...row,
        priorityGroup: scope.mode === 'prioritized' && scope.bucket === 'attention' ? priorityOf(row) : null,
      }))
      .sort((a, b) =>
        scope.sort === 'oldest'
          ? (a.representative.timestamp ?? 0) - (b.representative.timestamp ?? 0)
          : (b.representative.timestamp ?? 0) - (a.representative.timestamp ?? 0),
      );
  const doneRows = (scope: {
    source?: string | undefined;
    accountId?: string | undefined;
    group?: 'email' | 'messaging' | undefined;
    unread?: boolean | undefined;
  }) =>
    workspace.conversations
      .filter((base) => {
        if (!rowRecords(base).length) return false;
        const row = readRow(base);
        if (!visibleAccount(row.conversation.accountId)) return false;
        if (scope.source && row.conversation.source !== scope.source) return false;
        if (scope.accountId && row.conversation.accountId !== scope.accountId) return false;
        if (scope.group && !(INBOX_GROUP_SOURCES[scope.group] as readonly string[]).includes(row.conversation.source))
          return false;
        if (scope.unread && row.unreadCount === 0) return false;
        const mark = done()[row.key];
        return (
          mark &&
          (row.representative.timestamp ?? 0) <= mark.through &&
          effectiveBucket(workspace, runtime, row, !!priorityOf(row), true) === 'done'
        );
      })
      .map(readRow)
      .sort((a, b) => (b.representative.timestamp ?? 0) - (a.representative.timestamp ?? 0));
  const page = (scope: PageScope) => {
    const matching = scopedRows(scope);
    const offset = Math.max(0, Number(scope.cursor ?? 0) || 0);
    const rows = matching.slice(offset, offset + scope.limit);
    return {
      rows,
      nextCursor: offset + rows.length < matching.length ? String(offset + rows.length) : null,
      generation: 'sandbox',
      conversationCount: matching.length,
      messageCount: matching.reduce((sum, row) => sum + row.messageCount, 0),
      nextChangeAt: null,
    };
  };
  const starTarget = (recordId: string) => {
    const record = allRecords().find((item) => item.id === recordId);
    if (!record?.accountId) throw new Error('This sandbox message is unavailable.');
    return record;
  };
  const nativeStar = (source: string) => isStarSource(source) && STAR_CAPABILITY[source] === 'native';
  const starGranted = (accountId: string, source: string) => source === 'gmail' || starGrants().has(accountId);
  const starState = (recordId: string): MessageStarState => {
    const choice = starChoices()[recordId];
    const record = allRecords().find((item) => item.id === recordId);
    return {
      recordId,
      ...(record?.source === 'gmail' && record.accountId ? { accountKey: record.accountId } : {}),
      starred: starIds().has(recordId),
      sync: choice?.sync ?? (starIds().has(recordId) ? 'local' : 'provider'),
      failure: choice?.failure ?? null,
      providerOrigin: null,
    };
  };
  const writeStarChoice = (recordId: string, sync: MessageStarState['sync'], failure: MessageStarState['failure']) => {
    runtime.write('message-star-choices', { ...starChoices(), [recordId]: { sync, failure } });
    emitInbox('stars');
    return starState(recordId);
  };
  const emitInbox = (kind: 'stars' | 'inbox-navigation' | 'attention-done' | 'account-mode') =>
    runtime.emit('onInboxLocalChanged', { sequence: Date.now(), kind, accountIds: [] });
  const emitChat = (
    kind: 'navigation' | 'drafts' | 'favorites' | 'follow' | 'read' | 'files',
    accountIds: string[] = [],
  ) => runtime.emit('onChatLocalChanged', { sequence: Date.now(), kind, accountIds });
  const chatNavigation = (): ChatNavigationState => {
    const choice = runtime.read<{
      mode: 'chat' | 'brief';
      sources: ChatSource[];
      hiddenAccountIds: string[];
    }>('chat-navigation', { mode: 'chat', sources: [...CHAT_SOURCES], hiddenAccountIds: [] });
    return {
      ...choice,
      accountIds: workspace.accounts
        .filter(
          (account) =>
            CHAT.has(account.source) &&
            choice.sources.includes(account.source as ChatSource) &&
            !choice.hiddenAccountIds.includes(account.id) &&
            visibleAccount(account.id),
        )
        .map((account) => account.id),
    };
  };
  const chatRows = (scope: ChatScope) =>
    workspace.conversations.filter(
      (row) =>
        CHAT.has(row.conversation.source) &&
        scope.sources.includes(row.conversation.source as ChatSource) &&
        (scope.accountIds.length === 0 || scope.accountIds.includes(row.conversation.accountId)) &&
        visibleAccount(row.conversation.accountId),
    );
  const sourceConversation = (row: InboxConversationRow): SourceConversation => {
    const item = readRow(row).representative;
    const source = row.conversation.source as SourceConversation['source'];
    return {
      source,
      accountId: row.conversation.accountId,
      nativeConversationId: row.conversation.identity.id,
      label: item.label ?? item.who?.name ?? item.title ?? 'Conversation',
      kind: workspace.conversationKinds[row.key] ?? (source === 'slack' ? 'channel' : 'direct'),
      newest: item.timestamp,
      count: rowRecords(row).length || row.messageCount,
      unread: readRow(row).unreadCount,
      archived: false,
      selected: true,
      unavailable: false,
      enabled: true,
      coverage: null,
      ...(source === 'imessage' ? { imessageService: 'imessage' as const } : {}),
    };
  };
  const chatHistoryFor = (row: InboxConversationRow) => {
    const messages = rowRecords(row).map((item, index): ChatMessage => ({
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
      deleted: item.deleted ?? false,
      unread: !!item.unread && !readIds().has(item.id),
      who: item.who ?? null,
      parentId: workspace.threadParentIds[item.id] ?? null,
      replyCount:
        item.thread === 'parent'
          ? Object.values(workspace.threadParentIds).filter((id) => id === item.id).length
          : null,
      detail: null,
    }));
    return {
      conversation: sourceConversation(row),
      messages,
      olderCursor: null,
      newerCursor: null,
      total: messages.length,
      parentImported: true,
      incompleteContext: false,
    };
  };
  const threadKey = (ref: SourceConversationRef & { parentId: string }) => `${chatKey(ref)}:${ref.parentId}`;
  const threadMessages = (row: InboxConversationRow, parentId: string) =>
    chatHistoryFor(row).messages.filter(
      (message) => message.id === parentId || workspace.threadParentIds[message.id] === parentId,
    );
  const threadsFor = (scope: ChatScope): ChatThread[] =>
    Object.entries(workspace.threadParentIds)
      .flatMap(([replyId, parentId]) => {
        const row = rowForRecord(replyId);
        if (!row || !CHAT.has(row.conversation.source) || !chatRows(scope).some((item) => item.key === row.key))
          return [];
        const parent = allRecords().find((item) => item.id === parentId);
        const replies = threadMessages(row, parentId).filter((message) => message.id !== parentId);
        const newest = replies.at(-1);
        if (!parent || !newest) return [];
        const ref = {
          source: row.conversation.source as SourceConversationRef['source'],
          accountId: row.conversation.accountId,
          nativeConversationId: row.conversation.identity.id,
          parentId,
        };
        return [
          {
            ...ref,
            conversation: sourceConversation(row),
            preview: newest.preview,
            newest: newest.timestamp,
            replies: replies.length,
            unread: replies.filter((item) => item.unread).length,
            followed: followedKeys().has(threadKey(ref)),
            followState: followedKeys().has(threadKey(ref)) ? ('followed' as const) : null,
            reasons: followedKeys().has(threadKey(ref)) ? ['followed' as const] : ['mention' as const],
            parentImported: true,
            followTargetId: parentId,
          },
        ];
      })
      .filter((thread, index, all) => all.findIndex((item) => threadKey(item) === threadKey(thread)) === index)
      .sort((a, b) => b.newest - a.newest);
  const requireSession = (id: string) => {
    const session = drafts()[id];
    if (!session) throw new Error('This sandbox draft is unavailable.');
    return session;
  };
  const cloneMailSession = (session: ComposeSession, accountId: string) => {
    const account = workspace.accounts.find((item) => item.id === accountId && MAIL.has(item.source));
    if (!account || !visibleAccount(account.id)) throw new Error('This account cannot compose mail in the sandbox.');
    const id = crypto.randomUUID();
    const clone: ComposeSession = {
      ...session,
      composeId: id,
      accountId,
      provider: account.source as ComposeSession['provider'],
      from: account.address ?? `me@${account.id}.example.test`,
      kind: 'new',
      target: { kind: 'new', accountId },
      revision: 1,
      localSavedRevision: 1,
      providerSavedRevision: null,
      reused: false,
      unthreadedCopy: true,
      status: {
        state: 'saved',
        composeId: id,
        revision: 1,
        localSavedRevision: 1,
        providerSavedRevision: null,
        operationId: id,
      },
    };
    return updateSession(clone);
  };
  const updateSession = (session: ComposeSession) => {
    runtime.write('mail-drafts', { ...drafts(), [session.composeId]: session });
    runtime.emit('onComposeStatus', session.status);
    runtime.notify('This is a simulated mail action. No provider received a message.');
    return session;
  };
  function mailRecipients(fields: ComposeFields) {
    const seen = new Set<string>();
    return (['to', 'cc', 'bcc'] as const).flatMap((role) =>
      fields[role].split(/[,;]+/).flatMap((value) => {
        const address = (value.trim().match(/<?([\w.+-]+@[\w.-]+)>?$/)?.[1] ?? value.trim()).toLowerCase();
        if (!address || seen.has(address)) return [];
        seen.add(address);
        return [{ role, address }];
      }),
    );
  }
  const recipientAddresses = (fields: ComposeFields) => mailRecipients(fields).map((entry) => entry.address);
  const ensureSentRow = (record: InspectionItem) => {
    if (!record.accountId || !record.id.startsWith('sandbox-sent-')) return;
    const key = `${record.source}:${record.accountId}:${record.id}`;
    if (workspace.conversations.some((row) => row.key === key)) return;
    workspace.recordConversationKeys[record.id] = key;
    workspace.conversationMessages[key] = [record.id];
    workspace.conversations.push({
      key,
      conversation: {
        source: record.source as InboxConversationRow['conversation']['source'],
        accountId: record.accountId,
        identity: { kind: 'native', id: record.id },
      },
      representative: record,
      targetId: record.id,
      targetUnread: false,
      messageCount: 1,
      unreadCount: 0,
      stars: [],
      starred: false,
      priorityGroup: null,
    });
  };
  const finishMailSend = (session: ComposeSession) => {
    if (session.status.state !== 'undo') return session;
    const current = drafts()[session.composeId];
    if (current?.status.state === 'sent') return current;
    const parentId = 'recordId' in session.target ? session.target.recordId : null;
    const parentRow = parentId ? rowForRecord(parentId) : null;
    const addresses = recipientAddresses(session.fields);
    const contacts = addresses.flatMap((address) => {
      const contact = workspace.contacts.find((person) => identityForContact(person.id, session.provider) === address);
      return contact ? [contact] : [];
    });
    const lead = contacts[0];
    const account = workspace.accounts.find((item) => item.id === session.accountId);
    const record: InspectionItem = {
      id: parentRow ? `${parentRow.key}:sent:${session.composeId}` : `sandbox-sent-${session.composeId}`,
      source: session.provider,
      accountId: session.accountId,
      title: session.fields.subject || null,
      preview: session.fields.markdown,
      timestamp: Date.now(),
      context: account?.kind ?? 'work',
      direction: 'outgoing',
      unread: false,
      from: 'Me',
      who: {
        kind: 'person',
        name: lead?.displayName ?? addresses[0] ?? 'Recipient',
        to: true,
        more: Math.max(0, addresses.length - 1),
        contact: lead
          ? { id: lead.id, name: lead.displayName, verified: lead.status === 'known', avatarUri: null }
          : null,
        identity: addresses[0] ?? null,
      },
    };
    saveSentRecord(
      record,
      contacts.map((person) => person.id),
    );
    runtime.write('sent-recipient-addresses', { ...sentRecipients(), [record.id]: addresses });
    runtime.write('sent-recipient-roles', {
      ...runtime.read<Record<string, Record<string, string>>>('sent-recipient-roles', {}),
      [record.id]: Object.fromEntries(mailRecipients(session.fields).map((r) => [r.address, r.role])),
    });
    ensureSentRow(record);
    emitInbox('inbox-navigation');
    return updateSession({
      ...session,
      status: {
        state: 'sent',
        composeId: session.composeId,
        revision: session.revision,
        localSavedRevision: session.revision,
        providerSavedRevision: null,
        operationId: session.composeId,
      },
    });
  };
  const settleDueMailSend = (session: ComposeSession) =>
    session.status.state === 'undo' && Date.now() >= session.status.sendsAt ? finishMailSend(session) : session;
  const scheduleMailSend = (session: ComposeSession) => {
    if (session.status.state !== 'undo') return;
    const old = sendTimers.get(session.composeId);
    if (old) clearTimeout(old);
    const remaining = session.status.sendsAt - Date.now();
    if (remaining <= 0) {
      finishMailSend(session);
      return;
    }
    sendTimers.set(
      session.composeId,
      setTimeout(() => {
        sendTimers.delete(session.composeId);
        const current = drafts()[session.composeId];
        if (current?.status.state === 'undo' && current.status.attemptId === session.composeId) finishMailSend(current);
      }, remaining),
    );
  };
  const mediaManifest = (recordId: string): ContentMediaManifest | null => {
    const record = allRecords().find((item) => item.id === recordId);
    const files = workspace.media[recordId];
    if (!record || !record.accountId || !visibleAccount(record.accountId) || !files?.length) return null;
    return {
      recordId,
      accountId: record.accountId,
      source: record.source as ContentMediaManifest['source'],
      revision: 1,
      grantId: files[0]!.id,
      attachments: files.map((file): ContentMediaDescriptor => ({
        id: file.id,
        filename: file.filename,
        kind: file.mimeType.startsWith('image/') ? 'image' : 'unsupported',
        mimeType: file.mimeType,
        preview: 'ready',
        state: 'ready',
        url: file.dataUrl,
      })),
    };
  };

  for (const record of sent()) ensureSentRow(record);
  for (const session of Object.values(drafts())) scheduleMailSend(session);
  return {
    contentMedia: (recordId) => mediaManifest(recordId),
    contactMediaPreviews: (recordIds) => recordIds.flatMap((id) => mediaManifest(id) ?? []),
    prepareContentMedia: ({ grantId, fileId }) =>
      Object.values(workspace.media)
        .flat()
        .find((file) => file.id === fileId && file.id === grantId)
        ? (Object.values(workspace.media)
            .flat()
            .filter((file) => file.id === fileId)
            .map((file): ContentMediaDescriptor => ({
              id: file.id,
              filename: file.filename,
              kind: file.mimeType.startsWith('image/') ? 'image' : 'unsupported',
              mimeType: file.mimeType,
              preview: 'ready',
              state: 'ready',
              url: file.dataUrl,
            }))[0] ?? null)
        : null,
    releaseContentMedia: () => undefined,
    openContentPdf: () => false,
    saveSourceFileCopy: (id) => {
      if (
        !Object.values(workspace.media)
          .flat()
          .some((file) => file.id === id)
      )
        throw new Error('This sandbox attachment is unavailable.');
      runtime.notify('This is a local fixture attachment. No source file was changed.');
    },
    attachmentAction: (id) => {
      if (
        !Object.values(workspace.media)
          .flat()
          .some((file) => file.id === id)
      )
        throw new Error('This sandbox attachment is unavailable.');
      runtime.notify('This is a simulated attachment action.');
    },
    accountMode: () => ({
      mode: accountMode(),
      kinds: workspace.accounts.map((account) => ({
        accountId: account.id,
        kind: accountKinds()[account.id] ?? account.kind,
        chosen: !!accountKinds()[account.id],
      })),
    }),
    setAccountMode: (mode) => {
      runtime.write('account-mode', mode);
      emitInbox('account-mode');
      return {
        mode,
        kinds: workspace.accounts.map((account) => ({
          accountId: account.id,
          kind: accountKinds()[account.id] ?? account.kind,
          chosen: !!accountKinds()[account.id],
        })),
      };
    },
    setAccountKind: (id, kind) => {
      const kinds = accountKinds();
      if (kind) kinds[id] = kind;
      else delete kinds[id];
      runtime.write('account-kinds', kinds);
      emitInbox('account-mode');
      return {
        mode: accountMode(),
        kinds: workspace.accounts.map((account) => ({
          accountId: account.id,
          kind: kinds[account.id] ?? account.kind,
          chosen: !!kinds[account.id],
        })),
      };
    },
    setAccountGroupKind: (_provider, id, kind) => {
      const kinds = accountKinds();
      kinds[id] = kind;
      runtime.write('account-kinds', kinds);
      emitInbox('account-mode');
      return {
        mode: accountMode(),
        kinds: workspace.accounts.map((account) => ({
          accountId: account.id,
          kind: kinds[account.id] ?? account.kind,
          chosen: !!kinds[account.id],
        })),
      };
    },
    inboxNavigation: () =>
      runtime.read('inbox-navigation', {
        choice: { kind: 'all' as const },
        filtersShown: true,
        filtersRowShown: true,
        sort: 'newest' as const,
      }),
    setInboxNavigation: (value) => {
      runtime.write('inbox-navigation', value);
      emitInbox('inbox-navigation');
      return value;
    },
    chatNavigation,
    setChatNavigation: (value) => {
      runtime.write('chat-navigation', value);
      emitChat('navigation');
      return chatNavigation();
    },
    chatConversations: ({ scope, cursor, limit, kinds, order }) => {
      const rows = chatRows(scope)
        .map(sourceConversation)
        .filter((item) => !kinds || kinds.includes(item.kind))
        .sort((a, b) =>
          order === 'alphabetical' ? a.label.localeCompare(b.label) : (b.newest ?? 0) - (a.newest ?? 0),
        );
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 50;
      return {
        items: rows.slice(offset, offset + count),
        total: rows.length,
        nextCursor: offset + count < rows.length ? String(offset + count) : null,
      };
    },
    chatRecentDirects: (scope) =>
      chatRows(scope)
        .map(sourceConversation)
        .filter((item) => item.kind === 'direct')
        .sort((a, b) => (b.newest ?? 0) - (a.newest ?? 0))
        .slice(0, 15),
    chatRecipients: (source, accountId, query, exclude) => {
      if (
        !workspace.accounts.some(
          (account) => account.id === accountId && account.source === source && visibleAccount(account.id),
        )
      )
        return [];
      const seen = new Set<string>();
      return workspace.conversations
        .filter((row) => row.conversation.source === source && row.conversation.accountId === accountId)
        .flatMap((row): ChatRecipient[] => {
          const who = row.representative.who;
          if (
            !who?.identity ||
            !who.name.toLowerCase().includes(query.toLowerCase()) ||
            exclude.includes(who.identity) ||
            seen.has(who.identity)
          )
            return [];
          seen.add(who.identity);
          return [
            {
              source,
              accountId,
              nativeId: who.identity,
              kind: source === 'slack' ? 'slack-user' : who.identity.includes('@') ? 'email' : 'phone',
              label: who.name,
              contactId: who.contact?.id ?? null,
            },
          ];
        });
    },
    matchChatRecipients: (source, accountId, recipients) => {
      if (recipients.length !== 1) return null;
      const recipient = recipients[0]!;
      const row = workspace.conversations.find(
        (item) =>
          item.conversation.source === source &&
          item.conversation.accountId === accountId &&
          item.representative.who?.identity === recipient.nativeId,
      );
      return row ? { source, accountId, nativeConversationId: row.conversation.identity.id } : null;
    },
    chatFavoriteState: (target) =>
      target.kind === 'contact' ? contactFavorite(target.contactId) : favoriteKeys().has(favoriteKey(target)),
    setChatFavorite: (target, favorite) => {
      if (target.kind === 'conversation' && !chatRow(target.conversation))
        throw new Error('This sandbox conversation is unavailable.');
      if (target.kind === 'contact') {
        if (!allContacts().some((person) => person.id === target.contactId))
          throw new Error('This sandbox Contact is unavailable.');
        runtime.write('contact-profiles', {
          ...contactProfiles(),
          [target.contactId]: { ...contactProfiles()[target.contactId], favorite },
        });
      }
      const ids = favoriteKeys();
      if (favorite) ids.add(favoriteKey(target));
      else ids.delete(favoriteKey(target));
      runtime.write('chat-favorite-keys', [...ids]);
      if (target.kind === 'search') {
        const targets = favoriteTargets();
        if (favorite) targets[favoriteKey(target)] = target;
        else delete targets[favoriteKey(target)];
        runtime.write('chat-favorite-targets', targets);
      }
      emitChat('favorites', target.kind === 'conversation' ? [target.conversation.accountId] : []);
    },
    removeChatFavorite: (id) => {
      const ids = favoriteKeys();
      ids.delete(id);
      runtime.write('chat-favorite-keys', [...ids]);
      if (id.startsWith('contact:')) {
        const contactId = id.slice('contact:'.length);
        runtime.write('contact-profiles', {
          ...contactProfiles(),
          [contactId]: { ...contactProfiles()[contactId], favorite: false },
        });
      }
      const targets = favoriteTargets();
      delete targets[id];
      runtime.write('chat-favorite-targets', targets);
      emitChat('favorites');
    },
    chatFavorites: ({ scope, cursor, limit }) => {
      const rows = chatRows(scope ?? chatNavigation())
        .filter((row) =>
          favoriteKeys().has(
            chatKey({
              source: row.conversation.source as SourceConversationRef['source'],
              accountId: row.conversation.accountId,
              nativeConversationId: row.conversation.identity.id,
            }),
          ),
        )
        .map(sourceConversation);
      const conversationItems: ChatFavorite[] = rows.map((item) => ({
        id: chatKey(item),
        target: {
          kind: 'conversation',
          conversation: {
            source: item.source,
            accountId: item.accountId,
            nativeConversationId: item.nativeConversationId,
          },
        },
        label: item.label,
        available: true,
        createdAt: workspace.now,
        origins: ['local'],
        conversationKind: item.kind,
      }));
      const contactItems: ChatFavorite[] = allContacts()
        .filter((person) => contactFavorite(person.id))
        .map((person) => ({
          id: `contact:${person.id}`,
          target: { kind: 'contact', contactId: person.id },
          label: contactProfiles()[person.id]?.displayName ?? person.displayName,
          available: true,
          createdAt: workspace.now,
          origins: ['local'],
        }));
      const searchItems: ChatFavorite[] = [...favoriteKeys()].flatMap((id) => {
        const target = favoriteTargets()[id];
        return target?.kind === 'search'
          ? [
              {
                id,
                target,
                label: target.query,
                available: true,
                createdAt: workspace.now,
                origins: ['local' as const],
              },
            ]
          : [];
      });
      const items = [...conversationItems, ...contactItems, ...searchItems];
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 50;
      return {
        items: items.slice(offset, offset + count),
        total: items.length,
        nextCursor: offset + count < items.length ? String(offset + count) : null,
      };
    },
    chatRecordTarget: (recordId) => {
      const row = rowForRecord(recordId);
      return row && CHAT.has(row.conversation.source)
        ? {
            conversation: {
              source: row.conversation.source as SourceConversationRef['source'],
              accountId: row.conversation.accountId,
              nativeConversationId: row.conversation.identity.id,
            },
            messageId: recordId,
            parentId: null,
          }
        : null;
    },
    chatNativeRecord: (ref, nativeId) => {
      const row = chatRow(ref);
      return row?.targetId === nativeId ||
        row?.representative.id === nativeId ||
        (row && rowRecords(row).some((record) => record.id === nativeId))
        ? nativeId
        : null;
    },
    chatHistory: ({ conversation }) => {
      const row = chatRow(conversation);
      if (!row) throw new Error('This sandbox conversation is unavailable.');
      return chatHistoryFor(row);
    },
    chatThreads: ({ scope, cursor, limit }) => {
      const rows = threadsFor(scope);
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 20;
      return {
        items: rows.slice(offset, offset + count),
        total: rows.length,
        nextCursor: offset + count < rows.length ? String(offset + count) : null,
        mentionCoverage: [],
      };
    },
    chatDiscussionState: (ref) => ({ parentId: ref.parentId, followed: followedKeys().has(threadKey(ref)) }),
    setChatFollow: (ref, follow) => {
      const row = chatRow(ref);
      if (!row || !rowRecords(row).some((record) => record.id === ref.parentId))
        throw new Error('This sandbox discussion is unavailable.');
      const keys = followedKeys();
      if (follow) keys.add(threadKey(ref));
      else keys.delete(threadKey(ref));
      runtime.write('chat-followed-keys', [...keys]);
      emitChat('follow', [ref.accountId]);
    },
    chatThreadExcerpts: ({ scope, discussions }) =>
      discussions.map((discussion) => {
        const row = chatRow(discussion);
        const messages =
          row && chatRows(scope).some((item) => item.key === row.key) ? threadMessages(row, discussion.parentId) : [];
        return {
          discussion,
          original: messages.find((message) => message.id === discussion.parentId) ?? null,
          latest: messages.filter((message) => message.id !== discussion.parentId).slice(-2),
          hidden: Math.max(0, messages.length - 3),
          replies: Math.max(0, messages.length - 1),
          generation: 'sandbox',
          incomplete: false,
        };
      }),
    chatThreadReplies: ({ discussion, scope }) => {
      const row = chatRow(discussion);
      const messages =
        row && chatRows(scope).some((item) => item.key === row.key)
          ? threadMessages(row, discussion.parentId).filter((message) => message.id !== discussion.parentId)
          : [];
      return { messages, olderCursor: null, total: messages.length };
    },
    chatSelectedMessages: (ref, ids) => {
      const row = chatRow(ref);
      return row ? chatHistoryFor(row).messages.filter((message) => ids.includes(message.nativeId)) : [];
    },
    markChatRecords: (ids, read) => {
      const current = readIds();
      for (const id of ids)
        if (read) current.add(id);
        else current.delete(id);
      runtime.write('read-record-ids', [...current]);
      emitChat('read');
      emitInbox('inbox-navigation');
    },
    markChatConversationRead: (ref) => {
      const row = chatRow(ref);
      if (!row) throw new Error('This sandbox conversation is unavailable.');
      const current = readIds();
      for (const record of rowRecords(row)) current.add(record.id);
      runtime.write('read-record-ids', [...current]);
      emitChat('read', [ref.accountId]);
      emitInbox('inbox-navigation');
      return {
        id: crypto.randomUUID(),
        state: 'complete',
        total: row.messageCount,
        processed: row.messageCount,
        skipped: 0,
        error: null,
      };
    },
    chatReadJobs: () => [],
    chatDraftForConversation: (ref, parentId) =>
      Object.values(chatDrafts()).find(
        (draft) =>
          draft.source === ref.source &&
          draft.accountId === ref.accountId &&
          draft.nativeConversationId === ref.nativeConversationId &&
          draft.parentId === parentId,
      ) ?? null,
    chatDraft: (id) => chatDrafts()[id] ?? null,
    addChatDraftFiles: (id) => {
      const draft = chatDrafts()[id];
      if (!draft) throw new Error('This sandbox chat draft is unavailable.');
      const fixture = Object.values(workspace.media).flat()[0];
      if (!fixture) throw new Error('No fixture attachment is available.');
      const file = {
        id: fixture.id,
        draftId: id,
        filename: fixture.filename,
        bytes: fixture.dataUrl.length,
        state: 'ready' as const,
        error: null,
      };
      const updated = {
        ...draft,
        files: draft.files.some((item) => item.id === file.id) ? draft.files : [...draft.files, file],
        updatedAt: Date.now(),
      };
      runtime.write('chat-drafts', { ...chatDrafts(), [id]: updated });
      emitChat('files', [draft.accountId]);
      runtime.notify('Added a local fixture attachment to this draft.');
    },
    removeChatDraftFile: (id) => {
      const draftsById = chatDrafts();
      const draft = Object.values(draftsById).find((item) => item.files.some((file) => file.id === id));
      if (!draft) throw new Error('This sandbox draft attachment is unavailable.');
      draftsById[draft.id] = { ...draft, files: draft.files.filter((item) => item.id !== id), updatedAt: Date.now() };
      runtime.write('chat-drafts', draftsById);
      emitChat('files', [draft.accountId]);
    },
    revealChatDraftFile: (id) => {
      const file = Object.values(chatDrafts())
        .flatMap((draft) => draft.files)
        .find((item) => item.id === id);
      if (!file) throw new Error('This sandbox draft attachment is unavailable.');
      runtime.notify(`${file.filename} is a fixture attachment. No local file was opened.`);
    },
    whatsappStartDraft: (request) => {
      const account = workspace.accounts.find((item) => item.id === request.accountId && item.source === 'whatsapp');
      if (!account || !visibleAccount(account.id)) throw new Error('This WhatsApp account is unavailable.');
      const recipients: ChatRecipient[] =
        request.mode === 'selected'
          ? request.recipients
          : [
              {
                source: 'whatsapp',
                accountId: request.accountId,
                nativeId: request.phone,
                kind: 'phone',
                label: request.phone,
                contactId: null,
              },
            ];
      const match =
        recipients.length === 1
          ? workspace.conversations.find(
              (row) =>
                row.conversation.source === 'whatsapp' &&
                row.conversation.accountId === request.accountId &&
                row.representative.who?.identity === recipients[0]!.nativeId,
            )
          : null;
      const id = crypto.randomUUID(),
        now = Date.now(),
        nativeConversationId = match?.conversation.identity.id ?? null;
      const draft: ChatDraft = {
        id,
        source: 'whatsapp',
        accountId: request.accountId,
        nativeConversationId,
        parentId: null,
        recipients,
        body: '',
        revision: 1,
        createdAt: now,
        updatedAt: now,
        files: [],
        whatsappPreparation: {
          version: 1,
          recipientProofs: [],
          conversationJid: nativeConversationId,
          group: null,
          quote: null,
          mentions: [],
        },
      };
      runtime.write('chat-drafts', { ...chatDrafts(), [id]: draft });
      emitChat('drafts', [draft.accountId]);
      return draft;
    },
    whatsappSavePendingDraft: ({ draftId, revision, body }) => {
      const old = chatDrafts()[draftId];
      if (!old || old.source !== 'whatsapp' || old.revision !== revision)
        throw new Error('This WhatsApp draft changed. Reopen it.');
      const draft = { ...old, body, revision: revision + 1, updatedAt: Date.now() };
      runtime.write('chat-drafts', { ...chatDrafts(), [draftId]: draft });
      emitChat('drafts', [draft.accountId]);
      return draft;
    },
    imessageStartDraft: ({ accountId, address, service }) => {
      const account = workspace.accounts.find((item) => item.id === accountId && item.source === 'imessage');
      if (!account || !visibleAccount(account.id)) throw new Error('This Messages account is unavailable.');
      const match = workspace.conversations.find(
        (row) =>
          row.conversation.source === 'imessage' &&
          row.conversation.accountId === accountId &&
          row.representative.who?.identity === address,
      );
      const id = crypto.randomUUID(),
        now = Date.now();
      const draft: ChatDraft = {
        id,
        source: 'imessage',
        accountId,
        nativeConversationId: match?.conversation.identity.id ?? null,
        parentId: null,
        recipients: [
          {
            source: 'imessage',
            accountId,
            nativeId: address,
            kind: address.includes('@') ? 'email' : 'phone',
            label: match?.representative.who?.name ?? address,
            contactId: match?.representative.who?.contact?.id ?? null,
          },
        ],
        body: '',
        revision: 1,
        createdAt: now,
        updatedAt: now,
        files: [],
        imessagePreparation: {
          version: 1,
          draftRevision: 1,
          target: match
            ? { kind: 'conversation', guid: match.conversation.identity.id, rowId: null }
            : { kind: 'direct', address },
          service,
          directApproved: !!match,
        },
      };
      runtime.write('chat-drafts', { ...chatDrafts(), [id]: draft });
      emitChat('drafts', [accountId]);
      return draft;
    },
    saveChatDraft: ({ id, revision, target, body, slackComposition, whatsappPreparation, imessagePreparation }) => {
      const existing = id ? chatDrafts()[id] : undefined;
      if (existing && existing.revision !== revision) throw new Error('The sandbox chat draft changed. Reopen it.');
      if (!workspace.accounts.some((account) => account.id === target.accountId && account.source === target.source))
        throw new Error('This sandbox chat account is unavailable.');
      const draftId = id ?? crypto.randomUUID(),
        now = Date.now();
      const draft: ChatDraft = {
        ...target,
        id: draftId,
        body,
        revision: revision + 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        files: existing?.files ?? [],
        ...(slackComposition ? { slackComposition } : {}),
        ...(whatsappPreparation ? { whatsappPreparation } : {}),
        ...(imessagePreparation ? { imessagePreparation } : {}),
      };
      runtime.write('chat-drafts', { ...chatDrafts(), [draftId]: draft });
      emitChat('drafts', [target.accountId]);
      return draft;
    },
    discardChatDraft: (id, revision) => {
      const all = chatDrafts();
      if (all[id] && all[id].revision !== revision) throw new Error('The sandbox chat draft changed. Reopen it.');
      const accountId = all[id]?.accountId;
      delete all[id];
      runtime.write('chat-drafts', all);
      emitChat('drafts', accountId ? [accountId] : []);
    },
    slackSendDraftAttempt: (draftId) =>
      Object.values(slackAttempts()).find((attempt) => attempt.draftId === draftId) ?? null,
    slackMentionSuggestions: ({ accountId, query, limit }) => {
      if (
        !workspace.accounts.some(
          (account) => account.id === accountId && account.source === 'slack' && visibleAccount(account.id),
        )
      )
        return [];
      const contactIds = new Set(
        workspace.records
          .filter((record) => record.source === 'slack' && record.accountId === accountId)
          .flatMap((record) => workspace.recordContacts[record.id] ?? []),
      );
      return workspace.contacts
        .filter(
          (contact) =>
            contactIds.has(contact.id) && contact.displayName.toLowerCase().includes((query ?? '').toLowerCase()),
        )
        .slice(0, limit ?? 20)
        .map((contact) => ({
          userId: `U${contact.id.toUpperCase().replace(/[^A-Z0-9]/g, '')}`,
          label: contact.displayName,
          handle: `@${contact.displayName.split(' ')[0]?.toLowerCase() ?? 'person'}`,
        }));
    },
    slackEmojiCatalog: ({ accountId }) =>
      workspace.accounts.some(
        (account) => account.id === accountId && account.source === 'slack' && visibleAccount(account.id),
      )
        ? [{ name: 'shipit', image: null, animated: false, aliasChar: '🚀' }]
        : [],
    slackSendAttempt: (id) => slackAttempts()[id] ?? null,
    /**
     * Where a new message's send opens, by the record this sandbox saved for it: a sent record is named by its send
     * (`<conversation key>:sent:<id>`, or `sandbox-sent-<id>` for mail without a conversation). The id is the Slack
     * attempt, the mail compose session, or a WhatsApp or Messages batch's first part. Until the record exists the
     * send waits; a send this sandbox does not hold is stopped.
     */
    newMessageDestination: ({ source, accountId, draftId, attemptId }) => {
      const sentId =
        source === 'whatsapp'
          ? whatsappBatches()[attemptId]?.draftId === draftId
            ? whatsappBatches()[attemptId]?.operations[0]?.id
            : undefined
          : source === 'imessage'
            ? imessageBatches()[attemptId]?.draftId === draftId
              ? imessageBatches()[attemptId]?.parts[0]?.id
              : undefined
            : source === 'slack'
              ? slackAttempts()[attemptId]?.draftId === draftId
                ? attemptId
                : undefined
              : drafts()[attemptId]
                ? attemptId
                : undefined;
      if (!sentId || !visibleAccount(accountId)) return { state: 'stopped' };
      const record = sent().find(
        (item) =>
          item.source === source &&
          item.accountId === accountId &&
          (item.id === `sandbox-sent-${sentId}` || item.id.endsWith(`:sent:${sentId}`)),
      );
      const row = record ? rowForRecord(record.id) : undefined;
      return record && row
        ? { state: 'ready', recordId: record.id, conversation: row.conversation }
        : { state: 'waiting' };
    },
    slackSendAttempts: ({ accountId, draftId, cursor, limit }) => {
      const all = Object.values(slackAttempts())
        .filter((attempt) => attempt.accountId === accountId && (!draftId || attempt.draftId === draftId))
        .sort((a, b) => b.createdAt - a.createdAt);
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 50;
      return {
        items: all.slice(offset, offset + count),
        nextCursor: offset + count < all.length ? String(offset + count) : null,
      };
    },
    slackSendAction: (action) => {
      if (action.action !== 'send') {
        const attempt = slackAttempts()[action.attemptId];
        if (!attempt) throw new Error('This sandbox send attempt is unavailable.');
        return attempt;
      }
      const draft = chatDrafts()[action.draftId];
      if (
        !draft ||
        draft.source !== 'slack' ||
        draft.revision !== action.revision ||
        !draft.nativeConversationId ||
        !draft.body.trim()
      )
        throw new Error('This Slack draft is not ready to send in the sandbox.');
      const row = chatRow({
        source: 'slack',
        accountId: draft.accountId,
        nativeConversationId: draft.nativeConversationId,
      });
      if (!row || !visibleAccount(draft.accountId)) throw new Error('This Slack conversation is unavailable.');
      const existing = Object.values(slackAttempts()).find(
        (attempt) =>
          attempt.draftId === draft.id && attempt.draftRevision === draft.revision && attempt.state === 'acknowledged',
      );
      if (existing) return existing;
      const id = crypto.randomUUID(),
        at = Date.now(),
        ts = String(at / 1000);
      const receipt = {
        teamId: 'TSANDBOX',
        selfId: 'USANDBOX',
        conversationId: draft.nativeConversationId,
        threadTs: draft.parentId,
        ts,
        clientMessageId: action.requestId,
      };
      const attempt: SlackSendAttempt = {
        id,
        accountId: draft.accountId,
        generation: 1,
        teamId: 'TSANDBOX',
        selfId: 'USANDBOX',
        draftId: draft.id,
        draftRevision: draft.revision,
        predecessorId: null,
        nativeConversationId: draft.nativeConversationId,
        parentId: draft.parentId,
        body: draft.body,
        composition: draft.slackComposition ?? null,
        payload: draft.body,
        payloadDigest: 'sandbox',
        clientMessageId: action.requestId,
        state: 'acknowledged',
        error: null,
        retryAfter: null,
        receipt,
        published: true,
        createdAt: at,
        updatedAt: at,
      };
      runtime.write('slack-send-attempts', { ...slackAttempts(), [id]: attempt });
      const record: InspectionItem = {
        id: `${row.key}:sent:${id}`,
        source: 'slack',
        accountId: draft.accountId,
        title: null,
        preview: draft.body,
        timestamp: at,
        context: 'work',
        direction: 'outgoing',
        unread: false,
        label: row.representative.label ?? null,
        from: 'Me',
        who: chatSendPeople(draft, row).who,
      };
      saveSentRecord(record, chatSendPeople(draft, row).ids);
      runtime.emit('onSlackSendChanged', {
        accountId: draft.accountId,
        attemptId: id,
        sequence: at,
        state: 'acknowledged',
      });
      emitChat('drafts', [draft.accountId]);
      emitInbox('inbox-navigation');
      runtime.notify('Simulated Slack send. No message was sent to Slack.');
      return attempt;
    },
    whatsappBatches: ({ accountId, draftId, cursor, limit }) => {
      const all = Object.values(whatsappBatches()).filter(
        (batch) => batch.accountId === accountId && (!draftId || batch.draftId === draftId),
      );
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 50;
      return {
        rows: all.slice(offset, offset + count),
        nextCursor: offset + count < all.length ? String(offset + count) : null,
      };
    },
    whatsappBatch: (accountId, id) => (whatsappBatches()[id]?.accountId === accountId ? whatsappBatches()[id]! : null),
    whatsappSendAction: (action) => {
      if (action.action === 'check' || action.action === 'retry' || action.action === 'repeat-uncertain') {
        const operation = Object.values(whatsappBatches())
          .flatMap((batch) => batch.operations)
          .find((item) => item.id === action.operationId);
        return operation?.state === 'sent'
          ? { state: 'sent', operationId: operation.id, nativeMessageId: operation.nativeMessageId ?? operation.id }
          : { state: 'rejected', code: 'sandbox-operation-unavailable' };
      }
      if (
        action.action === 'cancel' ||
        action.action === 'send-remaining' ||
        action.action === 'resolve-group' ||
        action.action === 'create-group'
      )
        return { state: 'rejected', code: 'sandbox-action-unavailable' };
      const draft = chatDrafts()[action.draftId];
      if (!draft || draft.source !== 'whatsapp' || draft.revision !== action.revision || !draft.nativeConversationId)
        return { state: 'rejected', code: 'sandbox-draft-unavailable' };
      const row = chatRow({
        source: 'whatsapp',
        accountId: draft.accountId,
        nativeConversationId: draft.nativeConversationId,
      });
      if (!row || !visibleAccount(draft.accountId))
        return { state: 'rejected', code: 'sandbox-conversation-unavailable' };
      if (action.action === 'preview')
        return {
          state: 'preview',
          draftId: draft.id,
          revision: draft.revision,
          previewId: crypto.randomUUID(),
          files: [],
        };
      if (!draft.body.trim()) return { state: 'rejected', code: 'sandbox-empty-message' };
      const existing = Object.values(whatsappBatches()).find(
        (batch) => batch.draftId === draft.id && batch.revision === draft.revision,
      );
      if (existing) return { state: 'accepted', batch: existing };
      const id = crypto.randomUUID(),
        operationId = crypto.randomUUID(),
        at = Date.now();
      const batch: WhatsappBatch = {
        id,
        draftId: draft.id,
        revision: draft.revision,
        accountId: draft.accountId,
        targetJid: draft.nativeConversationId,
        operations: [
          {
            id: operationId,
            batchId: id,
            partIndex: 0,
            kind: 'text',
            requestDigest: 'sandbox',
            state: 'sent',
            nativeMessageId: operationId,
            errorCode: null,
            synchronizationPending: false,
          },
        ],
      };
      runtime.write('whatsapp-batches', { ...whatsappBatches(), [id]: batch });
      const record: InspectionItem = {
        id: `${row.key}:sent:${operationId}`,
        source: 'whatsapp',
        accountId: draft.accountId,
        title: null,
        preview: draft.body,
        timestamp: at,
        context: 'personal',
        direction: 'outgoing',
        unread: false,
        label: row.representative.label ?? null,
        from: 'Me',
        who: chatSendPeople(draft, row).who,
      };
      saveSentRecord(record, chatSendPeople(draft, row).ids);
      runtime.emit('onWhatsappSendChanged', { accountId: draft.accountId, batchId: id });
      emitChat('drafts', [draft.accountId]);
      emitInbox('inbox-navigation');
      runtime.notify('Simulated WhatsApp send. No message was sent to WhatsApp.');
      return { state: 'accepted', batch };
    },
    imessageBatches: ({ accountId, draftId, conversationGuid, cursor, limit }) => {
      const all = Object.values(imessageBatches()).filter(
        (batch) =>
          batch.accountId === accountId &&
          (!draftId || batch.draftId === draftId) &&
          (!conversationGuid || (batch.target.kind === 'conversation' && batch.target.guid === conversationGuid)),
      );
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 50;
      return {
        items: all.slice(offset, offset + count),
        nextCursor: offset + count < all.length ? String(offset + count) : null,
      };
    },
    imessageBatch: (accountId, id) => (imessageBatches()[id]?.accountId === accountId ? imessageBatches()[id]! : null),
    imessageSendAction: (action) => {
      if (action.action !== 'accept') {
        if (action.action === 'convert-reply') return null;
        return imessageBatches()[action.batchId] ?? null;
      }
      const draft = chatDrafts()[action.draftId];
      if (!draft || draft.source !== 'imessage' || draft.revision !== action.revision || !draft.body.trim())
        throw new Error('This Messages draft is not ready to send in the sandbox.');
      if (!visibleAccount(draft.accountId)) throw new Error('This Messages account is unavailable.');
      const row = draft.nativeConversationId
        ? chatRow({ source: 'imessage', accountId: draft.accountId, nativeConversationId: draft.nativeConversationId })
        : null;
      if (!row) throw new Error('This Messages conversation is unavailable.');
      const existing = Object.values(imessageBatches()).find(
        (batch) => batch.draftId === draft.id && batch.revision === draft.revision,
      );
      if (existing) return existing;
      const id = crypto.randomUUID(),
        partId = crypto.randomUUID(),
        at = Date.now();
      const batch: ImessageBatch = {
        id,
        accountId: draft.accountId,
        draftId: draft.id,
        revision: draft.revision,
        service: action.expectedService,
        target: { kind: 'conversation', guid: draft.nativeConversationId!, rowId: null },
        body: draft.body,
        files: [],
        createdAt: at,
        parts: [
          {
            id: partId,
            batchId: id,
            index: 0,
            kind: 'text',
            state: 'observed',
            predecessorId: null,
            nativeGuid: partId,
            nativeRowId: null,
            errorCode: null,
            file: null,
            createdAt: at,
            updatedAt: at,
          },
        ],
      };
      runtime.write('imessage-batches', { ...imessageBatches(), [id]: batch });
      const record: InspectionItem = {
        id: `${row.key}:sent:${partId}`,
        source: 'imessage',
        accountId: draft.accountId,
        title: null,
        preview: draft.body,
        timestamp: at,
        context: 'personal',
        direction: 'outgoing',
        unread: false,
        label: row.representative.label ?? null,
        from: 'Me',
        who: chatSendPeople(draft, row).who,
      };
      saveSentRecord(record, chatSendPeople(draft, row).ids);
      runtime.emit('onImessageSendChanged', { accountId: draft.accountId, batchId: id });
      emitChat('drafts', [draft.accountId]);
      emitInbox('inbox-navigation');
      runtime.notify('Simulated Messages send. No message was sent through Messages.');
      return batch;
    },
    openImessageInMessages: () => {
      const instruction = 'Simulated opening Messages. Continue exploring this fixture conversation in Brief.';
      runtime.notify(instruction);
      return { state: 'opened-app', instruction };
    },
    listInboxConversations: page,
    listPriorityDoneCounts: (scope) => {
      const counts = new Map<string, number>();
      for (const row of doneRows(scope)) {
        const id = priorityOf(row)?.id ?? 'always';
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      return [...counts].map(([groupId, count]) => ({ groupId, count }));
    },
    listPriorityDoneConversations: ({ groupId, limit, cursor, ...scope }) => {
      const rows = doneRows(scope)
        .filter((row) => (priorityOf(row)?.id ?? 'always') === groupId)
        .map((row) => ({ ...row, priorityGroup: priorityOf(row) }));
      const offset = Math.max(0, Number(cursor ?? 0) || 0);
      return {
        rows: rows.slice(offset, offset + limit),
        nextCursor: offset + limit < rows.length ? String(offset + limit) : null,
        generation: 'sandbox',
        conversationCount: rows.length,
        messageCount: rows.reduce((sum, row) => sum + row.messageCount, 0),
        nextChangeAt: null,
      };
    },
    inboxAccountCounts: (filter) =>
      workspace.conversations
        .filter((row) => visibleAccount(row.conversation.accountId))
        .reduce<Array<{ source: InboxConversationRow['conversation']['source']; accountId: string; count: number }>>(
          (list, row) => {
            let found = list.find((item) => item.accountId === row.conversation.accountId);
            if (!found) {
              found = { source: row.conversation.source, accountId: row.conversation.accountId, count: 0 };
              list.push(found);
            }
            found.count += filter?.unread ? readRow(row).unreadCount : row.messageCount;
            return list;
          },
          [],
        ),
    inboxStarred: ({ choice, limit, cursor, unread, dateBounds }) => {
      const p = page({
        ...inboxChoiceScope(choice),
        view: 'starred',
        limit: limit ?? 25,
        ...(cursor ? { cursor } : {}),
        ...(unread ? { unread } : {}),
        ...(dateBounds ? { dateBounds } : {}),
      });
      return {
        ...p,
        rows: p.rows.map((row) => ({
          ...row,
          origins: row.stars,
          starredMessageCount: rowRecords(row).filter((record) => starIds().has(record.id)).length,
          notSynced: false,
        })),
        unknownSources: [],
      };
    },
    inboxFilterCounts: () =>
      workspace.accounts
        .filter((account) => visibleAccount(account.id) && (MAIL.has(account.source) || CHAT.has(account.source)))
        .map((account) => {
          const rows = workspace.conversations.filter((row) => row.conversation.accountId === account.id).map(readRow);
          const mail = Object.values(drafts()).filter(
            (draft) => draft.accountId === account.id && draft.status.state !== 'sent',
          ).length;
          const chat = Object.values(chatDrafts()).filter((draft) => draft.accountId === account.id).length;
          return {
            accountId: account.id,
            source: account.source as InboxConversationRow['conversation']['source'],
            all: rows.reduce((sum, row) => sum + row.messageCount, 0),
            unread: rows.reduce((sum, row) => sum + row.unreadCount, 0),
            threadsWithNewReplies: rows.filter((row) =>
              rowRecords(row).some((record) => record.thread === 'reply' && record.unread && !readIds().has(record.id)),
            ).length,
            starred: rows.filter((row) => row.starred).length,
            drafts: mail + chat,
            sent: sent().filter((record) => record.accountId === account.id).length,
          };
        }),
    startInboxMarkAllRead: ({ choice }) => {
      const rows = scopedRows({ ...inboxChoiceScope(choice), limit: 50 });
      const ids = readIds();
      let marked = 0;
      for (const row of rows)
        for (const record of rowRecords(row))
          if (record.unread && !ids.has(record.id)) {
            ids.add(record.id);
            marked++;
          }
      runtime.write('read-record-ids', [...ids]);
      emitInbox('inbox-navigation');
      const job = {
        id: crypto.randomUUID(),
        state: 'complete' as const,
        total: marked,
        processed: marked,
        skipped: 0,
        error: null,
      };
      runtime.write('inbox-read-job', job);
      return job;
    },
    cancelInboxMarkAllRead: ({ jobId }) => {
      const job = runtime.read<{
        id: string;
        state: 'complete';
        total: number;
        processed: number;
        skipped: number;
        error: null;
      } | null>('inbox-read-job', null);
      if (!job || job.id !== jobId) throw new Error('This sandbox read job is unavailable.');
      return job;
    },
    inboxDrafts: ({ choice, cursor, limit }) => {
      const sources = INBOX_GROUP_SOURCES.email.concat(INBOX_GROUP_SOURCES.messaging);
      const rows = [
        ...Object.values(drafts())
          .filter((draft) => draft.status.state !== 'sent' && draft.status.state !== 'closed')
          .map((draft) => ({
            id: `draft:${draft.composeId}`,
            kind: 'email-draft' as const,
            source: draft.provider,
            accountId: draft.accountId,
            recordId: null,
            draftId: draft.composeId,
            to: draft.fields.to,
            subject: draft.fields.subject || null,
            excerpt: draft.fields.markdown,
            timestamp: workspace.now,
            conversation: null,
          })),
        ...Object.values(chatDrafts()).map((draft) => ({
          id: `draft:${draft.id}`,
          kind: 'local-draft' as const,
          source: draft.source,
          accountId: draft.accountId,
          recordId: null,
          draftId: draft.id,
          to: draft.recipients.map((item) => item.label).join(', '),
          subject: null,
          excerpt: draft.body,
          timestamp: draft.updatedAt,
          conversation: null,
        })),
      ]
        .filter(
          (row) =>
            visibleAccount(row.accountId) &&
            sources.includes(row.source) &&
            (choice.kind === 'all' ||
              (choice.kind === 'group'
                ? INBOX_GROUP_SOURCES[choice.group].includes(row.source)
                : choice.source === row.source && (!choice.accountId || choice.accountId === row.accountId))),
        )
        .sort((a, b) => b.timestamp - a.timestamp);
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 25;
      return {
        rows: rows.slice(offset, offset + count),
        total: rows.length,
        next: offset + count < rows.length ? String(offset + count) : null,
      };
    },
    inboxSent: ({ choice, cursor, limit }) => {
      const rows = sent()
        .filter(
          (record) =>
            record.accountId &&
            visibleAccount(record.accountId) &&
            (choice.kind === 'all' ||
              (choice.kind === 'group'
                ? INBOX_GROUP_SOURCES[choice.group].includes(record.source as 'gmail')
                : choice.source === record.source && (!choice.accountId || choice.accountId === record.accountId))),
        )
        .map((record) => ({
          id: `record:${record.id}`,
          kind: 'sent' as const,
          source: record.source as InboxConversationRow['conversation']['source'],
          accountId: record.accountId!,
          recordId: record.id,
          draftId: null,
          to: sentRecipients()[record.id]?.join(', ') ?? record.who?.name ?? '',
          subject: record.title,
          excerpt: record.preview,
          timestamp: record.timestamp ?? workspace.now,
          conversation: rowForRecord(record.id)?.conversation ?? null,
        }))
        .sort((a, b) => b.timestamp - a.timestamp);
      const offset = Math.max(0, Number(cursor ?? 0) || 0),
        count = limit ?? 25;
      return {
        rows: rows.slice(offset, offset + count),
        total: rows.length,
        next: offset + count < rows.length ? String(offset + count) : null,
      };
    },
    resolveInboxConversationTarget: ({ scope, recordId }) => {
      const base = rowForRecord(recordId);
      if (!base) return null;
      const row = readRow(base);
      const matching = scopedRows({ ...scope, limit: 25 });
      const index = matching.findIndex((item) => item.key === row.key);
      if (index < 0) return null;
      const cleanScope = Object.fromEntries(Object.entries(scope).filter(([, value]) => value !== undefined));
      return {
        scope: cleanScope,
        conversation: row.conversation,
        key: row.key,
        recordId,
        qualifying: true,
        attention: row.targetAttention ?? null,
        latestId: row.representative.id,
        previousId: matching[index - 1]?.targetId ?? null,
        nextId: matching[index + 1]?.targetId ?? null,
        messageCount: row.messageCount,
        stars: row.stars,
        starred: row.starred,
      };
    },
    inboxEmailHistory: ({ recordId, conversation }) => {
      const row = conversation ? rowOf(conversation) : rowForRecord(recordId);
      const rows = row ? rowRecords(row) : [];
      return { rows, total: rows.length, olderCursor: null, newerCursor: null };
    },
    inboxChatHistory: ({ recordId, conversation }) => {
      const row = conversation ? rowOf(conversation) : rowForRecord(recordId);
      if (!row || !CHAT.has(row.conversation.source)) throw new Error('This sandbox conversation is unavailable.');
      return { history: chatHistoryFor(row), discussion: null, anchorId: recordId, replies: {} };
    },
    setRecordRead: (id, read) => {
      const ids = readIds();
      if (read) ids.add(id);
      else ids.delete(id);
      runtime.write('read-record-ids', [...ids]);
      emitInbox('inbox-navigation');
    },
    markInboxConversationRead: (conversation) => {
      const row = rowOf(conversation);
      if (!row) throw new Error('This sandbox conversation is unavailable.');
      const ids = readIds();
      const records = rowRecords(row);
      for (const record of records) ids.add(record.id);
      ids.add(row.targetId);
      runtime.write('read-record-ids', [...ids]);
      emitInbox('inbox-navigation');
      return { marked: Math.max(records.filter((record) => record.unread).length, row.unreadCount) };
    },
    messageStarStates: (ids) => ids.map(starState),
    setMessageStar: (id, starred) => {
      const record = starTarget(id);
      const ids = starIds();
      if (starred) ids.add(id);
      else ids.delete(id);
      runtime.write('starred-record-ids', [...ids]);
      const native = nativeStar(record.source);
      const granted = native && starGranted(record.accountId!, record.source);
      runtime.notify(
        native && granted
          ? 'Simulated provider star sync. No provider star was changed.'
          : native
            ? 'Star saved locally. This fixture account has not allowed simulated provider star sync.'
            : 'Star saved only in this sandbox. No provider star was changed.',
      );
      return writeStarChoice(
        id,
        native ? (granted ? 'synced' : 'not-synced') : 'local',
        native && !granted ? 'consent' : null,
      );
    },
    messageReactionAction: ({ recordId, emoji, action }) => {
      const record = allRecords().find((item) => item.id === recordId);
      if (!record) return { ok: false, reason: 'target-unavailable' };
      if (record.source !== 'slack' && record.source !== 'whatsapp')
        return { ok: false, reason: 'reactions-unsupported' };
      if (!record.accountId || !visibleAccount(record.accountId)) return { ok: false, reason: 'account-unavailable' };
      if (record.source === 'whatsapp' && !('char' in emoji)) return { ok: false, reason: 'unknown-emoji' };
      if (action === 'dismiss') return { ok: false, reason: 'not-dismissable' };
      const value = 'char' in emoji ? emoji.char : emoji.slackName;
      const current = reactions(),
        choices = new Set(current[recordId] ?? []);
      if (action === 'add') choices.add(value);
      else choices.delete(value);
      current[recordId] = [...choices];
      runtime.write('message-reactions', current);
      runtime.emit('onMessageReactionsChanged', { recordId });
      runtime.notify('Simulated reaction. No reaction was sent to a provider.');
      return { ok: true };
    },
    retryMessageStar: (id) => {
      const record = starTarget(id);
      const state = starState(id);
      if (state.sync !== 'not-synced') return state;
      if (!nativeStar(record.source) || !starGranted(record.accountId!, record.source)) return state;
      runtime.notify('Simulated provider star retry. No provider star was changed.');
      return writeStarChoice(id, 'synced', null);
    },
    allowStarSync: (target) => {
      const account =
        'recordId' in target
          ? workspace.accounts.find((item) => item.id === starTarget(target.recordId).accountId)
          : workspace.accounts.find((item) => item.id === target.accountId);
      if (!account) throw new Error('This sandbox account is unavailable.');
      if (!nativeStar(account.source)) return { allowed: false };
      const grants = starGrants();
      grants.add(account.id);
      runtime.write('star-sync-granted-account-ids', [...grants]);
      runtime.notify('Simulated star sync permission for this fixture account. No provider was contacted.');
      return { allowed: true };
    },
    inboxStarredMessages: (conversation) => ({
      items: (rowOf(conversation) ? rowRecords(rowOf(conversation)!) : [])
        .filter((record) => starIds().has(record.id))
        .map((item) => ({ item, state: starState(item.id) })),
      nextCursor: null,
    }),
    setInboxStar: ({ conversation, starred }) => {
      const row = rowOf(conversation);
      if (!row) throw new Error('This sandbox conversation is unavailable.');
      const ids = conversationStars();
      if (starred) ids.add(row.key);
      else ids.delete(row.key);
      runtime.write('starred-conversation-keys', [...ids]);
      emitInbox('stars');
    },
    setConversationDone: ({ conversation, through }) => {
      const row = rowOf(conversation);
      if (!row) throw new Error('This sandbox conversation is unavailable.');
      const marks = done();
      const replaced = marks[row.key]?.through ?? null;
      if (through === null) delete marks[row.key];
      else marks[row.key] = { through, previous: replaced };
      runtime.write('done-conversations', marks);
      emitInbox('attention-done');
      return { replaced };
    },
    undoConversationDone: (conversation) => {
      const row = rowOf(conversation);
      if (!row) throw new Error('This sandbox conversation is unavailable.');
      const marks = done();
      const previous = marks[row.key]?.previous ?? null;
      if (previous === null) delete marks[row.key];
      else marks[row.key] = { through: previous, previous: null };
      runtime.write('done-conversations', marks);
      emitInbox('attention-done');
      return previous;
    },
    composeAccounts: () =>
      workspace.accounts
        .filter((account) => MAIL.has(account.source) && visibleAccount(account.id))
        .map((account) => ({
          accountId: account.id,
          address: account.address ?? `me@${account.id}.example.test`,
          provider: account.source as 'gmail' | 'apple-mail' | 'outlook-mail',
        })),
    composeOpen: (target) => {
      if (target.kind === 'resume') return settleDueMailSend(requireSession(target.composeId));
      const parent = target.kind === 'new' ? null : allRecords().find((item) => item.id === target.recordId);
      const accountId = target.kind === 'new' ? target.accountId : parent?.accountId;
      const account = workspace.accounts.find((item) => item.id === accountId && MAIL.has(item.source));
      if (!account || !visibleAccount(account.id)) throw new Error('This account cannot compose mail in the sandbox.');
      const id = crypto.randomUUID();
      const fields = {
        ...EMPTY_FIELDS,
        to: target.kind === 'new' ? (target.to ?? []).join(', ') : '',
        subject: target.kind === 'new' ? '' : (parent?.title ?? ''),
      };
      const status = {
        state: 'local' as const,
        composeId: id,
        revision: 1,
        localSavedRevision: 0,
        providerSavedRevision: null,
        operationId: id,
      };
      const cleanTarget = Object.fromEntries(
        Object.entries(target).filter(([, value]) => value !== undefined),
      ) as ComposeSession['target'];
      const session: ComposeSession = {
        composeId: id,
        accountId: account.id,
        provider: account.source as ComposeSession['provider'],
        from: account.address ?? `me@${account.id}.example.test`,
        kind: target.kind,
        target: cleanTarget,
        fields,
        revision: 1,
        localSavedRevision: 0,
        providerSavedRevision: null,
        capabilities: {
          newMessage: true,
          reply: true,
          replyAll: true,
          forward: true,
          editDraft: true,
          unavailableReason: null,
        },
        attachments: [],
        status,
        reused: false,
      };
      return updateSession(session);
    },
    composeSave: (id, revision, fields) => {
      const session = requireSession(id);
      if (session.revision !== revision) throw new Error('The sandbox draft changed. Reopen it before saving.');
      const nextRevision = revision + 1;
      return updateSession({
        ...session,
        fields,
        revision: nextRevision,
        localSavedRevision: nextRevision,
        status: {
          state: 'saved',
          composeId: id,
          revision: nextRevision,
          localSavedRevision: nextRevision,
          providerSavedRevision: null,
          operationId: id,
        },
      });
    },
    composeFlush: requireSession,
    composeSend: (id, revision) => {
      const session = requireSession(id);
      if (session.revision !== revision) throw new Error('The sandbox draft changed. Reopen it before sending.');
      if (!session.fields.to.trim()) throw new Error('Enter a recipient before sending.');
      if (session.status.state === 'undo') return session;
      const queued = updateSession({
        ...session,
        status: {
          state: 'undo',
          sendsAt: Date.now() + 5000,
          attemptId: id,
          composeId: id,
          revision,
          localSavedRevision: revision,
          providerSavedRevision: null,
          operationId: id,
        },
      });
      scheduleMailSend(queued);
      return queued;
    },
    composeUndo: (id) => {
      const session = settleDueMailSend(requireSession(id));
      if (session.status.state !== 'undo') throw new Error('This sandbox send cannot be undone.');
      const timer = sendTimers.get(id);
      if (timer) clearTimeout(timer);
      sendTimers.delete(id);
      return updateSession({
        ...session,
        status: {
          state: 'saved',
          composeId: id,
          revision: session.revision,
          localSavedRevision: session.revision,
          providerSavedRevision: null,
          operationId: id,
        },
      });
    },
    composeCheckSent: (id) => {
      return settleDueMailSend(requireSession(id));
    },
    composeCloneFrom: (id, revision, accountId) => {
      const session = requireSession(id);
      if (session.revision !== revision)
        throw new Error('The sandbox draft changed. Reopen it before changing accounts.');
      return cloneMailSession(session, accountId);
    },
    composeResolveConflict: (id, choice, revision) => {
      const session = requireSession(id);
      if (
        session.revision !== revision ||
        (session.status.state !== 'conflict' && session.status.state !== 'draft-gone')
      )
        throw new Error('This sandbox draft has no conflict to resolve.');
      if (choice === 'keep-separate') return cloneMailSession(session, session.accountId);
      runtime.notify('Loaded the saved fixture version of this draft. No provider was contacted.');
      return updateSession({
        ...session,
        status: {
          state: 'saved',
          composeId: id,
          revision,
          localSavedRevision: revision,
          providerSavedRevision: null,
          operationId: id,
        },
      });
    },
    composeResolveImport: (id, choice, revision) => {
      const session = requireSession(id);
      if (session.revision !== revision || !session.status.importBlocked)
        throw new Error('This sandbox draft has no import choice to resolve.');
      if (choice === 'separate') return cloneMailSession(session, session.accountId);
      return updateSession({
        ...session,
        status: {
          state: 'saved',
          composeId: id,
          revision,
          localSavedRevision: revision,
          providerSavedRevision: null,
          operationId: id,
        },
      });
    },
    composeQuitAnswer: (choice) => {
      runtime.write('compose-quit-answer', choice);
      runtime.notify('The browser sandbox stays open. Your draft remains in this tab.');
    },
    composeClose: (id) => {
      const session = requireSession(id);
      return { kind: 'closed', localSavedRevision: session.localSavedRevision, providerSavedRevision: null };
    },
    composePickAttachments: (id, revision) => {
      const session = requireSession(id);
      if (session.revision !== revision)
        throw new Error('The sandbox draft changed. Reopen it before adding an attachment.');
      const fixture = Object.values(workspace.media).flat()[0];
      if (!fixture) return { session, refused: 1, unreadable: 0 };
      const next = updateSession({
        ...session,
        revision: revision + 1,
        attachments: session.attachments.some((item) => item.attachmentId === fixture.id)
          ? session.attachments
          : [
              ...session.attachments,
              { attachmentId: fixture.id, name: fixture.filename, size: fixture.dataUrl.length, forwarded: false },
            ],
        status: {
          state: 'saved',
          composeId: id,
          revision: revision + 1,
          localSavedRevision: revision + 1,
          providerSavedRevision: null,
          operationId: id,
        },
        localSavedRevision: revision + 1,
      });
      return { session: next, refused: 0, unreadable: 0 };
    },
    composeRemoveAttachment: (id, revision, attachmentId) => {
      const session = requireSession(id);
      if (session.revision !== revision)
        throw new Error('The sandbox draft changed. Reopen it before removing an attachment.');
      if (!session.attachments.some((item) => item.attachmentId === attachmentId))
        throw new Error('This sandbox attachment is unavailable.');
      return updateSession({
        ...session,
        revision: revision + 1,
        attachments: session.attachments.filter((item) => item.attachmentId !== attachmentId),
        status: {
          state: 'saved',
          composeId: id,
          revision: revision + 1,
          localSavedRevision: revision + 1,
          providerSavedRevision: null,
          operationId: id,
        },
        localSavedRevision: revision + 1,
      });
    },
    composeDiscard: (id) => {
      const all = drafts();
      delete all[id];
      runtime.write('mail-drafts', all);
      return { kind: 'discarded' };
    },
    composeAbandon: (id) => {
      const all = drafts();
      delete all[id];
      runtime.write('mail-drafts', all);
    },
    composeReplyPreview: ({ kind, recordId }) => {
      const record = allRecords().find((item) => item.id === recordId);
      if (!record || !MAIL.has(record.source)) throw new Error('This mail message is unavailable.');
      return {
        to: kind === 'forward' ? '' : (record.who?.identity ?? ''),
        cc: '',
        subject: `${kind === 'forward' ? 'Fwd:' : 'Re:'} ${record.title ?? ''}`,
        names: {},
      };
    },
    emailThreadReplyDrafts: ({ recordIds }) =>
      Object.values(drafts())
        .filter(
          (session) =>
            session.status.state !== 'sent' &&
            session.target.kind !== 'new' &&
            session.target.kind !== 'resume' &&
            recordIds.includes(session.target.recordId),
        )
        .map((session) => ({
          draftId: session.composeId,
          kind: session.kind as 'reply' | 'reply-all' | 'forward',
          parentRecordId: (session.target as { recordId: string }).recordId,
          updatedAt: Date.now(),
        })),
    emailRecipientSuggestions: ({ query, exclude }) => {
      const needle = query.trim().toLowerCase(),
        ignored = new Set(exclude.map((value) => value.toLowerCase()));
      const seen = new Set<string>();
      return allRecords()
        .filter((record) => MAIL.has(record.source))
        .flatMap((record) => {
          const who = record.who,
            address = who?.identity;
          if (
            !who ||
            !address?.includes('@') ||
            ignored.has(address.toLowerCase()) ||
            seen.has(address.toLowerCase()) ||
            !(address.toLowerCase().includes(needle) || who.name.toLowerCase().includes(needle))
          )
            return [];
          seen.add(address.toLowerCase());
          return [{ address, name: who.name, contactId: who.contact?.id ?? null, kind: 'person' as const }];
        })
        .slice(0, 8);
    },
  };
}

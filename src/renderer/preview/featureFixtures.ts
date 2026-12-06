/** Fixed, fictional composer data for component stories. */
import type { ComposeSession, ComposeTarget } from '../../shared/web/emailCompose';
import type { ChatDraft, ChatDraftTarget } from '../../shared/web/chat';
import type { PreviewHandlers } from './bridge';
import { ACCOUNTS } from './data/cast';

export const storyMailAccount = {
  accountId: ACCOUNTS.gmail.id,
  address: ACCOUNTS.gmail.label,
  provider: 'gmail' as const,
};

const fields: ComposeSession['fields'] = {
  to: 'maya@northwind.example',
  cc: '',
  bcc: '',
  subject: 'Atlas review',
  markdown: 'Hi Maya,\n\nHere are the notes for our review.',
};

export function storyMailSession(target: ComposeTarget, attachment = false): ComposeSession {
  const status = {
    composeId: 'storybook-mail-draft',
    revision: 1,
    localSavedRevision: 1,
    providerSavedRevision: 1,
    operationId: 'storybook-operation',
    state: 'saved' as const,
  };
  return {
    composeId: status.composeId,
    accountId: storyMailAccount.accountId,
    provider: 'gmail',
    from: storyMailAccount.address,
    kind: target.kind === 'new' ? 'new' : target.kind === 'resume' ? 'draft' : target.kind,
    target,
    fields: { ...fields },
    revision: 1,
    localSavedRevision: 1,
    providerSavedRevision: 1,
    capabilities: {
      newMessage: true,
      reply: true,
      replyAll: true,
      forward: true,
      editDraft: true,
      unavailableReason: null,
    },
    attachments: attachment
      ? [{ attachmentId: 'story-file', name: 'Review notes.pdf', size: 248_000, forwarded: false }]
      : [],
    status,
    reused: false,
  };
}

export function mailComposerHandlers(attachment = false): PreviewHandlers {
  const target: ComposeTarget = { kind: 'new', accountId: storyMailAccount.accountId };
  const session = storyMailSession(target, attachment);
  return {
    composeAccounts: () => [storyMailAccount],
    composeOpen: (requested) =>
      storyMailSession(
        requested.kind === 'new'
          ? { kind: 'new', accountId: requested.accountId, ...(requested.to ? { to: requested.to } : {}) }
          : requested,
        attachment,
      ),
    composeSave: (_id, revision, nextFields) => ({
      ...session,
      fields: nextFields,
      revision: revision + 1,
      localSavedRevision: revision + 1,
      providerSavedRevision: revision + 1,
      status: {
        ...session.status,
        revision: revision + 1,
        localSavedRevision: revision + 1,
        providerSavedRevision: revision + 1,
      },
    }),
    composeFlush: () => session,
    composeClose: () => ({ kind: 'closed', localSavedRevision: 1, providerSavedRevision: 1 }),
    composeSend: () => ({
      ...session,
      status: { ...session.status, state: 'undo', sendsAt: Date.now() + 10_000, attemptId: 'storybook-attempt' },
    }),
    composePickAttachments: () => ({ session: storyMailSession(target, true), refused: 0, unreadable: 0 }),
    composeRemoveAttachment: () => storyMailSession(target, false),
    emailRecipientSuggestions: () => [
      { address: 'maya@northwind.example', name: 'Maya Chen', contactId: null, kind: 'person' },
    ],
  };
}

export const storyChatTarget: ChatDraftTarget = {
  source: 'slack',
  accountId: ACCOUNTS.slack.id,
  nativeConversationId: 'storybook-atlas-channel',
  parentId: null,
  recipients: [],
};

export const storyChatDraft: ChatDraft = {
  ...storyChatTarget,
  id: '00000000-0000-4000-8000-000000000042',
  body: 'The Atlas review is ready for Thursday.',
  revision: 1,
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  files: [],
};

export const chatComposerHandlers: PreviewHandlers = {
  chatDraft: () => storyChatDraft,
  chatDraftForConversation: () => storyChatDraft,
  saveChatDraft: (request) => ({
    ...storyChatDraft,
    ...request.target,
    body: request.body,
    revision: request.revision + 1,
    updatedAt: Date.now(),
  }),
  getRecentEmoji: () => [],
  slackEmojiCatalog: () => [],
  slackMentionSuggestions: () => [],
};

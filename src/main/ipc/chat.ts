import { setTeamsConversationAttention } from '../../db/teams/teamsAttention';
import { getNewTeamsChatDraft, getTeamsDraft, saveNewTeamsChatDraft, saveTeamsDraft } from '../../db/teams/teamsDrafts';
/** Provider Chat's validated boundary. Heavy reads use ReaderPort; mutations are bounded and local. */
import { teamsScope } from '../../db/teams/teamsReads';
import { withoutPendingChanges } from '../sources/microsoft/teamsAccess';
import { getTeamsImportSettings, setTeamsImportChoice, setTeamsImportWindow } from '../../db/teams/teamsImportSettings';
import type { Db } from '../../db/index';
import type { InspectionSummary } from '../../shared/web/sourceInspection';
import type { ChatMessage, SourceConversation } from '../../shared/web/chat';
import type { ReaderPort, ReadName, ReadArgs, ReadResult } from '../workers/reader-protocol';
import { readErrorCode } from '../workers/reader-protocol';
import type { DomainHandlers } from './registry';
import type { SendEvent } from './events';
import {
  getChatNavigation,
  chatScopeAccounts,
  requireChatAccount,
  setChatNavigation,
  setChatFavorite,
  removeChatFavorite,
  setChatFollow,
} from '../../db/chat/chatLocalState';
import { discardChatDraft, saveChatDraft, chatDraftRow, approvedImessageDraftTarget } from '../../db/chat/chatDrafts';
import { isContactChatFavorite } from '../../db/chat/chatFavorites';
import { getSourceAccount } from '../../db/source/sourceAccounts';
import { CHAT_SOURCES, isChatSource, type ChatReadJob, type ChatScope } from '../../shared/web/chat';
import type { BackfillClient } from '../workers/backfill-client';
import { createChatDraftFileStore } from '../storage/chatDraftFileStore';
import { markVisibleChatRecords } from '../../db/chat/chatReadJobs';
import { dismissChatSend } from '../../db/chat/chatSendDismissals';
import { fencedRead } from './accountFence';
import { runChatReadJob } from './chatReadJob';
import { writeWithoutHolding } from '../../db/writeRetry';
import { overlayMessageDetails, type LiveMessageDetail } from '../reactions/reactionWriters';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type ChatRequest = keyof ReturnType<typeof createChatIpc>;
export interface ChatIpcDeps {
  teamsPermissions?: import('../sources/microsoft/teamsCapability').TeamsActionCapability['permissions'];
  announce?: ChatLocalAnnouncer;
  db: () => Db | null | undefined;
  reader: () => ReaderPort;
  send: SendEvent;
  announceSourceChange: (accountId: string) => void;
  now?: () => number;
  files?: {
    root: () => string;
    choose: (event: import('electron').IpcMainInvokeEvent) => Promise<string[]>;
    reveal: (path: string) => void;
  };
  backfill: () => Pick<BackfillClient, 'chatMarkRead'> & Partial<Pick<BackfillClient, 'chatDraftFiles'>>;
  summary?: (s: InspectionSummary) => InspectionSummary;
  /** Main's overlay of a live message detail: whether the user can react now (add-emoji-reactions-and-picker D2). */
  detail?: LiveMessageDetail;
}
export function createChatIpc(deps: ChatIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('chat-unavailable');
    return db;
  };
  const safe = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw new Error(readErrorCode(error));
    }
  };
  const announce = deps.announce ?? createChatLocalAnnouncer(deps.send);
  const files = deps.files
    ? createChatDraftFileStore({
        db: need,
        root: deps.files.root,
        worker: () => {
          const worker = deps.backfill();
          if (!worker.chatDraftFiles) throw new Error('chat-unavailable');
          return { chatDraftFiles: worker.chatDraftFiles.bind(worker) };
        },
        reveal: deps.files.reveal,
        now,
        changed: (account, progress) => announce('files', [account], undefined, progress),
      })
    : null;
  const fileStore = () => {
    if (!files) throw new Error('chat-unavailable');
    return files;
  };
  const check = (accountIds: Array<string | null>): void => {
    const db = need();
    for (const id of new Set(accountIds)) {
      if (!id) continue;
      const account = getSourceAccount(db, id);
      if (!isChatSource(account.source)) throw new Error('invalid-chat-account');
      requireChatAccount(db, account.source, id);
    }
  };
  const scopeAccounts = (scope: ChatScope = { sources: [...CHAT_SOURCES], accountIds: [] }): string[] =>
    chatScopeAccounts(need(), scope).map((a) => a.id);
  const read = <K extends ReadName>(accountIds: string[], name: K, ...args: ReadArgs<K>): Promise<ReadResult<K>> =>
    fencedRead({ need, reader: deps.reader, check, removing: 'chat-account-removing' }, accountIds, name, ...args);
  const live = (messages: ChatMessage[]): ChatMessage[] => overlayMessageDetails(messages, deps.detail);
  const overlay = (conversation: SourceConversation): SourceConversation => ({
    ...conversation,
    coverage: conversation.coverage ? (deps.summary?.(conversation.coverage) ?? conversation.coverage) : null,
  });
  const runRead = (action: Parameters<BackfillClient['chatMarkRead']>[0], accounts: string[]): Promise<ChatReadJob> =>
    runChatReadJob(deps, action, (job) => {
      for (const id of accounts) deps.announceSourceChange(id);
      announce('read', accounts, job);
    });
  return {
    newMessageDestination: (_e, send) =>
      safe(() =>
        fencedRead(
          {
            need,
            reader: deps.reader,
            check: () => {
              if (getSourceAccount(need(), send.accountId).source !== send.source) throw Error('invalid-send-account');
            },
            removing: 'chat-account-removing',
          },
          [send.accountId],
          'newMessageDestination',
          send,
        ),
      ),
    addChatDraftFiles: (e, id) => safe(() => fileStore().add(id, () => deps.files!.choose(e))),
    removeChatDraftFile: (_e, id) => safe(() => fileStore().remove(id)),
    revealChatDraftFile: (_e, id) => safe(() => fileStore().reveal(id)),
    markChatConversationRead: (_e, ref) =>
      safe(() => {
        check([ref.accountId]);
        return runRead(
          { action: 'start', scope: { sources: [ref.source], accountIds: [ref.accountId] }, conversation: ref },
          [ref.accountId],
        );
      }),
    chatFavoriteState: (_e, target) =>
      safe(async () => {
        need();
        const result = await read(
          target.kind === 'conversation' ? [target.conversation.accountId] : [],
          'chatFavoriteState',
          target,
        );
        if (target.kind === 'conversation') check([target.conversation.accountId]);
        return result;
      }),
    chatDiscussionState: (_e, ref) =>
      safe(async () => {
        check([ref.accountId]);
        const result = await read([ref.accountId], 'chatDiscussionState', ref);
        check([ref.accountId]);
        return result;
      }),
    chatReadJobs: () =>
      safe(() => {
        need();
        return read(scopeAccounts(), 'listChatReadJobs');
      }),
    chatNavigation: () => safe(() => getChatNavigation(need())),
    setChatNavigation: (_e, state) =>
      safe(async () => {
        const db = need();
        const next = await writeWithoutHolding(db, () => setChatNavigation(db, state));
        announce('navigation');
        return next;
      }),
    chatRecentDirects: (_e, scope) =>
      safe(async () => {
        need();
        const result = await read(scopeAccounts(scope), 'listRecentChatDirects', scope, now());
        check(result.map((i) => i.accountId));
        return result.map(overlay);
      }),
    readTeamsView: (_e, request) =>
      safe(async () => {
        const db = need();
        const scope = JSON.stringify(teamsScope(db));
        const result = await deps.reader().read('readTeamsView', request);
        if (need() !== db || scope !== JSON.stringify(teamsScope(db))) throw new Error('teams-stale-account');
        if (
          request.account &&
          request.direct &&
          request.conversation &&
          result.conversations.some((c) => c.id === request.conversation)
        ) {
          const grants = deps.teamsPermissions?.(
            request.account,
            request.conversation,
            request.root ?? null,
            result.messages,
          );
          // The same filter as teamsMessagePermissions: a message with a pending or uncertain change gets no grant.
          if (grants)
            return {
              ...result,
              permissions: withoutPendingChanges(db, request.account, request.conversation, grants, result.messages),
            };
        }
        return result;
      }),
    getTeamsDraft: (_e, target) => safe(() => getTeamsDraft(need(), target)),
    getNewTeamsChatDraft: (_e, query) => safe(() => getNewTeamsChatDraft(need(), query)),
    saveNewTeamsChatDraft: (_e, draft) =>
      safe(() => {
        const db = need();
        return writeWithoutHolding(db, () => saveNewTeamsChatDraft(db, draft));
      }),
    saveTeamsDraft: (_e, draft) =>
      safe(() => {
        const db = need();
        return writeWithoutHolding(db, () => saveTeamsDraft(db, draft));
      }),
    getTeamsImportSettings: (_e, accountKey) => safe(() => getTeamsImportSettings(need(), accountKey)),
    setTeamsImportWindow: (_e, accountKey, days) =>
      safe(() => {
        const db = need();
        return writeWithoutHolding(db, () => setTeamsImportWindow(db, accountKey, days));
      }),
    setTeamsImportChoice: (_e, accountKey, conversation, selected) =>
      safe(() => {
        const db = need();
        return writeWithoutHolding(db, () => setTeamsImportChoice(db, accountKey, conversation, selected));
      }),
    setTeamsAttention: (_e, account, conversation, level) =>
      safe(async () => {
        const db = need();
        await writeWithoutHolding(db, () => {
          if (!teamsScope(db).some((row) => row.key === account)) throw Error('teams-account-unavailable');
          setTeamsConversationAttention(db, account, conversation, level, now());
        });
        announce('navigation');
      }),
    chatConversations: (_e, request) =>
      safe(async () => {
        need();
        const result = await read(scopeAccounts(request.scope), 'listChatConversations', request);
        check(result.items.map((i) => i.accountId));
        return { ...result, items: result.items.map(overlay) };
      }),
    chatRecordTarget: (_e, id) =>
      safe(async () => {
        need();
        const result = await read(scopeAccounts(), 'chatRecordTarget', id);
        if (result) check([result.conversation.accountId]);
        return result;
      }),
    chatNativeRecord: (_e, ref, native) =>
      safe(async () => {
        check([ref.accountId]);
        const result = await read([ref.accountId], 'chatNativeRecord', ref, native);
        check([ref.accountId]);
        return result;
      }),
    chatTeamsLink: (_e, link) =>
      safe(async () => {
        need();
        const result = await read(scopeAccounts({ sources: ['teams'], accountIds: [] }), 'teamsConversationLink', link);
        if (result) check([result.conversation.accountId]);
        return result;
      }),
    chatSelectedMessages: (_e, ref, ids) =>
      safe(async () => {
        check([ref.accountId]);
        const rows = await read([ref.accountId], 'readSelectedChatMessages', ref, ids, now());
        check([ref.accountId]);
        return live(rows);
      }),
    chatHistory: (_e, request) =>
      safe(async () => {
        need();
        check([request.conversation.accountId]);
        const result = await read([request.conversation.accountId], 'readChatHistory', request);
        check([request.conversation.accountId]);
        return { ...result, conversation: overlay(result.conversation), messages: live(result.messages) };
      }),
    chatThreadExcerpts: (_e, request) =>
      safe(async () => {
        const result = await read(scopeAccounts(request.scope), 'readChatThreadExcerpts', request);
        check(result.map((r) => r.discussion.accountId));
        return result.map((r) => ({
          ...r,
          original: r.original ? live([r.original])[0]! : null,
          latest: live(r.latest),
        }));
      }),
    chatThreadReplies: (_e, request) =>
      safe(async () => {
        const result = await read(scopeAccounts(request.scope), 'readChatThreadReplies', request);
        return { ...result, messages: live(result.messages) };
      }),
    chatThreads: (_e, request) =>
      safe(async () => {
        need();
        const result = await read(scopeAccounts(request.scope), 'listChatThreads', request);
        check(result.items.map((i) => i.accountId));
        return { ...result, items: result.items.map((i) => ({ ...i, conversation: overlay(i.conversation) })) };
      }),
    chatRecipients: (_e, source, accountId, query, excluded) =>
      safe(async () => {
        requireChatAccount(need(), source, accountId);
        const result = await read([accountId], 'chatRecipientSuggestions', source, accountId, query, excluded);
        check([accountId]);
        return result;
      }),
    matchChatRecipients: (_e, source, accountId, recipients) =>
      safe(async () => {
        requireChatAccount(need(), source, accountId);
        const result = await read([accountId], 'matchChatRecipients', source, accountId, recipients);
        check([accountId]);
        return result;
      }),
    chatDraftForConversation: (_e, ref, parent) =>
      safe(async () => {
        check([ref.accountId]);
        const result = await read([ref.accountId], 'chatDraftForConversation', ref, parent);
        check([ref.accountId]);
        return result;
      }),
    chatDraft: (_e, id) =>
      safe(async () => {
        need();
        const result = await read(scopeAccounts(), 'getChatDraft', id);
        if (result) check([result.accountId]);
        return result;
      }),
    saveChatDraft: (_e, request) =>
      safe(async () => {
        check([request.target.accountId]);
        const recipients = approvedImessageDraftTarget(need(), request)
          ? []
          : await read([request.target.accountId], 'prepareChatDraftRecipients', request.target.recipients);
        const db = need();
        const result = await writeWithoutHolding(db, () => saveChatDraft(db, request, now(), recipients));
        announce('drafts', [result.accountId]);
        return result;
      }),
    discardChatDraft: (_e, id, revision) =>
      safe(async () => {
        const db = need();
        const account = await writeWithoutHolding(db, () => {
          const owner = chatDraftRow(db, id)?.account_id;
          discardChatDraft(db, id, revision);
          return owner;
        });
        announce('drafts', account ? [account] : []);
        await files?.cleanup(account);
      }),
    chatFavorites: (_e, request) =>
      safe(async () => {
        need();
        const result = await read(scopeAccounts(), 'listChatFavorites', request);
        check(result.items.flatMap((i) => (i.target.kind === 'conversation' ? [i.target.conversation.accountId] : [])));
        return result;
      }),
    setChatFavorite: (_e, target, favorite) =>
      safe(async () => {
        const db = need();
        await writeWithoutHolding(db, () => setChatFavorite(db, target, favorite, now()));
        if (target.kind === 'contact') deps.announceSourceChange('contacts');
        announce('favorites', target.kind === 'conversation' ? [target.conversation.accountId] : []);
      }),
    removeChatFavorite: (_e, id) =>
      safe(async () => {
        const db = need();
        const contact = await writeWithoutHolding(db, () => {
          const kind = isContactChatFavorite(db, id);
          removeChatFavorite(db, id, now());
          return kind;
        });
        if (contact) deps.announceSourceChange('contacts');
        announce('favorites');
      }),
    setChatFollow: (_e, ref, followed) =>
      safe(async () => {
        const db = need();
        await writeWithoutHolding(db, () => setChatFollow(db, ref, followed, now()));
        announce('follow', [ref.accountId]);
      }),
    markChatRecords: (_e, ids, read) =>
      safe(async () => {
        const db = need();
        const accounts = await writeWithoutHolding(db, () => markVisibleChatRecords(db, ids, read, now()));
        for (const id of accounts) deps.announceSourceChange(id);
        announce('read', accounts);
      }),
    // messaging-polish D9: only the dismissal row is written. The send stores and drafts stay as they are.
    dismissChatSend: (_e, input) =>
      safe(() => {
        const db = need();
        return writeWithoutHolding(db, () => dismissChatSend(db, input));
      }),
  } satisfies DomainHandlers;
}
import { createChatLocalAnnouncer, type ChatLocalAnnouncer } from './chatLocalAnnouncer.js';

import type { Db } from '../../db/index';
import { getChatSourceOnHeadBranch } from '../../db/ask/chats';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { sourceAccountKey, getSourceConnection } from '../../db/source/sourceAccounts';
import { inboxConversationGeneration } from '../../db/inbox/inboxConversations';
import type { AskThreadSelection } from '../../shared/web/askThreadReader';
import type { InspectionDetail } from '../../shared/web/sourceInspection';
import type { ReaderPort, ReadName, ReadArgs, ReadResult } from '../workers/reader-protocol';
import type { DomainHandlers } from './registry';
import { overlayMessageDetails, type LiveMessageDetail } from '../reactions/reactionWriters';

export interface AskThreadsIpcDeps {
  db(): Db | null | undefined;
  reader(): ReaderPort;
  verifyFiles(db: Db, detail: InspectionDetail): Promise<void>;
  /** Main's per-source overlay (SourceModule.contentDetail), the same Content and Inbox apply to a live detail. */
  detail(detail: InspectionDetail): InspectionDetail;
  /** Each message detail of the live chat history: whether the user can react (add-emoji-reactions-and-picker D2). */
  messageDetail?: LiveMessageDetail;
}

export function createAskThreadsIpc(deps: AskThreadsIpcDeps) {
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('DB not open');
    return db;
  };
  // Small identity/generation reads only; history and detail bytes stay in ReaderPort.
  const fingerprint = (db: Db, request: AskThreadSelection): string | null => {
    const item = getChatSourceOnHeadBranch(db, request.chatId, request.itemId, request.headMessageId);
    if (!item) return null;
    const ref = item.reference ?? item.entry.reference;
    if (!ref) return item.id;
    const source = ref.source;
    const messageSource =
      source === 'gmail' ||
      source === 'apple-mail' ||
      source === 'outlook-mail' ||
      source === 'slack' ||
      source === 'imessage' ||
      source === 'whatsapp';
    const accountKey = sourceAccountKey(db, ref.accountId);
    if (accountKey === undefined) return JSON.stringify([item.id, item.lifecycle, 'source-unavailable', ref.accountId]);
    const connection = getSourceConnection(db, ref.accountId);
    const record = getSourceRecord(db, request.recordId ?? item.contentId);
    return JSON.stringify([
      item.id,
      item.lifecycle,
      accountKey,
      connection.generation,
      connection.phase,
      record,
      messageSource ? inboxConversationGeneration(db, { source, accountId: ref.accountId }) : null,
    ]);
  };
  const read = async <K extends ReadName>(
    request: AskThreadSelection,
    name: K,
    ...args: ReadArgs<K>
  ): Promise<ReadResult<K>> => {
    const db = need(),
      before = fingerprint(db, request);
    const result = await deps.reader().read(name, ...args);
    if (deps.db() !== db || fingerprint(db, request) !== before) throw new Error('ask-thread-changed');
    return result;
  };
  return {
    resolveAskThreadTarget: (_e, request) => read(request, 'resolveAskThreadTarget', request),
    // The live reader's chat history (a saved Ask answer's frozen copy is another read and gets no overlay).
    readAskThreadChatHistory: async (_e, request) => {
      const result = await read(request, 'readAskThreadChatHistory', request);
      return {
        ...result,
        history: { ...result.history, messages: overlayMessageDetails(result.history.messages, deps.messageDetail) },
      };
    },
    readAskThreadEmailHistory: (_e, request) => read(request, 'readAskThreadEmailHistory', request),
    inspectAskThreadContent: async (_e, request) => {
      const db = need(),
        before = fingerprint(db, request);
      const current = (): boolean => deps.db() === db && fingerprint(db, request) === before;
      try {
        const detail = await read(request, 'inspectAskThreadContent', request);
        if (!detail || !current()) return null;
        await deps.verifyFiles(db, detail);
        if (!current()) return null;
        const fresh = await read(request, 'inspectAskThreadContent', request);
        return current() && fresh ? deps.detail(fresh) : null;
      } catch (error) {
        if (!current() || (error instanceof Error && error.message === 'ask-thread-changed')) return null;
        throw error;
      }
    },
  } satisfies DomainHandlers;
}

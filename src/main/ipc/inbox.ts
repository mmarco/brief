/**
 * Inbox filters' main side (consolidate-inbox-filters design D2, D4, D6, D9): the saved source choice, conversation
 * stars, the fenced Starred, Drafts and Sent lists, the per-account filter counts, and Mark all read. Lists,
 * counts and the Unread snapshot run in the reader worker; writes are small local rows through
 * writeWithoutHolding; the marking itself is the backfill worker's chat-mark-read job. Nothing here reaches a
 * provider: a conversation star's Gmail or Outlook writes go through MessageStarSync (unify-inbox-stars D4).
 */
import { accountModeView, setAccountGroupKind, setAccountKind, setAccountMode } from '../../db/accountMode';
import type { Db } from '../../db/index';
import type { ReaderPort, ReadResult } from '../workers/reader-protocol';
import { readErrorCode } from '../workers/reader-protocol';
import type { BackfillClient } from '../workers/backfill-client';
import type { DomainHandlers } from './registry';
import type { SendEvent } from './events';
import { writeWithoutHolding } from '../../db/writeRetry';
import { visibleInboxAccounts, type InboxAccount } from '../../db/inbox/inboxMembership';
import { getInboxNavigation, setInboxNavigation } from '../../db/inbox/inboxNavigation';
import { markConversationRead } from '../../db/inbox/inboxConversations';
import { setConversationStar } from '../../db/inbox/conversationStar';
import { setConversationAttention } from '../../db/inbox/attentionConversationRules';
import { markConversationAnswered, setConversationDone, undoConversationDone } from '../../db/inbox/conversationDone';
import { chatReadJobAccounts } from '../../db/chat/chatReadJobs';
import { isInboxReadJob } from '../../db/inbox/inboxReadJobs';
import { fencedRead, type AccountFence } from './accountFence';
import { runChatReadJob } from './chatReadJob';
import { createInboxLocalAnnouncer, type InboxLocalAnnouncer } from './inboxLocalAnnouncer';
import type { ChatReadJob } from '../../shared/web/chat';
import { isStarSource } from '../../shared/web/messageStars';
import { STAR_CAPABILITY } from '../../shared/web/messageStarCapability';
import type { MessageStarSync } from '../stars/messageStarSync';
import {
  inboxChoiceSources,
  type InboxConversationRef,
  type InboxSourceChoice,
} from '../../shared/web/inboxConversations';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type InboxRequest = keyof ReturnType<typeof createInboxIpc>;
export interface InboxIpcDeps {
  db: () => Db | null | undefined;
  reader: () => ReaderPort;
  send: SendEvent;
  announceSourceChange: (accountId: string) => void;
  backfill: () => Pick<BackfillClient, 'chatMarkRead'>;
  /** The exact-message star dispatch: a conversation star hands it the `saving` rows it committed (unify-inbox-stars D4). */
  messageStars: Pick<MessageStarSync, 'enqueue' | 'granted'>;
  /** The Inbox-local change event, shared with exact-message stars (one sequence); built from `send` when absent. */
  announce?: InboxLocalAnnouncer;
  now?: () => number;
}

/**
 * A confirmed mail reply's mark (prioritized-attention-by-turn D7), wired by runtime.ts into the email send
 * coordinator: a main-owned reply mark (inbox_conversation_answered, add-inbox-priorities D6), not a Done write, with
 * the same announcement as Done for now. It marks only the attempt's own account, never past the dispatch time, and
 * announces only a write.
 */
export function createReplyConfirmedMarker(deps: {
  db: () => Db;
  announce: InboxLocalAnnouncer;
  announceSourceChange: (accountId: string) => void;
  now?: () => number;
}): (parentRecordId: string, sentAt: number, accountId: string) => Promise<void> {
  const now = deps.now ?? Date.now;
  return async (parentRecordId, sentAt, accountId) => {
    const db = deps.db();
    const marked = await writeWithoutHolding(db, () =>
      markConversationAnswered(db, parentRecordId, now(), { sentAt, accountId }),
    );
    if (!marked) return;
    deps.announce('attention-done', [marked]);
    deps.announceSourceChange(marked);
  };
}

/** The Unread snapshot's page: the most `inboxUnreadSnapshot` answers at once. */
const SNAPSHOT_PAGE = 500;
/**
 * Mark all read's refusal when the records under its snapshot changed between pages (a record removed, an
 * account under the choice starting removal). Retrying is a new invocation with a new snapshot; restarting here
 * would take a new watermark and mark messages that arrived after the click.
 */
const SNAPSHOT_CHANGED: ReadonlySet<string> = new Set(['inbox-snapshot-changed', 'inbox-account-removing']);

const inChoice = (choice: InboxSourceChoice, account: InboxAccount): boolean =>
  inboxChoiceSources(choice).includes(account.source) &&
  (choice.kind !== 'source' || choice.accountId === null || choice.accountId === account.id);

export function createInboxIpc(deps: InboxIpcDeps) {
  const now = deps.now ?? Date.now;
  const need = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('inbox-unavailable');
    return db;
  };
  /** Every failure reaches the window as a code (readErrorCode), never a message that could carry record text. */
  const safe = async <T>(work: () => T | Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw new Error(readErrorCode(error));
    }
  };
  const announce: InboxLocalAnnouncer = deps.announce ?? createInboxLocalAnnouncer(deps.send);
  const accountsOf = (db: Db, choice: InboxSourceChoice): InboxAccount[] =>
    visibleInboxAccounts(db).filter((account) => inChoice(choice, account));
  /**
   * The account fence (accountFence.ts, as Chat's reads): an account under the choice that starts removal, or is
   * removed and connected again, while the reader answers refuses the reply, so a list never shows a removing
   * account.
   */
  const fence: AccountFence = {
    need,
    reader: deps.reader,
    check: (accountIds) => {
      const visible = new Set(visibleInboxAccounts(need()).map((a) => a.id));
      if (accountIds.some((id) => !visible.has(id))) throw new Error('inbox-account-removing');
    },
    removing: 'inbox-account-removing',
  };
  const choiceAccounts = (choice: InboxSourceChoice): string[] => accountsOf(need(), choice).map((a) => a.id);
  /** A star names a visible account of its own source; a removing account takes no star, chat or mail. */
  const requireStarAccount = (db: Db, ref: InboxConversationRef): void => {
    const account = visibleInboxAccounts(db).find((a) => a.id === ref.accountId);
    if (!account) throw new Error('inbox-account-removing');
    if (account.source !== ref.source) throw new Error('account-mismatch');
  };
  /**
   * Mark all read's record set, fixed here at invocation (D9): every page of the Unread snapshot under the
   * choice, all under page 1's watermark. A snapshot whose records changed between pages is refused with
   * `inbox-changed-retry` and starts no job; it is never restarted (a new watermark would take later arrivals).
   */
  const unreadSnapshot = async (choice: InboxSourceChoice): Promise<{ accounts: string[]; recordIds: string[] }> => {
    const accounts = choiceAccounts(choice),
      recordIds: string[] = [];
    let cursor: string | null = null;
    try {
      do {
        const page: ReadResult<'inboxUnreadSnapshot'> = await fencedRead(fence, accounts, 'inboxUnreadSnapshot', {
          choice,
          limit: SNAPSHOT_PAGE,
          ...(cursor ? { cursor } : {}),
        });
        recordIds.push(...page.recordIds);
        cursor = page.next;
      } while (cursor);
    } catch (error) {
      if (SNAPSHOT_CHANGED.has(readErrorCode(error))) throw new Error('inbox-changed-retry');
      throw error;
    }
    return { accounts, recordIds };
  };
  /** Each report of a Mark all read job reaches the window as an Inbox event and moves its accounts' pages. */
  const runJob = (action: Parameters<BackfillClient['chatMarkRead']>[0], accounts: string[]): Promise<ChatReadJob> =>
    runChatReadJob(deps, action, (job) => {
      for (const id of accounts) deps.announceSourceChange(id);
      announce('inbox-mark-all-read', accounts, job);
    });
  return {
    // A saved choice that cannot be read comes back as All sources with `notice: 'unreadable'` (passed through).
    inboxNavigation: () => safe(() => getInboxNavigation(need())),
    setInboxNavigation: (_e, next) =>
      safe(async () => {
        const db = need();
        const saved = await writeWithoutHolding(db, () => setInboxNavigation(db, next, now()));
        announce('inbox-navigation');
        return saved;
      }),
    // Account modes (add-account-modes D3, D6): one row and each account's kind; a save tells every window.
    accountMode: () => safe(() => accountModeView(need())),
    setAccountMode: (_e, mode) =>
      safe(async () => {
        const db = need();
        const saved = await writeWithoutHolding(db, () => {
          setAccountMode(db, mode, now());
          return accountModeView(db);
        });
        announce('account-mode');
        return saved;
      }),
    setAccountKind: (_e, accountId, kind) =>
      safe(async () => {
        const db = need();
        const saved = await writeWithoutHolding(db, () => {
          setAccountKind(db, accountId, kind, now());
          return accountModeView(db);
        });
        announce('account-mode');
        return saved;
      }),
    setAccountGroupKind: (_e, brand, key, kind) =>
      safe(async () => {
        const db = need();
        const saved = await writeWithoutHolding(db, () => {
          setAccountGroupKind(db, brand, key, kind, now());
          return accountModeView(db);
        });
        announce('account-mode');
        return saved;
      }),
    // One conversation star choice (unify-inbox-stars D4): setConversationStar commits it through the message-star
    // owner, the Chat favorite and the Brief mail star, then the `saving` rows go to MessageStarSync after the commit.
    // The grant is read BEFORE the write transaction (it can read and decrypt a token file); MessageStarSync asks it
    // again before each dispatch. Refusals (`inbox-star-unsupported`, `inbox-star-target-missing`, …) reach the
    // window as codes.
    setInboxStar: (_e, { conversation, starred }) =>
      safe(async () => {
        const db = need();
        const source = conversation.source;
        const granted =
          isStarSource(source) &&
          STAR_CAPABILITY[source] === 'native' &&
          deps.messageStars.granted(conversation.accountId, source);
        const { dispatch } = await writeWithoutHolding(db, () => {
          requireStarAccount(db, conversation);
          return setConversationStar(db, conversation, starred, now(), granted);
        });
        announce('stars', [conversation.accountId]);
        for (const recordId of dispatch) deps.messageStars.enqueue(recordId);
      }),
    // A row's Mark as read on a mail thread: every unread qualifying message, Brief's choice only (D7).
    markInboxConversationRead: (_e, conversation, view) =>
      safe(async () => {
        const db = need();
        const result = await writeWithoutHolding(db, () => markConversationRead(db, conversation, now(), view));
        deps.announceSourceChange(conversation.accountId);
        return result;
      }),
    listAttentionConversations: (_e, request) =>
      safe(() => {
        const account = visibleInboxAccounts(need()).find((row) => row.id === request.accountId);
        if (!account || account.source !== request.source) throw new Error('inbox-account-removing');
        return fencedRead(fence, [request.accountId], 'listAttentionConversations', request);
      }),
    listAttentionConversationMembers: (_e, request) =>
      safe(() => {
        requireStarAccount(need(), request.conversation);
        return fencedRead(fence, [request.conversation.accountId], 'listAttentionConversationMembers', request);
      }),
    setConversationAttention: (_e, { conversation, level }) =>
      safe(async () => {
        const db = need();
        await writeWithoutHolding(db, () => {
          requireStarAccount(db, conversation);
          setConversationAttention(db, conversation, level, now());
        });
        announce('attention-conversation', [conversation.accountId]);
        deps.announceSourceChange(conversation.accountId);
      }),
    // Done for now and its Undo: a local mark only, no provider request. Refusals (`invalid-conversation-done`,
    // `attention-conversation-missing`, a removing account) reach the window as codes through `safe`, unannounced.
    setConversationDone: (_e, { conversation, through }) =>
      safe(async () => {
        const db = need();
        const replaced = await writeWithoutHolding(db, () => {
          requireStarAccount(db, conversation);
          return setConversationDone(db, conversation, through, now());
        });
        announce('attention-done', [conversation.accountId]);
        deps.announceSourceChange(conversation.accountId);
        return { replaced };
      }),
    // The Undo of a Done (add-inbox-priorities D8): the owner takes back the last Done, so an earlier Done keeps its own
    // value and time. Announced as Done is; refusals reach the window as codes, unannounced.
    undoConversationDone: (_e, conversation) =>
      safe(async () => {
        const db = need();
        const inForce = await writeWithoutHolding(db, () => {
          requireStarAccount(db, conversation);
          return undoConversationDone(db, conversation, now());
        });
        announce('attention-done', [conversation.accountId]);
        deps.announceSourceChange(conversation.accountId);
        return inForce;
      }),
    inboxStarred: (_e, request) =>
      safe(() => fencedRead(fence, choiceAccounts(request.choice), 'listInboxStarred', request)),
    inboxDrafts: (_e, request) =>
      safe(() => fencedRead(fence, choiceAccounts(request.choice), 'listInboxDrafts', request)),
    inboxSent: (_e, request) => safe(() => fencedRead(fence, choiceAccounts(request.choice), 'listInboxSent', request)),
    // Counts never fail on a removal (design D4): an account that is removing once the reply arrives is dropped.
    inboxFilterCounts: () =>
      safe(async () => {
        need();
        const rows = await deps.reader().read('inboxFilterCounts');
        const visible = new Set(visibleInboxAccounts(need()).map((a) => a.id));
        return rows.filter((row) => visible.has(row.accountId));
      }),
    startInboxMarkAllRead: (_e, { choice }) =>
      safe(async () => {
        const { accounts, recordIds } = await unreadSnapshot(choice);
        return runJob({ action: 'start-inbox', choice, accountIds: accounts, recordIds }, accounts);
      }),
    // Only an Inbox job: a Chat job's id is refused as unknown here.
    cancelInboxMarkAllRead: (_e, { jobId }) =>
      safe(() => {
        const db = need();
        if (!isInboxReadJob(db, jobId)) throw new Error('inbox-read-job-missing');
        return runJob({ action: 'cancel', jobId }, chatReadJobAccounts(db, jobId));
      }),
  } satisfies DomainHandlers;
}

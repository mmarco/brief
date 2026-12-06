/**
 * Wire protocol between the main process and the backfill utilityProcess.
 *
 *   main                                    backfill-worker
 *   ────                                    ───────────────
 *   {id, type:'backfill', spec, paths}  ──▶ buildConnector(spec)
 *                                            runBackfill(ownDb, …)
 *                            ◀── {id, type:'progress', contentSeen}
 *   {id, type:'delete-source-data', …}  ──▶ removeSourceRecords(ownDb, source, account)
 *   {id, type:'purge-source-records', jobId} ─▶ runRecordPurgePages(ownDb, jobId)
 *   {id, type:'backfill-source-versions'} ─▶ backfillSourceVersionsPageRetrying(ownDb, 50)
 *   {id, type:'cancel'}                 ──▶ (abort, any kind)
 *                            ◀── {id, type:'done'|'error', …}
 *
 * WHY A SPEC INSTEAD OF A CONNECTOR. Connectors are class instances holding
 * native bindings, open SQLite handles and a spawned helper's stdio. None of
 * that survives structured cloning, so the worker cannot be handed a built
 * connector — it has to build its own from a plain, serializable description.
 * `BackfillSpec` is that description, and it is deliberately the ONLY thing
 * that crosses the boundary.
 *
 * WHY GMAIL IS DIFFERENT. `safeStorage` exists only in the main process, so
 * the worker can neither decrypt nor persist tokens. Main decrypts once and
 * passes the token pair over; the worker refreshes in-flight as it always
 * did, and reports any new pair back (`tokens-updated`) for main to encrypt
 * and write. The invariant safeStorage actually provides is encryption AT
 * REST — tokens already sit in main's memory in plaintext, and handing them
 * to a child process of the same app under the same user does not weaken
 * that. What must never happen is a token reaching disk by any path other
 * than main's safeStorage write, and this keeps that true.
 */

import type { MigratedSource } from '../../db/source/sourceRetention.js';
import type { ImessageSourceAccount } from '../../db/imessage/imessageAccounts.js';
import type { SlackSourceAccount } from '../../db/slack/slackAccounts.js';
import type { WhatsappSourceAccount } from '../../db/whatsapp/whatsappAccounts.js';
import type { SourceKind } from '../../source/kinds.js';
import { DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow.js';

import type { ContentSource } from '../../shared/web/types.js';
import type { GmailCredentials, GmailTokens } from '../../connectors/gmail/auth.js';
import type { ChatScope, ChatReadJob } from '../../shared/web/chat.js';
import type { InboxSourceChoice } from '../../shared/web/inboxConversations.js';

/** Everything a run needs, fully serializable: what crosses into the backfill worker. */
export interface ImessageSourceSpec {
  kind: 'imessage';
  sourceAccount: ImessageSourceAccount;
  binaryPath: string;
  /** The chat.db Brief probed; passed to the helper as `--db`. */
  chatDbPath: string;
  /** ~/Library/Messages/Attachments, or the fixture's originals. */
  attachmentsRoot: string;
  backfillDays?: number;
  /**
   * 'messages' walks and commits messages only, so Connect returns when the
   * import is browsable; 'files' copies pending attachments only. Omitted: both.
   */
  step?: 'messages' | 'files';
  maxFileJobs?: number;
  reconcile?: boolean;
}

/** Everything a run needs, fully serializable: what crosses into the backfill worker. */
export interface WhatsappSourceSpec {
  kind: 'whatsapp';
  sourceAccount: WhatsappSourceAccount;
  binaryPath: string;
  /** The account's Brief-owned wacli store. */
  storeDir: string;
  storeEpoch: string;
  ownJid: string;
  ownLid?: string | null;
  backfillDays: number;
  step: 'messages' | 'history' | 'files';
  reconcile?: boolean;
  maxFileJobs?: number;
  historyChats?: number;
  /** false: import what the store holds without running the helper sync first. */
  sync?: boolean;
  /** Dev fixture knobs (WACLI_STUB_*), set by main only in fixture mode. */
  fixtureEnv?: Record<string, string>;
}

/** Everything a run needs, fully serializable: what crosses into the backfill worker. */
export interface SlackSourceSpec {
  kind: 'slack';
  sourceAccount: SlackSourceAccount;
  binaryPath: string;
  /** The workspace's Brief-owned slacrawl store. */
  storeDir: string;
  storeEpoch: string;
  /** Main decrypts the safeStorage credential and hands it over, as Gmail's tokens; it reaches the helper only through its environment. */
  session: { token: string; cookie: string };
  /** The proxy main resolved for https://slack.com (`http://host:port`), or none. */
  proxy?: string;
  /** `emoji` reads the custom emoji list; `emoji-files` downloads one batch of images (add-slack-custom-emoji-images). */
  step: 'catalog' | 'suggest' | 'check' | 'files' | 'free-files' | 'emoji' | 'emoji-files';
  maxConversations?: number;
  maxFileJobs?: number;
  /** Dev fixture knobs (SLACRAWL_STUB_*), set by main only in fixture mode. */
  fixtureEnv?: Record<string, string>;
}

/** Everything the worker needs to build one connector, fully serializable. */
export type BackfillSpec =
  | {
      kind: 'apple-notes';
      noteStorePath: string;
      /** `skipWhenUnchanged`: scheduled checks only (stop-unchanged-source-rewrites D3). */
      sourceModel: { activate: boolean; controlGeneration: number; skipWhenUnchanged?: boolean };
    }
  /**
   * One Obsidian vault (add-obsidian-source): a check walks and reads it; a
   * relabel republishes its stored notes under the vault's context (D100)
   * and reads no vault file.
   */
  | { kind: 'obsidian'; sourceAccount: { id: string; key: string; generation: number }; step?: 'check' | 'relabel' }
  | {
      kind: 'apple-mail';
      sourceModel: { activate: boolean; controlGeneration: number; step?: 'metadata' | 'files'; maxFileJobs?: number };
      mailIndexPath: string;
      backfillDays?: number;
      workDomains: readonly string[];
    }
  | {
      kind: 'apple-contacts';
      sourceModel: {
        accountId: string;
        generation: number;
        fixture: boolean;
        fixtureScenario?: 'default' | 'slow' | 'empty' | 'error' | 'oversize' | 'groups';
      };
    }
  /**
   * Apple Calendar: the account and generation; the worker loads the EventKit
   * binding itself. No fixture: the real binding only.
   */
  | {
      kind: 'apple-calendar';
      sourceAccount: { id: string; key: string; label: string | null; generation: number };
      workDomains?: readonly string[];
      selfEmail?: string | null;
    }
  /** Discovery for Settings: the calendar accounts this launch's store exposes. Metadata only. */
  | { kind: 'apple-calendar-accounts' }
  /**
   * The iMessage source path (master increment 4): account, generation, the
   * probed chat.db and the attachments root. No Address Book access, so the
   * old `useAddressBook` flag is gone with the legacy writer.
   */
  | ImessageSourceSpec
  /** WhatsApp (add-whatsapp-source): the account's Brief-owned wacli store and the step to run. */
  | WhatsappSourceSpec
  /** Slack (add-slack-source): the workspace's Brief-owned slacrawl store, its session (env only) and the step to run. */
  | SlackSourceSpec
  /**
   * Google Calendar (master increment 6). Like Gmail, main decrypts the shared
   * Google credential and passes it over; the worker reports refreshes as
   * `tokens-updated` with source 'google-calendar'. No fixture: the real API only.
   */
  | {
      kind: 'google-calendar';
      sourceAccount: { id: string; key: string; generation: number };
      credentials: GmailCredentials;
      tokens: GmailTokens;
      workDomains: readonly string[];
    }
  | {
      kind: 'google-contacts';
      sourceAccount: { id: string; key: string; generation: number };
      credentials: GmailCredentials;
      tokens: GmailTokens;
      forceFull?: boolean;
    }
  | {
      kind: 'google-drive';
      sourceAccount: { id: string; key: string; generation: number };
      credentials: GmailCredentials;
      tokens: GmailTokens;
    }
  | {
      kind: 'gmail';
      sourceAccount: { id: string; key: string; generation: number };
      fixture?: boolean;
      credentials: GmailCredentials;
      tokens: GmailTokens;
      gogBinaryPath: string;
      gogHome: string;
      workDomains: readonly string[];
      backfillDays?: number;
      step?: 'metadata' | 'files';
      maxFileJobs?: number;
    }
  /**
   * Outlook Mail (add-microsoft-outlook-mail): one Microsoft account's mailbox. Main acquires the Graph access
   * token (MSAL's cache never leaves main) and passes only it; the worker never refreshes it.
   */
  | {
      kind: 'outlook-mail';
      sourceAccount: { id: string; key: string; generation: number };
      address: string;
      fixture?: boolean;
      accessToken: string;
      expiresAtMs: number;
      workDomains: readonly string[];
      backfillDays?: number;
      step?: 'metadata' | 'files';
      maxFileJobs?: number;
    };

/**
 * Oldest Content timestamp to accept for a given spec, as unix ms.
 *
 * ONE definition, used by both arms of `backfillConnector` — the
 * utilityProcess and the in-process fallback — so the window a user picked
 * cannot apply on one path and not the other. Specs with no user-facing
 * window (apple-notes, seed, contacts, calendar) fall back to the shared
 * default, which is what they got before this existed.
 */
export function specWindowStartMs(spec: BackfillSpec, now: number = Date.now()): number {
  const days =
    'backfillDays' in spec && typeof spec.backfillDays === 'number' ? spec.backfillDays : DEFAULT_BACKFILL_DAYS;
  return now - days * 86_400_000;
}

/** Filesystem locations the worker cannot derive (no `app` module there). */
/** Discovery is an extra spec; every stored source kind must still have a run spec. */
export const BACKFILL_SPEC_COVERS_SOURCE_KINDS: Exclude<SourceKind, BackfillSpec['kind']> extends never ? true : never =
  true;

export interface BackfillPaths {
  dbPath: string;
  stateDir: string;
}

export interface BackfillRequest {
  id: number;
  type: 'backfill';
  spec: BackfillSpec;
  paths: BackfillPaths;
  /**
   * Oldest Content timestamp the index will accept, as unix ms.
   *
   * Carried explicitly because MAIN owns the per-connector config files and
   * the worker cannot read them. Without it `upsertBatch` fell back to its
   * own 365-day default, so a user who chose the 24-month window had the
   * connector fetch two years and the index silently discard the older one.
   */
  windowStartMs: number;
  /**
   * The Mac's region for phones in a local format (src/shared/node/phone.ts).
   * Carried because `app.getLocaleCountryCode()` exists only in main.
   */
  phoneRegion: string;
  /** One or more committed nonterminal pages before a cooperative yield. */
  maxCommittedPages?: number;
}

/**
 * Remove every record of one deleting account (Disconnect with deletion), in
 * bounded transactions on the worker's own connection, never on main.
 */
export interface DeleteSourceDataRequest {
  id: number;
  type: 'delete-source-data';
  source: MigratedSource;
  accountId: string;
  paths: BackfillPaths;
}

/**
 * Run one accepted Delete from Brief job's bounded pages (at most 50 records per transaction) on the worker's own
 * connection until it completes or waits on file or helper cleanup (retain-deleted-source-records). Carries only
 * the job identity; the job row holds its record, account and epoch.
 */
export interface PurgeSourceRecordsRequest {
  id: number;
  type: 'purge-source-records';
  jobId: string;
  /** Boot replay before acquisition: no transfer can still be publishing (RecordPurgeOptions). */
  inFlightAbandoned?: boolean;
  paths: BackfillPaths;
}

/**
 * One page of the bounded upgrade of existing data (retain-deleted-source-records, plan section 8): at most 50
 * items in one transaction on the worker's own connection, resuming from durable progress. Main asks for pages one
 * at a time until the upgrade reports done, so imports and every other request interleave between pages.
 */
export interface BackfillSourceVersionsRequest {
  id: number;
  type: 'backfill-source-versions';
  paths: BackfillPaths;
}

/**
 * One page of the stored-mail normalization sweep (native-email-rendering D10): at most 50 mail records in one
 * transaction on the worker's own connection, resuming from durable progress. Main asks for pages one at a time
 * after the version upgrade, so imports and every other request interleave between pages.
 */
export interface RenormalizeMailRequest {
  id: number;
  type: 'renormalize-mail';
  paths: BackfillPaths;
}

export interface CancelRequest {
  id: number;
  type: 'cancel';
}

/**
 * D10: hold (or, with `untilMs: 0`, lift) a Gmail account's acquisition while the user composes on it, in the
 * worker's own registry (src/shared/node/gmailReadHold.ts). Fire-and-forget like `cancel`, and carries no request id:
 * it settles nothing. `accountKey` is the Gmail source account id; `untilMs` is epoch milliseconds, after which the
 * hold lapses by itself.
 */
export interface GmailReadHoldMessage {
  type: 'gmail-read-hold';
  accountKey: string;
  untilMs: number;
}

export interface ProjectContactsRequest {
  id: number;
  type: 'project-contacts';
  paths: BackfillPaths;
  phoneRegion: string;
}

/**
 * The clustering pass a Contact decision owes (refactoring-roadmap-2026-10
 * D8). Main commits the decision row and answers the window; the worker, which
 * owns Contact projection, runs the pass synchronously when the message
 * arrives, so it goes ahead of every page still waiting on its helper or the
 * network and right after the one it may be committing. It is never queued
 * behind the sync coordinator's lanes.
 */
export interface ContactClusterRequest {
  id: number;
  type: 'contact-cluster';
  paths: BackfillPaths;
  work: import('../../db/contacts/contactDecisions.js').ContactDecisionWork;
}

/**
 * Profile storage maintenance (reclaim-profile-storage) on the worker's own
 * connection: `compact` prunes receipts and rewrites the file once at launch,
 * `routine` prunes and returns free pages in small steps. Main reads the
 * disk's free space; the policy is src/db/profileStorage.ts.
 */
export interface MaintainStorageRequest {
  id: number;
  type: 'maintain-storage';
  mode: import('../../db/profileStorage.js').StorageMaintenanceMode;
  freeDiskBytes?: number;
  minBytes?: number;
  paths: BackfillPaths;
}

/**
 * Delete from Brief's helper erase (erase-helper-cached-records): one purged message erased from the account's own
 * helper store, offline, under that account's helper ownership; answered `helper-erased` with the helper's confirmed
 * result, or an error (the purge stays pending).
 */
export type HelperEraseRequest =
  | {
      id: number;
      type: 'whatsapp-erase-message';
      paths: BackfillPaths;
      work: import('./helperErase').WhatsappEraseWork;
    }
  | { id: number; type: 'slack-erase-message'; paths: BackfillPaths; work: import('./helperErase').SlackEraseWork };

export type MainToWorker =
  | HelperEraseRequest
  | SlackSendRequest
  | SlackReactionWorkRequest
  | WhatsappReactionWorkRequest
  | WhatsappSendRequest
  | ImessageSendRequest
  | ChatDraftFilesRequest
  | KnowledgeFilesRequest
  | ChatMarkReadRequest
  | BackfillRequest
  | DeleteSourceDataRequest
  | PurgeSourceRecordsRequest
  | BackfillSourceVersionsRequest
  | RenormalizeMailRequest
  | ProjectContactsRequest
  | ContactClusterRequest
  | MaintainStorageRequest
  | CancelRequest
  | GmailReadHoldMessage;

/** Main sends paths only after the system picker returns them. The renderer never supplies a path. */
export type KnowledgeFileWork =
  | { action: 'copy'; selections: import('./knowledgeFileWorker').KnowledgeFileSelection[] }
  | { action: 'remove'; id: string }
  | { action: 'recover' }
  | { action: 'verify'; id: string };
export type KnowledgeFileResult =
  | { action: 'copy'; files: import('./knowledgeFileWorker').KnowledgeCopyResult[] }
  | { action: 'remove' | 'recover' }
  | { action: 'verify'; path: string | null };
export interface KnowledgeFilesRequest {
  id: number;
  type: 'knowledge-files';
  paths: BackfillPaths;
  work: KnowledgeFileWork;
}
export interface KnowledgeFilesDoneMessage {
  id: number;
  type: 'knowledge-files-done';
  result: KnowledgeFileResult;
}
export interface SlackSendWork {
  action: 'execute' | 'check' | 'recover';
  attemptId: string;
  authorizationId?: string;
  recoveryCutoff?: number;
  networkCheck?: boolean;
}
/**
 * One Slack reaction work (add-emoji-reactions-and-picker D3): `react` sends an accepted request one time; `status`
 * only reads the message's reactions again, for a request that may have reached Slack.
 */
export interface SlackReactionWork {
  action: 'react' | 'status';
  requestId: string;
}
/**
 * What the work left: `confirmed` (the request row is deleted), `unconfirmed`, `failed` with its reason, or
 * `unchanged` (the row was not in a state this work handles). `ingested`: the message was stored again as source data.
 */
export interface SlackReactionResult {
  outcome: 'confirmed' | 'unconfirmed' | 'failed' | 'unchanged';
  reason?: import('../../shared/web/messageReactions').ReactionReason;
  ingested: boolean;
}
export interface SlackReactionWorkRequest {
  id: number;
  type: 'slack-react';
  work: SlackReactionWork;
  context: SlackSourceSpec;
  paths: BackfillPaths;
}
/**
 * One WhatsApp reaction work (add-emoji-reactions-and-picker D4). `react` sends an accepted request one time in the
 * account's `outbound` lane. `status` runs `brief operation-status` one time for a request that may have reached
 * WhatsApp. `settle` runs after a completed check: it reads the message from the helper store and compares the user's
 * own folded reaction with the request. Only `react` writes, and never two times.
 */
export interface WhatsappReactionWork {
  action: 'react' | 'status' | 'settle';
  requestId: string;
}
/** What the work left, as for Slack: `ingested` means the message was stored again as source data. */
export interface WhatsappReactionResult {
  outcome: 'confirmed' | 'unconfirmed' | 'failed' | 'unchanged';
  reason?: import('../../shared/web/messageReactions').ReactionReason;
  ingested: boolean;
}
/** The account binding a reaction runs with, and the region that maps phone numbers as checks do. */
export type WhatsappReactionContext = import('./whatsappSendWorker').WhatsappExecutionContext & { region: string };
export interface WhatsappReactionWorkRequest {
  id: number;
  type: 'whatsapp-react';
  work: WhatsappReactionWork;
  context: WhatsappReactionContext;
  paths: BackfillPaths;
}
export interface SlackSendRequest {
  id: number;
  type: 'slack-send';
  request: SlackSendWork | { action: 'mirror'; accountId: string; storeDir: string };
  context?: SlackSourceSpec;
  paths: BackfillPaths;
}

export type ImessageSendRequest =
  | {
      id: number;
      type: 'imessage-send';
      paths: BackfillPaths;
      work: import('./imessageSendTypes').ImessageSendWork;
      context: import('./imessageSendTypes').ImessageExecutionContext;
    }
  | {
      id: number;
      type: 'imessage-send-recover';
      paths: BackfillPaths;
      context: import('./imessageSendTypes').ImessageExecutionContext;
      input: { cutoff: number; highWater: number; batchLimit: 50; checksPerAccount: 4 };
    };

export type WhatsappSendRequest =
  | {
      id: number;
      type: 'whatsapp-send';
      paths: BackfillPaths;
      work: import('./whatsappSendWorker').WhatsappSendWork;
      context: import('./whatsappSendWorker').WhatsappExecutionContext;
    }
  | {
      id: number;
      type: 'whatsapp-send-mirror';
      paths: BackfillPaths;
      context: import('./whatsappSendWorker').WhatsappExecutionContext;
    }
  | {
      id: number;
      type: 'whatsapp-send-recover';
      paths: BackfillPaths;
      context: import('./whatsappSendWorker').WhatsappExecutionContext;
      input: { cutoff: number; highWater: number; batchLimit: 50; networkChecksPerAccount: 4 };
    }
  | {
      id: number;
      type: 'whatsapp-store-release';
      paths: BackfillPaths;
      input: import('./whatsappStoreRelease').WhatsappStoreReleaseInput;
    }
  | {
      id: number;
      type: 'whatsapp-recipient-check';
      paths: BackfillPaths;
      request: import('../../connectors/whatsapp/send-protocol').WhatsappRecipientCheckInput;
      context: import('./whatsappSendWorker').WhatsappExecutionContext;
    };
export type ChatMarkReadRequest = { id: number; type: 'chat-mark-read'; paths: BackfillPaths } & (
  | { action: 'start'; scope: ChatScope; conversation?: import('../../shared/web/chat').SourceConversationRef }
  /** Inbox's Mark all read (consolidate-inbox-filters D9): the Unread record set main fixed at invocation. */
  | { action: 'start-inbox'; choice: InboxSourceChoice; accountIds: string[]; recordIds: string[] }
  /** Cancel a running job (Inbox's Mark all read). A paused job is never resumed: Mark all read starts anew. */
  | { action: 'cancel'; jobId: string }
);
export interface ChatReadProgressMessage {
  id: number;
  type: 'chat-read-progress';
  job: ChatReadJob;
}
export interface ChatReadDoneMessage {
  id: number;
  type: 'chat-read-done';
  job: ChatReadJob;
}
/** Paths and inode proof originate only in main's native chooser, never renderer IPC. */
export type ChatDraftFilesRequest = { id: number; type: 'chat-draft-files'; paths: BackfillPaths; root: string } & (
  | { action: 'copy'; selections: import('./chatDraftFileWorker.js').DraftFileSelection[] }
  | { action: 'recover' }
  | { action: 'cleanup'; accountId?: string }
  | { action: 'verify'; fileId: string }
  | { action: 'inspect-whatsapp'; fileId: string; accountId: string }
  | { action: 'inspect-imessage'; fileId: string; accountId: string }
  | { action: 'delete-account'; accountId: string }
);
export interface ChatFileProgressMessage {
  id: number;
  type: 'chat-file-progress';
  progress: import('./chatDraftFileWorker.js').DraftFileProgress;
}
export interface ChatFilesDoneMessage {
  id: number;
  type: 'chat-files-done';
  result: {
    path?: string;
    file?:
      | import('../../shared/web/whatsappSend').WhatsappFrozenFile
      | import('../../shared/web/imessageSend').ImessageFrozenFile;
  };
}

export interface ProgressMessage {
  id: number;
  type: 'progress';
  source: ContentSource | 'unknown';
  contentSeen: number;
  accountOutcome?: AccountSyncOutcome;
  /** What the run has done so far, one latest snapshot per account (show-import-progress D1). */
  imports?: import('../../shared/web/importProgress').ImportProgressReport[];
}

export interface DoneMessage {
  id: number;
  type: 'done';
  result: {
    batchesProcessed: number;
    contactsSeen: number;
    contentSeen: number;
    durationMs: number;
    accountOutcomes?: AccountSyncOutcome[];
    changedAccounts?: string[];
    chatCatalogAccounts?: string[];
  };
}

/** What one source run reports: page counts, per-account outcomes, and whether it yielded. */
export interface RunBackfillResult {
  batchesProcessed: number;
  contactsSeen: number;
  contentSeen: number;
  durationMs: number;
  accountOutcomes?: AccountSyncOutcome[];
  /** Accounts with changed records or eligible native follow counts (runTrackedSourceSpec), for main to announce. */
  changedAccounts?: string[];
  chatCatalogAccounts?: string[];
  yielded?: boolean;
}

export interface AccountSyncOutcome {
  accountId: string;
  generation: number;
  state: 'committed' | 'yielded' | 'completed' | 'failed';
  /** A completion is the only state allowed to advance last-check time. */
  checkedAt?: number;
  errorCode?: string;
}

/** What one corpus conversion did. */
export interface SourceDataDeletedMessage {
  id: number;
  type: 'source-data-deleted';
  result: { removed: number };
}

/** A purge job's pages ran: its content-free status (complete, or pending/failed with a fixed code). */
export interface SourceRecordsPurgedMessage {
  id: number;
  type: 'source-records-purged';
  result: import('../../db/source/sourceRecordPurge.js').RecordPurgeStatus;
}

/** One upgrade page ran: what it examined, whether the upgrade is done, and its honest progress. Content-free. */
export interface SourceVersionsBackfilledMessage {
  id: number;
  type: 'source-versions-backfilled';
  result: SourceVersionBackfillPage;
}
export type SourceVersionBackfillPage = import('../../shared/web/sourceLifecycle.js').PurgePageResult & {
  status: import('../../shared/web/sourceLifecycle.js').SourceVersionBackfillStatus;
};

/** One sweep page ran: how many records it examined and changed, and whether the sweep is done. Content-free. */
export interface MailRenormalizedMessage {
  id: number;
  type: 'mail-renormalized';
  result: MailRenormalizePage;
}
export type MailRenormalizePage = import('../../shared/web/sourceLifecycle.js').PurgePageResult & { changed: number };

/** A maintenance pass ended. A failure is an outcome here, never an `error` reply. */
export interface StorageMaintainedMessage {
  id: number;
  type: 'storage-maintained';
  result: import('../../db/profileStorage.js').StorageMaintenanceResult;
}

/** A decision's clustering pass ran (or found nothing owed). Counts only, never a name. */
export interface ContactsClusteredMessage {
  id: number;
  type: 'contacts-clustered';
  result: { contacts: number; refused: boolean; stale: boolean; ms: number };
}

export interface ContactsProjectedMessage {
  id: number;
  type: 'contacts-projected';
  result: { status: 'current' | 'indexing' | 'unavailable'; pendingIdentifiers: number; namingChanged?: boolean };
}

/**
 * The calendar accounts this launch's EventKit store exposes, with the raw
 * access status. Metadata only — titles and counts, never an event — and it
 * enables nothing: Settings offers these accounts, the user connects one.
 */
export interface CalendarAccountsMessage {
  id: number;
  type: 'calendar-accounts';
  status: 'fullAccess' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined';
  accounts: Array<{ sourceIdentifier: string; title: string; calendars: number }>;
}

export interface ErrorMessage {
  id: number;
  type: 'error';
  message: string;
  /** Carried so main can keep mapping failures onto connector status pills. */
  name: string;
  category?: import('../sourceSyncErrors.js').SyncErrorCategory;
  gmailDiagnostic?: import('../../shared/node/gmailDiagnostics').GmailFailureDiagnostic;
  code?: string;
  retryAfterMs?: number | null;
  /** A fixed enum (EventKit authorization status), never free text. */
  detail?: 'fullAccess' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined';
  /** Where the error was thrown in the worker (class and one frame, never message text), for main's log. */
  origin?: import('../sourceSyncErrors.js').ErrorOrigin;
  accountOutcomes?: AccountSyncOutcome[];
  /** A failed run's changed accounts (runTrackedSourceSpec), so main announces only those. */
  changedAccounts?: string[];
  chatCatalogAccounts?: string[];
}

/**
 * The worker refreshed the Google credential mid-run (Gmail or Google
 * Calendar share it). Main must encrypt and persist it — this is the ONLY
 * path by which a token reaches disk — and only behind its fence: the
 * source's account still enabled at the request's generation, and `basis`
 * (credentialBasis of the refresh token the request started from) still the
 * stored credential's. The refresh token itself is never echoed back.
 */
export interface TokensUpdatedMessage {
  id: number;
  type: 'tokens-updated';
  source: 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive';
  basis: string;
  tokens: GmailTokens;
}

export type WorkerToMain =
  | { id: number; type: 'slack-send-progress'; state: import('../../shared/web/slackSend').SlackSendState }
  | { id: number; type: 'imessage-send-done'; result: import('../../shared/web/imessageSend').ImessageSendPart }
  | { id: number; type: 'imessage-send-recovered'; result: { pages: number; checks: number } }
  | { id: number; type: 'whatsapp-send-done'; result: import('../../shared/web/whatsappSend').WhatsappOperation }
  | { id: number; type: 'whatsapp-send-mirrored'; result: { mirrored: number } }
  | { id: number; type: 'helper-erased'; result: { erased: boolean } }
  | { id: number; type: 'whatsapp-send-recovered'; result: { pages: number; checks: number } }
  | { id: number; type: 'whatsapp-store-released'; result: { confirmed: boolean } }
  | {
      id: number;
      type: 'whatsapp-recipient-checked';
      result: import('../../connectors/whatsapp/send-protocol').WhatsappRecipientCheckResult;
    }
  | { id: number; type: 'slack-send-mirrored'; result: { mirrored: number } }
  | { id: number; type: 'slack-send-done'; result: import('../../shared/web/slackSend').SlackSendAttempt }
  | { id: number; type: 'slack-react-done'; result: SlackReactionResult }
  | { id: number; type: 'whatsapp-react-done'; result: WhatsappReactionResult }
  | ChatFileProgressMessage
  | ChatFilesDoneMessage
  | KnowledgeFilesDoneMessage
  | ChatReadProgressMessage
  | ChatReadDoneMessage
  | ProgressMessage
  | DoneMessage
  | SourceDataDeletedMessage
  | SourceRecordsPurgedMessage
  | SourceVersionsBackfilledMessage
  | MailRenormalizedMessage
  | ContactsProjectedMessage
  | ContactsClusteredMessage
  | StorageMaintainedMessage
  | CalendarAccountsMessage
  | ErrorMessage
  | TokensUpdatedMessage;

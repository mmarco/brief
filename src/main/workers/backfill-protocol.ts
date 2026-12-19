import { workerFeatureFor, type BrowserFeature } from '../../shared/web/browserFeatures';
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
 *                            ◀── {type:'browser-lease-request'|'browser-lease-release', requestId, …}
 *   {type:'browser-lease-grant'|'browser-lease-denied', requestId, …} ──▶ withWorkerAccountPage
 *
 * WHY A SPEC INSTEAD OF A CONNECTOR. Connectors are class instances holding
 * native bindings, open SQLite handles and a spawned helper's stdio. None of
 * that survives structured cloning, so the worker cannot be handed a built
 * connector — it has to build its own from a plain, serializable description.
 * `BackfillSpec` is that description, and it is deliberately the ONLY thing
 * that crosses the boundary.
 */

import type { MigratedSource } from '../../db/source/sourceRetention.js';
import type { ImessageSourceAccount } from '../../db/imessage/imessageAccounts.js';
import type { SlackSourceAccount } from '../../db/slack/slackAccounts.js';
import type { WhatsappSourceAccount } from '../../db/whatsapp/whatsappAccounts.js';
import type { SourceKind } from '../../source/kinds.js';
import { DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow.js';

import type { ContentSource } from '../../shared/web/types.js';
import type { ChatScope, ChatReadJob } from '../../shared/web/chat.js';
import type { InboxSourceChoice } from '../../shared/web/inboxConversations.js';
import { BROWSER_PROVIDERS, type BrowserAccountKey } from '../../shared/web/browserSession.js';
import type { ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins.js';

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
  /** The account's Brief-owned folder: the run's work folder. */
  storeDir: string;
  storeEpoch: string;
  ownJid: string;
  ownLid?: string | null;
  backfillDays: number;
  step: 'messages' | 'history' | 'files';
  reconcile?: boolean;
  maxFileJobs?: number;
  historyChats?: number;
  /** false: import what the reads of this worker hold without reading the page first. */
  sync?: boolean;
  /**
   * A `messages` step that reads only these chats (record JIDs), each through its recent messages, after a send
   * (messaging-polish D6). It never walks older history and never completes the account's walk.
   */
  conversations?: readonly string[];
  /** The account's WhatsApp Web page in the one Brief-owned Chrome (add-browser-session-sources task 9.2). */
  browser: BrowserSessionSpec;
}

/** Everything a run needs, fully serializable: what crosses into the backfill worker. */
export interface SlackSourceSpec {
  kind: 'slack';
  sourceAccount: SlackSourceAccount;
  /** The workspace's run work folder (yield signal, emoji staging). */
  storeDir: string;
  storeEpoch: string;
  /** `emoji` reads the custom emoji list; `emoji-files` downloads one batch of images (add-slack-custom-emoji-images). */
  step: 'catalog' | 'suggest' | 'check' | 'files' | 'free-files' | 'emoji' | 'emoji-files';
  maxConversations?: number;
  /**
   * A `check` that reads only the recent history of these selected conversations after a send (messaging-polish D6).
   * It never walks a conversation toward its window start.
   */
  conversations?: readonly string[];
  maxFileJobs?: number;
  /** The workspace's page in the one Brief-owned Chrome (add-browser-session-sources task 8.5). No token and no helper. */
  browser: BrowserSessionSpec;
}

/** Everything the worker needs to build one connector, fully serializable. */
export type BackfillSpec =
  | {
      kind: 'apple-notes';
      sourceModel: { activate: boolean; controlGeneration: number };
      /** The Apple Account's iCloud page in the one Brief-owned Chrome (add-browser-session-sources task 11.4). */
      browser: BrowserSessionSpec;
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
      backfillDays?: number;
      workDomains: readonly string[];
      /** The Apple Account's iCloud Mail page in the one Brief-owned Chrome (add-browser-session-sources task 10.2). */
      browser: BrowserSessionSpec;
    }
  | {
      kind: 'apple-contacts';
      sourceModel: { accountId: string; generation: number };
      /** The Apple Account's iCloud page in the one Brief-owned Chrome (add-browser-session-sources task 11.2). */
      browser: BrowserSessionSpec;
    }
  /** Apple Calendar: the account and generation. No fixture (D10). */
  | {
      kind: 'apple-calendar';
      sourceAccount: { id: string; key: string; label: string | null; generation: number };
      workDomains?: readonly string[];
      selfEmail?: string | null;
      /** The Apple Account's iCloud page in the one Brief-owned Chrome (add-browser-session-sources task 11.3). */
      browser: BrowserSessionSpec;
    }
  /**
   * The iMessage source path (master increment 4): account, generation, the
   * probed chat.db and the attachments root. No Address Book access, so the
   * old `useAddressBook` flag is gone with the legacy writer.
   */
  | ImessageSourceSpec
  /** WhatsApp (add-whatsapp-source): the account's WhatsApp Web page and the step to run. */
  | WhatsappSourceSpec
  /** Slack (add-slack-source): the workspace's Brief-owned work folder, its browser session and the step to run. */
  | SlackSourceSpec
  /**
   * Google Calendar, Google Contacts, Google Drive and Gmail (add-browser-session-sources D1, D5): the account's page
   * in the one Brief-owned Chrome. No token and no helper.
   */
  | {
      kind: 'google-calendar';
      sourceAccount: { id: string; key: string; generation: number };
      workDomains: readonly string[];
      browser: BrowserSessionSpec;
    }
  | {
      kind: 'google-contacts';
      sourceAccount: { id: string; key: string; generation: number };
      forceFull?: boolean;
      browser: BrowserSessionSpec;
    }
  | {
      kind: 'google-drive';
      sourceAccount: { id: string; key: string; generation: number };
      browser: BrowserSessionSpec;
    }
  | {
      kind: 'gmail';
      sourceAccount: { id: string; key: string; generation: number };
      workDomains: readonly string[];
      backfillDays?: number;
      step?: 'metadata' | 'files';
      maxFileJobs?: number;
      browser: BrowserSessionSpec;
    }
  /**
   * Outlook Mail (add-microsoft-outlook-mail): one Microsoft account's mailbox, read through the account's Outlook web
   * app page in the one Brief-owned Chrome (add-browser-session-sources task 7.4).
   */
  | {
      kind: 'outlook-mail';
      sourceAccount: { id: string; key: string; generation: number };
      address: string;
      workDomains: readonly string[];
      backfillDays?: number;
      step?: 'metadata' | 'files';
      maxFileJobs?: number;
      browser: BrowserSessionSpec;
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
/**
 * Every stored source kind must have a run spec. Teams history runs as `TeamsHistoryWork` through the Teams store,
 * not as a backfill spec (unify-teams-shared-surfaces D4).
 */
export const BACKFILL_SPEC_COVERS_SOURCE_KINDS: Exclude<SourceKind, BackfillSpec['kind'] | 'teams'> extends never
  ? true
  : never = true;

export interface BackfillPaths {
  dbPath: string;
  stateDir: string;
}

export interface BackfillRequest {
  automaticDownloads?: import('../../shared/web/messageAttachmentSize.js').AutomaticDownloadOverrides;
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

/**
 * What a run of a browser-session source needs (add-browser-session-sources D1): the account and the provider
 * origins. `endpoint` is the DevTools endpoint of the one Brief-owned Chrome when main built the spec. Chrome can
 * restart between the spec and the lease (idle stop, a visible sign-in), so each lease grant names the endpoint
 * that is current for that lease, and the worker attaches to that one.
 */
export interface BrowserSessionSpec {
  endpoint: string;
  account: BrowserAccountKey;
  origins: ProviderOriginSet;
  /**
   * `check`: the run is the recovery check of an account that shows "Brief needs an update" (D7,
   * `browser-session/checkRuns.ts`). Its lease requests ask for the purpose `check`. Main sets it; main grants it only
   * while that account's check runs.
   */
  purpose?: 'check';
}

/**
 * The page-lease messages (D1). Main keeps 1 page lease for each account. The worker asks for the lease of an
 * account before it uses that account's page and releases it after. They carry no request `id`: a lease belongs to
 * the worker that asked, and main releases every lease of a worker that exits.
 */
export interface BrowserLeaseRequestMessage {
  type: 'browser-lease-request';
  feature: BrowserFeature;
  requestId: string;
  account: BrowserAccountKey;
  /** The purpose of the run spec (D7). Absent for an ordinary run. */
  purpose?: 'check';
}
export interface BrowserLeaseReleaseMessage {
  type: 'browser-lease-release';
  requestId: string;
}
export interface BrowserLeaseGrantMessage {
  type: 'browser-lease-grant';
  requestId: string;
  targetId: string;
  /** The endpoint of the Chrome that runs now. It stays the same while the lease is held. */
  endpoint: string;
}
export interface BrowserLeaseDeniedMessage {
  type: 'browser-lease-denied';
  requestId: string;
  reason: 'not-usable' | 'aborted';
}
/**
 * Another request waits for the granted lease: the run that holds it ends at its next committed page and releases it.
 * With `signIn`, a sign-in waits (D3): the run ends at its next request after a short time.
 */
export interface BrowserLeaseYieldMessage {
  type: 'browser-lease-yield';
  requestId: string;
  signIn?: true;
}
export interface BrowserTurnMessage {
  type: 'browser-turn';
  requestId: string;
  turnId: string;
  kind: 'request' | 'maintenance';
  action: 'begin' | 'end';
  retryMs?: number;
}
export interface BrowserTurnReady {
  type: 'browser-turn-ready';
  requestId: string;
  turnId: string;
  ok: boolean;
}
export type WorkerLeaseMessage = BrowserLeaseRequestMessage | BrowserLeaseReleaseMessage | BrowserTurnMessage;
export type MainLeaseMessage =
  BrowserTurnReady | BrowserLeaseGrantMessage | BrowserLeaseDeniedMessage | BrowserLeaseYieldMessage;

const isRecord = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null;
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

function browserAccountKey(raw: unknown): BrowserAccountKey | null {
  if (!isRecord(raw) || !isText(raw.accountKey)) return null;
  const provider = BROWSER_PROVIDERS.find((p) => p === raw.provider);
  return provider ? { provider, accountKey: raw.accountKey } : null;
}

/** A lease message from the worker, or null for anything else. Main reads these from the worker's side channel. */
export function parseWorkerLeaseMessage(raw: unknown): WorkerLeaseMessage | null {
  if (!isRecord(raw) || !isText(raw.requestId)) return null;
  if (raw.type === 'browser-turn') {
    if (
      !isText(raw.turnId) ||
      (raw.kind !== 'request' && raw.kind !== 'maintenance') ||
      (raw.action !== 'begin' && raw.action !== 'end')
    )
      return null;
    const delay = raw.retryMs;
    if (
      delay !== undefined &&
      (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0 || delay > Number.MAX_SAFE_INTEGER)
    )
      return null;
    return {
      type: raw.type,
      requestId: raw.requestId,
      turnId: raw.turnId,
      kind: raw.kind,
      action: raw.action,
      ...(delay !== undefined ? { retryMs: delay } : {}),
    };
  }
  if (raw.type === 'browser-lease-release') return { type: 'browser-lease-release', requestId: raw.requestId };
  if (raw.type !== 'browser-lease-request') return null;
  const account = browserAccountKey(raw.account);
  if (
    !account ||
    !workerFeatureFor(account.provider, raw.feature) ||
    (raw.purpose !== undefined && raw.purpose !== 'check')
  )
    return null;
  return {
    type: 'browser-lease-request',
    feature: raw.feature,
    requestId: raw.requestId,
    account,
    ...(raw.purpose === 'check' ? { purpose: 'check' as const } : {}),
  };
}

/** A lease reply from main, or null for anything else. */
export function parseMainLeaseMessage(raw: unknown): MainLeaseMessage | null {
  if (!isRecord(raw) || !isText(raw.requestId)) return null;
  if (raw.type === 'browser-turn-ready' && isText(raw.turnId) && typeof raw.ok === 'boolean')
    return { type: raw.type, turnId: raw.turnId, requestId: raw.requestId, ok: raw.ok };
  if (raw.type === 'browser-lease-grant') {
    if (!isText(raw.targetId) || !isText(raw.endpoint)) return null;
    return { type: 'browser-lease-grant', requestId: raw.requestId, targetId: raw.targetId, endpoint: raw.endpoint };
  }
  if (raw.type === 'browser-lease-denied' && (raw.reason === 'not-usable' || raw.reason === 'aborted'))
    return { type: 'browser-lease-denied', requestId: raw.requestId, reason: raw.reason };
  if (raw.type === 'browser-lease-yield')
    return { type: 'browser-lease-yield', requestId: raw.requestId, ...(raw.signIn === true ? { signIn: true } : {}) };
  return null;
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

export interface TeamsHistoryWork {
  importAll?: boolean;
  accountKey: string;
  address: string;
  tenant: string;
  generation: number;
  windowDays: number;
  selected: string[];
  browser: BrowserSessionSpec;
  mode?: 'refresh' | 'backfill';
}
export interface TeamsHistoryResult {
  complete: boolean;
  outcome?: 'completed' | 'partial' | 'waiting' | 'interrupted' | 'blocked';
  errorCode?: string;
}
export type MainToWorker =
  | {
      type: 'automatic-download-policy';
      automaticDownloads: import('../../shared/web/messageAttachmentSize.js').AutomaticDownloadOverrides;
    }
  | { id: number; type: 'teams-history'; paths: BackfillPaths; work: TeamsHistoryWork }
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
  | GmailReadHoldMessage
  | MainLeaseMessage;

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
  request: SlackSendWork;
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
      type: 'whatsapp-send-recover';
      paths: BackfillPaths;
      context: import('./whatsappSendWorker').WhatsappExecutionContext;
      input: { cutoff: number; highWater: number; batchLimit: 50; networkChecksPerAccount: 4 };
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
  /** An exact-identity live provider read completed in this acquisition run. */
  authenticatedReadAt?: number;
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
    readOperations?: string[];
    yielded?: boolean;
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
  /** Validated operations that returned an accepted source answer during this run. */
  readOperations?: string[];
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
  /** A validated code label for the failed or verified source read. */
  recoveryOperation?: string;
  /** The warning observed before dispatch; prevents a later warning being cleared by an older read. */
  recoveryFailedAt?: number;
  /** Time the matching source read returned successfully. */
  verifiedAt?: number;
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

export interface ErrorMessage {
  id: number;
  type: 'error';
  message: string;
  /** Carried so main can keep mapping failures onto connector status pills. */
  name: string;
  category?: import('../sourceSyncErrors.js').SyncErrorCategory;
  gmailDiagnostic?: import('../../shared/node/gmailDiagnostics').GmailFailureDiagnostic;
  code?: string;
  recoveryOperation?: string;
  retryAfterMs?: number | null;
  /** Where the error was thrown in the worker (class and one frame, never message text), for main's log. */
  origin?: import('../sourceSyncErrors.js').ErrorOrigin;
  accountOutcomes?: AccountSyncOutcome[];
  /** A failed run's changed accounts (runTrackedSourceSpec), so main announces only those. */
  changedAccounts?: string[];
  chatCatalogAccounts?: string[];
}

export type WorkerToMain =
  | { id: number; type: 'teams-history-done'; result: TeamsHistoryResult }
  | { id: number; type: 'slack-send-progress'; state: import('../../shared/web/slackSend').SlackSendState }
  | { id: number; type: 'imessage-send-done'; result: import('../../shared/web/imessageSend').ImessageSendPart }
  | { id: number; type: 'imessage-send-recovered'; result: { pages: number; checks: number } }
  | { id: number; type: 'whatsapp-send-done'; result: import('../../shared/web/whatsappSend').WhatsappOperation }
  | { id: number; type: 'whatsapp-send-recovered'; result: { pages: number; checks: number } }
  | {
      id: number;
      type: 'whatsapp-recipient-checked';
      result: import('../../connectors/whatsapp/send-protocol').WhatsappRecipientCheckResult;
    }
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
  | ErrorMessage;

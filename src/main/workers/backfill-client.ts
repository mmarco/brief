/**
 * Main-process client for the backfill utilityProcess.
 *
 *   backfillConnector(spec) ──▶ BackfillClient.run(spec)
 *                                 └─ UtilityClient.request      (utility-client.ts)
 *                                      ├─ fork the worker (once, lazily)
 *                                      ├─ postMessage {id, backfill|delete-source-data|project-contacts|contact-cluster, …}
 *                                      └─ await {id, done|error}
 *
 *   worker ── {tokens-updated} ──▶ onGoogleTokens  side channel, settles nothing
 *   worker ── {progress}       ──▶ onSourceProgress side channel, and the run's last progress
 *
 * PROGRESS DEADLINE (refactoring-roadmap-2026-10 D9). A `backfill` request
 * that sends nothing for `BACKFILL_PROGRESS_DEADLINE_MS` is ended: the worker
 * is told to cancel it, the caller gets an error with code `run-stalled`, and
 * the worker is retired (the next request forks a fresh one; the old one is
 * killed once its other requests settle, at once when it has none, and in
 * any case once it has held requests for EXEMPT_BLOCK_GRACE_MS with no
 * healthy run left on it). The worker sends a bare `progress` at most every
 * few seconds while a run accepts pages, reads helper lines or transfers
 * bytes (src/shared/node/runActivity.ts), so only a run that has stopped
 * moving is ended. Synchronous passes hold a stall check off; one still in
 * flight past the grace means a wedged worker, killed with every request on
 * it (see `ExemptKind`).
 *
 * ONE long-lived worker, not one per backfill: forking costs a process spawn
 * plus a fresh SQLite open and migration check, and Connect can be clicked
 * repeatedly. Requests are multiplexed by id.
 *
 * CRASH HANDLING is the point of the process boundary. If a decoder throws on
 * a malformed `.emlx` or a corrupt `ZDATA` blob hard enough to take the
 * process down, every in-flight request is rejected with a clear message and
 * the next call forks a fresh worker. The window never notices. The fork seam,
 * multiplexing, crash rejection and disposal live in `UtilityClient`, shared
 * with the source retrieval worker; this file owns only the backfill protocol.
 */

import type { MigratedSource } from '../../db/source/sourceRetention.js';
import { join } from 'node:path';
import { specWindowStartMs } from './backfill-protocol.js';
import type { StorageMaintenanceMode, StorageMaintenanceResult } from '../../db/profileStorage.js';
import type {
  BackfillPaths,
  BackfillSpec,
  ContactsClusteredMessage,
  DoneMessage,
  AccountSyncOutcome,
  GmailReadHoldMessage,
  SourceVersionBackfillPage,
  MailRenormalizePage,
  WorkerToMain,
  KnowledgeFileWork,
  KnowledgeFileResult,
} from './backfill-protocol.js';
import type { ContactDecisionWork } from '../../db/contacts/contactDecisions.js';
import type { GmailTokens } from '../../connectors/gmail/auth.js';
import { UtilityClient, type ForkFn, type Settlement, type WorkerHandle } from './utility-client.js';
import { safeGmailDiagnostic } from '../../shared/node/gmailDiagnostics';
import { safeOrigin } from '../sourceSyncErrors.js';
import type { ChatReadJob, ChatScope } from '../../shared/web/chat.js';
import type { ImportProgressReport } from '../../shared/web/importProgress.js';

export type { ForkFn, WorkerHandle } from './utility-client.js';

export type BackfillResult = DoneMessage['result'];

/** How long a backfill run may go without reporting progress before it is ended (D9). */
export const BACKFILL_PROGRESS_DEADLINE_MS = 10 * 60_000;
/**
 * How much longer a stall check waits while a synchronous pass holds the run's
 * worker; also how long a retired worker may stay with requests still pending
 * once no healthy run is left on it. Past it, the worker is taken as wedged.
 */
export const EXEMPT_BLOCK_GRACE_MS = 30 * 60_000;
/** The sweep runs at a tenth of the deadline, between these bounds. */
const SWEEP_MIN_MS = 1_000;
const SWEEP_MAX_MS = 30_000;

/**
 * The deadline in effect: `BRIEF_BACKFILL_PROGRESS_DEADLINE_MS` may only LOWER
 * the default (the e2e spec uses 20 s); anything else is ignored.
 */
export function backfillProgressDeadlineMs(env: NodeJS.ProcessEnv): number {
  const raw = Number(env.BRIEF_BACKFILL_PROGRESS_DEADLINE_MS);
  return Number.isFinite(raw) && raw >= 1_000 && raw < BACKFILL_PROGRESS_DEADLINE_MS
    ? Math.floor(raw)
    : BACKFILL_PROGRESS_DEADLINE_MS;
}

/** The error a run ended for stalling settles with; `run-stalled` is allowlisted in sourceSyncErrors.ts. */
export function runStalledError(): Error {
  return Object.assign(new Error('run-stalled'), { code: 'run-stalled' });
}

/**
 * Only `backfill` runs are ever ended for stalling. These other requests are
 * synchronous passes that hold the worker's thread, so while one runs, a stall
 * check of a run on that worker waits (up to EXEMPT_BLOCK_GRACE_MS past the
 * deadline), and the time it held the thread is credited to the run:
 * - `contact-cluster`, `project-contacts`: bounded clustering and projection passes;
 * - `maintain-storage`: the launch rewrite (its own COMPACT_DEADLINE_MS) and routine reclaim;
 * - `delete-source-data`: synchronous, journaled and replayed at boot;
 * - `purge-source-records`: one Delete from Brief job's bounded pages, journaled and replayed at boot;
 * - `backfill-source-versions`: one bounded page (at most 50 items) of the upgrade of existing data.
 * `chat-draft-files` and `chat-mark-read` yield as they go and report their
 * own progress, so they neither hold a stall check nor earn a run credit.
 * A pass still in flight past the grace means the worker is wedged: it is
 * killed with every request on it (refactoring-roadmap-2026-10 D9).
 */
export type ExemptKind =
  | 'contact-cluster'
  | 'project-contacts'
  | 'maintain-storage'
  | 'delete-source-data'
  | 'purge-source-records'
  | 'backfill-source-versions'
  | 'renormalize-mail';

/** The slice of the clock the deadline uses; tests inject a fake one. */
export interface DeadlineClock {
  /** Monotonic milliseconds. */
  now(): number;
  every(fn: () => void, ms: number): () => void;
}

const realClock: DeadlineClock = {
  now: () => performance.now(),
  every: (fn, ms) => {
    const timer = setInterval(fn, ms);
    timer.unref?.();
    return () => clearInterval(timer);
  },
};

interface Watched {
  owner: WorkerHandle;
  lastProgress: number;
  kind: string;
}

/** The only `detail` values an error may carry back: EventKit's authorization states. */
const CALENDAR_ACCESS_DETAILS = new Set<string>(['fullAccess', 'writeOnly', 'denied', 'restricted', 'notDetermined']);

export interface BackfillClientOptions {
  /** Absolute path to the built `backfill-worker.js`. */
  workerPath: string;
  /** DI seam for tests. Defaults to Electron's utilityProcess.fork. */
  fork?: ForkFn;
  paths: BackfillPaths;
  /**
   * Called when the worker refreshed Gmail tokens. Main must encrypt and
   * persist them; this is the only path by which a token reaches disk.
   */
  /**
   * A refreshed Google credential from a Gmail or Google Calendar request,
   * with the account and generation the request ran for and the basis of the
   * credential it started from. Main applies its fence before storing it.
   */
  onGoogleTokens?: (update: {
    source: 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive';
    tokens: GmailTokens;
    basis: string;
    account?: { id: string; key: string; generation: number };
  }) => void;
  /** A run's progress, with the spec it runs, since the message names no account (show-import-progress D1). */
  onSourceProgress?: (progress: {
    spec: BackfillSpec;
    accountOutcome?: AccountSyncOutcome;
    imports?: ImportProgressReport[];
  }) => void;
  /** Defaults to `backfillProgressDeadlineMs(process.env)`. */
  progressDeadlineMs?: number | undefined;
  /** Test seam: a monotonic clock and the sweep timer. */
  clock?:
    | DeadlineClock
    | undefined; /** Test seam: wall-clock epoch milliseconds, against which a Gmail read hold's `untilMs` lapses. */
  wallNow?: (() => number) | undefined;
}

export class BackfillClient {
  private slackSends = new Map<number, (state: import('../../shared/web/slackSend').SlackSendState) => void>();
  private readonly client: UtilityClient<WorkerToMain>;
  private readonly opts: BackfillClientOptions;
  /** Each live backfill run's spec, by request id, for its progress reports. */
  private runSpecs = new Map<number, BackfillSpec>();
  private gmailRequests = new Map<
    number,
    { account?: { id: string; key: string; generation: number }; signal: AbortSignal | undefined }
  >();
  private chatReads = new Map<number, (job: ChatReadJob) => void>();
  private chatFiles = new Map<number, (progress: import('./chatDraftFileWorker.js').DraftFileProgress) => void>();
  private readonly imessageRoots = new Map<string, string>();
  private readonly imessageActive = new Map<string, Set<AbortController>>();
  /** Backfill runs under the progress deadline, by request id. */
  private readonly watched = new Map<number, Watched>();
  /** Exempt requests in flight, by request id, with when each was sent. */
  private readonly exempt = new Map<number, { owner: WorkerHandle; since: number; kind: ExemptKind }>();
  /** Workers retired by a stall, with the last time a healthy run was still on them. */
  private readonly retired = new Map<WorkerHandle, number>();
  private readonly deadlineMs: number;
  private readonly clock: DeadlineClock;
  private stopSweep: (() => void) | null = null;
  /** D10: Gmail read holds in force, by Gmail account id, with when each lapses; a newly forked worker gets them. */
  private readonly gmailHolds = new Map<string, number>();
  private readonly wallNow: () => number;

  constructor(opts: BackfillClientOptions) {
    this.opts = opts;
    this.deadlineMs = opts.progressDeadlineMs ?? backfillProgressDeadlineMs(process.env);
    this.clock = opts.clock ?? realClock;
    this.wallNow = opts.wallNow ?? Date.now;
    this.client = new UtilityClient<WorkerToMain>({
      workerPath: opts.workerPath,
      serviceName: 'brief-backfill',
      label: 'backfill',
      fork: opts.fork,
      route: (msg) => this.route(msg),
      onFork: (child) => this.sendGmailHolds(child),
    });
  }

  private route(msg: WorkerToMain): Settlement | null {
    // Any message a run's own worker sends for it is progress.
    const watched = this.watched.get(msg.id);
    if (watched) watched.lastProgress = this.clock.now();
    switch (msg.type) {
      case 'slack-send-progress':
        this.slackSends.get(msg.id)?.(msg.state);
        return null;
      case 'chat-file-progress':
        this.chatFiles.get(msg.id)?.(msg.progress);
        return null;
      case 'chat-files-done':
      case 'knowledge-files-done':
      case 'imessage-send-done':
      case 'imessage-send-recovered':
      case 'slack-send-done':
      case 'slack-react-done':
      case 'slack-send-mirrored':
      case 'whatsapp-send-done':
      case 'whatsapp-react-done':
      case 'whatsapp-send-mirrored':
      case 'helper-erased':
      case 'whatsapp-send-recovered':
      case 'whatsapp-store-released':
      case 'whatsapp-recipient-checked':
        return { id: msg.id, value: msg.result };
      case 'chat-read-progress':
        this.chatReads.get(msg.id)?.(msg.job);
        return null;
      case 'chat-read-done':
        return { id: msg.id, value: msg.job };
      case 'tokens-updated':
        {
          const request = this.gmailRequests.get(msg.id);
          if (request && !request.signal?.aborted)
            this.opts.onGoogleTokens?.({
              source: msg.source,
              tokens: msg.tokens,
              basis: msg.basis,
              ...(request.account ? { account: request.account } : {}),
            });
        }
        return null;
      case 'progress': {
        const spec = this.runSpecs.get(msg.id);
        if (spec && (msg.accountOutcome || msg.imports))
          this.opts.onSourceProgress?.({
            spec,
            ...(msg.accountOutcome ? { accountOutcome: msg.accountOutcome } : {}),
            ...(msg.imports ? { imports: msg.imports } : {}),
          });
        return null; // side channel, never a completion acknowledgment
      }
      case 'done':
      case 'source-data-deleted':
      case 'source-records-purged':
      case 'source-versions-backfilled':
      case 'mail-renormalized':
      case 'contacts-projected':
      case 'contacts-clustered':
      case 'storage-maintained':
        return { id: msg.id, value: msg.result };
      case 'calendar-accounts':
        // Discovery answers with its own shape: the accounts and the raw
        // access status, so a refusal is distinguishable from "none".
        return { id: msg.id, value: { status: msg.status, accounts: msg.accounts } };
      case 'error': {
        const origin = safeOrigin(msg.origin);
        const gmailDiagnostic = safeGmailDiagnostic(msg.gmailDiagnostic);
        return {
          id: msg.id,
          error: Object.assign(new Error(msg.message), {
            name: msg.name,
            ...(msg.category ? { category: msg.category } : {}),
            ...(msg.code ? { code: msg.code } : {}),
            ...(msg.retryAfterMs !== undefined ? { retryAfterMs: msg.retryAfterMs } : {}),
            ...(msg.detail && CALENDAR_ACCESS_DETAILS.has(msg.detail) ? { detail: msg.detail } : {}),
            // The worker-side origin, so main's log names the frame that threw, not this one.
            ...(origin ? { origin } : {}),
            ...(gmailDiagnostic ? { gmailDiagnostic } : {}),
            ...(msg.accountOutcomes ? { accountOutcomes: msg.accountOutcomes } : {}),
            ...(msg.changedAccounts ? { changedAccounts: msg.changedAccounts } : {}),
            ...(msg.chatCatalogAccounts ? { chatCatalogAccounts: msg.chatCatalogAccounts } : {}),
          }),
        };
      }
    }
  }

  /**
   * Dispatch one backfill.
   *
   * `signal` is how cancellation reaches the worker: the request id never
   * leaves this method, so a caller cannot invoke `cancel(id)` itself. Before
   * this existed, `brief:cancelConnect` aborted only main's own controller
   * and the worker kept fetching — Cancel and Disconnect both appeared to
   * work while rows and .md files kept landing.
   *
   * `windowStartMs` defaults to the spec's own configured window rather than
   * to a constant, so a caller that omits it still cannot silently widen or
   * narrow what the index accepts.
   */
  run(
    spec: BackfillSpec,
    opts?: {
      signal?: AbortSignal | undefined;
      windowStartMs?: number | undefined;
      /** The Mac's region for local phone formats; empty parses only `+` numbers. */
      phoneRegion?: string | undefined;
      maxCommittedPages?: number | undefined;
    },
  ): Promise<BackfillResult> {
    const windowStartMs = opts?.windowStartMs ?? specWindowStartMs(spec);
    const { id, result } = this.client.request<BackfillResult>((reqId) => ({
      id: reqId,
      type: 'backfill',
      spec,
      paths: this.opts.paths,
      windowStartMs,
      phoneRegion: opts?.phoneRegion ?? '',
      ...(opts?.maxCommittedPages ? { maxCommittedPages: opts.maxCommittedPages } : {}),
    }));
    // Every Google source may report a refreshed credential behind its account fence.
    if (spec.kind === 'gmail')
      this.gmailRequests.set(id, {
        ...(spec.sourceAccount ? { account: spec.sourceAccount } : {}),
        signal: opts?.signal,
      });
    if (spec.kind === 'google-calendar')
      this.gmailRequests.set(id, { account: spec.sourceAccount, signal: opts?.signal });
    if (spec.kind === 'google-contacts')
      this.gmailRequests.set(id, { account: spec.sourceAccount, signal: opts?.signal });
    if (spec.kind === 'google-drive') this.gmailRequests.set(id, { account: spec.sourceAccount, signal: opts?.signal });
    this.runSpecs.set(id, spec);
    void result
      .finally(() => {
        this.gmailRequests.delete(id);
        this.runSpecs.delete(id);
      })
      .catch(() => {});
    this.watch(id, spec.kind, result);
    console.log(`[backfill] dispatch #${id} ${spec.kind} -> worker`);

    return this.cancellable(id, result, opts?.signal).then((r) => {
      console.log(
        `[backfill] done #${id} ${spec.kind}: ${r.contentSeen} content, ` +
          `${r.contactsSeen} contacts, ${r.durationMs}ms`,
      );
      return r;
    });
  }

  /** Run one owned Knowledge file operation off the main thread. */
  knowledgeFiles(work: KnowledgeFileWork, signal?: AbortSignal): Promise<KnowledgeFileResult> {
    const { id, result } = this.client.request<KnowledgeFileResult>((reqId) => ({
      id: reqId,
      type: 'knowledge-files',
      work,
      paths: this.opts.paths,
    }));
    return this.cancellable(id, result, signal);
  }

  /** Remove every record of one deleting account on the worker's connection. */
  deleteSourceData(source: MigratedSource, accountId: string): Promise<{ removed: number }> {
    const { id, result } = this.client.request<{ removed: number }>((reqId) => ({
      id: reqId,
      type: 'delete-source-data',
      source,
      accountId,
      paths: this.opts.paths,
    }));
    this.markExempt(id, 'delete-source-data', result);
    console.log(`[backfill] dispatch #${id} delete-source-data ${source} -> worker`);
    return result;
  }

  /** Run one accepted Delete from Brief job's pages on the worker's connection (retain-deleted-source-records). */
  purgeSourceRecords(
    jobId: string,
    options: import('../../db/source/sourceRecordPurge.js').RecordPurgeOptions = {},
  ): Promise<import('../../db/source/sourceRecordPurge.js').RecordPurgeStatus> {
    const { id, result } = this.client.request<import('../../db/source/sourceRecordPurge.js').RecordPurgeStatus>(
      (reqId) => ({
        id: reqId,
        type: 'purge-source-records',
        jobId,
        ...(options.inFlightAbandoned ? { inFlightAbandoned: true } : {}),
        paths: this.opts.paths,
      }),
    );
    this.markExempt(id, 'purge-source-records', result);
    console.log(`[backfill] dispatch #${id} purge-source-records -> worker`);
    return result;
  }

  /** One bounded page of the stored-mail normalization sweep on the worker's connection (native-email-rendering D10). */
  renormalizeMail(): Promise<MailRenormalizePage> {
    const { id, result } = this.client.request<MailRenormalizePage>((reqId) => ({
      id: reqId,
      type: 'renormalize-mail',
      paths: this.opts.paths,
    }));
    this.markExempt(id, 'renormalize-mail', result);
    return result;
  }

  /** One bounded page of the upgrade of existing data on the worker's connection (retain-deleted-source-records). */
  backfillSourceVersions(): Promise<SourceVersionBackfillPage> {
    const { id, result } = this.client.request<SourceVersionBackfillPage>((reqId) => ({
      id: reqId,
      type: 'backfill-source-versions',
      paths: this.opts.paths,
    }));
    this.markExempt(id, 'backfill-source-versions', result);
    return result;
  }

  projectContacts(
    phoneRegion: string,
  ): Promise<{ status: 'current' | 'indexing' | 'unavailable'; pendingIdentifiers: number; namingChanged?: boolean }> {
    const { id, result } = this.client.request<{
      status: 'current' | 'indexing' | 'unavailable';
      pendingIdentifiers: number;
      namingChanged?: boolean;
    }>((reqId) => ({
      id: reqId,
      type: 'project-contacts',
      paths: this.opts.paths,
      phoneRegion,
    }));
    this.markExempt(id, 'project-contacts', result);
    return result;
  }
  /**
   * The clustering pass a Contact decision recorded on main owes
   * (refactoring-roadmap-2026-10 D8). Sent straight to the worker, never
   * through the sync coordinator's lanes, so no queued run goes before it; the
   * worker runs it as soon as the page it may be committing ends. A worker that
   * has exited is forked again, as for any request.
   */
  clusterContacts(work: ContactDecisionWork): Promise<ContactsClusteredMessage['result']> {
    const { id, result } = this.client.request<ContactsClusteredMessage['result']>((reqId) => ({
      id: reqId,
      type: 'contact-cluster',
      work,
      paths: this.opts.paths,
    }));
    this.markExempt(id, 'contact-cluster', result);
    console.log(`[backfill] dispatch #${id} contact-cluster -> worker`);
    return result;
  }
  chatMarkRead(
    action:
      | { action: 'start'; scope: ChatScope; conversation?: import('../../shared/web/chat').SourceConversationRef }
      | {
          action: 'start-inbox';
          choice: import('../../shared/web/inboxConversations').InboxSourceChoice;
          accountIds: string[];
          recordIds: string[];
        }
      | { action: 'cancel'; jobId: string },
    progress: (job: ChatReadJob) => void,
  ): Promise<ChatReadJob> {
    const { id, result } = this.client.request<ChatReadJob>((id) => ({
      id,
      type: 'chat-mark-read',
      ...action,
      paths: this.opts.paths,
    }));
    this.chatReads.set(id, progress);
    void result.finally(() => this.chatReads.delete(id)).catch(() => {});
    return result;
  }
  slackSend(
    request: import('./slackSendWorker').SlackSendWork,
    context: import('./slackSendWorker').SlackSendWorkerContext,
    signal?: AbortSignal,
    changed?: (state: import('../../shared/web/slackSend').SlackSendState) => void,
  ): Promise<import('../../shared/web/slackSend').SlackSendAttempt> {
    const { id, result } = this.client.request<import('../../shared/web/slackSend').SlackSendAttempt>((id) => ({
      id,
      type: 'slack-send',
      request,
      context,
      paths: this.opts.paths,
    }));
    if (changed) this.slackSends.set(id, changed);
    void result.finally(() => this.slackSends.delete(id)).catch(() => {});
    this.watch(id, 'slack-send', result);
    return this.cancellable(id, result, signal);
  }

  /**
   * One Slack reaction work (add-emoji-reactions-and-picker D3) on the worker: the worker waits for the account's
   * Slack work queue, so the request never runs beside acquisition, and settles the reaction journal itself.
   */
  slackReact(
    work: import('./slackReactionWorker').SlackReactionWork,
    context: import('./backfill-protocol').SlackSourceSpec,
    signal?: AbortSignal,
  ): Promise<import('./slackReactionWorker').SlackReactionResult> {
    const { id, result } = this.client.request<import('./slackReactionWorker').SlackReactionResult>((id) => ({
      id,
      type: 'slack-react',
      work,
      context,
      paths: this.opts.paths,
    }));
    this.watch(id, 'slack-react', result);
    return this.cancellable(id, result, signal);
  }

  /** One WhatsApp part per outbound turn; the turn stays held through the durable child barrier. */
  private imessageOperation(accountId: string, upstream: AbortSignal): { signal: AbortSignal; release: () => void } {
    const local = new AbortController();
    const abort = () => local.abort(upstream.reason);
    if (upstream.aborted) abort();
    else upstream.addEventListener('abort', abort, { once: true });
    let active = this.imessageActive.get(accountId);
    if (!active) this.imessageActive.set(accountId, (active = new Set()));
    active.add(local);
    return {
      signal: local.signal,
      release: () => {
        upstream.removeEventListener('abort', abort);
        active!.delete(local);
        if (active!.size === 0) this.imessageActive.delete(accountId);
      },
    };
  }

  async imessageSend(
    work: import('./imessageSendWorker').ImessageSendWork,
    context: import('./imessageSendWorker').ImessageExecutionContext,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<import('../../shared/web/imessageSend').ImessageSendPart> {
    this.imessageRoots.set(context.accountId, context.draftFileRoot);
    const operation = this.imessageOperation(context.accountId, signal);
    const { runImessageSendTurn } = await import('./imessageSendTurns');
    const execute = async () => {
      const { id, result } = this.client.request<import('../../shared/web/imessageSend').ImessageSendPart>((id) => ({
        id,
        type: 'imessage-send',
        work,
        context,
        paths: this.opts.paths,
      }));
      this.watch(id, 'imessage-send', result);
      try {
        return await this.cancellable(id, result, operation.signal);
      } finally {
        const { createImessageSendOwnership } = await import('./imessageSendOwnership');
        await createImessageSendOwnership(context.draftFileRoot).quiesce();
      }
    };
    try {
      return await (work.action === 'execute' ? runImessageSendTurn(operation.signal, execute) : execute());
    } finally {
      operation.release();
    }
  }

  async imessageRecover(
    context: import('./imessageSendWorker').ImessageExecutionContext,
    input: { cutoff: number; highWater: number; batchLimit: 50; checksPerAccount: 4 },
    signal: AbortSignal = new AbortController().signal,
  ): Promise<{ pages: number; checks: number }> {
    const operation = this.imessageOperation(context.accountId, signal);
    try {
      const { id, result } = this.client.request<{ pages: number; checks: number }>((id) => ({
        id,
        type: 'imessage-send-recover',
        context,
        input,
        paths: this.opts.paths,
      }));
      this.watch(id, 'imessage-send-recover', result);
      return await this.cancellable(id, result, operation.signal);
    } finally {
      operation.release();
    }
  }

  async imessageQuiesce(accountId: string): Promise<void> {
    for (const operation of this.imessageActive.get(accountId) ?? [])
      operation.abort(new Error('imessage-send-account-quiescing'));
    const { quiesceImessageSendTurns } = await import('./imessageSendTurns');
    await quiesceImessageSendTurns();
    const root = this.imessageRoots.get(accountId);
    if (root) {
      const { createImessageSendOwnership } = await import('./imessageSendOwnership');
      await createImessageSendOwnership(root).quiesce();
    }
  }

  async inspectImessageDraftFile(
    root: string,
    fileId: string,
    accountId: string,
  ): Promise<import('../../shared/web/imessageSend').ImessageFrozenFile> {
    const { result } = this.client.request<{ file: import('../../shared/web/imessageSend').ImessageFrozenFile }>(
      (id) => ({
        id,
        type: 'chat-draft-files',
        action: 'inspect-imessage',
        fileId,
        accountId,
        root,
        paths: this.opts.paths,
      }),
    );
    const response = await result;
    return response.file;
  }

  async whatsappSend(
    work: import('./whatsappSendWorker').WhatsappSendWork,
    context: import('./whatsappSendWorker').WhatsappExecutionContext,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<import('../../shared/web/whatsappSend').WhatsappOperation> {
    const { runWhatsappWork } = await import('./whatsappWork');
    const { createWhatsappStoreOwnership, WhatsappOwnershipPendingError } = await import('./whatsappWorkOwnership');
    const kind = work.action === 'execute' ? 'outbound' : 'status';
    return runWhatsappWork(context.accountId, kind, signal, async () => {
      const { id, result } = this.client.request<import('../../shared/web/whatsappSend').WhatsappOperation>((id) => ({
        id,
        type: 'whatsapp-send',
        work,
        context,
        paths: this.opts.paths,
      }));
      this.watch(id, 'whatsapp-send', result);
      try {
        return await this.cancellable(id, result, signal);
      } finally {
        const ownership = createWhatsappStoreOwnership();
        // A worker reply/death is not proof that its child exited. Unknown launch intent holds the queue closed.
        for (;;) {
          try {
            await ownership.quiesce(context.storeDir);
            break;
          } catch (error) {
            if (!(error instanceof WhatsappOwnershipPendingError)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
        }
      }
    });
  }

  /**
   * One WhatsApp reaction work (add-emoji-reactions-and-picker D4) in the account's lane: `outbound` for `react`, so
   * it waits for a running check and the helper holds the store's exclusive lease, `status` for the reads. The worker
   * claims and settles the reaction journal itself. As for a send, the lane stays closed until the helper child exits.
   */
  async whatsappReact(
    work: import('./backfill-protocol').WhatsappReactionWork,
    context: import('./backfill-protocol').WhatsappReactionContext,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<import('./backfill-protocol').WhatsappReactionResult> {
    const { runWhatsappWork } = await import('./whatsappWork');
    const { whatsappReactionLane } = await import('./whatsappReactionWorker');
    const { createWhatsappStoreOwnership, WhatsappOwnershipPendingError } = await import('./whatsappWorkOwnership');
    return runWhatsappWork(context.accountId, whatsappReactionLane(work.action), signal, async () => {
      const { id, result } = this.client.request<import('./backfill-protocol').WhatsappReactionResult>((id) => ({
        id,
        type: 'whatsapp-react',
        work,
        context,
        paths: this.opts.paths,
      }));
      this.watch(id, 'whatsapp-react', result);
      try {
        return await this.cancellable(id, result, signal);
      } finally {
        const ownership = createWhatsappStoreOwnership();
        for (;;) {
          try {
            await ownership.quiesce(context.storeDir);
            break;
          } catch (error) {
            if (!(error instanceof WhatsappOwnershipPendingError)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
        }
      }
    });
  }

  async whatsappMirror(
    context: import('./whatsappSendWorker').WhatsappExecutionContext,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<{ mirrored: number }> {
    const { runWhatsappWork } = await import('./whatsappWork');
    return runWhatsappWork(context.accountId, 'status', signal, async () => {
      const { id, result } = this.client.request<{ mirrored: number }>((id) => ({
        id,
        type: 'whatsapp-send-mirror',
        context,
        paths: this.opts.paths,
      }));
      this.watch(id, 'whatsapp-send-mirror', result);
      return this.cancellable(id, result, signal);
    });
  }

  /**
   * Delete from Brief's helper erase of one WhatsApp message (erase-helper-cached-records), queued as the account's
   * WhatsApp work like a status read; the worker's helper takes the store's exclusive lease.
   */
  async whatsappEraseMessage(
    work: import('./helperErase').WhatsappEraseWork,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<{ erased: boolean }> {
    const { runWhatsappWork } = await import('./whatsappWork');
    return runWhatsappWork(work.context.accountId, 'status', signal, async () => {
      const { id, result } = this.client.request<{ erased: boolean }>((id) => ({
        id,
        type: 'whatsapp-erase-message',
        work,
        paths: this.opts.paths,
      }));
      // Not under the progress deadline: the helper prints nothing while it erases, and its own bounds end it
      // (wacli's stall check and lock wait). A deadline here would retire a worker that is still syncing.
      return this.cancellable(id, result, signal);
    });
  }

  /** Delete from Brief's helper erase of one Slack message; the worker takes the workspace's helper turn (D119). */
  async slackEraseMessage(
    work: import('./helperErase').SlackEraseWork,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<{ erased: boolean }> {
    const { id, result } = this.client.request<{ erased: boolean }>((id) => ({
      id,
      type: 'slack-erase-message',
      work,
      paths: this.opts.paths,
    }));
    // Not under the progress deadline: it may wait behind a long check for the workspace's turn (D119), and the first
    // erase on a store rebuilds it silently; its own 30-minute deadline (ERASE_DEADLINE_MS) bounds the helper.
    return this.cancellable(id, result, signal);
  }

  async whatsappRecover(
    context: import('./whatsappSendWorker').WhatsappExecutionContext,
    input: { cutoff: number; highWater: number; batchLimit: 50; networkChecksPerAccount: 4 },
    signal: AbortSignal = new AbortController().signal,
  ): Promise<{ pages: number; checks: number }> {
    const { runWhatsappWork } = await import('./whatsappWork');
    return runWhatsappWork(context.accountId, 'status', signal, async () => {
      const { id, result } = this.client.request<{ pages: number; checks: number }>((id) => ({
        id,
        type: 'whatsapp-send-recover',
        context,
        input,
        paths: this.opts.paths,
      }));
      this.watch(id, 'whatsapp-send-recover', result);
      return this.cancellable(id, result, signal);
    });
  }

  async whatsappReleaseStore(
    input: import('./whatsappStoreRelease').WhatsappStoreReleaseInput,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<{ confirmed: boolean }> {
    const { runWhatsappWork } = await import('./whatsappWork');
    return runWhatsappWork(input.context?.accountId ?? input.storeDir, 'status', signal, async () => {
      const { id, result } = this.client.request<{ confirmed: boolean }>((id) => ({
        id,
        type: 'whatsapp-store-release',
        input,
        paths: this.opts.paths,
      }));
      this.watch(id, 'whatsapp-store-release', result);
      return this.cancellable(id, result, signal);
    });
  }

  async whatsappRecipientCheck(
    request: import('../../connectors/whatsapp/send-protocol').WhatsappRecipientCheckInput,
    context: import('./whatsappSendWorker').WhatsappExecutionContext,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<import('../../connectors/whatsapp/send-protocol').WhatsappRecipientCheckResult> {
    const { runWhatsappWork } = await import('./whatsappWork');
    const { createWhatsappStoreOwnership, WhatsappOwnershipPendingError } = await import('./whatsappWorkOwnership');
    return runWhatsappWork(context.accountId, 'status', signal, async () => {
      const { id, result } = this.client.request<
        import('../../connectors/whatsapp/send-protocol').WhatsappRecipientCheckResult
      >((id) => ({
        id,
        type: 'whatsapp-recipient-check',
        request,
        context,
        paths: this.opts.paths,
      }));
      this.watch(id, 'whatsapp-recipient-check', result);
      try {
        return await this.cancellable(id, result, signal);
      } finally {
        const ownership = createWhatsappStoreOwnership();
        for (;;) {
          try {
            await ownership.quiesce(context.storeDir);
            break;
          } catch (error) {
            if (!(error instanceof WhatsappOwnershipPendingError)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
        }
      }
    });
  }
  async mirrorSlackSendReceipts(context: import('./slackSendWorker').SlackSendMirrorContext): Promise<void> {
    const { result } = this.client.request<{ mirrored: number }>((id) => ({
      id,
      type: 'slack-send',
      request: { action: 'mirror', ...context },
      paths: this.opts.paths,
    }));
    await result;
  }
  chatDraftFiles(
    action:
      | Omit<
          Extract<import('./backfill-protocol.js').ChatDraftFilesRequest, { action: 'copy' }>,
          'id' | 'type' | 'paths' | 'root'
        >
      | { action: 'recover' }
      | { action: 'cleanup'; accountId?: string }
      | { action: 'verify'; fileId: string }
      | { action: 'inspect-whatsapp'; fileId: string; accountId: string }
      | { action: 'delete-account'; accountId: string },
    root: string,
    progress?: (p: import('./chatDraftFileWorker.js').DraftFileProgress) => void,
  ): Promise<{ path?: string; file?: import('../../shared/web/whatsappSend').WhatsappFrozenFile }> {
    const { id, result } = this.client.request<{
      path?: string;
      file?: import('../../shared/web/whatsappSend').WhatsappFrozenFile;
    }>((id) => ({
      id,
      type: 'chat-draft-files',
      ...action,
      root,
      paths: this.opts.paths,
    }));
    if (progress) this.chatFiles.set(id, progress);
    void result.finally(() => this.chatFiles.delete(id)).catch(() => {});
    return result;
  }

  /** One storage maintenance pass on the worker's connection (src/db/profileStorage.ts). */
  maintainStorage(options: {
    mode: StorageMaintenanceMode;
    freeDiskBytes?: number;
    minBytes?: number;
  }): Promise<StorageMaintenanceResult> {
    const { id, result } = this.client.request<StorageMaintenanceResult>((reqId) => ({
      id: reqId,
      type: 'maintain-storage',
      ...options,
      paths: this.opts.paths,
    }));
    this.markExempt(id, 'maintain-storage', result);
    console.log(`[backfill] dispatch #${id} maintain-storage ${options.mode} -> worker`);
    return result;
  }

  /**
   * Abort one in-flight request. The promise rejects via the worker's reply.
   * Sent to the worker the request runs on, which may be a retired one.
   */
  cancel(id: number): void {
    this.client.postToOwner(id, { id, type: 'cancel' });
  }

  /**
   * D10: hold a Gmail account's acquisition until `untilMs` (epoch ms), or lift it with 0. Sent fire-and-forget to
   * the worker (and any retired one still running a run), never forking one for it; a worker forked later gets every
   * hold still in force before its first request. Main applies the same hold to its own registry itself.
   */
  holdGmailReads(accountKey: string, untilMs: number): void {
    if (untilMs > this.wallNow()) this.gmailHolds.set(accountKey, untilMs);
    else this.gmailHolds.delete(accountKey);
    const msg: GmailReadHoldMessage = { type: 'gmail-read-hold', accountKey, untilMs };
    this.client.broadcast(msg);
  }

  private sendGmailHolds(child: WorkerHandle): void {
    const now = this.wallNow();
    for (const [accountKey, untilMs] of [...this.gmailHolds]) {
      if (untilMs <= now) {
        this.gmailHolds.delete(accountKey);
        continue;
      }
      const msg: GmailReadHoldMessage = { type: 'gmail-read-hold', accountKey, untilMs };
      child.postMessage(msg);
    }
  }

  /**
   * Stop the worker, and any retired one still finishing. In-flight requests
   * reject through its exit event. Resolves once the killed processes have
   * actually exited.
   */
  dispose(): Promise<void> {
    this.stopSweep?.();
    this.stopSweep = null;
    return this.client.dispose();
  }

  /** Put one backfill run under the progress deadline until it settles. */
  private watch(id: number, kind: string, result: Promise<unknown>): void {
    const owner = this.client.ownerOf(id);
    if (!owner) return;
    this.watched.set(id, { owner, lastProgress: this.clock.now(), kind });
    this.stopSweep ??= this.clock.every(
      () => this.sweep(),
      Math.min(SWEEP_MAX_MS, Math.max(SWEEP_MIN_MS, this.deadlineMs / 10)),
    );
    void result
      .finally(() => {
        this.watched.delete(id);
        this.idle();
      })
      .catch(() => {});
  }

  /**
   * Record an exempt request in flight. When it settles, the part of its
   * lifetime that fell inside a run's quiet period on the same worker is
   * credited to that run (a synchronous pass holds the thread the run reports
   * from). Only that overlap: frequent short passes, such as the Contact
   * projection's, must not keep a stalled run alive.
   */
  private markExempt(id: number, kind: ExemptKind, result: Promise<unknown>): void {
    const owner = this.client.ownerOf(id);
    if (!owner) return;
    const since = this.clock.now();
    this.exempt.set(id, { owner, since, kind });
    void result
      .finally(() => {
        this.exempt.delete(id);
        const now = this.clock.now();
        for (const run of this.watched.values()) {
          if (run.owner !== owner) continue;
          const overlap = now - Math.max(since, run.lastProgress);
          if (overlap > 0) run.lastProgress = Math.min(now, run.lastProgress + overlap);
        }
      })
      .catch(() => {});
  }

  /**
   * End every run past the deadline, and every worker that is wedged (D9). A
   * run held past the grace by a synchronous pass means its worker's thread is
   * stuck: that worker is killed with every request on it, since a pass in
   * flight there would otherwise never settle and keep it alive.
   */
  private sweep(): void {
    const now = this.clock.now();
    for (const [id, run] of [...this.watched]) {
      if (!this.watched.has(id)) continue; // settled by a kill earlier in this sweep
      const quiet = now - run.lastProgress;
      if (quiet < this.deadlineMs) continue;
      const pass = [...this.exempt.values()].find((p) => p.owner === run.owner);
      if (pass && quiet < this.deadlineMs + EXEMPT_BLOCK_GRACE_MS) continue;
      this.watched.delete(id);
      // The cancel goes first, while the request still names its worker.
      this.client.postToOwner(id, { id, type: 'cancel' });
      this.client.cancel(id, runStalledError());
      // Another run on the same worker still reporting proves its thread is not stuck.
      const alive = [...this.watched.values()].some(
        (other) => other.owner === run.owner && now - other.lastProgress < this.deadlineMs,
      );
      if (pass && !alive) {
        console.warn(
          `[backfill] #${id} ${run.kind} made no progress for ${Math.round(quiet / 1000)} s while a ${pass.kind} ` +
            'pass held its worker; the worker is wedged: ending it with every request on it (run-stalled)',
        );
        this.endWorker(run.owner);
      } else {
        console.warn(
          `[backfill] #${id} ${run.kind} made no progress for ${Math.round(quiet / 1000)} s; ` +
            'ending it (run-stalled) and retiring its worker',
        );
        this.client.retire(run.owner);
        this.retired.set(run.owner, now);
      }
    }
    // A retired worker left with requests that never settle is wedged too.
    for (const [owner, healthySince] of [...this.retired]) {
      if (this.client.pendingCount(owner) === 0) this.retired.delete(owner);
      else if ([...this.watched.values()].some((run) => run.owner === owner)) this.retired.set(owner, now);
      else if (now - healthySince >= EXEMPT_BLOCK_GRACE_MS) {
        console.warn(
          `[backfill] a retired worker still had requests ${Math.round((now - healthySince) / 1000)} s after its ` +
            'last run; the worker is wedged: ending it with every request on it (run-stalled)',
        );
        this.endWorker(owner);
      }
    }
    this.idle();
  }

  /** Kill a wedged worker, settling every request on it with `run-stalled`. */
  private endWorker(owner: WorkerHandle): void {
    this.retired.delete(owner);
    for (const [id, run] of [...this.watched]) if (run.owner === owner) this.watched.delete(id);
    void this.client.terminateOwner(owner, runStalledError());
  }

  /** Nothing is watched and no retired worker is still finishing: stop the sweep timer. */
  private idle(): void {
    if (this.watched.size > 0 || this.retired.size > 0) return;
    this.stopSweep?.();
    this.stopSweep = null;
  }

  /** Forward an abort of `signal` to the worker as a cancel for request `id`. */
  private cancellable<T>(id: number, result: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return result;
    const onAbort = (): void => this.cancel(id);
    if (signal.aborted) queueMicrotask(onAbort);
    else signal.addEventListener('abort', onAbort, { once: true });
    return result.finally(() => signal.removeEventListener('abort', onAbort));
  }
}

/**
 * Where electron-vite puts the built worker.
 *
 * Both entries land side by side in the same out directory, so the worker sits
 * next to the running main bundle. `__dirname` is correct in dev and packaged
 * alike, which is why this does not go through `app.getAppPath()`.
 */
export function defaultWorkerPath(dirname: string): string {
  return join(dirname, 'backfill-worker.js');
}

import { join, dirname } from 'node:path';
import { removeChatAccountState } from '../../db/chat/chatRetention';
import { removeInboxAccountState } from '../../db/inbox/inboxRetention';
import { draftFileRow, hasDraftFileWork } from '../../db/chat/chatDraftFiles';
import { isChatSource } from '../../shared/web/chat';
import { runChatReadWorker } from './chatReadWorker';
import { pauseInterruptedChatReadJobs, sweepChatReadJobs } from '../../db/chat/chatReadJobs';
/**
 * Backfill utilityProcess entry point.
 *
 * Runs connector backfills off the
 * thread that paints the window. Owns its OWN SQLite connection to the same
 * file as main — WAL supports one writer plus concurrent readers across
 * processes, and `busy_timeout` (set in src/db/index.ts open()) makes the
 * second writer wait rather than throw.
 *
 *   main ── utilityProcess.fork ──▶ this file
 *                                     ├─ open(dbPath)          own connection
 *                                     ├─ buildConnector(spec)  own instances
 *                                     ├─ runBackfill(...)      own thread
 *
 * A decoder that throws on a malformed .emlx or a corrupt ZDATA blob takes
 * this process down, not the window. Main notices the exit and reports it on
 * the connector's status pill.
 *
 * There is no `app` module here: every path arrives in `BackfillPaths`.
 */

import { open as openDb, type Db } from '../../db/index.js';
import type {
  BackfillPaths,
  BackfillSpec,
  MainToWorker,
  WorkerLeaseMessage,
  WorkerToMain,
} from './backfill-protocol.js';
import { createMessageLeasePort, setBrowserLeasePort } from './browserLeaseClient.js';

import { runTrackedSourceSpec } from '../sourceDispatch.js';
import { removeSourceRecords, type MigratedSource } from '../../db/source/sourceRetention.js';
import { runRecordPurgePages } from '../../db/source/sourceRecordPurge.js';
import {
  BACKFILL_PAGE_LIMIT,
  backfillSourceVersionsPageRetrying,
  sourceVersionBackfillStatus,
} from '../../db/source/sourceVersionBackfill.js';
import { maintainStorage } from '../../db/profileStorage.js';
import { renormalizeStoredMailPage, RENORMALIZE_PAGE_LIMIT } from '../../db/source/sourceRenormalization.js';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval.js';
import type { MaintainStorageRequest } from './backfill-protocol.js';
import { stepContactProjection, CONTACT_TARGET, contactProjectionStatus } from '../../db/contacts/contactProjection.js';
import { settleContactDecision } from '../../db/contacts/contactDecisions.js';
import type { ContactClusterRequest } from './backfill-protocol.js';
import { projectionStatus } from '../../db/source/sourceProjection.js';
import { describeSyncError, safeSyncError } from '../sourceSyncErrors.js';
import type { RunBackfillResult } from './backfill-protocol.js';
import type { AccountSyncOutcome, DoneMessage } from './backfill-protocol.js';
import type { SourceEnvelope } from '../../source/contract.js';
import { createDevFixtures } from '../devFixtures.js';
import { devFixtures, installDevFixtures } from '../devFixturePort.js';
import { noteRunActivity, throttledReporter, withRunActivity } from '../../shared/node/runActivity.js';
import { withAuthenticatedRead } from '../../shared/node/authenticatedRead.js';
import { holdGmailReads } from '../../shared/node/gmailReadHold.js';
import { setAutomaticDownloadPolicy } from '../../shared/web/messageAttachmentSize.js';

// A spec asks for a fixture only when main runs its dev fixtures (src/main/devFixturePort.ts).
installDevFixtures(createDevFixtures());

/** `process.parentPort` exists only inside a utilityProcess. */
declare const process: NodeJS.Process & {
  parentPort: {
    on(event: 'message', cb: (e: { data: MainToWorker }) => void): void;
    postMessage(msg: WorkerToMain | WorkerLeaseMessage): void;
  };
};

const send = (msg: WorkerToMain): void => {
  process.parentPort.postMessage(msg);
};

/** The page leases of this worker (add-browser-session-sources D1): it asks main for each account's page. */
const browserLeases = createMessageLeasePort((msg) => process.parentPort.postMessage(msg));
setBrowserLeasePort(browserLeases.port);

/** One DB connection reused across requests; opening per request would
 *  re-run the migration check on every Connect click. */
let db: Db | null = null;
function database(dbPath: string): Db {
  if (!db) {
    db = openDb(dbPath);
    pauseInterruptedChatReadJobs(db);
    sweepChatReadJobs(db, Date.now());
  }
  return db;
}

/** In-flight cancellation, keyed by request id. */
const aborts = new Map<number, AbortController>();
const chatFileCopies = new Map<string, Set<Promise<void>>>();
async function deleteChatAccount(own: Db, root: string, accountId: string): Promise<void> {
  await Promise.allSettled([...(chatFileCopies.get(accountId) ?? [])]);
  await removeChatAccountState(own, accountId);
  await (await import('./chatDraftFileWorker.js')).cleanupChatDraftFiles(own, root, accountId);
  if (hasDraftFileWork(own, accountId)) throw new Error('chat-file-cleanup-pending');
}

/** Run one request with a registered AbortController, mapping a throw to an error reply. */
/** Run one request; `beforeSettle` runs just before its reply, whether it succeeded or failed. */
async function withAbort(
  id: number,
  work: (signal: AbortSignal) => Promise<WorkerToMain>,
  beforeSettle?: () => void,
): Promise<void> {
  const abort = new AbortController();
  aborts.set(id, abort);
  try {
    const reply = await work(abort.signal);
    beforeSettle?.();
    send(reply);
  } catch (err) {
    beforeSettle?.();
    const safe = safeSyncError(err);
    const raw = err !== null && typeof err === 'object' && 'accountOutcomes' in err ? err.accountOutcomes : undefined;
    const changed =
      err !== null && typeof err === 'object' && 'changedAccounts' in err && Array.isArray(err.changedAccounts)
        ? err.changedAccounts.filter((id: unknown): id is string => typeof id === 'string')
        : undefined;
    send({
      id,
      type: 'error',
      ...safe,
      ...(raw ? { accountOutcomes: safeAccountOutcomes(raw) } : {}),
      ...(changed ? { changedAccounts: changed } : {}),
      ...(err !== null &&
      typeof err === 'object' &&
      'chatCatalogAccounts' in err &&
      Array.isArray(err.chatCatalogAccounts)
        ? { chatCatalogAccounts: err.chatCatalogAccounts.filter((id: unknown): id is string => typeof id === 'string') }
        : {}),
    });
  } finally {
    aborts.delete(id);
  }
}

function safeAccountOutcomes(value: unknown): AccountSyncOutcome[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): AccountSyncOutcome[] => {
    if (entry === null || typeof entry !== 'object') return [];
    const item = entry as Partial<AccountSyncOutcome>;
    if (
      typeof item.accountId !== 'string' ||
      !Number.isSafeInteger(item.generation) ||
      !['committed', 'yielded', 'completed', 'failed'].includes(item.state ?? '')
    )
      return [];
    return [
      {
        accountId: item.accountId,
        generation: item.generation!,
        state: item.state!,
        ...(item.state === 'completed' && typeof item.checkedAt === 'number' && Number.isFinite(item.checkedAt)
          ? { checkedAt: item.checkedAt }
          : {}),
        ...(item.state === 'failed' ? { errorCode: safeSyncError({ code: item.errorCode }).code } : {}),
        ...(typeof item.recoveryOperation === 'string' && /^[A-Za-z][\w.-]{0,63}$/.test(item.recoveryOperation)
          ? { recoveryOperation: item.recoveryOperation }
          : {}),
      },
    ];
  });
}

export function doneMessage(
  id: number,
  spec: BackfillSpec,
  result: RunBackfillResult & { walkComplete?: boolean },
): DoneMessage {
  const account =
    spec.kind === 'apple-contacts'
      ? { id: spec.sourceModel.accountId, generation: spec.sourceModel.generation }
      : 'sourceAccount' in spec
        ? spec.sourceAccount
        : undefined;
  const yielded =
    result.yielded === true ||
    result.walkComplete === false ||
    (spec.kind === 'imessage' && spec.step === 'files') ||
    ((spec.kind === 'gmail' || spec.kind === 'outlook-mail') && spec.step === 'files');
  // A WhatsApp walk can remain open after the current batch has fully committed.
  // Keep the account incomplete, but only replay a page if the driver actually yielded.
  const pageYielded = spec.kind === 'whatsapp' && spec.step !== 'files' ? result.yielded === true : yielded;
  const fallback: AccountSyncOutcome[] =
    account && 'id' in account && 'generation' in account
      ? [
          {
            accountId: account.id,
            generation: account.generation,
            state: yielded ? 'yielded' : 'completed',
            ...(yielded ? {} : { checkedAt: Date.now() }),
          },
        ]
      : [];
  return {
    id,
    type: 'done',
    result: {
      ...result,
      ...(pageYielded ? { yielded: true } : {}),
      accountOutcomes: safeAccountOutcomes(result.accountOutcomes ?? fallback),
    },
  };
}

function handleBackfill(
  id: number,
  spec: BackfillSpec,
  paths: BackfillPaths,
  phoneRegion: string,
  maxCommittedPages?: number,
): Promise<void> {
  // Everything this run does reports to main as progress, at most every few
  // seconds (src/shared/node/runActivity.ts); main ends a run that stops
  // reporting (BackfillClient's progress deadline, refactoring-roadmap-2026-10 D9).
  // Typed notes ride the same message; the last one held back by the
  // throttle goes out before the run's done or error (show-import-progress D1).
  const report = throttledReporter((imports) =>
    send({ id, type: 'progress', source: 'unknown', contentSeen: 0, ...(imports ? { imports } : {}) }),
  );
  return withRunActivity(report, () => runBackfill(id, spec, paths, phoneRegion, maxCommittedPages, report.flush));
}

function runBackfill(
  id: number,
  spec: BackfillSpec,
  paths: BackfillPaths,
  phoneRegion: string,
  maxCommittedPages: number | undefined,
  flushProgress: () => void,
): Promise<void> {
  return withAbort(
    id,
    async (signal) => {
      const afterAccept = async (envelope: SourceEnvelope, committed: boolean): Promise<void> => {
        noteRunActivity();
        if (committed)
          send({
            id,
            type: 'progress',
            source: envelope.source,
            contentSeen: 0,
            accountOutcome: { accountId: envelope.accountId, generation: envelope.generation, state: 'committed' },
          });
      };
      const outcome = await withAuthenticatedRead(
        (authenticatedReadAt) => send({ id, type: 'progress', source: spec.kind, contentSeen: 0, authenticatedReadAt }),
        () =>
          runTrackedSourceSpec(database(paths.dbPath), paths.dbPath, spec, {
            signal,
            phoneRegion,
            afterAccept,
            ...(maxCommittedPages ? { maxCommittedPages } : {}),
          }),
      );
      return doneMessage(id, spec, outcome.result);
    },
    flushProgress,
  );
}

function handleDeleteSourceData(
  id: number,
  source: MigratedSource,
  accountId: string,
  paths: BackfillPaths,
): Promise<void> {
  return withAbort(id, async (signal) => {
    const own = database(paths.dbPath);
    // Brief mail stars, WhatsApp starred facts and Inbox Mark all read rows, for every source, before records.
    await removeInboxAccountState(own, accountId);
    if (isChatSource(source)) await deleteChatAccount(own, join(dirname(paths.dbPath), 'chat-draft-files'), accountId);
    const removed = removeSourceRecords(own, source, accountId, signal);
    return { id, type: 'source-data-deleted', result: { removed } };
  });
}

/** Delete from Brief: one accepted job's bounded pages on the worker's own connection (retain-deleted-source-records). */
function handlePurgeSourceRecords(
  id: number,
  jobId: string,
  paths: BackfillPaths,
  inFlightAbandoned: boolean,
): Promise<void> {
  return withAbort(id, async () => ({
    id,
    type: 'source-records-purged',
    result: runRecordPurgePages(database(paths.dbPath), jobId, { inFlightAbandoned }),
  }));
}

/** One bounded page of the upgrade of existing data (retain-deleted-source-records, plan section 8). */
function handleBackfillSourceVersions(id: number, paths: BackfillPaths): Promise<void> {
  return withAbort(id, async () => {
    const own = database(paths.dbPath);
    const page = await backfillSourceVersionsPageRetrying(own, BACKFILL_PAGE_LIMIT);
    return { id, type: 'source-versions-backfilled', result: { ...page, status: sourceVersionBackfillStatus(own) } };
  });
}

/** One bounded page of the stored-mail normalization sweep (native-email-rendering D10). */
function handleRenormalizeMail(id: number, paths: BackfillPaths): Promise<void> {
  return withAbort(id, async () => ({
    id,
    type: 'mail-renormalized',
    result: renormalizeStoredMailPage(database(paths.dbPath), RETRIEVAL_REPOSITORIES, RENORMALIZE_PAGE_LIMIT),
  }));
}

/** Yields between routine reclaim steps, so a cancel or another request's message is read. */
const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function handleMaintainStorage(msg: MaintainStorageRequest): Promise<void> {
  return withAbort(msg.id, async (signal) => {
    const result = await maintainStorage(database(msg.paths.dbPath), {
      mode: msg.mode,
      signal,
      pause: nextTurn,
      ...(msg.freeDiskBytes !== undefined ? { freeDiskBytes: msg.freeDiskBytes } : {}),
      ...(msg.minBytes !== undefined ? { minBytes: msg.minBytes } : {}),
    });
    return { id: msg.id, type: 'storage-maintained', result };
  });
}

function handleProjectContacts(id: number, paths: BackfillPaths, phoneRegion: string): Promise<void> {
  return withAbort(id, async (signal) => {
    const own = database(paths.dbPath);
    const namingChanged = await stepContactProjection(own, phoneRegion, signal);
    const state = contactProjectionStatus(own);
    const projection = projectionStatus(own, CONTACT_TARGET);
    return {
      id,
      type: 'contacts-projected',
      result: {
        status: projection === 'current' && state.pending > 0 ? 'indexing' : projection,
        pendingIdentifiers: state.pending,
        namingChanged,
      },
    };
  });
}

/**
 * A Contact decision's clustering pass (refactoring-roadmap-2026-10 D8). The
 * pass is synchronous and starts in this message's own turn, before any page
 * that is waiting on a helper, the network or `setImmediate` resumes.
 */
function handleContactCluster(msg: ContactClusterRequest): Promise<void> {
  return withAbort(msg.id, async () => {
    const result = settleContactDecision(database(msg.paths.dbPath), Date.now(), msg.work);
    return {
      id: msg.id,
      type: 'contacts-clustered',
      result: { contacts: result.contacts, refused: result.refused, stale: result.stale === true, ms: result.ms },
    };
  });
}

// Electron 37+ no longer terminates a utilityProcess on an unhandled promise
// rejection; it logs a warning and keeps running. Every request here settles
// through withAbort's own try/catch, so a rejection that escapes it means the
// worker is in a state nothing will ever report. Exiting restores the
// contract UtilityClient depends on: the exit rejects this worker's in-flight
// requests, and the next call forks a fresh worker.
process.on('unhandledRejection', (reason) => {
  // Reduced: the raw reason can carry provider or record text (log-failure-origins D5).
  console.error('[backfill-worker] unhandled rejection, exiting:', describeSyncError(reason));
  process.exit(1);
});

process.parentPort.on('message', (e) => {
  const msg: MainToWorker = e.data;
  switch (msg.type) {
    case 'imessage-send':
      void withAbort(msg.id, async (signal) => {
        const { runImessageSendWorker } = await import('./imessageSendWorker.js');
        const result = await runImessageSendWorker(database(msg.paths.dbPath), msg.work, msg.context, {
          signal,
          onSourceCommitted: (accountId, generation) =>
            send({
              id: msg.id,
              type: 'progress',
              source: 'imessage',
              contentSeen: 0,
              accountOutcome: { accountId, generation, state: 'committed' },
            }),
        });
        return { id: msg.id, type: 'imessage-send-done', result };
      });
      break;
    case 'imessage-send-recover':
      void withAbort(msg.id, async (signal) => {
        const { recoverImessageLaunch } = await import('./imessageSendWorker.js');
        const result = await recoverImessageLaunch(database(msg.paths.dbPath), msg.context, msg.input, {
          signal,
          onSourceCommitted: (accountId, generation) =>
            send({
              id: msg.id,
              type: 'progress',
              source: 'imessage',
              contentSeen: 0,
              accountOutcome: { accountId, generation, state: 'committed' },
            }),
        });
        return { id: msg.id, type: 'imessage-send-recovered', result };
      });
      break;
    case 'whatsapp-send':
      void withAbort(msg.id, async (signal) => {
        const { runWhatsappSendWorker } = await import('./whatsappSendWorker.js');
        const { publishWhatsappSend } = await import('./whatsappSendPublication.js');
        const { withWorkerAccountPage } = await import('./browserLeaseClient.js');
        const result = await runWhatsappSendWorker(database(msg.paths.dbPath), msg.work, msg.context, {
          signal,
          // The browser path (add-browser-session-sources task 9.5): the account's page under its lease.
          withPage: (spec, run, abort) => withWorkerAccountPage({ ...spec, feature: 'whatsapp.send' }, run, abort),
          publish: (own, operation, context) =>
            publishWhatsappSend(
              own,
              operation.id,
              context,
              join(dirname(msg.paths.dbPath), 'source-files', 'whatsapp'),
              signal,
            ),
        });
        return { id: msg.id, type: 'whatsapp-send-done', result };
      });
      break;
    case 'whatsapp-react':
      void withAbort(msg.id, async (signal) => {
        const { runWhatsappReactionWorker } = await import('./whatsappReactionWorker.js');
        const result = await runWhatsappReactionWorker(database(msg.paths.dbPath), msg.work, msg.context, { signal });
        return { id: msg.id, type: 'whatsapp-react-done', result };
      });
      break;
    case 'whatsapp-send-recover':
      void withAbort(msg.id, async (signal) => {
        const { recoverWhatsappLaunch, runWhatsappSendWorker } = await import('./whatsappSendWorker.js');
        const { publishWhatsappSend } = await import('./whatsappSendPublication.js');
        const { withWorkerAccountPage } = await import('./browserLeaseClient.js');
        const db = database(msg.paths.dbPath);
        const options = {
          signal,
          publish: (own: typeof db, operation: { id: string }, context: typeof msg.context) =>
            publishWhatsappSend(
              own,
              operation.id,
              context,
              join(dirname(msg.paths.dbPath), 'source-files', 'whatsapp'),
              signal,
            ),
        };
        const result = await recoverWhatsappLaunch(db, msg.context, msg.input, {
          ...options,
          // A status read in the account's page under its lease (add-browser-session-sources task 9.5).
          check: (operationId) =>
            runWhatsappSendWorker(db, { action: 'check', operationId }, msg.context, {
              ...options,
              withPage: (spec, run, abort) => withWorkerAccountPage({ ...spec, feature: 'whatsapp.send' }, run, abort),
            }),
        });
        return { id: msg.id, type: 'whatsapp-send-recovered', result };
      });
      break;
    case 'whatsapp-recipient-check':
      void withAbort(msg.id, async (signal) => {
        // The account's WhatsApp Web chat list under its lease (add-browser-session-sources task 9.5): it reads only.
        const { createWhatsappBrowserPort } = await import('../../connectors/whatsapp/browser/port.js');
        const { createPacer, PACING } = await import('../../shared/node/browser-session/pacing.js');
        const { systemClock } = await import('../../shared/node/browser-session/clock.js');
        const { withWorkerAccountPage } = await import('./browserLeaseClient.js');
        const browser = msg.context.browser;
        if (!browser) throw new Error('whatsapp-send-browser-unavailable');
        const result = await withWorkerAccountPage(
          { ...browser, feature: 'whatsapp.recipients' },
          (page) =>
            createWhatsappBrowserPort(page, {
              origins: browser.origins,
              pacer: createPacer({ ...PACING.whatsapp, clock: systemClock }),
              signal,
              ownJid: msg.context.accountJid,
            }).verifyRecipients(msg.request, { signal }),
          signal,
        );
        return { id: msg.id, type: 'whatsapp-recipient-checked', result };
      });
      break;
    case 'slack-send':
      void withAbort(msg.id, async (signal) => {
        const { runSlackSendWorker } = await import('./slackSendWorker.js');
        if (!msg.context) throw new Error('slack-send-context-required');
        const result = await runSlackSendWorker(database(msg.paths.dbPath), msg.request, msg.context, {
          signal,
          changed: (state) => send({ id: msg.id, type: 'slack-send-progress', state }),
        });
        return { id: msg.id, type: 'slack-send-done', result };
      });
      break;
    case 'slack-react':
      void withAbort(msg.id, async (signal) => {
        const { runSlackReactionWorker } = await import('./slackReactionWorker.js');
        const result = await runSlackReactionWorker(database(msg.paths.dbPath), msg.work, msg.context, { signal });
        return { id: msg.id, type: 'slack-react-done', result };
      });
      break;
    case 'chat-draft-files':
      void withAbort(msg.id, async (signal) => {
        const own = database(msg.paths.dbPath);
        const files = await import('./chatDraftFileWorker.js');
        if (msg.action === 'recover') await files.recoverChatDraftFiles(own, msg.root);
        else if (msg.action === 'cleanup') await files.cleanupChatDraftFiles(own, msg.root, msg.accountId);
        else if (msg.action === 'verify')
          return {
            id: msg.id,
            type: 'chat-files-done',
            result: { path: await files.verifiedChatDraftFile(own, msg.root, msg.fileId) },
          };
        else if (msg.action === 'inspect-whatsapp')
          return {
            id: msg.id,
            type: 'chat-files-done',
            result: { file: await files.inspectWhatsappDraftFile(own, msg.root, msg.fileId, msg.accountId) },
          };
        else if (msg.action === 'inspect-imessage')
          return {
            id: msg.id,
            type: 'chat-files-done',
            result: { file: await files.inspectImessageDraftFile(own, msg.root, msg.fileId, msg.accountId) },
          };
        else if (msg.action === 'delete-account') await deleteChatAccount(own, msg.root, msg.accountId);
        else {
          const accounts = [
            ...new Set(
              msg.selections.flatMap((s) => {
                const row = draftFileRow(own, s.fileId);
                return row ? [row.account_id] : [];
              }),
            ),
          ];
          const copying = (async () => {
            for (const selection of msg.selections)
              await files.copyChatDraftFile(own, msg.root, selection, {
                signal,
                progress: (progress) => send({ id: msg.id, type: 'chat-file-progress', progress }),
              });
          })();
          for (const account of accounts) {
            const active = chatFileCopies.get(account) ?? new Set<Promise<void>>();
            active.add(copying);
            chatFileCopies.set(account, active);
          }
          try {
            await copying;
          } finally {
            for (const account of accounts) {
              const active = chatFileCopies.get(account);
              active?.delete(copying);
              if (!active?.size) chatFileCopies.delete(account);
            }
          }
        }
        return { id: msg.id, type: 'chat-files-done', result: {} };
      });
      break;
    case 'teams-history':
      void withAbort(msg.id, async (signal) => {
        const { runTeamsHistoryWorker } = await import('./teamsHistoryWorker.js');
        const db = database(msg.paths.dbPath);
        const read = devFixtures()?.teamsHistory?.(dirname(msg.paths.dbPath));
        const { withWorkerAccountPage } = await import('./browserLeaseClient.js');
        const result = read
          ? await withWorkerAccountPage(
              { ...msg.work.browser, feature: 'teams.history' },
              async (page) => runTeamsHistoryWorker(db, msg.work, signal, await read(page, msg.work)),
              signal,
            )
          : await (await import('./teamsBrowserHistory.js')).runTeamsBrowserHistory(db, msg.work, signal);
        return { id: msg.id, type: 'teams-history-done', result };
      });
      break;
    case 'knowledge-files':
      void withAbort(msg.id, async (signal) => {
        const files = await import('./knowledgeFileWorker.js');
        const own = database(msg.paths.dbPath);
        const root = join(msg.paths.stateDir, 'knowledge-files');
        const work = msg.work;
        await files.recoverKnowledgeFilesOnce(own, root);
        if (work.action === 'copy')
          return {
            id: msg.id,
            type: 'knowledge-files-done',
            result: {
              action: 'copy',
              files: await files.copyKnowledgeFiles(own, root, work.selections, { signal }),
            },
          };
        if (work.action === 'verify')
          return {
            id: msg.id,
            type: 'knowledge-files-done',
            result: {
              action: 'verify',
              path: await files.verifiedKnowledgeFile(own, root, work.id),
            },
          };
        if (work.action === 'remove') await files.removeKnowledgeFile(own, root, work.id);
        return { id: msg.id, type: 'knowledge-files-done', result: { action: work.action } };
      });
      break;
    case 'chat-mark-read':
      void withAbort(msg.id, async (signal) => ({
        id: msg.id,
        type: 'chat-read-done',
        job: await runChatReadWorker(database(msg.paths.dbPath), msg, {
          signal,
          progress: (job) => send({ id: msg.id, type: 'chat-read-progress', job }),
        }),
      }));
      break;
    case 'backfill':
      setAutomaticDownloadPolicy(msg.automaticDownloads ?? {});
      void handleBackfill(msg.id, msg.spec, msg.paths, msg.phoneRegion, msg.maxCommittedPages);
      break;
    case 'automatic-download-policy':
      setAutomaticDownloadPolicy(msg.automaticDownloads);
      break;
    case 'delete-source-data':
      void handleDeleteSourceData(msg.id, msg.source, msg.accountId, msg.paths);
      break;
    case 'purge-source-records':
      void handlePurgeSourceRecords(msg.id, msg.jobId, msg.paths, msg.inFlightAbandoned === true);
      break;
    case 'backfill-source-versions':
      void handleBackfillSourceVersions(msg.id, msg.paths);
      break;
    case 'renormalize-mail':
      void handleRenormalizeMail(msg.id, msg.paths);
      break;
    case 'project-contacts':
      void handleProjectContacts(msg.id, msg.paths, msg.phoneRegion);
      break;
    case 'contact-cluster':
      void handleContactCluster(msg);
      break;
    case 'maintain-storage':
      void handleMaintainStorage(msg);
      break;
    case 'cancel':
      aborts.get(msg.id)?.abort();
      break;
    case 'gmail-read-hold':
      holdGmailReads(msg.accountKey, msg.untilMs);
      break;
    case 'browser-lease-grant':
    case 'browser-lease-denied':
    case 'browser-turn-ready':
    case 'browser-lease-yield':
      browserLeases.receive(msg);
      break;
  }
});

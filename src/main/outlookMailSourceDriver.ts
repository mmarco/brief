/**
 * Outlook Mail in the backfill worker (add-microsoft-outlook-mail): the folder walk, then attachment files.
 * The worker holds an access token only; when it expires the run yields after its last committed page (D141).
 */
import type { Db } from '../db/index.js';
import { getSourceConnection } from '../db/source/sourceAccounts.js';
import { readSourceRecords } from '../db/source/sourceRecords.js';
import { sourceCheckpoint } from '../db/source/sourceSync.js';
import { ownAppleMailAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses.js';
import { outlookMailRepository } from '../db/outlook-mail/outlookMail.js';
import { applyOutlookFolderTree, saveOutlookDeltaLink } from '../db/outlook-mail/outlookMailFolders.js';
import { finishOutlookMailImport, type OutlookMailSourceAccount } from '../db/outlook-mail/outlookMailAccounts.js';
import { OutlookTokenExpiredError, type OutlookMailGraph } from '../connectors/outlook-mail/graph-client.js';
import {
  OUTLOOK_MAIL_STREAM,
  OutlookMailSourceConnector,
  type OutlookMailCheckpoint,
} from '../connectors/outlook-mail/source-connector.js';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream.js';
import type { SourceEnvelope } from '../source/contract.js';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import { downloadOutlookMailFiles } from './storage/outlookMailFileStore.js';

export interface OutlookMailDriverOptions {
  days?: number;
  address: string;
  workDomains: readonly string[];
  signal: AbortSignal;
  filesRoot?: string;
  now?: () => number;
  maxCommittedPages?: number;
  step?: 'metadata' | 'files';
  maxFileJobs?: number;
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
}

const tokenExpired = (error: unknown): boolean =>
  error instanceof OutlookTokenExpiredError ||
  (error as { code?: unknown } | null)?.code === 'outlook-mail-token-expired';

/** Save the folder link the committed checkpoint carries (D143); also run at start, recovering a crash between commit and save. */
function saveCommittedLink(db: Db, accountId: string): void {
  const cp = sourceCheckpoint(db, accountId, OUTLOOK_MAIL_STREAM) as unknown as OutlookMailCheckpoint | null;
  if (cp?.saved) saveOutlookDeltaLink(db, accountId, cp.saved.folderId, cp.saved.deltaLink);
}

export function runOutlookMailSource(
  db: Db,
  graph: OutlookMailGraph,
  account: OutlookMailSourceAccount,
  o: OutlookMailDriverOptions,
): Promise<RunBackfillResult> {
  return runExclusive(db, account.id, 'outlook-mail-import-already-running', () =>
    importOutlookMail(db, graph, account, o),
  );
}

async function importOutlookMail(
  db: Db,
  graph: OutlookMailGraph,
  account: OutlookMailSourceAccount,
  o: OutlookMailDriverOptions,
): Promise<RunBackfillResult> {
  const now = o.now ?? Date.now;
  const started = now();
  const yielded = (code?: string): RunBackfillResult => ({
    batchesProcessed: 0,
    contactsSeen: 0,
    contentSeen: 0,
    durationMs: now() - started,
    yielded: true,
    accountOutcomes: [
      { accountId: account.id, generation: account.generation, state: 'yielded', ...(code ? { errorCode: code } : {}) },
    ],
  });
  if (o.step === 'files') {
    if (o.filesRoot) await files(db, graph, account, o);
    return yielded();
  }
  saveCommittedLink(db, account.id);
  // The user's own addresses, once per run: a later change reaches the next run.
  const ownAddresses = ownWorkAddresses(db),
    personalAddresses = ownAppleMailAddresses(db);
  const barriers = budgetAndBarriers(o);
  let walk;
  try {
    walk = await runSourceStream({
      db,
      account,
      stream: OUTLOOK_MAIL_STREAM,
      repositories: { 'outlook-mail': outlookMailRepository },
      limits: { records: 2000, bytes: 32 * 1024 * 1024 },
      staleCode: 'stale-outlook-mail-request',
      signal: o.signal,
      // When this check started, before its first provider read: a flag it observes is fenced against a star write
      // confirmed after it (complete-uat-ws03-chat-threads-stars D6).
      checkStartedAt: started,
      // The connector's first envelope only restates the checkpoint; it is not a provider page.
      consumesBudget: (_envelope, index) => index > 1,
      ...barriers,
      afterAccept: async (envelope, committed) => {
        if (committed) saveCommittedLink(db, account.id);
        await barriers.afterAccept?.(envelope, committed);
      },
      connector: (operationId) =>
        new OutlookMailSourceConnector({
          graph,
          accountId: account.id,
          accountKey: account.key,
          address: o.address,
          generation: account.generation,
          operationId,
          signal: o.signal,
          workDomains: o.workDomains,
          ownAddresses,
          personalAddresses,
          ...(o.days === undefined ? {} : { days: o.days }),
          ...(o.now ? { now: o.now } : {}),
          ports: {
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, OUTLOOK_MAIL_STREAM),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
            retained: (ids) =>
              new Set(
                [...readSourceRecords(db, account.id, ids).values()]
                  .filter((r) => r.state === 'live')
                  .map((r) => r.native_key),
              ),
            retainedPage: (after, limit) =>
              outlookMailRepository
                .enumerateScope(db, account.id, { kind: 'account' }, after, limit)
                .map((r) => ({ id: r.id, nativeKey: r.native_key })),
            applyTree: (folders) => applyOutlookFolderTree(db, account.id, folders),
          },
        }),
    });
  } catch (error) {
    // Expiry is not a failure: every page before it is committed, and main renews the token before the next dispatch.
    if (tokenExpired(error)) return yielded('outlook-mail-token-expired');
    throw error;
  }
  if (walk.yielded) return { ...yielded(), batchesProcessed: walk.batchesProcessed, contentSeen: walk.seen };
  finishOutlookMailImport(db, account.id, now());
  if (o.filesRoot && o.step !== 'metadata') await files(db, graph, account, o);
  return {
    batchesProcessed: walk.batchesProcessed,
    contactsSeen: 0,
    contentSeen: walk.seen,
    durationMs: now() - started,
    accountOutcomes: [{ accountId: account.id, generation: account.generation, state: 'completed', checkedAt: now() }],
  };
}

/** A file pass; an expired token ends it quietly, and the next pass picks up the queued jobs. */
async function files(
  db: Db,
  graph: OutlookMailGraph,
  account: OutlookMailSourceAccount,
  o: OutlookMailDriverOptions,
): Promise<void> {
  try {
    await downloadOutlookMailFiles(db, o.filesRoot!, account.id, account.generation, graph, o.signal, o.maxFileJobs);
  } catch (error) {
    if (!tokenExpired(error)) throw error;
  }
}

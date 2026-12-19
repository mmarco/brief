/**
 * Outlook Mail in the backfill worker (add-microsoft-outlook-mail): the folder walk, then attachment files. The
 * worker reads through the account's Outlook web app page (add-browser-session-sources D14).
 */
import { bodyRevisionFence } from '../db/source/bodyRevisionFence';
import type { Db } from '../db/index.js';
import { getSourceConnection } from '../db/source/sourceAccounts.js';
import { readSourceRecords } from '../db/source/sourceRecords.js';
import { sourceCheckpoint } from '../db/source/sourceSync.js';
import { setAsidePorts } from '../db/source/sourceSetAside.js';
import { ownAppleMailAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses.js';
import {
  outlookMailRepository,
  outlookBodyState,
  outlookRepairItems,
  recentOutlookInbox,
} from '../db/outlook-mail/outlookMail.js';
import {
  applyOutlookFolderTree,
  liveOutlookMessagesInFolder,
  outlookHeldIdentities,
  saveOutlookDeltaLink,
} from '../db/outlook-mail/outlookMailFolders.js';
import { finishOutlookMailImport, type OutlookMailSourceAccount } from '../db/outlook-mail/outlookMailAccounts.js';
import type { OutlookMailSourceClient } from '../connectors/outlook-mail/source-client.js';
import { budgetAndBarriers, runMailStep, runSourceStream } from '../index/sourceStream.js';
import type { SourceEnvelope } from '../source/contract.js';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import {
  OUTLOOK_MAIL_STREAM,
  OwaMailSourceConnector,
  type OwaCheckpoint,
  type OwaMailPorts,
} from '../connectors/outlook-mail/owa-source-connector.js';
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

/** Save the folder link the committed checkpoint carries (D143); also run at start, recovering a crash between commit and save. */
function saveCommittedLink(db: Db, accountId: string): void {
  const cp = sourceCheckpoint(db, accountId, OUTLOOK_MAIL_STREAM) as unknown as OwaCheckpoint | null;
  if (cp?.saved) saveOutlookDeltaLink(db, accountId, cp.saved.folderId, cp.saved.deltaLink);
}

/**
 * One run for the account. The client is the acquisition seam (add-browser-session-sources D14): the driver walks each
 * held folder's conversations from the newest (`OwaMailSourceConnector`).
 */
export function runOutlookMailSource(
  db: Db,
  client: OutlookMailSourceClient,
  account: OutlookMailSourceAccount,
  o: OutlookMailDriverOptions,
): Promise<RunBackfillResult> {
  return runMailStep(db, account.id, o.step, 'outlook-mail-import-already-running', () =>
    importOutlookMail(db, client, account, o),
  );
}

async function importOutlookMail(
  db: Db,
  client: OutlookMailSourceClient,
  account: OutlookMailSourceAccount,
  o: OutlookMailDriverOptions,
): Promise<RunBackfillResult> {
  const now = o.now ?? Date.now;
  const started = now();
  const yielded = (): RunBackfillResult => ({
    batchesProcessed: 0,
    contactsSeen: 0,
    contentSeen: 0,
    durationMs: now() - started,
    yielded: true,
    accountOutcomes: [{ accountId: account.id, generation: account.generation, state: 'yielded' }],
  });
  if (o.step === 'files') {
    if (o.filesRoot) await files(db, client, account, o);
    return yielded();
  }
  saveCommittedLink(db, account.id);
  // The user's own addresses, once per run: a later change reaches the next run.
  const ownAddresses = ownWorkAddresses(db),
    personalAddresses = ownAppleMailAddresses(db);
  const barriers = budgetAndBarriers(o);
  // The items that earlier runs set aside, which the connector reads again first (make-source-imports-resilient D6).
  const setAside = setAsidePorts(db, account.id, now);
  const walk = await runSourceStream({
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
    beforeAccept: async (envelope) => {
      if (!barriers.beforeAccept) return;
      const keys =
        envelope.type === 'batch'
          ? envelope.mutations.flatMap((m) => (m.type === 'upsert' ? [m.payload.nativeKey] : []))
          : [];
      const current = bodyRevisionFence(db, account.id, keys);
      await barriers.beforeAccept(envelope);
      if (!current()) throw new Error('stale-outlook-mail-request');
    },
    afterAccept: async (envelope, committed) => {
      if (committed) saveCommittedLink(db, account.id);
      await barriers.afterAccept?.(envelope, committed);
    },
    connector: (operationId) => {
      const common = {
        accountId: account.id,
        address: o.address,
        generation: account.generation,
        operationId,
        signal: o.signal,
        workDomains: o.workDomains,
        ownAddresses,
        personalAddresses,
        ...(o.days === undefined ? {} : { days: o.days }),
        ...(o.now ? { now: o.now } : {}),
      };
      const ports: OwaMailPorts = {
        storedItem: (key) => {
          const record = readSourceRecords(db, account.id, [key]).get(key);
          const payload = record && outlookMailRepository.readStored(db, record)?.payload;
          return payload?.source === 'outlook-mail' ? payload : undefined;
        },
        bodyState: (key) => outlookBodyState(db, account.id, key),
        recentInbox: (after, lower) => recentOutlookInbox(db, account.id, now(), after, lower),
        repairItems: (lower, after) => outlookRepairItems(db, account.id, lower, after),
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
        retainedInFolder: (folderId, lower, after, limit) =>
          liveOutlookMessagesInFolder(db, account.id, folderId, lower, after, limit),
        heldIdentities: (by, values) => outlookHeldIdentities(db, account.id, by, values),
        applyTree: (folders) => applyOutlookFolderTree(db, account.id, folders),
        dueSetAside: setAside.dueSetAside,
      };
      return new OwaMailSourceConnector({ ...common, client, ports });
    },
    ...(o.now ? { now: o.now } : {}),
  });
  if (walk.yielded) return { ...yielded(), batchesProcessed: walk.batchesProcessed, contentSeen: walk.seen };
  finishOutlookMailImport(db, account.id, now());
  if (o.filesRoot && o.step !== 'metadata') await files(db, client, account, o);
  return {
    batchesProcessed: walk.batchesProcessed,
    contactsSeen: 0,
    contentSeen: walk.seen,
    durationMs: now() - started,
    accountOutcomes: [{ accountId: account.id, generation: account.generation, state: 'completed', checkedAt: now() }],
  };
}

/** A file pass; the next pass picks up the queued jobs that this one did not reach. */
async function files(
  db: Db,
  client: OutlookMailSourceClient,
  account: OutlookMailSourceAccount,
  o: OutlookMailDriverOptions,
): Promise<void> {
  await downloadOutlookMailFiles(db, o.filesRoot!, account.id, account.generation, client, o.signal, o.maxFileJobs);
}

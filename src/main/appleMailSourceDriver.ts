import { ownAppleMailAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses';
import { dirname } from 'node:path';
import type { Db } from '../db';
import { getSourceConnection, beginSourceOperation } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import {
  appleMailRepository,
  currentAppleMailMessage,
  retainedAppleMailMessages,
  uncopiedAppleMailParts,
} from '../db/apple/appleMail';
import {
  bindAppleMailStore,
  completeAppleMailCutover,
  mailControlGeneration,
  markAppleMailCutoverError,
  recordAppleMailOwnAddresses,
} from '../db/apple/appleMailAccounts';
import { classifyAppleMailMailbox } from '../db/apple/appleMailMailboxRole';
import { mailAccountsDbPath, readMailAccountAddresses } from '../connectors/apple-mail/accounts-db';
import { mailStoreBinding, discoverMailAccounts, assertMailStoreBinding } from '../connectors/apple-mail/source-reader';
import { defaultEnvelopeIndexOpener } from '../connectors/apple-mail/envelope-index';
import {
  AppleMailSourceConnector,
  APPLE_MAIL_STREAM,
  type MailCheckpoint,
} from '../connectors/apple-mail/source-connector';
import { SourceIngestion } from '../index/sourceIngestion';
import { requireSource, type SourceEnvelope } from '../source/contract';
import { getSourceRecord, readSourceRecords } from '../db/source/sourceRecords';
import { fingerprint } from '../source/fingerprint';
import { downloadAppleMailFiles, verifiedAppleMailFile, type AppleMailFileHooks } from './storage/appleMailFileStore';
import { downloadedAppleMailBodies, appleMailFileJob, markAppleMailBodyUnhydratable } from '../db/apple/appleMailFiles';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
/** Body hydration's own stream: one terminal batch per hydrated message. */
const APPLE_MAIL_BODY_STREAM = 'apple-mail-body-v1';
import { acceptPages, budgetAndBarriers, runExclusive, runStoreWideSources } from '../index/sourceStream';
import { hydrateDownloadedBodies } from './sourceBodies';
export interface AppleMailRunOptions {
  maxCommittedPages?: number;
  step?: 'metadata' | 'files';
  maxFileJobs?: number;
  indexPath: string;
  /** The macOS Accounts database; by default the one beside the Mail store (tests pass their own). */
  accountsDbPath?: string;
  activate: boolean;
  controlGeneration: number;
  days: number;
  workDomains: readonly string[];
  filesRoot: string;
  signal: AbortSignal;
  now?: () => number;
  beforeBodyCommit?: () => void;
  beforeBodyAccept?: (id: string) => Promise<void>;
  fileHooks?: AppleMailFileHooks;
  beforeAccept?: (e: SourceEnvelope) => Promise<void>;
  afterAccept?: (e: SourceEnvelope, committed: boolean) => Promise<void>;
}
export function runAppleMailSource(db: Db, o: AppleMailRunOptions): Promise<RunBackfillResult> {
  return runExclusive(db, 'apple-mail-store', 'mail-import-already-running', async () => {
    const start = Date.now();
    let batchesProcessed = 0,
      contentSeen = 0;
    o.signal.throwIfAborted();
    const binding = mailStoreBinding(o.indexPath);
    const storeRoot = dirname(dirname(binding.path));
    const index = defaultEnvelopeIndexOpener(binding.path);
    let authorities: string[];
    try {
      authorities = discoverMailAccounts(index);
    } finally {
      index.close();
    }
    o.signal.throwIfAborted();
    const now = (): number => o.now?.() ?? Date.now();
    const lower = now() - o.days * 86400000;
    const { store, accounts } = bindAppleMailStore(db, binding, authorities, o.activate, o.controlGeneration, lower);
    // Each account's own address (From in a Contact's message box); failures leave none and change nothing else.
    if (o.step !== 'files')
      recordAppleMailOwnAddresses(
        db,
        store.epoch,
        readMailAccountAddresses(o.accountsDbPath ?? mailAccountsDbPath(binding.path), authorities),
      );
    const { accountOutcomes, yielded } = await runStoreWideSources({
      accounts,
      signal: o.signal,
      fallbackCode: 'mail-import-failed',
      now,
      generation: (account) => getSourceConnection(db, account.id).generation,
      failed: (account, code) => {
        if (o.step !== 'files') markAppleMailCutoverError(db, account.id, code);
      },
      run: async (account) => {
        requireSource(authorities.includes(account.authority), 'mail-account-unavailable');
        requireSource(mailControlGeneration(db) === o.controlGeneration, 'stale-mail-control');
        if (o.step === 'files') {
          const generation = getSourceConnection(db, account.id).generation;
          await drainAppleMailFiles(db, o, account.id, generation, storeRoot);
          return { generation, yielded: true };
        }
        const ingest = new SourceIngestion(
          db,
          { 'apple-mail': appleMailRepository },
          { limits: { records: 200, bytes: 32 * 1024 * 1024 } },
        );
        ingest.recover(account.id);
        let c = getSourceConnection(db, account.id);
        let checkpoint = sourceCheckpoint(db, account.id, APPLE_MAIL_STREAM) as unknown as MailCheckpoint | null;
        if (
          c.ingestion_status !== 'active' ||
          c.stream_id !== APPLE_MAIL_STREAM ||
          (checkpoint && checkpoint.days !== o.days)
        ) {
          // A body hydration between budgeted slices switches the stream to
          // its own operation; the committed walk position is still valid
          // (same window and store epoch, walk not finished), so resume it
          // under a new operation instead of re-walking the whole window. A
          // Disconnect, Cancel or Reimport since then starts a fresh walk.
          const resumable =
            c.stream_id === APPLE_MAIL_BODY_STREAM &&
            c.ingestion_generation === c.generation &&
            checkpoint !== null &&
            checkpoint.days === o.days &&
            checkpoint.epoch === store.epoch &&
            checkpoint.phase !== 'done';
          c = beginSourceOperation(db, account.id, APPLE_MAIL_STREAM);
          if (!resumable) checkpoint = null;
        }
        const connector = new AppleMailSourceConnector({
          binding,
          storeRoot,
          epoch: store.epoch,
          accountId: account.id,
          authority: account.authority,
          generation: c.generation,
          operationId: c.ingestion_operation_id!,
          days: o.days,
          workDomains: o.workDomains,
          ownAddresses: ownWorkAddresses(db),
          personalAddresses: ownAppleMailAddresses(db),
          trashMailbox: (url) => classifyAppleMailMailbox(url) === 'trash',
          signal: o.signal,
          checkpoint,
          sequence: c.last_sequence,
          ...(o.now ? { now: o.now } : {}),
          retained: (after) => retainedAppleMailMessages(db, account.id, after),
          storedRetained: (id) => {
            const record = getSourceRecord(db, id);
            requireSource(
              record?.account_id === account.id && record.kind === 'apple-mail' && record.state === 'live',
              'source-registry-inconsistent',
            );
            const stored = appleMailRepository.readStored(db, record);
            requireSource(stored?.payload.source === 'apple-mail', 'source-registry-inconsistent');
            return stored.payload;
          },
          storedCurrent: (nativeKey) => currentAppleMailMessage(db, account.id, nativeKey),
          uncopiedParts: (id) => uncopiedAppleMailParts(db, id),
        });
        await connector.initialize({ stateDir: '' });
        const walk = await acceptPages(ingest, connector.backfill(), {
          signal: o.signal,
          ...budgetAndBarriers(o),
          guard: (envelope) => {
            assertMailStoreBinding(binding);
            keepHydratedBodies(db, account.id, envelope);
          },
        });
        batchesProcessed += walk.batchesProcessed;
        contentSeen += walk.seen;
        if (walk.yielded) return { generation: c.generation, yielded: true };
        completeAppleMailCutover(db, account.id, now());
        if (o.step !== 'metadata') await drainAppleMailFiles(db, o, account.id, c.generation, storeRoot);
        return { generation: c.generation, yielded: false };
      },
    });
    return { batchesProcessed, contentSeen, contactsSeen: 0, durationMs: Date.now() - start, accountOutcomes, yielded };
  });
}

/** Preserve hydrated selected bodies when their authoritative MIME part is unchanged. */
function keepHydratedBodies(db: Db, accountId: string, envelope: SourceEnvelope): void {
  if (envelope.type !== 'batch') return;
  for (const m of envelope.mutations) {
    if (m.type !== 'upsert' || m.payload.source !== 'apple-mail') continue;
    const p = m.payload;
    const old = readSourceRecords(db, accountId, [p.nativeKey]).get(p.nativeKey);
    const stored = old?.state === 'live' ? appleMailRepository.readStored(db, old) : undefined;
    if (stored?.payload.source !== 'apple-mail') continue;
    const prior = stored.payload;
    const part = p.attachments.find((a) => a.bodyFormat),
      previous = prior.attachments.find((a) => a.bodyFormat);
    if (
      part &&
      previous &&
      fingerprint(part) === fingerprint(previous) &&
      ['ok', 'partial', 'source-empty'].includes(prior.bodyStatus)
    ) {
      p.body = prior.body;
      p.bodyStatus = prior.bodyStatus;
    }
  }
}

async function drainAppleMailFiles(
  db: Db,
  o: AppleMailRunOptions,
  accountId: string,
  generation: number,
  sourceRoot: string,
): Promise<void> {
  await downloadAppleMailFiles(
    db,
    o.filesRoot,
    accountId,
    generation,
    sourceRoot,
    o.signal,
    o.fileHooks,
    o.maxFileJobs,
  );
  await hydrateDownloadedBodies({
    db,
    source: 'apple-mail',
    account: { id: accountId, generation },
    stream: APPLE_MAIL_BODY_STREAM,
    repository: appleMailRepository,
    signal: o.signal,
    maxJobs: o.maxFileJobs,
    bodies: downloadedAppleMailBodies(db, accountId),
    job: (id) => appleMailFileJob(db, id),
    verifiedPath: (id) => verifiedAppleMailFile(db, o.filesRoot, id),
    // An oversized body is a property of this copy, not of the run: mark it
    // so the queue moves on, and keep the full private file for Reveal.
    markTooLarge: (id) => markAppleMailBodyUnhydratable(db, id, 'mail-body-envelope-limit'),
    expectedRevision: (_id, job, record) => (record.revision === job.revision ? job.revision : null),
    fence: {
      before: () => requireSource(getSourceConnection(db, accountId).generation === generation, 'stale-generation'),
    },
    bodyStatus: (prior, body) => (prior.bodyStatus === 'partial' ? 'partial' : body ? 'ok' : 'source-empty'),
    countStale: false,
    beforeAccept: o.beforeBodyAccept,
    beforeCommit: o.beforeBodyCommit,
  });
}

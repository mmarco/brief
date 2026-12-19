/** Shared worker/in-process source driver. No legacy upserts or Markdown/QMD writes. */
import { ownAppleMailAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses';
import { downloadGmailFiles, verifiedGmailFile } from './storage/gmailFileStore.js';
import { downloadedGmailBodies, gmailFileJob, markGmailBodyUnhydratable } from '../db/gmail/gmailFiles.js';
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { getSourceAccount } from '../db/source/sourceAccounts';
import { publishGmailThreadMutes } from '../db/gmail/gmailThreadMutes';
import { budgetAndBarriers, runMailStep, runSourceStream } from '../index/sourceStream';
import { hydrateDownloadedBodies } from './sourceBodies';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setAsidePorts } from '../db/source/sourceSetAside';
import { readSourceRecords } from '../db/source/sourceRecords';
import { gmailInboxReadPage, gmailRepository } from '../db/gmail/gmail';
import { gmailDraftMessagesGone } from '../db/email-compose/goneDraftEvidence';
import { GmailSourceConnector, GMAIL_SOURCE_STREAM } from '../connectors/gmail/source-connector';
import { gmailMailboxKey } from '../source/accountKeys';
import { requireSource, type SourceEnvelope } from '../source/contract';
import type { GmailSourceClient } from '../connectors/gmail/source-client';
import { GmailReadHeldError } from '../shared/node/gmailReadHold';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import type { GmailSourceAccount } from '../db/gmail/gmailAccounts';
export type { GmailSourceAccount };
export type GmailRunResult = RunBackfillResult & { gmailMutesChanged: boolean };
export interface GmailDriverOptions {
  days?: number;
  workDomains: readonly string[];
  signal: AbortSignal;
  filesRoot?: string;
  now?: () => number;
  maxCommittedPages?: number;
  step?: 'metadata' | 'files';
  maxFileJobs?: number;
  /** Injectable barriers for crash testing; never populated by main's request protocol. */
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  fileHooks?: import('./storage/gmailFileStore').GmailFileHooks;
}
export function runGmailSource(
  db: Db,
  client: GmailSourceClient,
  account: GmailSourceAccount,
  opts: GmailDriverOptions,
): Promise<GmailRunResult> {
  return runMailStep(db, account.id, opts.step, 'gmail-import-already-running', async () => {
    const start = Date.now();
    try {
      return await importGmailSource(db, client, account, opts);
    } catch (error) {
      // D10: compose holds this account's reads. The run ends as yielded, not failed: the pages it committed and
      // the checkpoint stay, only this account's Gmail queue waits (each Google app and account has its own,
      // show-import-progress D6), and the scheduler runs it again once the hold ends.
      if (!(error instanceof GmailReadHeldError) || opts.signal.aborted) throw error;
      return {
        batchesProcessed: 0,
        contentSeen: 0,
        contactsSeen: 0,
        durationMs: Date.now() - start,
        yielded: true,
        gmailMutesChanged: (error as { gmailMutesChanged?: boolean }).gmailMutesChanged === true,
      };
    }
  });
}
async function importGmailSource(
  db: Db,
  client: GmailSourceClient,
  account: GmailSourceAccount,
  opts: GmailDriverOptions,
): Promise<GmailRunResult> {
  const start = Date.now();
  if (opts.step === 'files') {
    await drainGmailFiles(db, client, account, opts);
    return {
      batchesProcessed: 0,
      contentSeen: 0,
      contactsSeen: 0,
      durationMs: Date.now() - start,
      yielded: true,
      gmailMutesChanged: false,
    };
  }
  // When this check started, before its first provider read: a provider star it observes is fenced against a star
  // write confirmed after it (complete-uat-ws03-chat-threads-stars D6).
  const checkStartedAt = (opts.now ?? Date.now)();
  // This bounded IDs-only read is independent of the potentially long message walk.
  // Keep the connector's provider-identity fence before any mute publication.
  requireSource(gmailRequestCurrent(db, account), 'stale-gmail-request');
  opts.signal.throwIfAborted();
  const profile = await client.getProfile();
  requireSource(gmailMailboxKey(profile.emailAddress) === account.key, 'gmail-account-mismatch');
  const gmailMutesChanged = await acquireGmailThreadMutes(db, client, account, opts.signal);
  try {
    // The user's own addresses, once per run: a later change reaches the next run.
    const ownAddresses = ownWorkAddresses(db),
      personalAddresses = ownAppleMailAddresses(db);
    // The messages that earlier runs set aside, which the connector reads again first (make-source-imports-resilient D6).
    const setAside = setAsidePorts(db, account.id, opts.now ?? Date.now);
    const walk = await runSourceStream({
      db,
      account,
      stream: GMAIL_SOURCE_STREAM,
      repositories: { gmail: gmailRepository },
      limits: { records: 2000, bytes: 32 * 1024 * 1024 },
      staleCode: 'stale-gmail-request',
      connector: (operationId) =>
        new GmailSourceConnector({
          client,
          accountId: account.id,
          accountKey: account.key,
          generation: account.generation,
          operationId,
          signal: opts.signal,
          ...(opts.days === undefined ? {} : { days: opts.days }),
          ...(opts.now ? { now: opts.now } : {}),
          workDomains: opts.workDomains,
          ownAddresses,
          personalAddresses,
          ports: {
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, GMAIL_SOURCE_STREAM),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
            retained: (ids) =>
              new Set(
                [...readSourceRecords(db, account.id, ids).values()]
                  .filter((r) => r.state === 'live')
                  .map((r) => r.native_key),
              ),
            inboxPage: (after, limit, lower) =>
              gmailInboxReadPage(db, account.id, after, limit, opts.now?.() ?? Date.now(), lower),
            retainedPage: (after, limit) =>
              gmailRepository
                .enumerateScope(db, account.id, { kind: 'account' }, after, limit)
                .map((r) => ({ id: r.id, nativeKey: r.native_key })),
            draftMessagesGone: () => gmailDraftMessagesGone(db, account.id),
            dueSetAside: setAside.dueSetAside,
          },
        }),
      ...(opts.now ? { now: opts.now } : {}),
      // The connector's first envelope saves the pre-enumeration history anchor;
      // it is not a provider page and must not consume the per-run budget.
      consumesBudget: (_envelope, index) => index > 1,
      signal: opts.signal,
      checkStartedAt,
      ...budgetAndBarriers(opts),
    });
    if (!walk.yielded && opts.filesRoot && opts.step !== 'metadata') await drainGmailFiles(db, client, account, opts);
    if (walk.yielded)
      return {
        batchesProcessed: walk.batchesProcessed,
        contentSeen: walk.seen,
        contactsSeen: 0,
        durationMs: Date.now() - start,
        yielded: true,
        gmailMutesChanged,
      };
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: walk.seen,
      contactsSeen: 0,
      durationMs: Date.now() - start,
      gmailMutesChanged,
    };
  } catch (error) {
    // A later history/file failure must still announce a committed mute replacement.
    if (gmailMutesChanged && error !== null && typeof error === 'object')
      Object.assign(error, { gmailMutesChanged: true });
    throw error;
  }
}

function gmailRequestCurrent(db: Db, account: GmailSourceAccount): boolean {
  const source = getSourceAccount(db, account.id);
  const connection = getSourceConnection(db, account.id);
  return (
    source.source === 'gmail' &&
    source.account_key === account.key &&
    Boolean(connection.enabled) &&
    connection.generation === account.generation &&
    connection.phase !== 'deleting' &&
    connection.phase !== 'disconnecting'
  );
}

/** A complete IDs-only walk is the sole authority for replacing held mute facts. */
async function acquireGmailThreadMutes(
  db: Db,
  client: GmailSourceClient,
  account: GmailSourceAccount,
  signal: AbortSignal,
): Promise<boolean> {
  const current = (): boolean => gmailRequestCurrent(db, account);
  const ids = new Set<string>();
  const seenTokens = new Set<string>();
  const incomplete = (): boolean =>
    current() && publishGmailThreadMutes(db, account.id, String(account.generation), [], false);
  let after: string | null = null;
  try {
    // A malformed/cyclic/over-bound result never replaces the last complete set.
    for (let pageNumber = 0; pageNumber < 400; pageNumber++) {
      signal.throwIfAborted();
      if (!current()) return false;
      const page = await client.readMutedThreadPage(after, signal);
      for (const id of page.threadIds) {
        if (ids.has(id) || ids.size >= 200_000) return incomplete();
        ids.add(id);
      }
      if (page.complete) {
        if (!current()) return false;
        return publishGmailThreadMutes(db, account.id, String(account.generation), [...ids], true);
      }
      const next = page.nextPageToken;
      if (!next || seenTokens.has(next)) return incomplete();
      seenTokens.add(next);
      after = next;
    }
  } catch (error) {
    // D10: a held read ends the run (as yielded) and leaves the held mute facts as they are.
    if (error instanceof GmailReadHeldError) throw error;
    const changed = incomplete();
    if (signal.aborted) throw error;
    // Permission, transport and malformed-page failures leave acquired facts intact.
    return changed;
  }
  return incomplete();
}
async function drainGmailFiles(
  db: Db,
  client: GmailSourceClient,
  account: GmailSourceAccount,
  opts: GmailDriverOptions,
): Promise<void> {
  const filesRoot = opts.filesRoot;
  if (!filesRoot) return;
  // D10: a download refused by the compose hold ends the pass as the pass's own cancellation would, so its file
  // goes back to the queue instead of being recorded as failed; the pass then ends with the held error.
  const pass = new AbortController();
  const follow = (): void => pass.abort(opts.signal.reason);
  if (opts.signal.aborted) follow();
  else opts.signal.addEventListener('abort', follow, { once: true });
  const files: Pick<GmailSourceClient, 'downloadSourceAttachment'> = {
    downloadSourceAttachment: async (...args) => {
      try {
        return await client.downloadSourceAttachment(...args);
      } catch (error) {
        if (error instanceof GmailReadHeldError) pass.abort(error);
        throw error;
      }
    },
  };
  try {
    await downloadGmailFiles(
      db,
      filesRoot,
      account.id,
      account.generation,
      files,
      pass.signal,
      opts.fileHooks,
      opts.maxFileJobs,
    );
  } finally {
    opts.signal.removeEventListener('abort', follow);
  }
  await hydrateDownloadedBodies({
    db,
    source: 'gmail',
    account,
    stream: 'gmail-body-v1',
    repository: gmailRepository,
    signal: opts.signal,
    maxJobs: opts.maxFileJobs,
    bodies: downloadedGmailBodies(db, account.id),
    job: (id) => gmailFileJob(db, id),
    verifiedPath: (id) => verifiedGmailFile(db, filesRoot, id),
    markTooLarge: (id) => markGmailBodyUnhydratable(db, id, 'mail-body-envelope-limit'),
    expectedRevision: (id, job, record) => {
      const current = gmailFileJob(db, id);
      return current && current.fingerprint === job.fingerprint ? record.revision : null;
    },
    fence: { after: (generation) => requireSource(generation === account.generation, 'stale-generation') },
    bodyStatus: (_prior, body) => (body ? 'ok' : 'source-empty'),
    countStale: true,
  });
}

import type { Db } from '../db';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import {
  appleNotesRepository,
  completeAppleNotesCutover,
  recordAppleNotesRunFailure,
  bindAppleNotesStore,
  selectIcloudNotesAccount,
  appleNotesControlGeneration,
} from '../db/apple/appleNotes';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setAsidePorts } from '../db/source/sourceSetAside';
import { requireSource, type SourceEnvelope } from '../source/contract';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import type { IcloudNotesReads } from '../connectors/apple-notes/source-client';
import {
  APPLE_NOTES_BATCH_BYTES,
  ICLOUD_NOTES_STREAM,
  IcloudNotesSourceConnector,
} from '../connectors/apple-notes/browser/connector';
import { readSourceRecords } from '../db/source/sourceRecords';

export interface AppleNotesRunOptions {
  maxCommittedPages?: number;
  /**
   * The acquisition seam (add-browser-session-sources D14, task 11.1): the iCloud web app's zone sync in the signed-in
   * browser (task 11.4).
   */
  client: IcloudNotesReads;
  activate: boolean;
  controlGeneration: number;
  signal: AbortSignal;
  beforeAccept?: (e: SourceEnvelope) => Promise<void>;
  afterAccept?: (e: SourceEnvelope, committed: boolean) => Promise<void>;
  /** The clock of the commit times and of the set-aside waits. Default `Date.now`; a test gives its own. */
  now?: () => number;
}

/** The store binding of an Apple Account's iCloud Notes: 1 store for each account, named by its address. */
export function icloudNotesBinding(address: string): { path: string; device: string; inode: string } {
  return { path: `icloud:${address}`, device: 'icloud', inode: address };
}

/**
 * The iCloud Notes run (task 11.4): 1 account, the Apple Account's, walked from its committed sync token. A lost session
 * or a changed web app ends the run with its own error, so the account's browser state follows it (D7).
 */
export function runAppleNotesSource(db: Db, o: AppleNotesRunOptions): Promise<RunBackfillResult> {
  const client = o.client;
  return runExclusive(db, 'apple-notes-store', 'note-import-already-running', async () => {
    const start = Date.now();
    o.signal.throwIfAborted();
    const controlCurrent = (): void =>
      requireSource(appleNotesControlGeneration(db) === o.controlGeneration, 'stale-note-control');
    controlCurrent();
    const address = await client.account();
    const store = bindAppleNotesStore(db, icloudNotesBinding(address), o.activate);
    const accounts = selectIcloudNotesAccount(db, store, address, o.activate);
    const accountOutcomes: NonNullable<RunBackfillResult['accountOutcomes']> = [];
    let batchesProcessed = 0,
      contentSeen = 0,
      yielded = false;
    for (const account of accounts) {
      const generation = getSourceConnection(db, account.id).generation;
      // The notes that earlier runs set aside, which the connector reads again first (make-source-imports-resilient D6).
      const setAside = setAsidePorts(db, account.id, o.now ?? Date.now);
      try {
        controlCurrent();
        const walk = await runSourceStream({
          db,
          account: { id: account.id, generation },
          stream: ICLOUD_NOTES_STREAM,
          repositories: { 'apple-notes': appleNotesRepository },
          limits: { records: 2000, bytes: APPLE_NOTES_BATCH_BYTES },
          staleCode: 'stale-note-control',
          signal: o.signal,
          ...budgetAndBarriers(o),
          // The first envelope only restates the checkpoint; it is not a provider page.
          consumesBudget: (_envelope, index) => index > 1,
          connector: (operationId) =>
            new IcloudNotesSourceConnector({
              client,
              accountId: account.id,
              generation,
              operationId,
              epoch: store.epoch,
              accountKey: address,
              signal: o.signal,
              ports: {
                progress: () => ({
                  checkpoint: sourceCheckpoint(db, account.id, ICLOUD_NOTES_STREAM),
                  sequence: getSourceConnection(db, account.id).last_sequence,
                }),
                held: (keys) =>
                  new Set(
                    [...readSourceRecords(db, account.id, [...keys]).values()]
                      .filter((r) => r.state === 'live')
                      .map((r) => r.native_key),
                  ),
                dueSetAside: setAside.dueSetAside,
              },
            }),
          ...(o.now ? { now: o.now } : {}),
        });
        batchesProcessed += walk.batchesProcessed;
        contentSeen += walk.seen;
        if (walk.yielded) {
          yielded = true;
          accountOutcomes.push({ accountId: account.id, generation, state: 'yielded' });
          continue;
        }
        completeAppleNotesCutover(db, account.id, Date.now());
        accountOutcomes.push({ accountId: account.id, generation, state: 'completed', checkedAt: Date.now() });
      } catch (error) {
        // The phase stays as it was: the row reads the failure from the sync status (make-source-imports-resilient D10).
        if (!o.signal.aborted)
          recordAppleNotesRunFailure(db, account.id, (error as { code?: string }).code ?? 'note-import-failed');
        throw Object.assign(error as object, {
          accountOutcomes: [
            ...accountOutcomes,
            {
              accountId: account.id,
              generation,
              state: 'failed',
              errorCode: (error as { code?: string }).code ?? 'note-import-failed',
            },
          ],
        });
      }
    }
    return { batchesProcessed, contentSeen, contactsSeen: 0, durationMs: Date.now() - start, accountOutcomes, yielded };
  });
}

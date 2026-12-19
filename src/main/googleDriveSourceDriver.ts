/** Drive metadata acquisition in the backfill worker; one durable stream per corpus. */
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { googleDriveRepository } from '../db/google/googleDriveRepository';
import {
  advanceGoogleDriveCorpus,
  completeGoogleDriveCheck,
  nextGoogleDriveCorpusIndex,
  recordGoogleDriveError,
} from '../db/google/googleDriveAccounts';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import { GoogleDriveSourceConnector, GOOGLE_DRIVE_STREAM } from '../connectors/google-drive/source-connector';
import { GoogleDriveError, type GoogleDriveSourceClient } from '../connectors/google-drive/source-client';
import { ItemFaultTally } from '../connectors/shared/itemGuard';
import {
  dueSetAside,
  recordSetAside,
  restoreSetAside,
  SET_ASIDE_RETRY_LIMIT,
  setAsideKeys,
  takeDueSetAside,
} from '../db/source/sourceSetAside';
import type { SourceEnvelope } from '../source/contract';
import { SourceItemError, SourceOutageError, type SetAsideItem } from '../source/itemErrors';
import type { RunBackfillResult } from './workers/backfill-protocol';

/** The reads of the driver: the browser client (add-browser-session-sources D14). */
export type { GoogleDriveSourceClient };

export interface GoogleDriveDriverOptions {
  maxCommittedPages?: number;
  signal: AbortSignal;
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  /** The clock of the set-aside items and the commit times. Default `Date.now`; a test gives its own. */
  now?: () => number;
}

/**
 * Walks My Drive and each shared drive, 1 stream for each (make-source-imports-resilient 7.3, 7.4, D6, D7).
 *
 * A shared drive whose lists Google refuses or does not answer is set aside as 1 `drive`, and the walk goes on to the
 * next corpus, so My Drive and the other shared drives are read at every run; a set-aside drive counts as visited for
 * the end of the check. A set-aside drive is not read again before its wait ends; then its walk is its retry, and a
 * drive that the account's drive list no longer gives leaves the list. The drive entries are written when the run ends
 * without a failure: a run that ends as an outage sets none aside. The My Drive corpus reads the due files again.
 */
export function runGoogleDriveSource(
  db: Db,
  client: GoogleDriveSourceClient,
  account: { id: string; key: string; generation: number },
  opts: GoogleDriveDriverOptions,
): Promise<RunBackfillResult> {
  return runExclusive(db, account.id, 'google-drive-import-already-running', async () => {
    const started = Date.now();
    const now = opts.now ?? Date.now;
    let batchesProcessed = 0,
      contentSeen = 0;
    const driveIds: string[] = [];
    let pageToken: string | undefined;
    const listed = new Set<string>();
    do {
      opts.signal.throwIfAborted();
      const page = await client.listDrives(pageToken);
      driveIds.push(...page.drives.map((d) => d.id));
      if (page.nextPageToken && listed.has(page.nextPageToken)) throw new Error('google-drive-drives-page-stalled');
      if (page.nextPageToken) listed.add(page.nextPageToken);
      pageToken = page.nextPageToken ?? undefined;
    } while (pageToken);
    // 1 tally for the run: many failed files or shared drives of all corpora together mean a changed page or an outage.
    const tally = new ItemFaultTally();
    // The due items are taken only in the corpus and the run that read them (review S6): a take moves the next try. The
    // My Drive corpus takes the due files when its connector reads them. A due drive is only looked at: its walk below
    // is its retry, and that walk writes its entry.
    const takeDueFiles = (limit: number) =>
      takeDueSetAside(db, account.id, now(), Math.min(limit, SET_ASIDE_RETRY_LIMIT), ['file']);
    const dueDrives = new Set(
      dueSetAside(db, account.id, now(), SET_ASIDE_RETRY_LIMIT, ['drive']).map((item) => item.key),
    );
    const asideDrives = setAsideKeys(db, account.id, 'drive');
    const failedDrives: SetAsideItem[] = [];
    // A due drive that the drive list no longer gives is no longer the account's: it leaves the list.
    const restoredDrives = [...dueDrives].filter((id) => !driveIds.includes(id));
    const corpora = [undefined, ...driveIds];
    const startIndex = (nextGoogleDriveCorpusIndex(db, account.id) ?? 0) % corpora.length;
    let yielded = false;
    for (let offset = 0; offset < corpora.length; offset++) {
      opts.signal.throwIfAborted();
      const index = (startIndex + offset) % corpora.length;
      const driveId = corpora[index];
      // A set-aside drive whose wait has not ended is not read in this run; it counts as visited.
      if (driveId !== undefined && asideDrives.has(driveId) && !dueDrives.has(driveId)) {
        advanceGoogleDriveCorpus(db, account.id, (index + 1) % corpora.length);
        continue;
      }
      const stream = GOOGLE_DRIVE_STREAM(driveId);
      const remaining = opts.maxCommittedPages === undefined ? undefined : 1;
      if (driveId !== undefined) tally.read('drive');
      let walk;
      try {
        walk = await runSourceStream({
          db,
          account,
          stream,
          repositories: { 'google-drive': googleDriveRepository },
          limits: { records: 1000, bytes: 16 * 1024 * 1024 },
          staleCode: 'stale-google-drive-request',
          connector: (operationId) =>
            new GoogleDriveSourceConnector({
              client,
              accountId: account.id,
              generation: account.generation,
              operationId,
              ...(driveId ? { driveId } : { dueSetAside: takeDueFiles }),
              signal: opts.signal,
              tally,
              progress: () => ({
                checkpoint: sourceCheckpoint(db, account.id, stream),
                sequence: getSourceConnection(db, account.id).last_sequence,
              }),
            }),
          signal: opts.signal,
          now,
          ...budgetAndBarriers({ ...opts, ...(remaining === undefined ? {} : { maxCommittedPages: remaining }) }),
        });
      } catch (error) {
        // A failure of this shared drive: its committed pages stay, and the walk goes to the next corpus (D7).
        if (!(error instanceof SourceItemError) || error.itemKind !== 'drive' || driveId === undefined) throw error;
        failedDrives.push({ kind: 'drive', key: driveId, code: error.code });
        tally.failed('drive', error.code, driveId);
        tally.check();
        advanceGoogleDriveCorpus(db, account.id, (index + 1) % corpora.length);
        continue;
      }
      if (driveId !== undefined) {
        tally.passed();
        if (dueDrives.has(driveId)) restoredDrives.push(driveId);
      }
      batchesProcessed += walk.batchesProcessed;
      contentSeen += walk.seen;
      yielded ||= walk.yielded;
      advanceGoogleDriveCorpus(db, account.id, (index + 1) % corpora.length);
      if (opts.maxCommittedPages !== undefined && batchesProcessed >= opts.maxCommittedPages) {
        if (offset + 1 < corpora.length) yielded = true;
        break;
      }
    }
    recordSetAside(db, account.id, failedDrives, now());
    restoreSetAside(
      db,
      account.id,
      restoredDrives.map((key) => ({ kind: 'drive' as const, key })),
    );
    if (!yielded) completeGoogleDriveCheck(db, account.id, now());
    return {
      batchesProcessed,
      contentSeen,
      contactsSeen: 0,
      durationMs: Date.now() - started,
      ...(yielded ? { yielded: true } : {}),
    };
  }).catch((error) => {
    try {
      const connection = getSourceConnection(db, account.id);
      if (connection.enabled && connection.generation === account.generation)
        recordGoogleDriveError(
          db,
          account.id,
          error instanceof GoogleDriveError
            ? `google-drive-${error.code}`
            : error instanceof SourceOutageError
              ? error.code
              : error instanceof Error
                ? error.name
                : 'DriveError',
        );
    } catch {
      /* The source account may have been deleted while the request was in flight. */
    }
    throw error;
  });
}

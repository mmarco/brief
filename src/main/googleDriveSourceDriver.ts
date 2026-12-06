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
import type { GoogleDriveClient } from '../connectors/google-drive/api-client';
import { GoogleDriveError } from '../connectors/google-drive/api-client';
import type { SourceEnvelope } from '../source/contract';
import type { RunBackfillResult } from './workers/backfill-protocol';

export interface GoogleDriveDriverOptions {
  maxCommittedPages?: number;
  signal: AbortSignal;
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
}
export function runGoogleDriveSource(
  db: Db,
  client: Pick<GoogleDriveClient, 'listFiles' | 'listChanges' | 'startPageToken' | 'getFile' | 'listDrives'>,
  account: { id: string; key: string; generation: number },
  opts: GoogleDriveDriverOptions,
): Promise<RunBackfillResult> {
  return runExclusive(db, account.id, 'google-drive-import-already-running', async () => {
    const started = Date.now();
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
    const corpora = [undefined, ...driveIds];
    const startIndex = (nextGoogleDriveCorpusIndex(db, account.id) ?? 0) % corpora.length;
    let yielded = false;
    for (let offset = 0; offset < corpora.length; offset++) {
      opts.signal.throwIfAborted();
      const index = (startIndex + offset) % corpora.length;
      const driveId = corpora[index];
      const stream = GOOGLE_DRIVE_STREAM(driveId);
      const remaining = opts.maxCommittedPages === undefined ? undefined : 1;
      const walk = await runSourceStream({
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
            ...(driveId ? { driveId } : {}),
            signal: opts.signal,
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, stream),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
          }),
        signal: opts.signal,
        ...budgetAndBarriers({ ...opts, ...(remaining === undefined ? {} : { maxCommittedPages: remaining }) }),
      });
      batchesProcessed += walk.batchesProcessed;
      contentSeen += walk.seen;
      yielded ||= walk.yielded;
      advanceGoogleDriveCorpus(db, account.id, (index + 1) % corpora.length);
      if (opts.maxCommittedPages !== undefined && batchesProcessed >= opts.maxCommittedPages) {
        if (offset + 1 < corpora.length) yielded = true;
        break;
      }
    }
    if (!yielded) completeGoogleDriveCheck(db, account.id, Date.now());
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

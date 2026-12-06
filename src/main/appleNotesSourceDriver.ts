import type { Db } from '../db';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import {
  appleNotesRepository,
  completeAppleNotesCutover,
  markAppleNotesCutoverError,
  bindAppleNotesStore,
  selectAppleNotesAccounts,
  appleNotesControlGeneration,
} from '../db/apple/appleNotes';
import { getSourceConnection, beginSourceOperation } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { SourceIngestion } from '../index/sourceIngestion';
import { requireSource, type SourceEnvelope } from '../source/contract';
import { defaultNoteStoreOpener } from '../connectors/apple-notes/notestore';
import {
  listNativeAccounts,
  noteStoreBinding,
  noteStoreStamp,
  probeSourceSchema,
  sameNoteStoreStamp,
  type NoteStoreStamp,
} from '../connectors/apple-notes/source-reader';
import {
  AppleNotesSourceConnector,
  APPLE_NOTES_BATCH_BYTES,
  APPLE_NOTES_STREAM,
  type NotesCheckpoint,
} from '../connectors/apple-notes/source-connector';
import { acceptPages, budgetAndBarriers, runExclusive, runStoreWideSources } from '../index/sourceStream';

export interface AppleNotesRunOptions {
  maxCommittedPages?: number;
  path: string;
  activate: boolean;
  controlGeneration: number;
  signal: AbortSignal;
  /**
   * Scheduled checks only (stop-unchanged-source-rewrites D3): skip the walk when every account's last walk completed
   * and the store files are as they were when it began. Boot resume, Connect and Reimport never set it.
   */
  skipWhenUnchanged?: boolean;
  beforeAccept?: (e: SourceEnvelope) => Promise<void>;
  afterAccept?: (e: SourceEnvelope, committed: boolean) => Promise<void>;
}
export function runAppleNotesSource(db: Db, o: AppleNotesRunOptions): Promise<RunBackfillResult> {
  return runExclusive(db, 'apple-notes-store', 'note-import-already-running', async () => {
    const start = Date.now();
    let batchesProcessed = 0,
      contentSeen = 0;
    o.signal.throwIfAborted();
    const controlCurrent = (): void =>
      requireSource(appleNotesControlGeneration(db) === o.controlGeneration, 'stale-note-control');
    controlCurrent();
    if (o.skipWhenUnchanged) {
      const skipped = skipUnchangedStore(db, o.path, start);
      if (skipped) return skipped;
    }
    const binding = noteStoreBinding(o.path);
    const source = defaultNoteStoreOpener(binding.path);
    let nativeAccounts;
    try {
      nativeAccounts = listNativeAccounts(source, probeSourceSchema(source));
    } finally {
      source.close();
    }
    const store = bindAppleNotesStore(db, binding, o.activate);
    const accounts = selectAppleNotesAccounts(
      db,
      store,
      nativeAccounts.map((a) => a.key),
      o.activate,
    );
    const { accountOutcomes, yielded } = await runStoreWideSources({
      accounts,
      signal: o.signal,
      fallbackCode: 'note-import-failed',
      now: Date.now,
      generation: (account) => getSourceConnection(db, account.id).generation,
      failed: (account, code) => {
        markAppleNotesCutoverError(db, account.id, code);
      },
      run: async (account) => {
        controlCurrent();
        const native = nativeAccounts.find((a) => a.key === account.native_key);
        requireSource(native, 'note-account-unavailable');
        const ingest = new SourceIngestion(
          db,
          { 'apple-notes': appleNotesRepository },
          { limits: { records: 200, bytes: APPLE_NOTES_BATCH_BYTES } },
        );
        ingest.recover(account.id);
        let c = getSourceConnection(db, account.id);
        let checkpoint = sourceCheckpoint(db, account.id, APPLE_NOTES_STREAM) as unknown as NotesCheckpoint | null;
        let storeStamp: NoteStoreStamp | undefined;
        if (c.ingestion_status !== 'active' || c.stream_id !== APPLE_NOTES_STREAM || checkpoint?.phase === 'done') {
          // Taken before the walk reads the store, so an edit made during the walk forces the next one.
          storeStamp = noteStoreStamp(binding.path);
          c = beginSourceOperation(db, account.id, APPLE_NOTES_STREAM);
          checkpoint = null;
        }
        const connector = new AppleNotesSourceConnector({
          path: binding.path,
          binding,
          epoch: store.epoch,
          account: native,
          accountId: account.id,
          generation: c.generation,
          operationId: c.ingestion_operation_id!,
          sequence: c.last_sequence,
          checkpoint,
          ...(storeStamp ? { storeStamp } : {}),
          signal: o.signal,
        });
        await connector.initialize({ stateDir: '' });
        const walk = await acceptPages(ingest, connector.backfill(), {
          signal: o.signal,
          ...budgetAndBarriers(o),
          guard: () => {
            controlCurrent();
            const current = noteStoreBinding(binding.path);
            requireSource(
              current.device === binding.device && current.inode === binding.inode,
              'notestore-reimport-required',
            );
          },
        });
        batchesProcessed += walk.batchesProcessed;
        contentSeen += walk.seen;
        if (!walk.yielded) completeAppleNotesCutover(db, account.id, Date.now());
        return { generation: c.generation, yielded: walk.yielded };
      },
    });
    return { batchesProcessed, contentSeen, contactsSeen: 0, durationMs: Date.now() - start, accountOutcomes, yielded };
  });
}

/**
 * A scheduled check of a store unchanged since every account's last complete walk began reads and commits no note
 * (stop-unchanged-source-rewrites D3). It reports each account completed, as a finished walk does, so the check counts
 * as a success. Any account without a done checkpoint stamped with the current store files means a walk (null).
 */
function skipUnchangedStore(db: Db, path: string, start: number): RunBackfillResult | null {
  const stamp = noteStoreStamp(path);
  const store = bindAppleNotesStore(db, noteStoreBinding(path), false);
  const accounts = selectAppleNotesAccounts(db, store, [], false);
  if (accounts.length === 0) return null;
  for (const account of accounts) {
    const c = getSourceConnection(db, account.id);
    const checkpoint = sourceCheckpoint(db, account.id, APPLE_NOTES_STREAM) as unknown as NotesCheckpoint | null;
    if (
      // The last operation reached its terminal batch; one begun and not finished walks.
      c.ingestion_status !== 'completed' ||
      c.stream_id !== APPLE_NOTES_STREAM ||
      checkpoint?.phase !== 'done' ||
      checkpoint.epoch !== store.epoch ||
      checkpoint.accountKey !== account.native_key ||
      !sameNoteStoreStamp(checkpoint.storeStamp, stamp)
    )
      return null;
  }
  const now = Date.now();
  // One commit for the whole skipped check, not one per account.
  const accountOutcomes = db.transaction(() =>
    accounts.map((account) => {
      completeAppleNotesCutover(db, account.id, now);
      const generation = getSourceConnection(db, account.id).generation;
      return { accountId: account.id, generation, state: 'completed' as const, checkedAt: now };
    }),
  )();
  return {
    batchesProcessed: 0,
    contentSeen: 0,
    contactsSeen: 0,
    durationMs: Date.now() - start,
    accountOutcomes,
    yielded: false,
  };
}

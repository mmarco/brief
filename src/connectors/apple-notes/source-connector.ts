import { randomUUID } from 'node:crypto';
import type { Connector, ConnectorInitOptions } from '../types';
import {
  mutationKey,
  requireSource,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
} from '../../source/contract';
import { canonical } from '../../source/fingerprint';
import { defaultNoteStoreOpener, type NoteStoreOpener } from './notestore';
import { mapSourceNote } from './source-mapper';
import {
  listNativeAccounts,
  noteStoreBinding,
  probeSourceSchema,
  sourceHighWatermark,
  sourceNotePage,
  type NativeAccount,
  type NoteStoreStamp,
} from './source-reader';

export const APPLE_NOTES_STREAM = 'apple-notes-source-v1';
/** The byte limit of one Apple Notes envelope, shared with the driver's ingestion limits. */
export const APPLE_NOTES_BATCH_BYTES = 36 * 1024 * 1024;
export interface NotesCheckpoint {
  version: 1;
  phase: 'walk' | 'done';
  epoch: string;
  accountKey: string;
  through: number;
  after: number;
  /**
   * The store files as they were when this walk began (stop-unchanged-source-rewrites D3). Absent on a checkpoint
   * written before the stamp existed, which never lets a scheduled check skip.
   */
  storeStamp?: NoteStoreStamp;
}
export interface AppleNotesSourceOptions {
  path: string;
  binding: { path: string; device: string; inode: string };
  epoch: string;
  account: NativeAccount;
  accountId: string;
  generation: number;
  operationId: string;
  sequence: number;
  checkpoint: NotesCheckpoint | null;
  /** Recorded on a new walk's checkpoint; taken by the driver before the walk reads the store. */
  storeStamp?: NoteStoreStamp;
  signal: AbortSignal;
  open?: NoteStoreOpener;
  /** The most one envelope may hold; a read page over it is split in halves. Defaults to `APPLE_NOTES_BATCH_BYTES`. */
  maxBatchBytes?: number;
}

/**
 * Splits a read page where a note identifier repeats, so no envelope carries one native key twice (ingestion refuses
 * that). Notes identifiers are unique per account, so a page is normally one run.
 */
function distinctKeyRuns<T extends { mutation: SourceMutation }>(notes: T[]): T[][] {
  const runs: T[][] = [];
  let run: T[] = [];
  let keys = new Set<string>();
  for (const note of notes) {
    const key = mutationKey(note.mutation);
    if (keys.has(key)) {
      runs.push(run);
      run = [];
      keys = new Set();
    }
    run.push(note);
    keys.add(key);
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

function assertBinding(binding: AppleNotesSourceOptions['binding']): void {
  const actual = noteStoreBinding(binding.path);
  requireSource(
    actual.path === binding.path && actual.device === binding.device && actual.inode === binding.inode,
    'notestore-reimport-required',
  );
}

/** Emits bounded, committed batches. An absent row cannot authorize deletion. */
export class AppleNotesSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'apple-notes';
  readonly source = 'apple-notes' as const;
  readonly defaultContext = 'personal' as const;
  constructor(private readonly options: AppleNotesSourceOptions) {}

  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    assertBinding(this.options.binding);
    const db = (this.options.open ?? defaultNoteStoreOpener)(this.options.path);
    try {
      const entities = probeSourceSchema(db);
      requireSource(
        listNativeAccounts(db, entities).some(
          (a) => a.rowId === this.options.account.rowId && a.key === this.options.account.key,
        ),
        'note-account-unavailable',
      );
    } finally {
      db.close();
    }
  }
  async *watch(): AsyncIterable<SourceEnvelope> {
    throw new Error('Apple Notes continuous watch belongs to increment 11');
  }
  async *backfill(): AsyncIterable<SourceEnvelope> {
    const o = this.options;
    assertBinding(o.binding);
    const db = (o.open ?? defaultNoteStoreOpener)(o.path);
    let sequence = o.sequence;
    try {
      const entities = probeSourceSchema(db);
      requireSource(
        listNativeAccounts(db, entities).some((a) => a.rowId === o.account.rowId && a.key === o.account.key),
        'note-account-unavailable',
      );
      const saved = o.checkpoint;
      requireSource(
        !saved || (saved.version === 1 && saved.epoch === o.epoch && saved.accountKey === o.account.key),
        'note-checkpoint-binding-changed',
      );
      let checkpoint: NotesCheckpoint =
        saved && saved.phase === 'walk'
          ? saved
          : {
              version: 1,
              phase: 'walk',
              epoch: o.epoch,
              accountKey: o.account.key,
              through: sourceHighWatermark(db, entities),
              after: 0,
              ...(o.storeStamp ? { storeStamp: o.storeStamp } : {}),
            };
      const draft = (at: NotesCheckpoint, mutations: SourceMutation[], terminal: boolean): SourceEnvelope => ({
        contractVersion: 1,
        source: 'apple-notes',
        accountId: o.accountId,
        streamId: APPLE_NOTES_STREAM,
        ingestionOperationId: o.operationId,
        generation: o.generation,
        batchId: randomUUID(),
        sequence: sequence + 1,
        checkpoint: at as unknown as JsonValue,
        type: 'batch',
        terminal,
        mutations,
      });
      /** Builds the next envelope and takes its sequence number. */
      const emit = (mutations: SourceMutation[], terminal: boolean): SourceEnvelope => {
        const e = draft(checkpoint, mutations, terminal);
        sequence++;
        return e;
      };
      type Note = { rowId: number; mutation: SourceMutation };
      const maxBytes = o.maxBatchBytes ?? APPLE_NOTES_BATCH_BYTES;
      // A run of notes as envelopes: the whole run, or halves of it until each fits the byte limit. A single note is
      // never split, whatever its size.
      const fit = (run: Note[]): Note[][] => {
        const at = { ...checkpoint, after: run[run.length - 1]!.rowId };
        const mutations = run.map((n) => n.mutation);
        if (run.length === 1 || Buffer.byteLength(canonical(draft(at, mutations, false))) <= maxBytes) return [run];
        const half = Math.ceil(run.length / 2);
        return [...fit(run.slice(0, half)), ...fit(run.slice(half))];
      };
      while (checkpoint.phase === 'walk') {
        o.signal.throwIfAborted();
        assertBinding(o.binding);
        const rows = sourceNotePage(db, o.account, checkpoint.after, checkpoint.through, 20, entities);
        if (rows.length === 0) {
          checkpoint = { ...checkpoint, phase: 'done' };
          yield emit([], true);
          break;
        }
        // One envelope per read page (stop-unchanged-source-rewrites D3), so a page is one committed transaction with
        // one receipt and one checkpoint. Its `after` is the page's last row, so resume and replay stay exact.
        const notes = rows.map((row) => ({ rowId: row.rowId, mutation: mapSourceNote(row, o.epoch) }));
        for (const run of distinctKeyRuns(notes).flatMap(fit)) {
          o.signal.throwIfAborted();
          assertBinding(o.binding);
          checkpoint = { ...checkpoint, after: run[run.length - 1]!.rowId };
          yield emit(
            run.map((n) => n.mutation),
            false,
          );
        }
      }
    } finally {
      db.close();
    }
  }
}

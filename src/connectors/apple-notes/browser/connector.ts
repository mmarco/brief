/**
 * The iCloud Notes walk (add-browser-session-sources task 11.4, source-sync "Apple Notes bounded committed progress and
 * deletion authority"). It reads the `Notes` zone's changes after the committed sync token, page by page, and commits
 * 1 page at a time with the token after it. The first walk starts with no token and reads every record; each later
 * walk reads only what changed.
 *
 * Deletion authority: only the zone sync's own proof removes a held note, a record that the sync gives as deleted, or a
 * note moved to Recently Deleted. A note that a page does not name stays held: absence is never evidence.
 *
 * Item faults (make-source-imports-resilient 14.2, D6): a note that the client gives as `unreadable` is set aside, and
 * its page commits with the token after it, so the same record does not stop every run. The run's tally counts the
 * notes of all pages: many notes of another form pause this reader, and 5 dead note bodies in a row end the run as an
 * iCloud outage. At the start of a run the due set-aside notes are read again by record lookup.
 */
import { createHash, randomUUID } from 'node:crypto';
import { observeSourceRead } from '../../../shared/node/sourceReadTrace';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import { canonical } from '../../../source/fingerprint';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../../source/itemErrors';
import { ItemFaultTally, readEach } from '../../shared/itemGuard';
import {
  mutationKey,
  requireSource,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
  type SourcePayloads,
} from '../../../source/contract';
import { decodeNoteBody } from '../notedata';
import type { IcloudNoteChange, IcloudNotesReads } from '../source-client';

export const ICLOUD_NOTES_STREAM = 'apple-notes-icloud-v1';
/** The byte limit of one Apple Notes envelope, shared with the driver's ingestion limits. */
export const APPLE_NOTES_BATCH_BYTES = 36 * 1024 * 1024;
/** The iCloud Notes app. */
export const ICLOUD_NOTES_LINK = 'https://www.icloud.com/notes/';
/** The due set-aside notes that 1 run reads again, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
/**
 * The guard's own wait before it reads a note again. Each call of the iCloud session already waits for the account's
 * pacer, so the retry stays inside the account's pace with no wait of its own.
 */
const GUARD_PACER: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

type Restored = Array<{ kind: SetAsideKind; key: string }>;

/**
 * The open-in-source link of a note: the address that the iCloud Notes app writes when a note is selected (probe of
 * 2026-12-08, `docs/validation/browser-session-sources.md`). The token is base64 of the database, the zone, the owner
 * and the note's record name. The first 3 parts are the same for every note of the account's own Notes zone.
 */
export function icloudNoteLink(recordName: string): string {
  const token = Buffer.from(`Private::Notes::currentUser::${recordName}`, 'utf8').toString('base64');
  return `${ICLOUD_NOTES_LINK}note/${token}`;
}

export interface IcloudNotesCheckpoint {
  version: 1;
  kind: 'icloud';
  phase: 'walk' | 'done';
  epoch: string;
  accountKey: string;
  /** The zone sync token after the last committed page; null before the first page of a full walk. */
  syncToken: string | null;
  /** The folders seen so far, by key. */
  folders: Record<string, { name: string | null; parentKey: string | null }>;
}

export interface IcloudNotesPorts {
  progress(): { checkpoint: unknown; sequence: number };
  /** The keys of `keys` that the account holds as live records. */
  held(keys: readonly string[]): Set<string>;
  /** The set-aside items whose next try is due, oldest first (`setAsidePorts`, make-source-imports-resilient D6). */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
}

export interface IcloudNotesConnectorOptions {
  client: IcloudNotesReads;
  ports: IcloudNotesPorts;
  accountId: string;
  generation: number;
  operationId: string;
  epoch: string;
  /** The Apple Account's address: the `accountKey` of every payload. */
  accountKey: string;
  signal: AbortSignal;
  maxBatchBytes?: number;
}

/** A digest of the checkpoint before a page: the `page:` key of a record with no name names its page with it. */
function pageKeyOf(cp: IcloudNotesCheckpoint): string {
  return createHash('sha256').update(canonical(cp)).digest('hex').slice(0, 16);
}

function validCheckpoint(value: unknown, o: IcloudNotesConnectorOptions): IcloudNotesCheckpoint | null {
  const c = value as Partial<IcloudNotesCheckpoint> | null;
  if (!c || c.version !== 1 || c.kind !== 'icloud') return null;
  if (c.epoch !== o.epoch || c.accountKey !== o.accountKey) return null;
  return c as IcloudNotesCheckpoint;
}

export class IcloudNotesSourceConnector {
  readonly id = 'apple-notes';
  readonly source = 'apple-notes' as const;
  constructor(private readonly o: IcloudNotesConnectorOptions) {}

  async initialize(): Promise<void> {
    const address = await this.o.client.account();
    requireSource(address === this.o.accountKey, 'note-account-unavailable');
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const o = this.o;
    const progress = o.ports.progress();
    let sequence = progress.sequence;
    const saved = validCheckpoint(progress.checkpoint, o);
    let checkpoint: IcloudNotesCheckpoint = saved
      ? { ...saved, phase: 'walk' }
      : {
          version: 1,
          kind: 'icloud',
          phase: 'walk',
          epoch: o.epoch,
          accountKey: o.accountKey,
          syncToken: null,
          folders: {},
        };
    /** The next envelope, without taking its sequence number. */
    const draft = (
      mutations: SourceMutation[],
      terminal: boolean,
      at = checkpoint,
      items: { setAside?: SetAsideItem[]; restored?: Restored } = {},
    ): SourceEnvelope => ({
      contractVersion: 1,
      source: 'apple-notes',
      accountId: o.accountId,
      streamId: ICLOUD_NOTES_STREAM,
      ingestionOperationId: o.operationId,
      generation: o.generation,
      batchId: randomUUID(),
      sequence: sequence + 1,
      checkpoint: at as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
      ...(items.setAside?.length ? { setAside: items.setAside } : {}),
      ...(items.restored?.length ? { restored: items.restored } : {}),
    });
    const emit = (
      mutations: SourceMutation[],
      terminal: boolean,
      at = checkpoint,
      items: { setAside?: SetAsideItem[]; restored?: Restored } = {},
    ): SourceEnvelope => {
      const e = draft(mutations, terminal, at, items);
      sequence++;
      return e;
    };
    // The first envelope restates where the walk starts.
    yield emit([], false);
    const maxBytes = o.maxBatchBytes ?? APPLE_NOTES_BATCH_BYTES;
    // 1 tally for the run: many bad notes of all pages together mean a changed app or an outage (D2).
    const tally = new ItemFaultTally();
    // Before new work, read again the notes that earlier runs set aside and that are due (D6).
    const due = (o.ports.dueSetAside?.(SET_ASIDE_RETRIES) ?? []).filter((item) => item.kind === 'note');
    if (due.length > 0) {
      const retried = await this.retry(due, tally, checkpoint);
      checkpoint = { ...checkpoint, folders: retried.folders };
      // The token does not move: every part commits at the same checkpoint, and the last part carries the list.
      const parts = this.split(retried.mutations, maxBytes, (m) => draft(m, false));
      for (let i = 0; i < parts.length - 1; i++) yield emit(parts[i]!, false);
      yield emit(parts[parts.length - 1] ?? [], false, checkpoint, retried);
    }
    for (;;) {
      o.signal.throwIfAborted();
      const page = await o.client.changes(checkpoint.syncToken);
      if ('expired' in page) {
        // The provider no longer knows the token: read every record again. Held notes stay until a proof removes them.
        requireSource(checkpoint.syncToken !== null, 'icloud-notes-sync-reset-loop');
        checkpoint = { ...checkpoint, syncToken: null };
        continue;
      }
      // No records, the same token and more to come: the next call gives the same page, and the walk never ends.
      if (page.moreComing && page.changes.length === 0 && page.syncToken === checkpoint.syncToken)
        throw new BrowserNeedsUpdateError('icloud.notes.changes');
      observeSourceRead('icloud.notes.changes');
      const setAside = this.unreadable(page.changes, tally, pageKeyOf(checkpoint));
      const folders = await this.withFolders(page.changes, checkpoint.folders);
      const removed = page.changes.flatMap((c) => (c.kind === 'removed' ? [c.key] : []));
      const held = removed.length > 0 ? o.ports.held(removed) : new Set<string>();
      // The last change of a key wins inside a page.
      const byKey = new Map<string, SourceMutation>();
      for (const change of page.changes) {
        const mutation = this.mutationOf(change, folders, held);
        if (!mutation) continue;
        const key = mutationKey(mutation);
        byKey.delete(key);
        byKey.set(key, mutation);
      }
      const done = !page.moreComing;
      const next: IcloudNotesCheckpoint = {
        ...checkpoint,
        folders,
        syncToken: page.syncToken,
        phase: done ? 'done' : 'walk',
      };
      // A page over the byte limit is split. Every part but the last keeps the earlier token, so a stop between
      // parts reads the page again.
      const parts = this.split([...byKey.values()], maxBytes, (m) => draft(m, false, next));
      for (let i = 0; i < parts.length - 1; i++) yield emit(parts[i]!, false, { ...checkpoint, folders });
      checkpoint = next;
      // The set-aside notes commit with the token after the page.
      yield emit(parts[parts.length - 1] ?? [], done, checkpoint, { setAside });
      if (done) return;
    }
  }

  /**
   * The set-aside entries of the `unreadable` changes of 1 page, counted in the run's tally in the page's order. Throws
   * when the tally sees a changed app or an outage: nothing of the page commits and nothing is set aside.
   */
  private unreadable(changes: readonly IcloudNoteChange[], tally: ItemFaultTally, pageKey: string): SetAsideItem[] {
    tally.read('note', changes.filter((c) => c.kind === 'note' || c.kind === 'unreadable').length);
    const setAside: SetAsideItem[] = [];
    changes.forEach((change, index) => {
      if (change.kind === 'note') tally.passed();
      if (change.kind !== 'unreadable') return;
      // A record with no name: its digest when iCloud gave the raw record, which is the same at each run (review S5).
      const key = change.key ?? (change.digest ? `page:notes:${change.digest}` : `page:${pageKey}:${index}`);
      setAside.push({ kind: 'note', key, code: change.code });
      tally.failed('note', change.code, key);
      tally.check();
    });
    tally.check();
    return setAside;
  }

  /** The folders of the checkpoint with the folders of `changes`, and the folders that their notes name, looked up. */
  private async withFolders(
    changes: readonly IcloudNoteChange[],
    known: IcloudNotesCheckpoint['folders'],
  ): Promise<IcloudNotesCheckpoint['folders']> {
    const folders = { ...known };
    for (const change of changes)
      if (change.kind === 'folder') folders[change.key] = { name: change.name, parentKey: change.parentKey };
    const missing = [
      ...new Set(
        changes.flatMap((c) => (c.kind === 'note' && c.folderKey && !(c.folderKey in folders) ? [c.folderKey] : [])),
      ),
    ];
    for (const folder of await this.o.client.folders(missing))
      folders[folder.key] = { name: folder.name, parentKey: folder.parentKey };
    for (const key of missing) folders[key] ??= { name: null, parentKey: null };
    return folders;
  }

  /**
   * Reads the due set-aside notes again with the retry unit of D6: a record lookup of each note. A note that reads
   * gives its mutation and a `restored` entry. A note that fails twice is set aside again, which moves its next try. A
   * key that iCloud no longer finds leaves the list with no mutation: absence is never evidence, so the retry deletes
   * nothing.
   */
  private async retry(
    due: ReadonlyArray<SetAsideItem>,
    tally: ItemFaultTally,
    checkpoint: IcloudNotesCheckpoint,
  ): Promise<{
    mutations: SourceMutation[];
    setAside: SetAsideItem[];
    restored: Restored;
    folders: IcloudNotesCheckpoint['folders'];
  }> {
    const o = this.o;
    tally.read('note', due.length);
    const read = await readEach(
      due,
      async (item) => {
        const changes = await o.client.records([item.key]);
        const failed = changes.find((c) => c.kind === 'unreadable');
        if (failed?.kind === 'unreadable') throw new SourceItemError(failed.code, 'note', item.key);
        return changes.find((c) => c.key === item.key) ?? null;
      },
      { tally, pacer: GUARD_PACER, signal: o.signal, pageKey: pageKeyOf(checkpoint) },
    );
    tally.check();
    const changes = read.results.flatMap((r) => (r.value ? [r.value] : []));
    const folders = await this.withFolders(changes, checkpoint.folders);
    const mutations = changes.flatMap((change) => {
      const mutation = change.kind === 'note' ? this.mutationOf(change, folders, new Set()) : null;
      return mutation ? [mutation] : [];
    });
    return {
      mutations,
      setAside: read.setAside,
      restored: read.results.map((r) => ({ kind: r.item.kind, key: r.item.key })),
      folders,
    };
  }

  private mutationOf(
    change: IcloudNoteChange,
    folders: IcloudNotesCheckpoint['folders'],
    held: Set<string>,
  ): SourceMutation | null {
    if (change.kind === 'removed') return held.has(change.key) ? { type: 'delete', nativeKey: change.key } : null;
    if (change.kind !== 'note') return null;
    // Recently Deleted: the provider's own proof that the note left its folders.
    if (change.deleted) return { type: 'delete', nativeKey: change.key };
    const decoded = change.locked ? { text: '', status: 'encrypted' as const } : decodeNoteBody(change.body);
    const snippet = change.snippet ?? '';
    const bodyStatus = decoded.status === 'source-empty' && snippet.trim().length > 0 ? 'partial' : decoded.status;
    const folder = change.folderKey ? folders[change.folderKey] : undefined;
    const payload: SourcePayloads['apple-notes'] = {
      source: 'apple-notes',
      nativeKey: change.key,
      storeEpoch: this.o.epoch,
      accountKey: this.o.accountKey,
      folderKey: change.folderKey,
      folderName: change.folderKey ? (folder?.name ?? null) : null,
      folderParentKey: change.folderKey ? (folder?.parentKey ?? null) : null,
      createdAt: change.createdAt,
      modifiedAt: change.modifiedAt,
      timestamp: change.modifiedAt ?? change.createdAt,
      pinned: false,
      context: 'personal',
      title: change.title,
      body: decoded.text,
      bodyFormat: 'text',
      bodyStatus,
      preview: snippet,
      deepLink: icloudNoteLink(change.key),
    };
    return { type: 'upsert', payload };
  }

  /** The mutations in parts whose envelope fits `maxBytes`; a single mutation is never split. */
  private split(
    mutations: SourceMutation[],
    maxBytes: number,
    draft: (m: SourceMutation[]) => SourceEnvelope,
  ): SourceMutation[][] {
    if (mutations.length <= 1 || Buffer.byteLength(canonical(draft(mutations))) <= maxBytes) return [mutations];
    const half = Math.ceil(mutations.length / 2);
    return [
      ...this.split(mutations.slice(0, half), maxBytes, draft),
      ...this.split(mutations.slice(half), maxBytes, draft),
    ];
  }
}

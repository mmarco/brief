/**
 * A resumable Drive corpus: pages commit before the next request, and absence never deletes.
 *
 * Item resilience (make-source-imports-resilient 7.3, 7.4, D6, D7):
 *
 * - 1 file entry or 1 change of another form, and a change with no file id, is set aside as 1 file, and the other
 *   entries of its page are stored. The run's tally stops the account when many of them have another form.
 * - The read of a removed file goes through the item guard: a read that Google does not answer after the retries sets
 *   the file aside, and the change page commits. 5 in a row end the run as `google-drive-unavailable`.
 * - A shared drive whose lists Google refuses (403 that is not a quota, or 404) or does not answer is a failure of that
 *   drive (`SourceItemError` of kind `drive`). The driver sets it aside and goes to the next corpus.
 * - Retry: the connector that `dueSetAside` is given to reads the due files by id before new work. A file that Google
 *   no longer gives or refuses goes into the access-lost path that a removal takes; the retry itself deletes nothing.
 *   The driver retries a due shared drive by its walk.
 */
import { createHash } from 'node:crypto';
import { canonical } from '../../source/fingerprint';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../source/contract';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import { BrowserNeedsUpdateError } from '../../shared/node/browser-session/errors';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { ItemFaultTally, readEach } from '../shared/itemGuard';
import type { Connector, ConnectorInitOptions, BackfillOptions } from '../types';
import {
  GoogleDriveError,
  type DriveChangePage,
  type DriveFile,
  type DriveFilePage,
  type DriveListFault,
  type GoogleDriveSourceClient,
} from './source-client';
import { mapDriveFile } from './source-mapper';

export const GOOGLE_DRIVE_STREAM = (driveId?: string): string =>
  driveId ? `google-drive-v1:${driveId}` : 'google-drive-v1:user';
interface DriveCheckpoint {
  version: 1;
  phase: 'scan' | 'changes' | 'complete';
  startToken: string;
  pageToken: string | null;
  changeToken: string | null;
}
export function parseDriveCheckpoint(value: JsonValue): DriveCheckpoint | null {
  if (value === null) return null;
  requireSource(
    value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      value.version === 1 &&
      (value.phase === 'scan' || value.phase === 'changes' || value.phase === 'complete') &&
      typeof value.startToken === 'string' &&
      value.startToken.length > 0 &&
      (value.pageToken === null || typeof value.pageToken === 'string') &&
      (value.changeToken === null || typeof value.changeToken === 'string'),
    'invalid-google-drive-checkpoint',
  );
  return value as unknown as DriveCheckpoint;
}
export interface DriveConnectorOptions {
  client: Pick<GoogleDriveSourceClient, 'listFiles' | 'listChanges' | 'startPageToken' | 'getFile'>;
  accountId: string;
  generation: number;
  operationId: string;
  driveId?: string;
  signal?: AbortSignal;
  progress(): { checkpoint: JsonValue; sequence: number };
  /** The run's tally, which the driver shares between the corpora of 1 run (D2). Default: a tally of this corpus. */
  tally?: ItemFaultTally;
  /**
   * The set-aside items whose next try is due, oldest first (`setAsidePorts`, D6). The driver gives it to the My Drive
   * corpus of a run, which reads the due files again before its own work.
   */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
}

/** The due set-aside items that 1 run reads again, as `SET_ASIDE_RETRY_LIMIT` (D6). */
const SET_ASIDE_RETRIES = 20;
const FILE_UNREADABLE = 'google-drive-file-unreadable';
/**
 * The guard's own wait before it reads a file again. Each read of the browser client already waits for the account's
 * pacer, so the retry stays inside the account's pace with no wait of its own.
 */
const GUARD_PACER: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

/** A digest of the checkpoint before a page: the `page:` key of an entry with no id names its page with it. */
function pageKeyOf(cp: DriveCheckpoint): string {
  return createHash('sha256').update(canonical(cp)).digest('hex').slice(0, 16);
}

/**
 * The failure of 1 shared drive that a Drive error of its lists means, or null for an error that is not of that drive.
 * A quota 403 is `rate-limited` (the client), so it is never a denial here.
 */
export function driveFailure(error: unknown, driveId: string): SourceItemError | null {
  if (!(error instanceof GoogleDriveError)) return null;
  if (error.code === 'permission-denied' || error.code === 'not-found')
    return new SourceItemError('google-drive-drive-denied', 'drive', driveId);
  if (error.code === 'unavailable') return new SourceItemError('google-drive-drive-unavailable', 'drive', driveId);
  return null;
}

export class GoogleDriveSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'google-drive';
  readonly source = 'google-drive' as const;
  readonly defaultContext = 'ambiguous' as const;
  private cancelled = false;
  private readonly tally: ItemFaultTally;
  constructor(private readonly opts: DriveConnectorOptions) {
    this.tally = opts.tally ?? new ItemFaultTally();
  }
  async initialize(_options: ConnectorInitOptions): Promise<void> {
    this.check();
  }
  cancel(): void {
    this.cancelled = true;
  }
  private check(): void {
    this.opts.signal?.throwIfAborted();
    requireSource(!this.cancelled, 'google-drive-cancelled');
  }
  private emit(
    cp: DriveCheckpoint,
    mutations: SourceMutation[],
    terminal: boolean,
    items: { setAside?: readonly SetAsideItem[]; restored?: ReadonlyArray<{ kind: SetAsideKind; key: string }> } = {},
  ): SourceEnvelope {
    const sequence = this.opts.progress().sequence + 1;
    const setAside = items.setAside ?? [];
    const restored = items.restored ?? [];
    const envelope: SourceEnvelope = {
      contractVersion: 1,
      source: 'google-drive',
      accountId: this.opts.accountId,
      streamId: GOOGLE_DRIVE_STREAM(this.opts.driveId),
      ingestionOperationId: this.opts.operationId,
      generation: this.opts.generation,
      batchId: `page-${sequence}`,
      sequence,
      checkpoint: structuredClone(cp) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
      ...(setAside.length > 0 ? { setAside: [...setAside] } : {}),
      ...(restored.length > 0 ? { restored: [...restored] } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(envelope)) > 16 * 1024 * 1024) throw new GoogleDriveError('too-large');
    return envelope;
  }
  private committed(cp: DriveCheckpoint): void {
    const actual = parseDriveCheckpoint(this.opts.progress().checkpoint);
    requireSource(actual && canonical(actual) === canonical(cp), 'google-drive-uncommitted-delivery');
  }
  private upsert(file: DriveFile): SourceMutation {
    // Parent IDs are durable; names resolve from current folder rows at read
    // time, independent of provider page order and later folder renames.
    return { type: 'upsert', payload: mapDriveFile(file) };
  }
  /** A read of this corpus's lists. For a shared drive, a failure of the drive is a `SourceItemError` of kind `drive`. */
  private async corpusRead<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      const failure = this.opts.driveId ? driveFailure(error, this.opts.driveId) : null;
      throw failure ?? error;
    }
  }
  /**
   * The entries of another form of 1 page, as set-aside files. `read` is the count of the page's good entries. Every
   * entry of the page, good and bad, counts as 1 read first, and then each bad entry counts as 1 form fault, so the
   * quarter rule compares the bad entries with the whole page. Many of them stop the account as a changed page. An entry
   * with no id gets a `page:` key from its corpus and the digest of its stable fields, the same at each read of it
   * (review S5).
   */
  private listFaults(read: number, bad: readonly DriveListFault[] | undefined): SetAsideItem[] {
    const entries = bad ?? [];
    this.tally.read('file', read + entries.length);
    const corpus = this.opts.driveId ?? 'user';
    const out = entries.map((key): SetAsideItem => {
      this.tally.failed(
        'file',
        FILE_UNREADABLE,
        typeof key === 'string' ? key : `page:google-drive:${corpus}:${key.digest}`,
      );
      return {
        kind: 'file',
        key: typeof key === 'string' ? key : `page:google-drive:${corpus}:${key.digest}`,
        code: FILE_UNREADABLE,
      };
    });
    this.tally.check();
    return out;
  }
  /**
   * The mutation of a file read by id: an upsert, or access lost for a trashed file, a file that Google no longer
   * gives, or a file that it refuses after the account's list succeeded (complete-uat-ws05-search-drive D4, REV-28).
   * A read that Google does not answer is a fault of this file. An answer of another form for this 1 file (it does not
   * parse, or it names another id) is a fault of this file too (review M2): the tally stops the account when many
   * files fail so. Any other failure (an expired login, a rate limit) ends the run and records nothing.
   */
  private async readFile(fileId: string): Promise<SourceMutation> {
    try {
      const file = await this.opts.client.getFile(fileId);
      // Trashed: unreachable through Drive's lists, like a removal. The repository decides by ownership.
      return file.trashed ? { type: 'access-lost', nativeKey: fileId } : this.upsert(file);
    } catch (error) {
      if (error instanceof GoogleDriveError && (error.code === 'not-found' || error.code === 'permission-denied'))
        return { type: 'access-lost', nativeKey: fileId };
      if (error instanceof GoogleDriveError && error.code === 'unavailable')
        throw new SourceItemError('google-drive-file-unavailable', 'file', fileId);
      // `gdrive.file` is the browser client's label of the read of 1 file by id. Main's live reads of a file keep
      // `BrowserNeedsUpdateError`: only this source read makes it a fault of the file.
      if (error instanceof BrowserNeedsUpdateError && error.where === 'gdrive.file')
        throw new SourceItemError(FILE_UNREADABLE, 'file', fileId);
      throw error;
    }
  }
  /**
   * Reads again the due set-aside files by id (D6). A pass gives the mutation and a `restored` entry: an upsert, or
   * access lost for a file that Google no longer gives. A failure sets the file aside again, which moves its next try.
   */
  private async retry(cp: DriveCheckpoint): Promise<SourceEnvelope | null> {
    const files = (this.opts.dueSetAside?.(SET_ASIDE_RETRIES) ?? [])
      .filter((item) => item.kind === 'file')
      .map((item) => item.key);
    if (files.length === 0) return null;
    this.tally.read('file', files.length);
    const read = await readEach(files, (fileId) => this.readFile(fileId), {
      tally: this.tally,
      pacer: GUARD_PACER,
      ...(this.opts.signal ? { signal: this.opts.signal } : {}),
      pageKey: pageKeyOf(cp),
    });
    return this.emit(
      cp,
      read.results.map((r) => r.value),
      false,
      { setAside: read.setAside, restored: read.results.map((r) => ({ kind: 'file' as const, key: r.item })) },
    );
  }
  async *backfill(_options?: BackfillOptions): AsyncIterable<SourceEnvelope> {
    let cp = parseDriveCheckpoint(this.opts.progress().checkpoint);
    if (!cp) {
      cp = {
        version: 1,
        phase: 'scan',
        startToken: await this.corpusRead(() => this.opts.client.startPageToken(this.opts.driveId)),
        pageToken: null,
        changeToken: null,
      };
      yield this.emit(cp, [], false);
      this.committed(cp);
    }
    // Before new work, the due set-aside items (D6).
    const retried = await this.retry(cp);
    if (retried) {
      yield retried;
      this.committed(cp);
    }
    let restarted = false;
    for (;;) {
      this.check();
      const pageKey = pageKeyOf(cp);
      if (cp.phase === 'scan') {
        let page: DriveFilePage;
        const listToken: string | null = cp.pageToken;
        try {
          page = await this.corpusRead(() =>
            this.opts.client.listFiles({
              corpus: this.opts.driveId ? 'drive' : 'user',
              ...(this.opts.driveId ? { driveId: this.opts.driveId } : {}),
              ...(listToken ? { pageToken: listToken } : {}),
              q: 'trashed = false',
            }),
          );
        } catch (error) {
          if (!(error instanceof GoogleDriveError) || error.code !== 'page-expired' || restarted) throw error;
          restarted = true;
          cp = {
            version: 1,
            phase: 'scan',
            startToken: await this.corpusRead(() => this.opts.client.startPageToken(this.opts.driveId)),
            pageToken: null,
            changeToken: null,
          };
          yield this.emit(cp, [], false);
          this.committed(cp);
          continue;
        }
        if (page.incompleteSearch) throw new GoogleDriveError('unavailable');
        const setAside = this.listFaults(page.files.length, page.bad);
        const mutations = page.files.map((file) => this.upsert(file));
        if (page.nextPageToken) {
          requireSource(page.nextPageToken !== cp.pageToken, 'google-drive-page-stalled');
          cp = { ...cp, pageToken: page.nextPageToken };
          yield this.emit(cp, mutations, false, { setAside });
          this.committed(cp);
        } else {
          cp = { ...cp, phase: 'changes', pageToken: null };
          yield this.emit(cp, mutations, false, { setAside });
          this.committed(cp);
        }
        continue;
      }
      const pageToken: string = cp.pageToken ?? cp.changeToken ?? cp.startToken;
      let page: DriveChangePage;
      try {
        page = await this.corpusRead(() => this.opts.client.listChanges(pageToken, this.opts.driveId));
      } catch (error) {
        if (!(error instanceof GoogleDriveError) || error.code !== 'page-expired' || restarted) throw error;
        restarted = true;
        cp = {
          version: 1,
          phase: 'scan',
          startToken: await this.corpusRead(() => this.opts.client.startPageToken(this.opts.driveId)),
          pageToken: null,
          changeToken: null,
        };
        yield this.emit(cp, [], false);
        this.committed(cp);
        continue;
      }
      // Every change of the page counts as 1 read before its bad entries count as failures (review M1).
      const setAside = this.listFaults(page.changes.length, page.bad);
      // A removal or a trash is read again by id: a user-corpus removal can still be reachable through a shared drive.
      // The reads go through the item guard, so 1 file that Google does not answer is set aside and the page commits.
      const removals = page.changes.flatMap((change, index) =>
        change.removed || change.file?.trashed === true ? [index] : [],
      );
      const read = await readEach(removals, (index) => this.readFile(page.changes[index]!.fileId), {
        tally: this.tally,
        pacer: GUARD_PACER,
        ...(this.opts.signal ? { signal: this.opts.signal } : {}),
        pageKey,
      });
      setAside.push(...read.setAside);
      const readMutations = new Map(read.results.map((r) => [r.item, r.value]));
      const mutations: SourceMutation[] = [];
      page.changes.forEach((change, index) => {
        this.check();
        const removal = readMutations.get(index);
        if (removal) mutations.push(removal);
        else if (!change.removed && change.file && change.file.trashed !== true)
          mutations.push(this.upsert(change.file));
      });
      if (page.nextPageToken) {
        requireSource(page.nextPageToken !== pageToken, 'google-drive-page-stalled');
        cp = { ...cp, phase: 'changes', pageToken: page.nextPageToken };
        yield this.emit(cp, mutations, false, { setAside });
        this.committed(cp);
        continue;
      }
      requireSource(page.newStartPageToken, 'google-drive-missing-start-token');
      cp = {
        ...cp,
        phase: 'complete',
        pageToken: null,
        changeToken: page.newStartPageToken,
        startToken: page.newStartPageToken,
      };
      yield this.emit(cp, mutations, true, { setAside });
      return;
    }
  }
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}

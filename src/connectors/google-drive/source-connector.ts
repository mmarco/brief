/** A resumable Drive corpus: pages commit before the next request, and absence never deletes. */
import { canonical } from '../../source/fingerprint';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../source/contract';
import type { Connector, ConnectorInitOptions, BackfillOptions } from '../types';
import { GoogleDriveError, type DriveFile, type GoogleDriveClient } from './api-client';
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
  client: Pick<GoogleDriveClient, 'listFiles' | 'listChanges' | 'startPageToken' | 'getFile'>;
  accountId: string;
  generation: number;
  operationId: string;
  driveId?: string;
  signal?: AbortSignal;
  progress(): { checkpoint: JsonValue; sequence: number };
}
export class GoogleDriveSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'google-drive';
  readonly source = 'google-drive' as const;
  readonly defaultContext = 'ambiguous' as const;
  private cancelled = false;
  constructor(private readonly opts: DriveConnectorOptions) {}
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
  private emit(cp: DriveCheckpoint, mutations: SourceMutation[], terminal: boolean): SourceEnvelope {
    const sequence = this.opts.progress().sequence + 1;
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
  async *backfill(_options?: BackfillOptions): AsyncIterable<SourceEnvelope> {
    let cp = parseDriveCheckpoint(this.opts.progress().checkpoint);
    if (!cp) {
      cp = {
        version: 1,
        phase: 'scan',
        startToken: await this.opts.client.startPageToken(this.opts.driveId),
        pageToken: null,
        changeToken: null,
      };
      yield this.emit(cp, [], false);
      this.committed(cp);
    }
    let restarted = false;
    for (;;) {
      this.check();
      if (cp.phase === 'scan') {
        let page;
        try {
          page = await this.opts.client.listFiles({
            corpus: this.opts.driveId ? 'drive' : 'user',
            ...(this.opts.driveId ? { driveId: this.opts.driveId } : {}),
            ...(cp.pageToken ? { pageToken: cp.pageToken } : {}),
            q: 'trashed = false',
          });
        } catch (error) {
          if (!(error instanceof GoogleDriveError) || error.code !== 'page-expired' || restarted) throw error;
          restarted = true;
          cp = {
            version: 1,
            phase: 'scan',
            startToken: await this.opts.client.startPageToken(this.opts.driveId),
            pageToken: null,
            changeToken: null,
          };
          yield this.emit(cp, [], false);
          this.committed(cp);
          continue;
        }
        if (page.incompleteSearch) throw new GoogleDriveError('unavailable');
        const mutations = page.files.map((file) => this.upsert(file));
        if (page.nextPageToken) {
          requireSource(page.nextPageToken !== cp.pageToken, 'google-drive-page-stalled');
          cp = { ...cp, pageToken: page.nextPageToken };
          yield this.emit(cp, mutations, false);
          this.committed(cp);
        } else {
          cp = { ...cp, phase: 'changes', pageToken: null };
          yield this.emit(cp, mutations, false);
          this.committed(cp);
        }
        continue;
      }
      const pageToken: string = cp.pageToken ?? cp.changeToken ?? cp.startToken;
      let page;
      try {
        page = await this.opts.client.listChanges(pageToken, this.opts.driveId);
      } catch (error) {
        if (!(error instanceof GoogleDriveError) || error.code !== 'page-expired' || restarted) throw error;
        restarted = true;
        cp = {
          version: 1,
          phase: 'scan',
          startToken: await this.opts.client.startPageToken(this.opts.driveId),
          pageToken: null,
          changeToken: null,
        };
        yield this.emit(cp, [], false);
        this.committed(cp);
        continue;
      }
      const mutations: SourceMutation[] = [];
      for (const change of page.changes) {
        this.check();
        if (change.removed || change.file?.trashed === true) {
          // A user-corpus removal can still be reachable through a shared drive.
          try {
            const file = await this.opts.client.getFile(change.fileId);
            // Trashed: unreachable through Drive's lists, like a removal. The repository decides by ownership.
            mutations.push(file.trashed ? { type: 'access-lost', nativeKey: change.fileId } : this.upsert(file));
          } catch (error) {
            // Confirmed unreachable for this account (complete-uat-ws05-search-drive D4, REV-28): not found, or forbidden
            // for this file after the account's change list succeeded (a scope problem fails that list first; a quota
            // 403 is retried by the client, never mapped here). The Drive repository turns the account's own file into
            // Deleted at source, anything else into Access lost. Any other failure (offline, expired login, rate limit)
            // throws and records nothing.
            if (error instanceof GoogleDriveError && (error.code === 'not-found' || error.code === 'permission-denied'))
              mutations.push({ type: 'access-lost', nativeKey: change.fileId });
            else throw error;
          }
        } else if (change.file) mutations.push(this.upsert(change.file));
      }
      if (page.nextPageToken) {
        requireSource(page.nextPageToken !== pageToken, 'google-drive-page-stalled');
        cp = { ...cp, phase: 'changes', pageToken: page.nextPageToken };
        yield this.emit(cp, mutations, false);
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
      yield this.emit(cp, mutations, true);
      return;
    }
  }
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}

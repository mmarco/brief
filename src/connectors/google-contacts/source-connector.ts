/** Durable, read-only People pages. Missing cards never authorize deletion. */
import { canonical } from '../../source/fingerprint';
import type { Connector, BackfillOptions, ConnectorInitOptions } from '../types';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../source/contract';
import type { GoogleContactsClient, PeoplePage } from './api-client';
import { PEOPLE_FIELDS, PEOPLE_PAGE_SIZE, PEOPLE_PREPARED_LIMIT } from './api-client';
import { GoogleContactsError } from './errors';
import { mapGoogleContact } from './source-mapper';

export const GOOGLE_CONTACTS_STREAM = 'google-contacts-v1';
export const GOOGLE_CONTACTS_QUERY = `v1:${PEOPLE_FIELDS}:READ_SOURCE_TYPE_CONTACT:${PEOPLE_PAGE_SIZE}`;
export interface GoogleContactsCheckpoint {
  version: 1;
  query: string;
  mode: 'full' | 'delta';
  page: string | null;
  /** Stable for the entire delta, including every subsequent page. */
  baseSyncToken: string | null;
  /** Only set by a successfully committed terminal page. */
  syncToken: string | null;
  complete: boolean;
  removalCoverage: 'verified' | 'unverified';
}
export interface GoogleContactsPorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** Explicit provider tombstones for unknown cards are no-ops. */
  hasCard(nativeKey: string): boolean;
}
export interface GoogleContactsSourceOptions {
  client: Pick<GoogleContactsClient, 'listConnections'>;
  accountId: string;
  generation: number;
  operationId: string;
  phoneRegion: string;
  ports: GoogleContactsPorts;
  forceFull?: boolean;
  signal?: AbortSignal;
}

export function parseGoogleContactsCheckpoint(value: JsonValue): GoogleContactsCheckpoint | null {
  if (value === null) return null;
  requireSource(
    value !== null && typeof value === 'object' && !Array.isArray(value),
    'invalid-google-contacts-checkpoint',
  );
  requireSource(
    value.version === 1 &&
      typeof value.query === 'string' &&
      (value.mode === 'full' || value.mode === 'delta') &&
      (value.page === null || typeof value.page === 'string') &&
      (value.baseSyncToken === null || typeof value.baseSyncToken === 'string') &&
      (value.syncToken === null || typeof value.syncToken === 'string') &&
      typeof value.complete === 'boolean' &&
      (value.removalCoverage === 'verified' || value.removalCoverage === 'unverified'),
    'invalid-google-contacts-checkpoint',
  );
  return value as unknown as GoogleContactsCheckpoint;
}

export class GoogleContactsSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'google-contacts';
  readonly source = 'google-contacts' as const;
  /** Unused for typed cards; each payload has its own ambiguous context. */
  readonly defaultContext = 'personal' as const;
  private cancelled = false;
  constructor(private readonly options: GoogleContactsSourceOptions) {}
  async initialize(_options: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
  }
  cancel(): void {
    this.cancelled = true;
  }
  private check(): void {
    this.options.signal?.throwIfAborted();
    requireSource(!this.cancelled, 'google-contacts-cancelled');
  }
  private emit(cp: GoogleContactsCheckpoint, mutations: SourceMutation[], terminal: boolean): SourceEnvelope {
    const sequence = this.options.ports.progress().sequence + 1;
    const envelope: SourceEnvelope = {
      contractVersion: 1,
      source: 'google-contacts',
      accountId: this.options.accountId,
      streamId: GOOGLE_CONTACTS_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `page-${sequence}`,
      sequence,
      checkpoint: structuredClone(cp) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
    };
    if (Buffer.byteLength(JSON.stringify(envelope)) > PEOPLE_PREPARED_LIMIT)
      throw new GoogleContactsError('google-contacts-page-too-large');
    return envelope;
  }
  private committed(cp: GoogleContactsCheckpoint): void {
    const stored = parseGoogleContactsCheckpoint(this.options.ports.progress().checkpoint);
    requireSource(stored && canonical(stored) === canonical(cp), 'google-contacts-uncommitted-delivery');
  }
  private mutations(page: PeoplePage): SourceMutation[] {
    const mutations: SourceMutation[] = [];
    const seen = new Set<string>();
    for (const person of page.connections) {
      this.check();
      requireSource(person !== null && typeof person === 'object' && !Array.isArray(person), 'invalid-google-contact');
      const item = person as Record<string, unknown>;
      const key = item.resourceName;
      requireSource(typeof key === 'string' && /^people\/[^/]+$/.test(key), 'invalid-google-contact-key');
      if (seen.has(key)) throw new GoogleContactsError('google-contacts-duplicate-key');
      seen.add(key);
      const metadata = item.metadata;
      if (
        metadata !== null &&
        typeof metadata === 'object' &&
        !Array.isArray(metadata) &&
        (metadata as Record<string, unknown>).deleted === true
      ) {
        if (this.options.ports.hasCard(key)) mutations.push({ type: 'delete', nativeKey: key });
      } else mutations.push({ type: 'upsert', payload: mapGoogleContact(person, this.options.phoneRegion) });
    }
    return mutations;
  }
  async *backfill(_options?: BackfillOptions): AsyncIterable<SourceEnvelope> {
    const prior = parseGoogleContactsCheckpoint(this.options.ports.progress().checkpoint);
    let cp: GoogleContactsCheckpoint;
    if (this.options.forceFull)
      cp = {
        version: 1,
        query: GOOGLE_CONTACTS_QUERY,
        mode: 'full',
        page: null,
        baseSyncToken: null,
        syncToken: null,
        complete: false,
        removalCoverage: prior?.removalCoverage ?? 'verified',
      };
    else if (prior && !prior.complete && prior.query === GOOGLE_CONTACTS_QUERY) cp = prior;
    else if (prior?.complete && prior.query === GOOGLE_CONTACTS_QUERY && prior.syncToken)
      cp = { ...prior, mode: 'delta', page: null, baseSyncToken: prior.syncToken, complete: false };
    else
      cp = {
        version: 1,
        query: GOOGLE_CONTACTS_QUERY,
        mode: 'full',
        page: null,
        baseSyncToken: null,
        syncToken: null,
        complete: false,
        removalCoverage: prior?.removalCoverage ?? 'verified',
      };
    const tokens = new Set<string>();
    let restarts = 0;
    for (;;) {
      this.check();
      let page: PeoplePage;
      try {
        page = await this.options.client.listConnections({
          ...(cp.mode === 'delta' && cp.baseSyncToken ? { syncToken: cp.baseSyncToken } : {}),
          ...(cp.page ? { pageToken: cp.page } : {}),
        });
      } catch (error) {
        if (
          !(error instanceof GoogleContactsError) ||
          restarts >= 2 ||
          (error.code !== 'google-contacts-sync-expired' && error.code !== 'google-contacts-bad-page-token')
        )
          throw error;
        restarts++;
        cp = {
          ...cp,
          mode: 'full',
          page: null,
          baseSyncToken: null,
          syncToken: null,
          complete: false,
          removalCoverage: error.code === 'google-contacts-sync-expired' ? 'unverified' : cp.removalCoverage,
        };
        tokens.clear();
        yield this.emit(cp, [], false);
        this.committed(cp);
        continue;
      }
      const mutations = this.mutations(page);
      if (page.nextPageToken) {
        if (page.nextPageToken === cp.page || tokens.has(page.nextPageToken))
          throw new GoogleContactsError('google-contacts-page-stalled');
        tokens.add(page.nextPageToken);
        cp = { ...cp, page: page.nextPageToken };
        yield this.emit(cp, mutations, false);
        this.committed(cp);
        continue;
      }
      if (!page.nextSyncToken) throw new GoogleContactsError('google-contacts-missing-sync-token');
      cp = { ...cp, page: null, syncToken: page.nextSyncToken, baseSyncToken: null, complete: true };
      yield this.emit(cp, mutations, true);
      return;
    }
  }
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}

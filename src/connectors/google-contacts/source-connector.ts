/**
 * Durable, read-only People pages. Missing cards never authorize deletion.
 *
 * 1 person of another form is set aside as 1 contact, and the other people of its page are stored
 * (make-source-imports-resilient 6.2). The run's tally stops the account when many people of a run have another form.
 * The retry unit is the next full read of the list (D6): a due contact that the read gives in its normal form is stored
 * and leaves the list, and a due contact that a read of the whole list no longer gives leaves the list with no change.
 */
import { canonical } from '../../source/fingerprint';
import { ItemFaultTally } from '../shared/itemGuard';
import type { SetAsideItem } from '../../source/itemErrors';
import type { Connector, BackfillOptions, ConnectorInitOptions } from '../types';
import {
  requireSource,
  SourceContractError,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
} from '../../source/contract';
import {
  PEOPLE_FIELDS,
  PEOPLE_PAGE_SIZE,
  PEOPLE_PREPARED_LIMIT,
  type GoogleContactsSourceClient,
  type PeoplePage,
} from './source-client';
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
  /**
   * The place of the next page in the read, from 0 for its first page (review S5). It names the page of a person with no
   * id, so that its key is the same at every read. A checkpoint from before it has none: 0.
   */
  pageIndex?: number;
}
export interface GoogleContactsPorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** Explicit provider tombstones for unknown cards are no-ops. */
  hasCard(nativeKey: string): boolean;
  /** The set-aside items whose next try is due, oldest first (`setAsidePorts`, make-source-imports-resilient D6). */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
  /** The keys of the set-aside items of 1 kind that have no usable id (`page:` keys, `setAsidePageKeys`). */
  setAsidePageKeys?(kind: 'contact'): ReadonlySet<string>;
}

/** The due set-aside contacts that 1 run checks, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
const CONTACT_UNREADABLE = 'google-contacts-contact-unreadable';

/**
 * The place of a page in its read: the `page:` key of an entry with no id names its page with it. Each run reads the
 * whole list again, so the place is the same at every run for the same page, and the key of a person with no id does
 * not change (review S5). A digest of the checkpoint changed at every run, because the page tokens do.
 */
function pageKeyOf(cp: GoogleContactsCheckpoint): string {
  return `google-contacts:${cp.mode}:${cp.page === null ? 0 : (cp.pageIndex ?? 0)}`;
}
export interface GoogleContactsSourceOptions {
  client: Pick<GoogleContactsSourceClient, 'listConnections'>;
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
      (value.removalCoverage === 'verified' || value.removalCoverage === 'unverified') &&
      (value.pageIndex === undefined ||
        (typeof value.pageIndex === 'number' && Number.isSafeInteger(value.pageIndex) && value.pageIndex >= 0)),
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
  private emit(
    cp: GoogleContactsCheckpoint,
    mutations: SourceMutation[],
    terminal: boolean,
    items: { setAside?: readonly SetAsideItem[]; restored?: readonly string[] } = {},
  ): SourceEnvelope {
    const sequence = this.options.ports.progress().sequence + 1;
    const setAside = items.setAside ?? [];
    const restored = items.restored ?? [];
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
      ...(setAside.length > 0 ? { setAside: [...setAside] } : {}),
      ...(restored.length > 0 ? { restored: restored.map((key) => ({ kind: 'contact' as const, key })) } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(envelope)) > PEOPLE_PREPARED_LIMIT)
      throw new GoogleContactsError('google-contacts-page-too-large');
    return envelope;
  }
  private committed(cp: GoogleContactsCheckpoint): void {
    const stored = parseGoogleContactsCheckpoint(this.options.ports.progress().checkpoint);
    requireSource(stored && canonical(stored) === canonical(cp), 'google-contacts-uncommitted-delivery');
  }
  /**
   * The person entries of another form of 1 page, as set-aside contacts. Each counts as 1 read and 1 form fault of the
   * run's tally, so many of them stop the account as a changed page. An entry with no id gets a `page:` key.
   */
  private listFaults(page: PeoplePage, tally: ItemFaultTally, pageKey: string): SetAsideItem[] {
    const bad = page.bad ?? [];
    tally.read('contact', page.connections.length + bad.length);
    const out = bad.map((key, index): SetAsideItem => {
      const itemKey = key ?? `page:${pageKey}:${index}`;
      tally.failed('contact', CONTACT_UNREADABLE, itemKey);
      return { kind: 'contact', key: itemKey, code: CONTACT_UNREADABLE };
    });
    tally.check();
    return out;
  }
  /**
   * The mutations of 1 page. `read` gets the key of each person of the page. A person that the mapper refuses (a field
   * of another form) is a fault of that 1 person (review M6): it goes into `refused` as a set-aside contact, and it
   * counts as 1 form fault of the run's tally. The list check counted the person as a read already.
   */
  private mutations(
    page: PeoplePage,
    read: Set<string>,
    tally: ItemFaultTally,
    refused: SetAsideItem[],
  ): SourceMutation[] {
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
      read.add(key);
      const metadata = item.metadata;
      if (
        metadata !== null &&
        typeof metadata === 'object' &&
        !Array.isArray(metadata) &&
        (metadata as Record<string, unknown>).deleted === true
      ) {
        if (this.options.ports.hasCard(key)) mutations.push({ type: 'delete', nativeKey: key });
      } else {
        let payload: ReturnType<typeof mapGoogleContact>;
        try {
          payload = mapGoogleContact(person, this.options.phoneRegion);
        } catch (error) {
          if (!(error instanceof SourceContractError)) throw error;
          refused.push({ kind: 'contact', key, code: CONTACT_UNREADABLE });
          tally.failed('contact', CONTACT_UNREADABLE, key);
          tally.check();
          continue;
        }
        mutations.push({ type: 'upsert', payload });
      }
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
    // 1 tally for the run: many people of another form in all pages together mean a changed page (D2).
    const tally = new ItemFaultTally();
    // The contacts that earlier runs set aside and that are due (D6). Their retry is this run's read of the list.
    const due = new Set(
      (this.options.ports.dueSetAside?.(SET_ASIDE_RETRIES) ?? [])
        .filter((item) => item.kind === 'contact')
        .map((item) => item.key),
    );
    // Whether this run reads the whole list from its first page, so that a due contact the run does not see is no
    // longer in the list. A run that goes on from a committed page, or a delta read, does not know that.
    let wholeList = cp.mode === 'full' && cp.page === null;
    const read = new Set<string>();
    const badSeen = new Set<string>();
    const restored = new Set<string>();
    // The rows with no id of earlier reads. A read of the whole list that does not give one again takes it off the list.
    const pageRows = this.options.ports.setAsidePageKeys?.('contact') ?? new Set<string>();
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
        // The read starts again from the first page.
        wholeList = true;
        read.clear();
        badSeen.clear();
        yield this.emit(cp, [], false);
        this.committed(cp);
        continue;
      }
      const setAside = this.listFaults(page, tally, pageKeyOf(cp));
      const pageRead = new Set<string>();
      const mutations = this.mutations(page, pageRead, tally, setAside);
      for (const item of setAside) badSeen.add(item.key);
      for (const key of pageRead) read.add(key);
      // A due contact that this page gives in its normal form is stored with the page and leaves the list.
      const back = [...pageRead].filter((key) => due.has(key) && !badSeen.has(key) && !restored.has(key));
      if (page.nextPageToken) {
        if (page.nextPageToken === cp.page || tokens.has(page.nextPageToken))
          throw new GoogleContactsError('google-contacts-page-stalled');
        tokens.add(page.nextPageToken);
        cp = { ...cp, page: page.nextPageToken, pageIndex: (cp.page === null ? 0 : (cp.pageIndex ?? 0)) + 1 };
        yield this.emit(cp, mutations, false, { setAside, restored: back });
        for (const key of back) restored.add(key);
        this.committed(cp);
        continue;
      }
      if (!page.nextSyncToken) throw new GoogleContactsError('google-contacts-missing-sync-token');
      // At the end of a read of the whole list, a due contact that the list no longer gives leaves the list with no
      // change: absence never deletes a card.
      const gone = wholeList
        ? [
            ...[...due].filter((key) => !read.has(key) && !badSeen.has(key) && !restored.has(key)),
            ...[...pageRows].filter((key) => !badSeen.has(key)),
          ]
        : [];
      const { pageIndex: _done, ...rest } = cp;
      cp = { ...rest, page: null, syncToken: page.nextSyncToken, baseSyncToken: null, complete: true };
      yield this.emit(cp, mutations, true, { setAside, restored: [...back, ...gone] });
      return;
    }
  }
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}

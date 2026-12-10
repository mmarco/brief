/** People acquisition in the backfill worker; each page and checkpoint commit together. */
import type { Db } from '../db';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setAsidePageKeys, setAsidePorts } from '../db/source/sourceSetAside';
import { readSourceRecords } from '../db/source/sourceRecords';
import { googleContactsRepository } from '../db/google/googleContactsRepository';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import {
  GoogleContactsSourceConnector,
  GOOGLE_CONTACTS_STREAM,
  parseGoogleContactsCheckpoint,
} from '../connectors/google-contacts/source-connector';
import type { GoogleContactsSourceClient } from '../connectors/google-contacts/source-client';
import type { SourceEnvelope } from '../source/contract';

/** The reads of the driver: the browser client (add-browser-session-sources D14). */
export type { GoogleContactsSourceClient };
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import {
  recordGoogleContactsCoverage,
  recordGoogleContactsError,
  type GoogleContactsSourceAccount,
} from '../db/google/googleContactsAccounts';
import { GoogleContactsError } from '../connectors/google-contacts/errors';
import type { GoogleContactGroup } from '../connectors/google-contacts/groups-client';
import type { ImportedGroupSnapshot } from '../shared/web/contactRecognition';
import { publishImportedGroupSnapshot, readGoogleGroupCardMembershipPage } from '../db/contacts/contactImportedGroups';

export interface GoogleContactsDriverOptions {
  maxCommittedPages?: number;
  signal: AbortSignal;
  phoneRegion: string;
  forceFull?: boolean;
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
  /** The clock of the set-aside items and the commit times. Default `Date.now`; a test gives its own. */
  now?: () => number;
}
export function runGoogleContactsSource(
  db: Db,
  client: GoogleContactsSourceClient,
  account: GoogleContactsSourceAccount,
  opts: GoogleContactsDriverOptions,
): Promise<RunBackfillResult> {
  return runExclusive(db, account.id, 'google-contacts-import-already-running', async () => {
    const start = Date.now();
    try {
      // The contacts that earlier runs set aside, which the connector checks against this run's read of the list
      // (make-source-imports-resilient D6).
      const setAside = setAsidePorts(db, account.id, opts.now ?? Date.now);
      const walk = await runSourceStream({
        db,
        account,
        stream: GOOGLE_CONTACTS_STREAM,
        repositories: { 'google-contacts': googleContactsRepository },
        limits: { records: 100, bytes: 32 * 1024 * 1024 },
        staleCode: 'stale-google-contacts-request',
        connector: (operationId) =>
          new GoogleContactsSourceConnector({
            client,
            accountId: account.id,
            generation: account.generation,
            operationId,
            phoneRegion: opts.phoneRegion,
            signal: opts.signal,
            ...(opts.forceFull ? { forceFull: true } : {}),
            ports: {
              progress: () => ({
                checkpoint: sourceCheckpoint(db, account.id, GOOGLE_CONTACTS_STREAM),
                sequence: getSourceConnection(db, account.id).last_sequence,
              }),
              hasCard: (key) => readSourceRecords(db, account.id, [key]).get(key)?.state === 'live',
              dueSetAside: setAside.dueSetAside,
              setAsidePageKeys: (kind) => setAsidePageKeys(db, account.id, kind),
            },
          }),
        ...(opts.now ? { now: opts.now } : {}),
        // Account coverage is a cache of the committed checkpoint; crash recovery
        // can derive it again without inventing a successful acquisition.
        onAccepted: (envelope) => recordCoverage(db, account.id, parseGoogleContactsCheckpoint(envelope.checkpoint)),
        signal: opts.signal,
        ...budgetAndBarriers(opts),
      });
      if (walk.yielded) {
        publishImportedGroupSnapshot(db, incompleteGroups(account));
      } else {
        await acquireGoogleGroups(db, client, account, opts.signal);
      }
      return {
        batchesProcessed: walk.batchesProcessed,
        contactsSeen: walk.seen,
        contentSeen: 0,
        durationMs: Date.now() - start,
        ...(walk.yielded ? { yielded: true } : {}),
      };
    } catch (error) {
      publishImportedGroupSnapshot(db, incompleteGroups(account));
      // Keep only a bounded code, never an API response, token or card text.
      const current = getSourceConnection(db, account.id);
      if (current.enabled && current.generation === account.generation && !opts.signal.aborted) {
        const code =
          error instanceof GoogleContactsError ? error.code : error instanceof Error ? error.name : 'unknown';
        recordGoogleContactsError(db, account.id, code);
      }
      throw error;
    }
  });
}

function incompleteGroups(account: GoogleContactsSourceAccount): ImportedGroupSnapshot {
  return {
    source: 'google-contacts',
    accountId: account.id,
    accountKey: account.key,
    generation: String(account.generation),
    complete: false,
    groups: [],
  };
}

async function acquireGoogleGroups(
  db: Db,
  client: Pick<GoogleContactsSourceClient, 'readContactGroupsPage'>,
  account: GoogleContactsSourceAccount,
  signal: AbortSignal,
): Promise<void> {
  const current = () => {
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    const connection = getSourceConnection(db, account.id);
    if (!connection.enabled || connection.phase !== 'idle' || connection.generation !== account.generation)
      throw new Error('stale-google-contacts-request');
  };
  const groups: GoogleContactGroup[] = [];
  const groupIds = new Set<string>();
  const pageTokens = new Set<string>();
  let pageToken: string | undefined;
  do {
    current();
    const page = await client.readContactGroupsPage({ ...(pageToken ? { pageToken } : {}), signal });
    current();
    if (page.contactGroups.length > 500) throw new GoogleContactsError('google-contacts-page-too-large');
    for (const group of page.contactGroups) {
      if (groupIds.has(group.resourceName)) throw new GoogleContactsError('google-contacts-duplicate-key');
      groupIds.add(group.resourceName);
      if (
        !group.metadata.deleted &&
        (group.groupType === 'USER_CONTACT_GROUP' || group.resourceName === 'contactGroups/starred')
      )
        groups.push(group);
    }
    pageToken = page.nextPageToken ?? undefined;
    if (pageToken && pageTokens.has(pageToken)) throw new GoogleContactsError('google-contacts-page-stalled');
    if (pageToken) pageTokens.add(pageToken);
    await new Promise<void>((resolve) => setImmediate(resolve));
  } while (pageToken);

  const members = new Map<string, Set<string>>();
  let afterCardKey = '';
  while (true) {
    current();
    const page = readGoogleGroupCardMembershipPage(db, account.id, afterCardKey);
    for (const card of page.cards) {
      for (const groupId of card.groupIds) {
        let keys = members.get(groupId);
        if (!keys) members.set(groupId, (keys = new Set()));
        keys.add(card.nativeKey);
      }
    }
    if (!page.nextCardKey) break;
    afterCardKey = page.nextCardKey;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  current();
  const snapshot: ImportedGroupSnapshot = {
    source: 'google-contacts',
    accountId: account.id,
    accountKey: account.key,
    generation: String(account.generation),
    complete: true,
    groups: groups.map((group) => {
      const nativeMemberCardKeys = [...(members.get(group.resourceName) ?? [])].sort();
      return {
        nativeGroupId: group.resourceName,
        name: group.name!,
        nativeMemberCardKeys,
        memberTotal: group.memberCount,
        membersComplete: group.memberCount !== null && group.memberCount === nativeMemberCardKeys.length,
        isFavorite: group.resourceName === 'contactGroups/starred',
      };
    }),
  };
  if (!publishImportedGroupSnapshot(db, snapshot)) throw new Error('stale-google-contacts-request');
}

function recordCoverage(db: Db, accountId: string, checkpoint: ReturnType<typeof parseGoogleContactsCheckpoint>): void {
  if (!checkpoint) return;
  recordGoogleContactsCoverage(
    db,
    accountId,
    checkpoint,
    checkpoint.complete ? Date.now() : null,
    checkpoint.complete ? Date.now() : null,
  );
}

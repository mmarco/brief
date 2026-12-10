/** Read-only Apple Contacts acquisition into source tables; no canonical Contact writes. */
import type { Db } from '../db';
import { getSourceAccount, getSourceConnection } from '../db/source/sourceAccounts';
import { appleContactsRepository } from '../db/apple/appleContactsRepository';
import { completeAppleContactsCutover } from '../db/apple/appleContactsCards';
import { noteRunActivity } from '../shared/node/runActivity';
import { requireSource, type SourceEnvelope } from '../source/contract';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import type { IcloudContactGroup, IcloudContactsReads } from '../connectors/apple-contacts/source-client';
import { importedGroupFacts, publishImportedGroupSnapshot } from '../db/contacts/contactImportedGroups';
import {
  CONTACTS_SNAPSHOT_MAX_BYTES,
  CONTACTS_SNAPSHOT_MAX_CARDS,
  ICLOUD_CONTACTS_STREAM,
  IcloudContactsSourceConnector,
} from '../connectors/apple-contacts/browser/connector';
import { budgetAndBarriers, runExclusive, runSourceStream } from '../index/sourceStream';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setAsidePorts } from '../db/source/sourceSetAside';
import { readSourceRecords } from '../db/source/sourceRecords';

export interface AppleContactsRunOptions {
  accountId: string;
  generation: number;
  /**
   * The acquisition seam (add-browser-session-sources D14, task 11.1): the iCloud Contacts web app in the signed-in
   * browser (task 11.2).
   */
  client: IcloudContactsReads;
  phoneRegion: string;
  maxCommittedPages?: number;
  signal: AbortSignal;
  /** The clock of the set-aside items and the commit times. Default `Date.now`; a test gives its own. */
  now?: () => number;
  /** Deterministic crash-test seams; production does not pass these. */
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
}

/**
 * The contact groups of 1 complete iCloud read, published as the account's imported groups: the held groups, less the
 * ones that the change set named deleted, with each group of the read in place of its held facts. A held group that
 * the read does not list stays, as a card does. A malformed group lowers the coverage and keeps the held facts, as the
 * local Contacts path did.
 */
function publishIcloudGroups(
  db: Db,
  account: { id: string; account_key: string },
  generation: number,
  facts: { groups: IcloudContactGroup[]; removed: string[] },
): void {
  const removed = new Set(facts.removed);
  const merged = new Map(
    importedGroupFacts(db, account.id)
      .filter((group) => !removed.has(group.nativeGroupId))
      .map((group) => [group.nativeGroupId, group]),
  );
  for (const group of facts.groups)
    merged.set(group.id, {
      nativeGroupId: group.id,
      name: group.name,
      nativeMemberCardKeys: group.memberIds,
      memberTotal: group.memberIds.length,
      membersComplete: true,
      isFavorite: false,
    });
  const snapshot = {
    source: 'apple-contacts' as const,
    accountId: account.id,
    accountKey: account.account_key,
    generation: String(generation),
    complete: true,
    groups: [...merged.values()],
  };
  if (!publishImportedGroupSnapshot(db, snapshot))
    publishImportedGroupSnapshot(db, { ...snapshot, complete: false, groups: [] });
}

/**
 * The iCloud Contacts run (task 11.2): the account whose key is the Apple Account's address. Every card is read and
 * upserted; only the change set's removals delete. The contact groups of the read are published with the same rule
 * (`publishIcloudGroups`).
 */
export function runAppleContactsSource(db: Db, options: AppleContactsRunOptions): Promise<RunBackfillResult> {
  const client = options.client;
  return runExclusive(db, options.accountId, 'contacts-import-already-running', async () => {
    const start = Date.now();
    const account = getSourceAccount(db, options.accountId);
    requireSource(account.source === 'apple-contacts', 'contacts-account-mismatch');
    let contactsSeen = 0;
    // The contacts that earlier runs set aside, which the connector checks against this run's full read of the cards
    // (make-source-imports-resilient D6).
    const setAside = setAsidePorts(db, account.id, options.now ?? Date.now);
    const walk = await runSourceStream({
      db,
      account: { id: account.id, generation: options.generation },
      stream: ICLOUD_CONTACTS_STREAM,
      repositories: { 'apple-contacts': appleContactsRepository },
      limits: { records: CONTACTS_SNAPSHOT_MAX_CARDS, bytes: CONTACTS_SNAPSHOT_MAX_BYTES },
      staleCode: 'stale-contacts-generation',
      signal: options.signal,
      ...(options.now ? { now: options.now } : {}),
      ...budgetAndBarriers(options),
      consumesBudget: (_envelope, index) => index > 1,
      countSeen: (envelope) => envelope.mutations.filter((m) => m.type === 'upsert').length,
      onAccepted: (envelope) => {
        if (envelope.type !== 'batch') return;
        contactsSeen += envelope.mutations.filter((m) => m.type === 'upsert').length;
        noteRunActivity({
          accountId: account.id,
          step: 'reading',
          read: { noun: 'contacts', count: contactsSeen },
          lastCommitAt: Date.now(),
        });
      },
      connector: (operationId) =>
        new IcloudContactsSourceConnector({
          client,
          accountId: account.id,
          accountKey: account.account_key,
          generation: options.generation,
          operationId,
          phoneRegion: options.phoneRegion,
          signal: options.signal,
          ports: {
            progress: () => ({
              checkpoint: sourceCheckpoint(db, account.id, ICLOUD_CONTACTS_STREAM),
              sequence: getSourceConnection(db, account.id).last_sequence,
            }),
            held: (keys) =>
              new Set(
                [...readSourceRecords(db, account.id, [...keys]).values()]
                  .filter((r) => r.state === 'live')
                  .map((r) => r.native_key),
              ),
            groups: (facts) => publishIcloudGroups(db, account, options.generation, facts),
            dueSetAside: setAside.dueSetAside,
          },
        }),
    });
    const outcome = walk.yielded
      ? ({ accountId: account.id, generation: options.generation, state: 'yielded' } as const)
      : ({ accountId: account.id, generation: options.generation, state: 'completed', checkedAt: Date.now() } as const);
    if (!walk.yielded) completeAppleContactsCutover(db, account.id, Date.now());
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: 0,
      contactsSeen: walk.seen,
      durationMs: Date.now() - start,
      yielded: walk.yielded,
      accountOutcomes: [outcome],
    };
  });
}

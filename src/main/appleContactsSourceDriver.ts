/** Read-only Apple Contacts acquisition into source tables; no canonical Contact writes. */
import type { Db } from '../db';
import { getSourceAccount, getSourceConnection, beginSourceOperation } from '../db/source/sourceAccounts';
import { appleContactsRepository } from '../db/apple/appleContactsRepository';
import { completeAppleContactsCutover } from '../db/apple/appleContactsCards';
import { publishImportedGroupSnapshot } from '../db/contacts/contactImportedGroups';
import { SourceIngestion } from '../index/sourceIngestion';
import { requireSource } from '../source/contract';
import { noteRunActivity } from '../shared/node/runActivity';
import type { SourceEnvelope } from '../source/contract';
import { AppleContactsSourceConnector } from '../connectors/apple-contacts/source-connector';
import { CONTACTS_SNAPSHOT_MAX_BYTES, CONTACTS_SNAPSHOT_MAX_CARDS } from '../connectors/apple-contacts/source-snapshot';
import type { NativeContacts } from '../connectors/apple-contacts/native/index';
import type { RunBackfillResult } from './workers/backfill-protocol.js';

export const APPLE_CONTACTS_REAL_ACCOUNT = 'contacts-store:local-unified-v1';
export const APPLE_CONTACTS_FIXTURE_ACCOUNT = 'fixture:contacts-v1';
export const APPLE_CONTACTS_STREAM = 'cards';

export interface AppleContactsRunOptions {
  accountId: string;
  generation: number;
  fixture: boolean;
  native: NativeContacts;
  phoneRegion: string;
  signal: AbortSignal;
  /** Deterministic crash-test seams; production does not pass these. */
  beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  afterAccept?: (envelope: SourceEnvelope, committed: boolean) => Promise<void>;
}

export async function runAppleContactsSource(db: Db, options: AppleContactsRunOptions): Promise<RunBackfillResult> {
  const start = Date.now();
  const account = getSourceAccount(db, options.accountId);
  requireSource(account.source === 'apple-contacts', 'contacts-account-mismatch');
  requireSource(
    account.account_key === (options.fixture ? APPLE_CONTACTS_FIXTURE_ACCOUNT : APPLE_CONTACTS_REAL_ACCOUNT),
    'contacts-store-mismatch',
  );
  const connection = getSourceConnection(db, account.id);
  requireSource(
    connection.enabled === 1 && connection.phase === 'idle' && connection.generation === options.generation,
    'disabled-account',
  );
  const ingestion = new SourceIngestion(
    db,
    { 'apple-contacts': appleContactsRepository },
    { limits: { records: CONTACTS_SNAPSHOT_MAX_CARDS, bytes: CONTACTS_SNAPSHOT_MAX_BYTES } },
  );
  ingestion.recover(account.id);
  const operation = beginSourceOperation(db, account.id, APPLE_CONTACTS_STREAM);
  const connector = new AppleContactsSourceConnector({
    native: options.native,
    accountId: account.id,
    generation: operation.generation,
    ingestionOperationId: operation.ingestion_operation_id!,
    phoneRegion: options.phoneRegion,
  });
  await connector.initialize({ stateDir: '' });
  let batchesProcessed = 0;
  let contactsSeen = 0;
  for await (const envelope of connector.backfill()) {
    options.signal.throwIfAborted();
    requireSource(getSourceConnection(db, account.id).generation === options.generation, 'stale-contacts-generation');
    await options.beforeAccept?.(envelope);
    options.signal.throwIfAborted();
    const result = ingestion.accept(envelope, 'available');
    batchesProcessed++;
    if (envelope.type === 'snapshot-page') contactsSeen += envelope.mutations.length;
    if (envelope.type === 'snapshot-complete') requireSource(result.state === 'committed', 'contacts-not-committed');
    // The cards read so far are the import's progress (show-import-progress D1); this loop is its own, not acceptPages.
    // A snapshot's pages stage until its last one commits them together, so each accepted page counts.
    if (envelope.type === 'snapshot-page')
      noteRunActivity({
        accountId: account.id,
        step: 'reading',
        read: { noun: 'contacts', count: contactsSeen },
        lastCommitAt: Date.now(),
      });
    await options.afterAccept?.(envelope, result.state === 'committed');
  }
  options.signal.throwIfAborted();
  db.transaction(() => {
    const current = getSourceConnection(db, account.id);
    requireSource(current.enabled === 1 && current.generation === options.generation, 'stale-contacts-generation');
    completeAppleContactsCutover(db, account.id, Date.now());
    const groups = connector.contactGroupsSnapshot();
    const groupSnapshot = {
      source: 'apple-contacts' as const,
      accountId: account.id,
      accountKey: account.account_key,
      generation: String(options.generation),
      complete: groups?.complete === true,
      groups: (groups?.groups ?? []).map((group) => ({
        nativeGroupId: group.nativeId,
        name: group.name,
        nativeMemberCardKeys: group.memberNativeIds,
        memberTotal: group.memberNativeIds.length,
        membersComplete: true,
        isFavorite: false,
      })),
    };
    if (!publishImportedGroupSnapshot(db, groupSnapshot) && groupSnapshot.complete)
      publishImportedGroupSnapshot(db, { ...groupSnapshot, complete: false, groups: [] });
  }).immediate();
  return { batchesProcessed, contentSeen: 0, contactsSeen, durationMs: Date.now() - start };
}

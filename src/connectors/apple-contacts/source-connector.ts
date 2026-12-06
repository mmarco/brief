/** A full Contacts snapshot is one on-complete source operation. */
import { randomUUID } from 'node:crypto';
import type { Connector, ConnectorInitOptions } from '../types.js';
import type { SourceEnvelope } from '../../source/contract.js';
import { SourceContractError } from '../../source/contract.js';
import { fingerprint } from '../../source/fingerprint';
import type { NativeContacts, NativeContactGroup, BoundedContactsSnapshot } from './native/index.js';
import { readContactsSnapshot, CONTACTS_SNAPSHOT_MAX_BYTES } from './source-snapshot.js';
import { mapAppleContactsCard } from './source-mapper.js';

const PAGE_SIZE = 100;

async function validatedGroups(
  snapshot: BoundedContactsSnapshot,
  cancelled: () => boolean,
): Promise<{
  complete: boolean;
  groups: NativeContactGroup[];
}> {
  const incomplete = { complete: false, groups: [] };
  if (snapshot.groupsComplete !== true || !Array.isArray(snapshot.groups)) return incomplete;
  const seen = new Set<string>();
  let bytes = 2,
    processed = 0;
  for (const group of snapshot.groups) {
    if (
      !group ||
      typeof group.nativeId !== 'string' ||
      !group.nativeId ||
      seen.has(group.nativeId) ||
      typeof group.name !== 'string' ||
      !group.name.trim() ||
      !Array.isArray(group.memberNativeIds)
    )
      return incomplete;
    seen.add(group.nativeId);
    bytes += Buffer.byteLength(JSON.stringify(group.nativeId)) + Buffer.byteLength(JSON.stringify(group.name)) + 64;
    const members = new Set<string>();
    for (const id of group.memberNativeIds) {
      if (typeof id !== 'string' || !id || members.has(id)) return incomplete;
      members.add(id);
      bytes += Buffer.byteLength(JSON.stringify(id)) + 1;
      if (bytes > CONTACTS_SNAPSHOT_MAX_BYTES) return incomplete;
      if (++processed % 500 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (cancelled()) throw new SourceContractError('contacts-cancelled');
      }
    }
    if (bytes > CONTACTS_SNAPSHOT_MAX_BYTES) return incomplete;
    if (++processed % 500 === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (cancelled()) throw new SourceContractError('contacts-cancelled');
    }
  }
  return { complete: true, groups: snapshot.groups };
}

export interface AppleContactsSourceOptions {
  native: NativeContacts;
  accountId: string;
  generation: number;
  ingestionOperationId: string;
  phoneRegion: string;
  streamId?: string;
}

export class AppleContactsSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'apple-contacts';
  readonly source = 'apple-contacts' as const;
  readonly defaultContext = 'personal' as const;
  private cancelled = false;
  private groupsSnapshot: { complete: boolean; groups: NativeContactGroup[] } | null = null;

  contactGroupsSnapshot(): { complete: boolean; groups: NativeContactGroup[] } | null {
    return this.groupsSnapshot;
  }

  constructor(private readonly options: AppleContactsSourceOptions) {}

  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    const status = this.options.native.getAuthStatus();
    if (status === 'denied' || status === 'restricted') throw new SourceContractError('permission-denied');
    if (status !== 'authorized') throw new SourceContractError('contacts-authorization-incomplete');
  }

  cancel(): void {
    this.cancelled = true;
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    this.groupsSnapshot = null;
    const snapshot = await readContactsSnapshot(this.options.native);
    if (this.cancelled) throw new SourceContractError('contacts-cancelled');
    const id = randomUUID();
    const base = {
      contractVersion: 1 as const,
      source: this.source,
      accountId: this.options.accountId,
      streamId: this.options.streamId ?? 'cards',
      ingestionOperationId: this.options.ingestionOperationId,
      generation: this.options.generation,
      checkpoint: { snapshotId: id },
    };
    const scope = { kind: 'account' as const };
    yield {
      ...base,
      type: 'snapshot-begin',
      snapshotId: id,
      batchId: `${id}:begin`,
      sequence: 0,
      scope,
      policy: 'on-complete',
    };
    const digests: string[] = [];
    let sequence = 1;
    for (let offset = 0; offset < snapshot.cards.length; offset += PAGE_SIZE) {
      if (this.cancelled) throw new SourceContractError('contacts-cancelled');
      const page: SourceEnvelope = {
        ...base,
        type: 'snapshot-page',
        snapshotId: id,
        batchId: `${id}:page:${sequence}`,
        sequence,
        mutations: snapshot.cards.slice(offset, offset + PAGE_SIZE).map((card) => ({
          type: 'upsert' as const,
          payload: mapAppleContactsCard(card, this.options.phoneRegion),
        })),
      };
      digests.push(fingerprint(page));
      yield page;
      sequence++;
    }
    if (this.cancelled) throw new SourceContractError('contacts-cancelled');
    // Revalidate authorization after all mapping/yields. A revoked grant must
    // never turn a previously buffered set of pages into deletion authority.
    if (this.options.native.getAuthStatus() !== 'authorized') throw new SourceContractError('permission-denied');
    yield {
      ...base,
      type: 'snapshot-complete',
      snapshotId: id,
      batchId: `${id}:complete`,
      sequence,
      scope,
      pageDigests: digests,
      authoritative: true,
    };
    if (this.cancelled) throw new SourceContractError('contacts-cancelled');
    if (this.options.native.getAuthStatus() !== 'authorized') throw new SourceContractError('permission-denied');
    const groups = await validatedGroups(snapshot, () => this.cancelled);
    if (this.cancelled) throw new SourceContractError('contacts-cancelled');
    if (this.options.native.getAuthStatus() !== 'authorized') throw new SourceContractError('permission-denied');
    this.groupsSnapshot = groups;
  }

  async *watch(): AsyncIterable<SourceEnvelope> {
    // Master increment 11 owns continuous source watching.
  }
}

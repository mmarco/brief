/** Acquisition authority is checked here before a source snapshot can publish. */
import { SourceContractError } from '../../source/contract.js';
import type { BoundedContactsSnapshot, NativeContacts } from './native/index.js';

export const CONTACTS_SNAPSHOT_MAX_CARDS = 20_000;
export const CONTACTS_SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024;

export async function readContactsSnapshot(native: NativeContacts): Promise<BoundedContactsSnapshot> {
  const before = native.getAuthStatus();
  if (before === 'denied' || before === 'restricted') throw new SourceContractError('permission-denied');
  if (before !== 'authorized') throw new SourceContractError('contacts-authorization-incomplete');
  let result: BoundedContactsSnapshot;
  try {
    result = await native.fetchBoundedSnapshot(CONTACTS_SNAPSHOT_MAX_CARDS, CONTACTS_SNAPSHOT_MAX_BYTES);
  } catch (error) {
    if (error instanceof Error && error.message.includes('contacts-snapshot-limit'))
      throw new SourceContractError('contacts-snapshot-limit');
    throw new SourceContractError('contacts-unavailable');
  }
  const after = native.getAuthStatus();
  if (
    after === 'denied' ||
    after === 'restricted' ||
    result.authorization === 'denied' ||
    result.authorization === 'restricted'
  )
    throw new SourceContractError('permission-denied');
  if (after !== 'authorized' || result.authorization !== 'authorized' || !result.complete || result.changed)
    throw new SourceContractError('contacts-authorization-incomplete');
  if (result.cards.length === 0) throw new SourceContractError('contacts-empty-unverified');
  return result;
}

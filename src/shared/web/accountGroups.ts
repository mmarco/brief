import { SOURCE_DESCRIPTORS, type SourceKind } from './sourceDescriptors';
import type { BrandId } from './sourceBrands';

export interface AccountGroupMember {
  source: string;
  accountKey: string;
  accountId: string;
}

/** A provider key survives new app grants. Empty keys use a durable account ID. */
export function accountGroupKey(_brand: BrandId, source: SourceKind, accountKey: string, accountId: string): string {
  return accountKey ? `key:${accountKey}` : `id:${source}:${accountId}`;
}

/** Resolve against current stored identities; a missing or partial key never selects a neighbor. */
export function resolveAccountGroupMembers<T extends AccountGroupMember>(
  rows: readonly T[],
  brand: BrandId,
  key: string,
): T[] | null {
  const eligible = rows.filter((row) => SOURCE_DESCRIPTORS[row.source as SourceKind]?.brand === brand);
  const alias = eligible.find((row) => `id:${row.source}:${row.accountId}` === key);
  const canonicalKey = alias
    ? accountGroupKey(brand, alias.source as SourceKind, alias.accountKey, alias.accountId)
    : key;
  const members = eligible.filter(
    (row) => accountGroupKey(brand, row.source as SourceKind, row.accountKey, row.accountId) === canonicalKey,
  );
  return members.length ? members : null;
}

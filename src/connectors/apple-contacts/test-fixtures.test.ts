/**
 * The fake address book's `groups` scenario (complete-uat-ws04-contacts-groups
 * D7): acquired Apple Contact Groups for e2e and UAT of source-owned Groups.
 */
import { expect, it } from 'vitest';
import { createContactsFixture } from './test-fixtures';

it('groups scenario returns UAT Family and UAT Work with one unmatched member key', async () => {
  const snapshot = await createContactsFixture('groups').fetchBoundedSnapshot(20_000, 10_000_000);
  const cardKeys = new Set(snapshot.cards.map((card) => card.identifier));
  const groups = snapshot.groups ?? [];
  expect(snapshot.groupsComplete).toBe(true);
  expect(groups.map((group) => group.name)).toEqual(['UAT Family', 'UAT Work']);
  expect(new Set(groups.map((group) => group.nativeId)).size).toBe(2);

  const family = groups.find((group) => group.name === 'UAT Family')!;
  expect(family.memberNativeIds).toHaveLength(2);
  expect(family.memberNativeIds.every((key) => cardKeys.has(key))).toBe(true);

  const work = groups.find((group) => group.name === 'UAT Work')!;
  expect(work.memberNativeIds).toHaveLength(2);
  expect(work.memberNativeIds.filter((key) => cardKeys.has(key))).toHaveLength(1);
  expect(work.memberNativeIds.filter((key) => !cardKeys.has(key))).toHaveLength(1);

  // The default address book still has no groups.
  const plain = await createContactsFixture().fetchBoundedSnapshot(20_000, 10_000_000);
  expect(plain.groups).toEqual([]);
  expect(plain.cards.map((card) => card.identifier)).toEqual([...cardKeys]);
});

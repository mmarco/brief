import { expect, it } from 'vitest';
import { createContactsFixture } from './test-fixtures';
import { AppleContactsSourceConnector } from './source-connector';
import type { NativeContacts } from './native';

const connector = (native: NativeContacts) =>
  new AppleContactsSourceConnector({
    native,
    accountId: 'account',
    generation: 2,
    ingestionOperationId: 'operation',
    phoneRegion: 'US',
  });
const drain = async (value: AppleContactsSourceConnector): Promise<void> => {
  for await (const envelope of value.backfill()) void envelope;
};

it.each(
  [
    [{ nativeId: '', name: 'Group', memberNativeIds: [] }],
    [{ nativeId: 'g', name: '', memberNativeIds: [] }],
    [{ nativeId: 'g', name: 'Group', memberNativeIds: [null] }],
    [{ nativeId: 'g', name: 'Group', memberNativeIds: ['same', 'same'] }],
    [
      { nativeId: 'g', name: 'One', memberNativeIds: [] },
      { nativeId: 'g', name: 'Two', memberNativeIds: [] },
    ],
  ].map((groups) => ({ groups })),
)('downgrades malformed complete native groups to incomplete coverage: %j', async ({ groups }) => {
  const fixture = createContactsFixture();
  const native = {
    ...fixture,
    fetchBoundedSnapshot: async (cards: number, bytes: number) => ({
      ...(await fixture.fetchBoundedSnapshot(cards, bytes)),
      groups,
      groupsComplete: true,
    }),
  } as unknown as NativeContacts;
  const value = connector(native);
  await drain(value);
  expect(value.contactGroupsSnapshot()).toEqual({ complete: false, groups: [] });
});

it('keeps native group identities distinct and exposes them only after the card stream completes', async () => {
  const native = createContactsFixture();
  const read = native.fetchBoundedSnapshot;
  native.fetchBoundedSnapshot = async (...args) => ({
    ...(await read(...args)),
    groupsComplete: true,
    groups: [
      { nativeId: 'g1', name: 'Team', memberNativeIds: ['card-1'] },
      { nativeId: 'g2', name: 'Team', memberNativeIds: ['not-projected-yet'] },
    ],
  });
  const value = connector(native);
  expect(value.contactGroupsSnapshot()).toBeNull();
  await drain(value);
  expect(value.contactGroupsSnapshot()).toEqual({
    complete: true,
    groups: [
      { nativeId: 'g1', name: 'Team', memberNativeIds: ['card-1'] },
      { nativeId: 'g2', name: 'Team', memberNativeIds: ['not-projected-yet'] },
    ],
  });
});

it.each([false, true])(
  'yields and observes cancellation after at most 500 metadata facts (members=%s)',
  async (members) => {
    const fixture = createContactsFixture();
    const native = {
      ...fixture,
      fetchBoundedSnapshot: async (cards: number, bytes: number) => ({
        ...(await fixture.fetchBoundedSnapshot(cards, bytes)),
        groupsComplete: true,
        groups: members
          ? [
              {
                nativeId: 'group',
                name: 'Many members',
                memberNativeIds: Array.from({ length: 601 }, (_, i) => `card-${i}`),
              },
            ]
          : Array.from({ length: 601 }, (_, i) => ({
              nativeId: `group-${i}`,
              name: `Group ${i}`,
              memberNativeIds: [],
            })),
      }),
    };
    const value = connector(native);
    const stream = value.backfill()[Symbol.asyncIterator]();
    for (;;) {
      const next = await stream.next();
      if (next.done) throw new Error('missing-completion-envelope');
      if (next.value.type === 'snapshot-complete') break;
    }
    setImmediate(() => value.cancel());
    await expect(stream.next()).rejects.toThrow('contacts-cancelled');
    expect(value.contactGroupsSnapshot()).toBeNull();
  },
);

it('reports per-group enumeration failure without granting empty replacement authority', async () => {
  const native = createContactsFixture();
  const read = native.fetchBoundedSnapshot;
  native.fetchBoundedSnapshot = async (...args) => ({ ...(await read(...args)), groups: [], groupsComplete: false });
  const value = connector(native);
  await drain(value);
  expect(value.contactGroupsSnapshot()).toEqual({ complete: false, groups: [] });
});

it('does not expose a group snapshot after interruption', async () => {
  const value = connector(createContactsFixture());
  const pages = value.backfill()[Symbol.asyncIterator]();
  await pages.next();
  value.cancel();
  await expect(pages.next()).rejects.toThrow('contacts-cancelled');
  expect(value.contactGroupsSnapshot()).toBeNull();
});

it('retains the permission boundary for group and card reads', async () => {
  const native = createContactsFixture();
  native.getAuthStatus = () => 'denied';
  const value = connector(native);
  await expect(drain(value)).rejects.toThrow('permission-denied');
  expect(value.contactGroupsSnapshot()).toBeNull();
});

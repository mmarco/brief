import { describe, expect, it } from 'vitest';
import type { NativeContacts, AuthStatus } from './native/index';
import { readContactsSnapshot } from './source-snapshot';
import { createContactsFixture } from './test-fixtures';

function native(status: AuthStatus = 'authorized'): NativeContacts {
  return { ...createContactsFixture(), getAuthStatus: () => status };
}

describe('bounded Contacts acquisition authority', () => {
  it('accepts a complete, nonempty fixture snapshot without prompting', async () => {
    const source = native();
    source.requestAccess = async () => {
      throw new Error('must not prompt');
    };
    expect((await readContactsSnapshot(source)).cards).toHaveLength(5);
  });

  it('rejects denied, restricted, unknown and unprompted authorization', async () => {
    for (const status of ['denied', 'restricted', 'limited', 'unknown', 'notDetermined'] as const) {
      await expect(readContactsSnapshot(native(status))).rejects.toThrow(
        status === 'denied' || status === 'restricted' ? 'permission-denied' : 'contacts-authorization-incomplete',
      );
    }
  });

  it('rejects empty, changing, revoked, over-limit and failed native enumeration', async () => {
    const source = native();
    source.fetchBoundedSnapshot = async () => ({
      cards: [],
      complete: true,
      changed: false,
      authorization: 'authorized',
    });
    await expect(readContactsSnapshot(source)).rejects.toThrow('contacts-empty-unverified');
    source.fetchBoundedSnapshot = async () => ({
      cards: [],
      complete: false,
      changed: true,
      authorization: 'authorized',
    });
    await expect(readContactsSnapshot(source)).rejects.toThrow('contacts-authorization-incomplete');
    source.fetchBoundedSnapshot = async () => ({ cards: [], complete: false, changed: false, authorization: 'denied' });
    await expect(readContactsSnapshot(source)).rejects.toThrow('permission-denied');
    source.fetchBoundedSnapshot = async () => {
      throw new Error('contacts-snapshot-limit');
    };
    await expect(readContactsSnapshot(source)).rejects.toThrow('contacts-snapshot-limit');
    source.fetchBoundedSnapshot = async () => {
      throw new Error('native failure');
    };
    await expect(readContactsSnapshot(source)).rejects.toThrow('contacts-unavailable');
  });

  it('bounds fixture enumeration by both card count and serialized bytes', async () => {
    const source = createContactsFixture();
    await expect(source.fetchBoundedSnapshot(4, 64 * 1024 * 1024)).rejects.toThrow('contacts-snapshot-limit');
    await expect(source.fetchBoundedSnapshot(20_000, 1)).rejects.toThrow('contacts-snapshot-limit');
  });
});

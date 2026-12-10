import { describe, expect, it } from 'vitest';
import { isConfirmedLegacySourceAccount } from './legacySourceAccount';

describe('confirmed legacy source accounts', () => {
  it('recognizes the local Apple keys and keeps browser and ambiguous keys', () => {
    const local = '3e7da1be-8b74-4bdb-9e32-d2c1fc112233';
    expect(isConfirmedLegacySourceAccount('apple-mail', JSON.stringify([local, 'local://mail/Inbox']))).toBe(true);
    expect(isConfirmedLegacySourceAccount('apple-notes', JSON.stringify([local, 'native-account']))).toBe(true);
    expect(isConfirmedLegacySourceAccount('apple-calendar', 'calendar-account:ABC')).toBe(true);
    expect(isConfirmedLegacySourceAccount('apple-contacts', 'contacts-store:local-unified-v1')).toBe(true);
    for (const source of ['apple-mail', 'apple-notes', 'apple-calendar', 'apple-contacts'])
      expect(isConfirmedLegacySourceAccount(source, 'me@icloud.com'), source).toBe(false);
    expect(isConfirmedLegacySourceAccount('apple-mail', JSON.stringify(['icloud', 'me@icloud.com']))).toBe(false);
    expect(isConfirmedLegacySourceAccount('apple-notes', JSON.stringify([local, '']))).toBe(false);
    expect(isConfirmedLegacySourceAccount('gmail', 'calendar-account:ABC')).toBe(false);
    expect(isConfirmedLegacySourceAccount('imessage', 'contacts-store:local-unified-v1')).toBe(false);
    expect(isConfirmedLegacySourceAccount('obsidian', 'calendar-account:ABC')).toBe(false);
  });
});

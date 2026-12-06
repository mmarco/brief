import { describe, expect, it } from 'vitest';
import { accountGroupKey, resolveAccountGroupMembers } from './accountGroups';

describe('account group identity', () => {
  const rows = [
    { source: 'gmail' as const, accountKey: 'first@example.com', accountId: 'gmail-first' },
    { source: 'google-calendar' as const, accountKey: 'first@example.com', accountId: 'calendar-first' },
    { source: 'gmail' as const, accountKey: 'second@example.com', accountId: 'gmail-second' },
    { source: 'apple-mail' as const, accountKey: 'apple-a', accountId: 'apple-mail-a' },
    { source: 'apple-calendar' as const, accountKey: 'apple-a', accountId: 'apple-calendar-a' },
    { source: 'apple-mail' as const, accountKey: 'apple-b', accountId: 'apple-mail-b' },
  ];

  it('keeps a group key stable as another app gains access', () => {
    const key = accountGroupKey('google', 'gmail', 'first@example.com', 'gmail-first');
    expect(key).toBe(accountGroupKey('google', 'google-calendar', 'first@example.com', 'calendar-first'));
    expect(resolveAccountGroupMembers(rows, 'google', key)).toEqual(rows.slice(0, 2));
  });

  it('uses exact stored identity and brand rather than the displayed name', () => {
    const key = accountGroupKey('apple', 'apple-mail', 'apple-a', 'apple-mail-a');
    expect(resolveAccountGroupMembers(rows, 'apple', key)).toEqual(rows.slice(3, 5));
    expect(resolveAccountGroupMembers(rows, 'google', key)).toBeNull();
    expect(resolveAccountGroupMembers(rows, 'apple', 'key:apple')).toBeNull();
  });

  it('keeps empty-key device accounts separate', () => {
    expect(accountGroupKey('apple', 'imessage', '', 'device-a')).not.toBe(
      accountGroupKey('apple', 'apple-contacts', '', 'device-b'),
    );
  });

  it('resolves a retained single-account anchor by its persistent ID', () => {
    expect(resolveAccountGroupMembers(rows, 'apple', 'id:apple-mail:apple-mail-a')).toEqual(rows.slice(3, 5));
  });

  it('skips an unknown legacy source without losing current account members', () => {
    const withLegacy = [...rows, { source: 'retired-provider', accountKey: 'first@example.com', accountId: 'old' }];
    expect(resolveAccountGroupMembers(withLegacy, 'google', 'key:first@example.com')).toEqual(rows.slice(0, 2));
  });
});

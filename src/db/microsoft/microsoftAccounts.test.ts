import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { MICROSOFT_CONSUMER_TENANT, microsoftAccountKey } from '../../source/accountKeys';
import {
  deleteMicrosoftAccount,
  microsoftSiblingSourceHeld,
  microsoftAccount,
  microsoftAccounts,
  microsoftKeyOfAccount,
  upsertMicrosoftAccount,
  type MicrosoftAccount,
} from './microsoftAccounts';

const WORK_TENANT = '11111111-1111-1111-1111-111111111111';
const OTHER_TENANT = '22222222-2222-2222-2222-222222222222';
function account(tenantId: string, address: string): MicrosoftAccount {
  return {
    key: microsoftAccountKey(tenantId, address),
    address,
    tenantId,
    type: tenantId === MICROSOFT_CONSUMER_TENANT ? 'personal' : 'work',
    tenantDomain: tenantId === MICROSOFT_CONSUMER_TENANT ? null : 'contoso.example',
  };
}
const addresses = (db: Db, key: string): string[] =>
  (
    db
      .prepare('SELECT address FROM microsoft_account_addresses WHERE account_key=? ORDER BY address')
      .all(key) as Array<{ address: string }>
  ).map((r) => r.address);

describe('microsoft accounts', () => {
  it('upserts and reads an account', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, ['me@contoso.example', 'alias@contoso.example'], 1000);
    expect(microsoftAccount(db, work.key)).toEqual(work);
    expect(microsoftAccounts(db)).toEqual([work]);
    expect(addresses(db, work.key)).toEqual(['alias@contoso.example', 'me@contoso.example']);
    expect(microsoftAccount(db, 'missing')).toBeNull();
  });

  it('deletes an account with its addresses, leaving others', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    const other = account(OTHER_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, ['alias@contoso.example'], 1);
    upsertMicrosoftAccount(db, other, [], 1);
    deleteMicrosoftAccount(db, work.key);
    expect(microsoftAccounts(db)).toEqual([other]);
    expect(addresses(db, work.key)).toEqual([]);
    expect(addresses(db, other.key)).toEqual(['me@contoso.example']);
  });

  it('with Outlook Mail the only source, no sibling holds the account', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, [], 1);
    ensureSourceAccount(db, 'outlook-mail', work.key);
    expect(microsoftSiblingSourceHeld(db, work.key, 'outlook-mail')).toBe(false);
  });

  it('stores the address set trimmed, lowercased and once, always with the sign-in address', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, [' First.Last@Contoso.example ', 'first.last@contoso.example', ''], 1);
    expect(addresses(db, work.key)).toEqual(['first.last@contoso.example', 'me@contoso.example']);
  });

  it('gives the same address in two tenants two rows', () => {
    const db = open(':memory:');
    const one = account(WORK_TENANT, 'me@contoso.example');
    const two = account(OTHER_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, one, ['me@contoso.example'], 1);
    upsertMicrosoftAccount(db, two, ['me@contoso.example'], 2);
    expect(one.key).not.toBe(two.key);
    expect(microsoftAccounts(db).map((a) => a.key)).toEqual([one.key, two.key].sort());
  });

  // Value: protects=the aliases that the removed MSAL path stored stay own addresses; fails_when=a browser sign-in,
  // which reads no alias list, deletes them, so mail from an alias reads as another person's; why_new=removal review
  // 17.13 finding 3
  it('keeps the held addresses on upsert and adds the new ones', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, ['me@contoso.example', 'old@contoso.example'], 1);
    upsertMicrosoftAccount(db, { ...work, tenantDomain: 'contoso.test' }, [], 2);
    expect(addresses(db, work.key)).toEqual(['me@contoso.example', 'old@contoso.example']);
    expect(microsoftAccount(db, work.key)?.tenantDomain).toBe('contoso.test');
    upsertMicrosoftAccount(db, work, ['new@contoso.example'], 3);
    expect(addresses(db, work.key)).toEqual(['me@contoso.example', 'new@contoso.example', 'old@contoso.example']);
  });

  it('finds the Microsoft key of an outlook-mail source account', () => {
    const db = open(':memory:');
    const personal = account(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com');
    upsertMicrosoftAccount(db, personal, ['me@outlook.com'], 1);
    const source = ensureSourceAccount(db, 'outlook-mail', personal.key);
    expect(microsoftKeyOfAccount(db, source.id)).toBe(personal.key);
    const gmail = ensureSourceAccount(db, 'gmail', 'me@gmail.com');
    expect(microsoftKeyOfAccount(db, gmail.id)).toBeNull();
    expect(microsoftKeyOfAccount(db, 'missing')).toBeNull();
  });
});

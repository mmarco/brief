import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { MICROSOFT_CONSUMER_TENANT, microsoftAccountKey } from '../../source/accountKeys';
import {
  deleteMicrosoftAccount,
  deleteMicrosoftConsent,
  microsoftSiblingSourceHeld,
  microsoftAccount,
  microsoftAccounts,
  microsoftConsent,
  microsoftKeyOfAccount,
  microsoftSiblingCredentialNeeded,
  setMicrosoftConsent,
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
    homeAccountId: `home.${tenantId}`,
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

  it('deletes an account with its addresses and consent states, leaving others', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    const other = account(OTHER_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, ['alias@contoso.example'], 1);
    upsertMicrosoftAccount(db, other, [], 1);
    setMicrosoftConsent(db, work.key, 'outlook-mail', 'granted', 2);
    setMicrosoftConsent(db, other.key, 'outlook-mail', 'admin-approval-needed', 2);
    deleteMicrosoftAccount(db, work.key);
    expect(microsoftAccounts(db)).toEqual([other]);
    expect(addresses(db, work.key)).toEqual([]);
    expect(microsoftConsent(db, work.key, 'outlook-mail')).toBeNull();
    expect(microsoftConsent(db, other.key, 'outlook-mail')).toBe('admin-approval-needed');
  });

  it('deletes one source consent row only; with Outlook Mail the only source, no sibling holds the account', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, [], 1);
    ensureSourceAccount(db, 'outlook-mail', work.key);
    setMicrosoftConsent(db, work.key, 'outlook-mail', 'granted', 2);
    expect(microsoftSiblingSourceHeld(db, work.key, 'outlook-mail')).toBe(false);
    deleteMicrosoftConsent(db, work.key, 'outlook-mail');
    expect(microsoftConsent(db, work.key, 'outlook-mail')).toBeNull();
    expect(microsoftAccount(db, work.key)).toEqual(work);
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

  it('replaces the address set on upsert', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, ['me@contoso.example', 'old@contoso.example'], 1);
    upsertMicrosoftAccount(
      db,
      { ...work, tenantDomain: 'contoso.test' },
      ['me@contoso.example', 'new@contoso.example'],
      2,
    );
    expect(addresses(db, work.key)).toEqual(['me@contoso.example', 'new@contoso.example']);
    expect(microsoftAccount(db, work.key)?.tenantDomain).toBe('contoso.test');
  });

  it('round-trips consent per source', () => {
    const db = open(':memory:');
    const work = account(WORK_TENANT, 'me@contoso.example');
    upsertMicrosoftAccount(db, work, ['me@contoso.example'], 1);
    expect(microsoftConsent(db, work.key, 'outlook-mail')).toBeNull();
    setMicrosoftConsent(db, work.key, 'outlook-mail', 'admin-approval-needed', 2);
    expect(microsoftConsent(db, work.key, 'outlook-mail')).toBe('admin-approval-needed');
    setMicrosoftConsent(db, work.key, 'outlook-mail', 'granted', 3);
    expect(microsoftConsent(db, work.key, 'outlook-mail')).toBe('granted');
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

  it('needs no sibling credential with no other Microsoft source', () => {
    const db = open(':memory:');
    const personal = account(MICROSOFT_CONSUMER_TENANT, 'me@outlook.com');
    upsertMicrosoftAccount(db, personal, ['me@outlook.com'], 1);
    ensureSourceAccount(db, 'outlook-mail', personal.key);
    expect(microsoftSiblingCredentialNeeded(db, personal.key, 'outlook-mail')).toBe(false);
  });
});

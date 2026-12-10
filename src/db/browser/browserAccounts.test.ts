import { afterEach, beforeEach, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { browserAccounts, browserAccountState, deleteBrowserAccount, setBrowserAccountState } from './browserAccounts';

let db: Db;
beforeEach(() => {
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
});
afterEach(() => db.close());

const a = { provider: 'google' as const, accountKey: 'a@example.com' };
const b = { provider: 'google' as const, accountKey: 'b@example.com' };
const s = { provider: 'slack' as const, accountKey: 'T1' };

it('stores, updates, lists and deletes the state of each account', () => {
  expect(browserAccountState(db, a)).toBeNull();
  setBrowserAccountState(db, a, 'connected', 10, { label: 'A', signedInAt: 10 });
  setBrowserAccountState(db, b, 'sign-in-again', 11);
  setBrowserAccountState(db, s, 'connected', 12);
  expect(browserAccountState(db, a)).toBe('connected');

  setBrowserAccountState(db, a, 'sign-in-needed', 20);
  expect(browserAccounts(db, 'google')).toEqual([
    { account: a, state: 'sign-in-needed', label: 'A', signedInAt: 10, updatedAt: 20 },
    { account: b, state: 'sign-in-again', label: null, signedInAt: null, updatedAt: 11 },
  ]);
  expect(browserAccounts(db).map((row) => row.account)).toEqual([a, b, s]);

  expect(deleteBrowserAccount(db, a)).toBe(true);
  expect(deleteBrowserAccount(db, a)).toBe(false);
  expect(browserAccountState(db, a)).toBeNull();
});

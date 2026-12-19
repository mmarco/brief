import { afterEach, beforeEach, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { completeSiteDataRemoval, pendingSiteDataRemovals, requestSiteDataRemoval } from './browserSiteDataRemovals';
import { signedInRecord, writeSignedInRecord } from './browserSignedInRecords';

let db: Db;
beforeEach(() => {
  db = openAt(':memory:', LATEST_SCHEMA_VERSION);
});
afterEach(() => db.close());

it('journals a removal until it completes', () => {
  expect(pendingSiteDataRemovals(db)).toEqual([]);
  requestSiteDataRemoval(db, 'google', 5);
  requestSiteDataRemoval(db, 'slack', 6);
  // A second request keeps the first time.
  requestSiteDataRemoval(db, 'google', 9);
  expect(pendingSiteDataRemovals(db)).toEqual([
    { provider: 'google', requestedAt: 5 },
    { provider: 'slack', requestedAt: 6 },
  ]);
  completeSiteDataRemoval(db, 'google');
  expect(pendingSiteDataRemovals(db)).toEqual([{ provider: 'slack', requestedAt: 6 }]);
});

it('a requested removal marks the record not usable', () => {
  const identities = [{ accountKey: 'a@x.com', label: 'a@x.com', tenant: null }];
  writeSignedInRecord(db, 'google', identities, 4);
  writeSignedInRecord(db, 'slack', [], 4);
  requestSiteDataRemoval(db, 'google', 5);
  expect(signedInRecord(db, 'google')).toEqual({ identities, usable: false, recordedAt: 4 });
  expect(signedInRecord(db, 'slack')?.usable).toBe(true);
});

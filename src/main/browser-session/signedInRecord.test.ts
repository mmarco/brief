import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { signedInRecord, writeSignedInRecord } from '../../db/browser/browserSignedInRecords';
import { requestSiteDataRemoval } from '../../db/browser/browserSiteDataRemovals';
import { type Db, LATEST_SCHEMA_VERSION } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { identitiesBefore, markSessionUnusable, recordSignedIn } from './signedInRecord';

const ada = { accountKey: 'a@x.com', label: 'a@x.com', tenant: null };

describe('signed-in record rules', () => {
  let db: Db;
  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  });
  afterEach(() => db.close());

  it('returns none with no profile, also when a record exists', () => {
    expect(identitiesBefore(db, 'google', false)).toEqual({ source: 'none', identities: [] });
    writeSignedInRecord(db, 'google', [ada], 5);
    expect(identitiesBefore(db, 'google', false)).toEqual({ source: 'none', identities: [] });
  });

  it('returns the record when it is usable', () => {
    writeSignedInRecord(db, 'google', [ada], 5);
    expect(identitiesBefore(db, 'google', true)).toEqual({
      source: 'record',
      identities: [{ ...ada, provider: 'google' }],
    });
  });

  it('discards records for the missing profile before a new profile can reuse them', () => {
    writeSignedInRecord(db, 'google', [ada], 5);
    writeSignedInRecord(db, 'slack', [], 5);
    expect(identitiesBefore(db, 'google', false)).toEqual({ source: 'none', identities: [] });
    expect(identitiesBefore(db, 'slack', true)).toEqual({ source: 'live' });
  });

  it('keeps the record unusable if Disconnect requested removal during the read', () => {
    writeSignedInRecord(db, 'google', [ada], 5);
    requestSiteDataRemoval(db, 'google', 6);
    recordSignedIn(db, 'google', [{ ...ada, provider: 'google' }], 7);
    expect(signedInRecord(db, 'google')).toEqual({ identities: [ada], usable: false, recordedAt: 5 });
    expect(identitiesBefore(db, 'google', true)).toEqual({ source: 'live' });
  });

  it('returns live with no record, and live with a record that is not usable', () => {
    expect(identitiesBefore(db, 'google', true)).toEqual({ source: 'live' });
    writeSignedInRecord(db, 'google', [ada], 5);
    markSessionUnusable(db, ['google']);
    expect(identitiesBefore(db, 'google', true)).toEqual({ source: 'live' });
  });

  it('records no Microsoft object ID', () => {
    recordSignedIn(db, 'microsoft', [{ ...ada, provider: 'microsoft', microsoftObjectId: 'oid-1' }], 5);
    const json = db.prepare('SELECT identities_json FROM browser_signed_in_records').pluck().get();
    expect(json).toBe(JSON.stringify([ada]));
  });

  it('marks every provider of a session not usable', () => {
    writeSignedInRecord(db, 'google', [ada], 5);
    writeSignedInRecord(db, 'slack', [], 5);
    writeSignedInRecord(db, 'apple', [], 5);
    markSessionUnusable(db, ['google', 'slack']);
    expect(signedInRecord(db, 'google')?.usable).toBe(false);
    expect(signedInRecord(db, 'slack')?.usable).toBe(false);
    expect(signedInRecord(db, 'apple')?.usable).toBe(true);
  });
});

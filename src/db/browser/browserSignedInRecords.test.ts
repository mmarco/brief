import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Db, LATEST_SCHEMA_VERSION } from '../index';
import { openAt } from '../testing/openAt';
import {
  deleteSignedInRecords,
  markSignedInRecordUnusable,
  signedInRecord,
  writeSignedInRecord,
} from './browserSignedInRecords';

const identities = [
  { accountKey: 'b@x.com', label: 'b@x.com', tenant: null },
  { accountKey: 'a@x.com', label: 'a@x.com', tenant: null },
];

describe('browser signed-in records', () => {
  let db: Db;
  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  });
  afterEach(() => db.close());

  it('returns null for a provider with no record', () => {
    expect(signedInRecord(db, 'google')).toBeNull();
  });

  it('writes identities in order and reads them back as usable', () => {
    writeSignedInRecord(db, 'google', identities, 5);
    expect(signedInRecord(db, 'google')).toEqual({ identities, usable: true, recordedAt: 5 });
  });

  it('marks a record not usable and keeps its identities', () => {
    writeSignedInRecord(db, 'google', identities, 5);
    markSignedInRecordUnusable(db, 'google');
    expect(signedInRecord(db, 'google')).toEqual({ identities, usable: false, recordedAt: 5 });
  });

  it('marks nothing when the provider has no record', () => {
    markSignedInRecordUnusable(db, 'google');
    expect(signedInRecord(db, 'google')).toBeNull();
  });

  it('writes an empty list as usable', () => {
    writeSignedInRecord(db, 'google', identities, 5);
    markSignedInRecordUnusable(db, 'google');
    writeSignedInRecord(db, 'google', [], 8);
    expect(signedInRecord(db, 'google')).toEqual({ identities: [], usable: true, recordedAt: 8 });
  });

  it('deletes every record', () => {
    writeSignedInRecord(db, 'google', identities, 5);
    writeSignedInRecord(db, 'slack', [], 6);
    deleteSignedInRecords(db);
    expect(signedInRecord(db, 'google')).toBeNull();
    expect(signedInRecord(db, 'slack')).toBeNull();
  });
});

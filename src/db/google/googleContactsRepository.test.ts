import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { googleContactsRepository } from './googleContactsRepository';
import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { seedRecord } from '../rag/testing';

sourceAcceptanceSuite({
  source: 'google-contacts',
  repository: () => googleContactsRepository,
  payload: (key) => fixturePayload(key, 'google-contacts'),
  nativeKey: (key) => `people/${key}`,
  snapshotSupported: false,
});

describe('Google Contacts snapshot authority', () => {
  it('rejects account and time snapshots; People pagination cannot prove absence', () => {
    expect(() => googleContactsRepository.validateScope({ kind: 'account' })).toThrow(
      'unsupported-google-contacts-snapshot',
    );
    expect(() => googleContactsRepository.validateScope({ kind: 'time', version: 1, start: 0, end: 1 })).toThrow(
      'unsupported-google-contacts-snapshot',
    );
  });
});

describe('Google Contacts enumeration (task 14.2)', () => {
  it('enumerates live cards only, as every other repository does', () => {
    const db = open(':memory:');
    try {
      const live = seedRecord(db, 'google-contacts', 'live');
      const gone = seedRecord(db, 'google-contacts', 'gone');
      // A deleted record whose card row is still there (the repository's own
      // remove deletes it; a record marked deleted any other way must not
      // come back through enumeration).
      db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(gone.id);
      const ids = db.transaction(() =>
        googleContactsRepository.enumerateScope(db, live.account_id, { kind: 'account' }, '', 50).map((r) => r.id),
      )();
      expect(ids).toEqual([live.id]);
    } finally {
      db.close();
    }
  });
});

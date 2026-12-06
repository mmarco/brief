/**
 * Task 14.3: Content hides an account whose Disconnect is under way
 * (`disconnecting`) exactly as it hides one being deleted, the rule
 * SOURCE_ELIGIBLE applies to search and Ask.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { inspectContent, listInspectedContent } from './sourceInspection';
import { getGoogleSourceCard, googleCardAccounts, listGoogleSourceCards } from '../google/googleContactsCards';
import type { InspectionSource } from '../../shared/web/sourceInspection';

const opened: Db[] = [];
afterEach(() => {
  for (const d of opened.splice(0)) d.close();
});
const setPhase = (db: Db, accountId: string, phase: string): void => {
  db.prepare('UPDATE source_connections SET phase=? WHERE account_id=?').run(phase, accountId);
};

const LISTED: InspectionSource[] = [
  'gmail',
  'imessage',
  'apple-mail',
  'apple-notes',
  'google-calendar',
  'apple-calendar',
];

describe('a disconnecting account is hidden like a deleting one', () => {
  for (const source of LISTED) {
    it(`${source}: the list and the detail`, () => {
      const db = open(':memory:');
      opened.push(db);
      const record = seedRecord(db, source, 'r1');
      const request = { source, accountId: record.account_id, limit: 10 };
      expect(listInspectedContent(db, request).rows.length).toBeGreaterThan(0);
      expect(inspectContent(db, record.id)).not.toBeNull();
      for (const phase of ['disconnecting', 'deleting']) {
        setPhase(db, record.account_id, phase);
        expect(listInspectedContent(db, request), phase).toEqual({ rows: [], nextCursor: null });
        expect(inspectContent(db, record.id), phase).toBeNull();
      }
    });
  }

  it('Google Contacts cards', () => {
    const db = open(':memory:');
    opened.push(db);
    const record = seedRecord(db, 'google-contacts', 'card');
    expect(googleCardAccounts(db).map((a) => a.accountId)).toEqual([record.account_id]);
    expect(listGoogleSourceCards(db, record.account_id, null, 10).items.length).toBe(1);
    expect(getGoogleSourceCard(db, record.account_id, record.id)).not.toBeNull();
    for (const phase of ['disconnecting', 'deleting']) {
      setPhase(db, record.account_id, phase);
      expect(googleCardAccounts(db), phase).toEqual([]);
      expect(listGoogleSourceCards(db, record.account_id, null, 10), phase).toEqual({ items: [], nextCursor: null });
      expect(getGoogleSourceCard(db, record.account_id, record.id), phase).toBeNull();
    }
  });
});

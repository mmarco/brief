import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import { getInboxNavigation, setInboxNavigation } from './inboxNavigation';

let db: Db;
const shown = { choice: { kind: 'all' }, filtersShown: true, filtersRowShown: true, sort: 'newest' } as const;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());

it('starts on All sources with the filters shown, and round-trips every choice shape', () => {
  expect(getInboxNavigation(db)).toEqual({
    choice: { kind: 'all' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  });
  const gmail = seedRecord(db, 'gmail', 'g').account_id;
  for (const choice of [
    { kind: 'group', group: 'messaging' },
    { kind: 'source', source: 'gmail', accountId: null },
    { kind: 'source', source: 'gmail', accountId: gmail },
  ] as const) {
    const saved = { choice, filtersShown: false, filtersRowShown: true, sort: 'newest' } as const;
    expect(setInboxNavigation(db, saved, 5)).toEqual(saved);
    expect(getInboxNavigation(db)).toEqual(saved);
  }
});

it('falls back to All sources for a gone, deleting or sourceless account, and keeps a retained one', () => {
  const gmail = seedRecord(db, 'gmail', 'g').account_id;
  const slack = seedRecord(db, 'slack', 's').account_id;
  setInboxNavigation(db, { ...shown, choice: { kind: 'source', source: 'slack', accountId: slack } }, 1);
  setSourceEnabled(db, slack, false); // retained Disconnect: still selectable
  expect(getInboxNavigation(db).choice).toEqual({ kind: 'source', source: 'slack', accountId: slack });
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(slack);
  expect(getInboxNavigation(db)).toEqual({ ...shown, choice: { kind: 'all' } });
  setInboxNavigation(db, { ...shown, choice: { kind: 'source', source: 'gmail', accountId: null } }, 2);
  // Records first (they hold the account without a cascade), as inboxFiltersMigration.test.ts does.
  db.prepare('DELETE FROM source_records WHERE account_id=?').run(gmail);
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(gmail);
  expect(getInboxNavigation(db).choice).toEqual({ kind: 'all' });
  expect(() =>
    setInboxNavigation(db, { ...shown, choice: { kind: 'source', source: 'gmail', accountId: gmail } }, 3),
  ).toThrow('inbox-account-unavailable');
});

it('reports an unreadable row and falls back without throwing; refuses a malformed write', () => {
  db.prepare("UPDATE inbox_navigation_state SET choice_json='{not json',filters_shown=0").run();
  expect(getInboxNavigation(db)).toEqual({
    choice: { kind: 'all' },
    filtersShown: false,
    filtersRowShown: true,
    sort: 'newest',
    notice: 'unreadable',
  });
  db.prepare(`UPDATE inbox_navigation_state SET choice_json='{"kind":"group","group":"calendar"}'`).run();
  expect(getInboxNavigation(db).notice).toBe('unreadable');
  expect(() => setInboxNavigation(db, { ...shown, choice: { kind: 'nope' } as never })).toThrow(
    'invalid-inbox-navigation',
  );
  expect(db.prepare('SELECT filters_shown FROM inbox_navigation_state').pluck().get()).toBe(0); // the refused write changed nothing
});

it('saves the Filters row disclosure and the sort with the choice (harmonize-inbox-view-controls D2, D3)', () => {
  const next = { ...shown, choice: { kind: 'group', group: 'email' }, filtersRowShown: false, sort: 'oldest' } as const;
  expect(setInboxNavigation(db, next, 7)).toEqual(next);
  expect(getInboxNavigation(db)).toEqual(next);
  expect(() => setInboxNavigation(db, { ...next, sort: 'relevance' as never })).toThrow('invalid-inbox-navigation');
  expect(getInboxNavigation(db).sort).toBe('oldest'); // the refused write changed nothing
});

it('keeps the saved sort and Filters row when the choice falls back to All sources', () => {
  const slack = seedRecord(db, 'slack', 's').account_id;
  setInboxNavigation(
    db,
    { ...shown, choice: { kind: 'source', source: 'slack', accountId: slack }, filtersRowShown: false, sort: 'unread' },
    1,
  );
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(slack);
  expect(getInboxNavigation(db)).toEqual({ ...shown, filtersRowShown: false, sort: 'unread' });
});

it('remembers an explicit Newest choice independently of the legacy default', () => {
  expect(getInboxNavigation(db).explicitSort).toBeUndefined();
  expect(setInboxNavigation(db, { ...shown, explicitSort: true }).explicitSort).toBe(true);
  expect(getInboxNavigation(db).explicitSort).toBe(true);
});

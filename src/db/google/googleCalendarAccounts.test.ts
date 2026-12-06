import { describe, expect, it } from 'vitest';
import { open } from '../index';
import {
  activateGoogleCalendar,
  disableGoogleCalendar,
  enabledGoogleCalendarAccounts,
  googleCalendarAccounts,
} from './googleCalendarAccounts';
import { activateGmail } from '../gmail/gmailAccounts';
import { googleCalendarRepository } from './googleCalendar';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { sourceCheckpoint } from '../source/sourceSync';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';

describe('Google Calendar accounts', () => {
  it('uses the verified Google address, trimmed and lowercased, and never collapses tags or dots', () => {
    const db = open(':memory:');
    try {
      expect(activateGoogleCalendar(db, '  Me.Name+cal@Gmail.com ').key).toBe('me.name+cal@gmail.com');
      expect(() => activateGoogleCalendar(db, 'not an address')).toThrow('invalid-gmail-account');
    } finally {
      db.close();
    }
  });

  it('is never enabled by a Gmail account, a disabled account with records, or a checkpoint', () => {
    const db = open(':memory:');
    try {
      activateGmail(db, 'me@example.com', 0);
      const account = ensureSourceAccount(db, 'google-calendar', 'me@example.com');
      setSourceEnabled(db, account.id, true);
      const op = beginSourceOperation(db, account.id, 'google-calendar-v1');
      new SourceIngestion(
        db,
        { 'google-calendar': googleCalendarRepository },
        { limits: { records: 10, bytes: 1_000_000 } },
      ).accept(
        {
          contractVersion: 1,
          source: 'google-calendar',
          accountId: account.id,
          streamId: 'google-calendar-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: 'b',
          sequence: 0,
          checkpoint: { version: 1 },
          type: 'batch',
          terminal: false,
          mutations: [{ type: 'upsert', payload: fixturePayload('e1', 'google-calendar') }],
        },
        'available',
      );
      disableGoogleCalendar(db);
      expect(sourceCheckpoint(db, account.id, 'google-calendar-v1')).toEqual({ version: 1 });
      expect(readSourceRecords(db, account.id, ['e1']).get('e1')!.state).toBe('live');
      // A Gmail account for the same Google address, retained records and a checkpoint: still disabled.
      expect(enabledGoogleCalendarAccounts(db)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('keeps identities across disable and re-activation, and gives another account its own', () => {
    const db = open(':memory:');
    try {
      const first = activateGoogleCalendar(db, 'me@example.com');
      const op = beginSourceOperation(db, first.id, 'google-calendar-v1');
      new SourceIngestion(
        db,
        { 'google-calendar': googleCalendarRepository },
        { limits: { records: 10, bytes: 1_000_000 } },
      ).accept(
        {
          contractVersion: 1,
          source: 'google-calendar',
          accountId: first.id,
          streamId: 'google-calendar-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: 'b',
          sequence: 0,
          checkpoint: null,
          type: 'batch',
          terminal: false,
          mutations: [{ type: 'upsert', payload: fixturePayload('e1', 'google-calendar') }],
        },
        'available',
      );
      const recordId = readSourceRecords(db, first.id, ['e1']).get('e1')!.id;
      disableGoogleCalendar(db);
      expect(enabledGoogleCalendarAccounts(db)).toEqual([]);
      const again = activateGoogleCalendar(db, 'ME@example.com');
      expect(again.id).toBe(first.id);
      expect(again.generation).toBeGreaterThan(first.generation);
      expect(readSourceRecords(db, first.id, ['e1']).get('e1')!.id).toBe(recordId);
      const other = activateGoogleCalendar(db, 'other@example.com');
      expect(other.id).not.toBe(first.id);
      // Each Google account runs beside the others (add-multiple-google-accounts).
      expect(getSourceConnection(db, first.id)).toMatchObject({ enabled: 1, generation: again.generation });
      disableGoogleCalendar(db, 'other@example.com');
      expect(getSourceConnection(db, other.id).enabled).toBe(0);
      expect(getSourceConnection(db, first.id).enabled).toBe(1);
      expect(readSourceRecords(db, first.id, ['e1']).get('e1')!.state).toBe('live');
      expect(googleCalendarAccounts(db).map((a) => a.account_key)).toEqual(['me@example.com', 'other@example.com']);
    } finally {
      db.close();
    }
  });

  it('refuses to activate while the account deletion is pending', () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleCalendar(db, 'me@example.com');
      setSourceEnabled(db, account.id, false);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      expect(() => activateGoogleCalendar(db, 'me@example.com')).toThrow('google-calendar-cleanup-pending');
    } finally {
      db.close();
    }
  });
});

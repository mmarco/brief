import { describe, it, expect } from 'vitest';
import { open, type Db } from '../index';
import { beginSourceOperation, getSourceConnection, setSourceEnabled } from './sourceAccounts';
import { readSourceRecords } from './sourceRecords';
import { ensureProjectionTarget } from './sourceProjection';
import { activateGmail } from '../gmail/gmailAccounts';
import { activateImessage, IMESSAGE_FIXTURE_STORE } from '../imessage/imessageAccounts';
import { gmailRepository } from '../gmail/gmail';
import { imessageRepository } from '../imessage/imessage';
import {
  beginSourceDisconnect,
  deletingAccounts,
  finishSourceAccountDeletion,
  removeSourceRecords,
  retainedSourceData,
} from './sourceRetention';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { activateGoogleContacts } from '../google/googleContactsAccounts';
import { googleContactsRepository } from '../google/googleContactsRepository';
import type { SourceKind } from '../../source/contract';
import { setContactReplyChannel } from '../contacts/contactReplyChannels';

function ingest(db: Db, source: 'gmail' | 'imessage', accountId: string, keys: string[]): void {
  const op = beginSourceOperation(db, accountId, 'test');
  new SourceIngestion(
    db,
    { gmail: gmailRepository, imessage: imessageRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  ).accept(
    {
      contractVersion: 1,
      source,
      accountId,
      streamId: 'test',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'b',
      sequence: 0,
      checkpoint: { at: 1 },
      type: 'batch',
      terminal: true,
      mutations: keys.map((k) => ({ type: 'upsert' as const, payload: fixturePayload(k, source as SourceKind) })),
    },
    'available',
  );
}
/** A saved chat holding a copy of an imported message (D50). */
function saveChatCopy(db: Db): void {
  db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('chat','Saved',1,1)").run();
  db.prepare(
    "INSERT INTO chat_messages(id,chat_id,depth,role,content,status,created_at,updated_at) VALUES('msg','chat',0,'user','q','complete',1,1)",
  ).run();
  db.prepare(
    "INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,content_timestamp,entry_json,body_snapshot,origin,attached_at) VALUES('item','chat','msg','m1','imessage','personal',1,'{}','copied text','manual',1)",
  ).run();
}
const n = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

describe('source retention storage', () => {
  it('keep disables every account of the source and retains records and checkpoints', () => {
    const db = open(':memory:');
    try {
      const a = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'imessage', a.id, ['m1', 'm2']);
      expect(beginSourceDisconnect(db, 'imessage', 'keep')).toEqual([a.id]);
      expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'idle' });
      expect(getSourceConnection(db, a.id).generation).toBeGreaterThan(a.generation);
      expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(2);
      expect(n(db, 'SELECT count(*) n FROM source_checkpoints')).toBe(1);
      expect(retainedSourceData(db, 'imessage')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('delete removes only the chosen source, keeps tombstones and saved chats, then resets progress', () => {
    const db = open(':memory:');
    try {
      ensureProjectionTarget(db, 'fixture-target', 'source-v1');
      const im = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      const gm = activateGmail(db, 'me@example.test', 0);
      ingest(db, 'imessage', im.id, ['m1', 'm2', 'm3']);
      ingest(db, 'gmail', gm.id, ['g1']);
      saveChatCopy(db);
      const ids = readSourceRecords(db, im.id, ['m1']).get('m1')!.id;
      beginSourceDisconnect(db, 'imessage', 'delete');
      expect(getSourceConnection(db, im.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
      expect(getSourceConnection(db, gm.id)).toMatchObject({ enabled: 1, phase: 'idle' });
      expect(deletingAccounts(db, 'imessage')).toEqual([im.id]);
      expect(removeSourceRecords(db, 'imessage', im.id)).toBe(3);
      expect(removeSourceRecords(db, 'imessage', im.id)).toBe(0);
      const tombstone = readSourceRecords(db, im.id, ['m1']).get('m1')!;
      expect(tombstone).toMatchObject({ id: ids, state: 'deleted', revision: 2 });
      expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM imessage_chats')).toBe(0);
      expect(n(db, "SELECT count(*) n FROM source_projection_work WHERE action='delete'")).toBe(3);
      expect(n(db, 'SELECT count(*) n FROM gmail_messages')).toBe(1);
      expect(n(db, 'SELECT count(*) n FROM chat_context_items')).toBe(1);
      finishSourceAccountDeletion(db, 'imessage', im.id);
      expect(getSourceConnection(db, im.id).phase).toBe('idle');
      expect(n(db, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', im.id)).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM imessage_cutover_state')).toBe(0);
      // The account's unread start is kept on purpose (complete-uat-ws02 D3): a reconnect never reseeds.
      expect(n(db, 'SELECT count(*) n FROM chat_unread_starts WHERE account_id=?', im.id)).toBe(1);
      expect(() => finishSourceAccountDeletion(db, 'imessage', im.id)).toThrow('deletion-not-pending');
    } finally {
      db.close();
    }
  });

  // Value: protects=an account Delete leaves no reply-box choice naming it (contact-reply D148), while Keep and other
  // accounts keep theirs; fails_when=the finish stage leaves the account's contact_reply_channels rows, or removes
  // another account's; seam=beginSourceDisconnect -> finishSourceAccountDeletion
  it('account delete removes its reply channels', () => {
    const db = open(':memory:');
    try {
      const im = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      const gm = activateGmail(db, 'me@example.test', 0);
      setContactReplyChannel(
        db,
        { contactId: 'c1', source: 'imessage', accountId: im.id, address: '+14155550100', draftRef: 'd1' },
        1,
      );
      setContactReplyChannel(
        db,
        { contactId: 'c1', source: 'gmail', accountId: gm.id, address: 'jonas@example.test', draftRef: null },
        1,
      );
      beginSourceDisconnect(db, 'imessage', 'delete');
      expect(n(db, 'SELECT count(*) n FROM contact_reply_channels')).toBe(2);
      finishSourceAccountDeletion(db, 'imessage', im.id);
      expect(db.prepare('SELECT account_id FROM contact_reply_channels').pluck().all()).toEqual([gm.id]);
      // Keep leaves the choice: the account's records and conversations stay.
      beginSourceDisconnect(db, 'gmail', 'keep');
      expect(n(db, 'SELECT count(*) n FROM contact_reply_channels')).toBe(1);
    } finally {
      db.close();
    }
  });

  it('never removes records of an account that is not being deleted, and rejects an unknown choice', () => {
    const db = open(':memory:');
    try {
      const im = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
      ingest(db, 'imessage', im.id, ['m1']);
      expect(() => removeSourceRecords(db, 'imessage', im.id)).toThrow('deletion-not-pending');
      setSourceEnabled(db, im.id, false);
      expect(() => removeSourceRecords(db, 'imessage', im.id)).toThrow('deletion-not-pending');
      expect(() => beginSourceDisconnect(db, 'imessage', 'erase' as never)).toThrow('invalid-retention-request');
      expect(() => beginSourceDisconnect(db, 'outlook' as never, 'delete')).toThrow('invalid-retention-request');
      expect(n(db, 'SELECT count(*) n FROM imessage_messages')).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe('Google Contacts local retention', () => {
  it('deletes only Contacts source cards and progress, retaining Gmail and Calendar accounts', () => {
    const db = open(':memory:');
    try {
      const gmail = activateGmail(db, 'me@example.com', 0);
      ingest(db, 'gmail', gmail.id, ['g1']);
      const contacts = activateGoogleContacts(db, 'me@example.com');
      const op = beginSourceOperation(db, contacts.id, 'google-contacts-v1');
      new SourceIngestion(
        db,
        { 'google-contacts': googleContactsRepository },
        { limits: { records: 100, bytes: 1000000 } },
      ).accept(
        {
          contractVersion: 1,
          source: 'google-contacts',
          accountId: contacts.id,
          streamId: 'google-contacts-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: 'b',
          sequence: 0,
          checkpoint: { syncToken: 'private' },
          type: 'batch',
          terminal: true,
          mutations: ['1', '2'].map((k) => ({
            type: 'upsert' as const,
            payload: fixturePayload(k, 'google-contacts'),
          })),
        },
        'available',
      );
      db.prepare('INSERT INTO google_contacts_account_state(account_id,sync_token) VALUES(?,?)').run(
        contacts.id,
        'private',
      );
      expect(beginSourceDisconnect(db, 'google-contacts', 'delete')).toEqual([contacts.id]);
      expect(removeSourceRecords(db, 'google-contacts', contacts.id)).toBe(2);
      expect(removeSourceRecords(db, 'google-contacts', contacts.id)).toBe(0);
      finishSourceAccountDeletion(db, 'google-contacts', contacts.id);
      expect(n(db, 'SELECT count(*) n FROM google_contacts_cards')).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM google_contacts_card_identifiers')).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM google_contacts_account_state')).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', contacts.id)).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM gmail_messages')).toBe(1);
      expect(getSourceConnection(db, gmail.id).enabled).toBe(1);
    } finally {
      db.close();
    }
  });
});

describe('Google Calendar retention storage', () => {
  it("removes one account's occurrences, then its series, calendars and checkpoint, leaving Gmail of the same Google account", async () => {
    const { activateGoogleCalendar } = await import('../google/googleCalendarAccounts');
    const { googleCalendarRepository } = await import('../google/googleCalendar');
    const db = open(':memory:');
    try {
      const gmail = activateGmail(db, 'me@example.com', 0);
      ingest(db, 'gmail', gmail.id, ['g1']);
      const cal = activateGoogleCalendar(db, 'me@example.com');
      const op = beginSourceOperation(db, cal.id, 'google-calendar-v1');
      const occurrence = (id: string) => ({
        ...fixturePayload(id, 'google-calendar'),
        seriesId: 's',
        series: { state: 'fetched' as const, recurrence: ['RRULE:FREQ=DAILY'], updatedAt: 1 },
      });
      new SourceIngestion(
        db,
        { 'google-calendar': googleCalendarRepository },
        { limits: { records: 100, bytes: 1_000_000 } },
      ).accept(
        {
          contractVersion: 1,
          source: 'google-calendar',
          accountId: cal.id,
          streamId: 'google-calendar-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: 'b',
          sequence: 0,
          checkpoint: { version: 1 },
          type: 'batch',
          terminal: true,
          mutations: ['e1', 'e2', 'e3'].map((k) => ({ type: 'upsert' as const, payload: occurrence(k) })),
        },
        'available',
      );
      beginSourceDisconnect(db, 'google-calendar', 'delete');
      expect(deletingAccounts(db, 'google-calendar')).toEqual([cal.id]);
      expect(removeSourceRecords(db, 'google-calendar', cal.id)).toBe(3);
      expect(removeSourceRecords(db, 'google-calendar', cal.id)).toBe(0); // idempotent
      finishSourceAccountDeletion(db, 'google-calendar', cal.id);
      for (const table of ['google_calendar_events', 'google_calendar_series', 'google_calendar_calendars'])
        expect(n(db, `SELECT count(*) n FROM ${table}`)).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', cal.id)).toBe(0);
      expect(getSourceConnection(db, cal.id)).toMatchObject({ enabled: 0, phase: 'idle' });
      // Gmail records of the same Google account, and its enabled state, are untouched.
      expect(n(db, 'SELECT count(*) n FROM gmail_messages')).toBe(1);
      expect(getSourceConnection(db, gmail.id).enabled).toBe(1);
      expect(retainedSourceData(db, 'google-calendar')).toBe(false);
    } finally {
      db.close();
    }
  });
});

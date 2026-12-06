import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { defaultEnvelopeIndexOpener, latestReceivedAt, listMessages } from './envelope-index.js';
import { buildFixtureEnvelopeIndex, type FixtureMessage } from './test-fixtures.js';

describe('listMessages', () => {
  it('returns rows joined across subjects, summaries, addresses', () => {
    const db = buildFixtureEnvelopeIndex([
      {
        rowid: 1,
        messageIdHeader: '<abc@example.com>',
        subject: 'Q3 launch sync',
        subjectPrefix: 'Re: ',
        summary: "Reschedule to Thursday? I'm out Wed.",
        senderAddress: 'anna@example.com',
        senderName: 'Anna Lopez',
        recipients: ['team@example.com', 'mike@example.com'],
        dateReceivedSec: 1_778_446_156,
        dateSentSec: 1_778_446_100,
        conversationId: 42,
        deleted: 0,
      },
    ]);

    const rows = listMessages(db);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.subject).toBe('Q3 launch sync');
    expect(row.subjectPrefix).toBe('Re: ');
    expect(row.summary).toContain('Reschedule');
    expect(row.senderAddress).toBe('anna@example.com');
    expect(row.senderName).toBe('Anna Lopez');
    expect(row.recipientAddresses).toEqual(['team@example.com', 'mike@example.com']);
    expect(row.messageIdHeader).toBe('<abc@example.com>');
    expect(row.conversationId).toBe(42);
  });

  it('orders by date_received DESC', () => {
    const db = buildFixtureEnvelopeIndex([
      makeRow({ rowid: 1, subject: 'oldest', dateReceivedSec: 100 }),
      makeRow({ rowid: 2, subject: 'newest', dateReceivedSec: 300 }),
      makeRow({ rowid: 3, subject: 'middle', dateReceivedSec: 200 }),
    ]);
    const rows = listMessages(db);
    expect(rows.map((r) => r.subject)).toEqual(['newest', 'middle', 'oldest']);
  });

  it('honors the `since` cursor', () => {
    const db = buildFixtureEnvelopeIndex([
      makeRow({ rowid: 1, subject: 'old', dateReceivedSec: 100 }),
      makeRow({ rowid: 2, subject: 'new', dateReceivedSec: 200 }),
    ]);
    const rows = listMessages(db, { since: 100 });
    expect(rows.map((r) => r.subject)).toEqual(['new']);
  });

  it('excludes Junk / Spam / Bulk Mail mailbox messages', () => {
    const db = buildFixtureEnvelopeIndex([
      makeRow({ rowid: 1, subject: 'inbox-mail', mailboxUrl: 'imap://u@x/INBOX' }),
      makeRow({ rowid: 2, subject: 'junk-mail', mailboxUrl: 'imap://u@x/INBOX/Junk' }),
      makeRow({ rowid: 3, subject: 'spam-mail', mailboxUrl: 'imap://u@x/Spam' }),
      makeRow({ rowid: 4, subject: 'bulk-mail', mailboxUrl: 'imap://u@x/Bulk Mail' }),
      makeRow({ rowid: 5, subject: 'sent-mail', mailboxUrl: 'imap://u@x/Sent' }),
      makeRow({ rowid: 6, subject: 'draft-mail', mailboxUrl: 'imap://u@x/Drafts' }),
    ]);
    const subjects = listMessages(db)
      .map((r) => r.subject)
      .sort();
    expect(subjects).toEqual(['draft-mail', 'inbox-mail', 'sent-mail']);
  });

  it('excludes trashed (deleted=1) messages', () => {
    const db = buildFixtureEnvelopeIndex([
      makeRow({ rowid: 1, subject: 'kept', dateReceivedSec: 200 }),
      makeRow({ rowid: 2, subject: 'trashed', dateReceivedSec: 300, deleted: 1 }),
    ]);
    const rows = listMessages(db);
    expect(rows.map((r) => r.subject)).toEqual(['kept']);
  });

  it('substitutes empty strings for missing join rows', () => {
    // Insert a message that points at non-existent subject/summary/sender rows.
    const db = new Database(':memory:');
    schemaOnly(db);
    db.prepare(
      `INSERT INTO messages (ROWID, message_id, sender, subject_prefix, subject, summary, date_sent, date_received, conversation_id, mailbox, deleted, flags, read, flagged, size, is_urgent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0)`,
    ).run(1, 7777, 9999, '', 9999, 9999, 0, 100, 0, 1, 0);

    const rows = listMessages(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.subject).toBe('');
    expect(rows[0]!.summary).toBe('');
    expect(rows[0]!.senderAddress).toBe('');
    expect(rows[0]!.senderName).toBe('');
    expect(rows[0]!.recipientAddresses).toEqual([]);
  });

  it('caps the result set when `limit` is supplied', () => {
    const fixtures: FixtureMessage[] = [];
    for (let i = 0; i < 50; i++) {
      fixtures.push(makeRow({ rowid: i + 1, subject: `m${i}`, dateReceivedSec: i + 1 }));
    }
    const db = buildFixtureEnvelopeIndex(fixtures);
    const rows = listMessages(db, { limit: 10 });
    expect(rows).toHaveLength(10);
  });

  it('null message_id_header falls through as null (handled by mapper)', () => {
    const db = buildFixtureEnvelopeIndex([makeRow({ rowid: 1, subject: 'no-header', messageIdHeader: null })]);
    expect(listMessages(db)[0]!.messageIdHeader).toBeNull();
  });
});

describe('latestReceivedAt', () => {
  it('returns the largest date_received', () => {
    const db = buildFixtureEnvelopeIndex([
      makeRow({ rowid: 1, dateReceivedSec: 100 }),
      makeRow({ rowid: 2, dateReceivedSec: 500 }),
      makeRow({ rowid: 3, dateReceivedSec: 300 }),
    ]);
    expect(latestReceivedAt(db)).toBe(500);
  });

  it('returns 0 on an empty store', () => {
    const db = new Database(':memory:');
    schemaOnly(db);
    expect(latestReceivedAt(db)).toBe(0);
  });

  it('ignores trashed messages', () => {
    const db = buildFixtureEnvelopeIndex([
      makeRow({ rowid: 1, dateReceivedSec: 100 }),
      makeRow({ rowid: 2, dateReceivedSec: 999, deleted: 1 }),
    ]);
    expect(latestReceivedAt(db)).toBe(100);
  });
});

describe('defaultEnvelopeIndexOpener', () => {
  it('throws when the file does not exist', () => {
    expect(() => defaultEnvelopeIndexOpener('/nonexistent/envelope-index')).toThrow();
  });
});

function makeRow(over: Partial<FixtureMessage> & { rowid: number }): FixtureMessage {
  return {
    rowid: over.rowid,
    messageIdHeader:
      'messageIdHeader' in over ? (over.messageIdHeader as string | null) : `<m${over.rowid}@example.com>`,
    subject: over.subject ?? 'subject',
    subjectPrefix: over.subjectPrefix ?? '',
    summary: over.summary ?? 'preview text',
    senderAddress: over.senderAddress ?? 'sender@example.com',
    senderName: over.senderName ?? 'Sender Name',
    recipients: over.recipients ?? ['recipient@example.com'],
    dateReceivedSec: over.dateReceivedSec ?? 1_700_000_000,
    dateSentSec: over.dateSentSec ?? 1_700_000_000,
    conversationId: over.conversationId ?? over.rowid,
    deleted: over.deleted ?? 0,
    ...(over.mailboxUrl !== undefined ? { mailboxUrl: over.mailboxUrl } : {}),
  };
}

function schemaOnly(db: Database.Database): void {
  // Mirror the schema buildFixtureEnvelopeIndex creates but skip rows.
  db.exec(`
    CREATE TABLE messages (
      ROWID INTEGER PRIMARY KEY,
      message_id INTEGER,
      sender INTEGER,
      subject_prefix TEXT,
      subject INTEGER,
      summary INTEGER,
      date_sent INTEGER,
      date_received INTEGER,
      conversation_id INTEGER,
      mailbox INTEGER,
      deleted INTEGER,
      flags INTEGER,
      read INTEGER,
      flagged INTEGER,
      size INTEGER,
      is_urgent INTEGER
    );
    CREATE TABLE subjects (ROWID INTEGER PRIMARY KEY, subject TEXT NOT NULL);
    CREATE TABLE summaries (ROWID INTEGER PRIMARY KEY, summary TEXT NOT NULL);
    CREATE TABLE addresses (ROWID INTEGER PRIMARY KEY, address TEXT NOT NULL, comment TEXT NOT NULL);
    CREATE TABLE message_global_data (
      ROWID INTEGER PRIMARY KEY,
      message_id INTEGER,
      message_id_header TEXT
    );
    CREATE TABLE recipients (
      ROWID INTEGER PRIMARY KEY,
      message INTEGER,
      address INTEGER,
      type INTEGER,
      position INTEGER
    );
    CREATE TABLE mailboxes (
      ROWID INTEGER PRIMARY KEY,
      url TEXT NOT NULL,
      total_count INTEGER NOT NULL DEFAULT 0,
      unread_count INTEGER NOT NULL DEFAULT 0,
      deleted_count INTEGER NOT NULL DEFAULT 0,
      unseen_count INTEGER NOT NULL DEFAULT 0,
      unread_count_adjusted_for_duplicates INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX recipients_message_idx ON recipients(message);
    CREATE INDEX mgd_message_id_idx ON message_global_data(message_id);
  `);
}

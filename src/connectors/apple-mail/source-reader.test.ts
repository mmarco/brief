import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFixtureEnvelopeIndex, type FixtureMessage } from './test-fixtures';
import {
  mailAccountKey,
  mailHighWatermark,
  readMailPage,
  readExactMail,
  mailStoreBinding,
  assertMailStoreBinding,
  discoverMailAccounts,
  mailAccountPresent,
} from './source-reader';
const row = (id: number, extra: Partial<FixtureMessage> = {}): FixtureMessage => ({
  rowid: id,
  messageIdHeader: '<same@example.com>',
  subject: 'subject',
  subjectPrefix: '',
  summary: 'preview',
  senderAddress: 'from@example.com',
  senderName: 'From',
  recipients: [],
  dateReceivedSec: 100,
  dateSentSec: 0,
  conversationId: 0,
  deleted: 0,
  mailboxUrl: 'imap://ACCOUNT/INBOX',
  ...extra,
});
describe('typed Apple Mail reader', () => {
  for (const rootFirst of [false, true])
    it(`discovers concrete accounts beside an Exchange root (${rootFirst ? 'root first' : 'root last'})`, () => {
      const db = buildFixtureEnvelopeIndex([]);
      db.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
      const roots = ['ews://Account-A/', 'ews://Root-Only/'];
      const folders = ['imap://Account-A/INBOX', 'imap://ACCOUNT-B/Sent', 'imap://user%2Btag%40example.test/Inbox'];
      try {
        for (const url of rootFirst ? [...roots, ...folders] : [...folders, ...roots])
          db.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(url);
        expect(discoverMailAccounts(db)).toEqual(['Account-A', 'ACCOUNT-B', 'user+tag@example.test']);
        expect(mailAccountPresent(db, 'Account-A')).toBe(true);
        expect(mailAccountPresent(db, 'Root-Only')).toBe(false);
        expect(mailAccountPresent(db, 'absent')).toBe(false);
      } finally {
        db.close();
      }
    });
  it('root metadata alone is not account presence or a concrete message mailbox', () => {
    const db = buildFixtureEnvelopeIndex([]);
    db.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
    try {
      db.prepare('INSERT INTO mailboxes(url) VALUES(?)').run('ews://ACCOUNT/');
      expect(discoverMailAccounts(db)).toEqual([]);
      expect(mailAccountPresent(db, 'ACCOUNT')).toBe(false);
      expect(() => mailAccountKey('ews://ACCOUNT/')).toThrow('mail-account-unavailable');
    } finally {
      db.close();
    }
  });
  for (const url of [
    'ews://ACCOUNT',
    'ews:///',
    'ews://bad%ZZ/',
    'ews://a%2Fb/',
    'ews://a%5Cb/',
    'ews://a%00/',
    'ews://../',
  ])
    it(`rejects malformed root metadata: ${url}`, () => {
      const db = buildFixtureEnvelopeIndex([]);
      db.exec('CREATE TABLE attachments(message INTEGER,attachment_id TEXT,name TEXT)');
      try {
        db.prepare('INSERT INTO mailboxes(url) VALUES(?)').run(url);
        expect(() => discoverMailAccounts(db)).toThrow('mail-account-unavailable');
        expect(() => mailAccountPresent(db, 'absent')).toThrow('mail-account-unavailable');
      } finally {
        db.close();
      }
    });
  it('preserves authority and rejects unknown or unsafe accounts', () => {
    for (const authority of ['ACCOUNT', 'user+tag@example.com', 'local-uuid'])
      expect(mailAccountKey(`imap://${authority}/Inbox`)).toBe(authority);
    for (const url of ['', 'local:///Inbox', 'imap://../Inbox', 'imap://a%2Fb/Inbox', 'imap://a%00/Inbox'])
      expect(() => mailAccountKey(url)).toThrow();
  });
  it('uses source row identity and zero-based recipient roles instead of the legacy fixture join', () => {
    const db = buildFixtureEnvelopeIndex([row(1), row(2)]);
    const address = db
      .prepare("INSERT INTO addresses(address,comment) VALUES('same@example.com','Same')")
      .run().lastInsertRowid;
    const insert = db.prepare('INSERT INTO recipients(message,address,type,position) VALUES(?,?,?,?)');
    for (let role = 0; role < 3; role++) insert.run(1, address, role, 0);
    const result = readMailPage(db, { account: 'ACCOUNT', after: 0, through: 2, since: 0, limit: 200 });
    expect(result.rows.map((r) => r.rowid)).toEqual([1, 2]);
    expect(result.rows[0]!.messageId).not.toBe(1);
    expect(result.rows[0]!.participants.map((p) => p.role)).toEqual(['sender', 'to', 'cc', 'bcc']);
    expect(result.rows[1]!.participants).toHaveLength(1);
    expect(result.rows[0]!.sentAt).toBeNull();
    expect(result.rows[0]!.conversationId).toBeNull();
    db.prepare('UPDATE recipients SET type=9 WHERE type=2').run();
    expect(() => readExactMail(db, 1)).toThrow('mail-recipient-role-unavailable');
    db.close();
  });
  it('keeps same RFC IDs separate and fixed bounds exclude later inserts without losing equal timestamps', () => {
    const db = buildFixtureEnvelopeIndex([
      row(1),
      row(2),
      row(3, { mailboxUrl: 'imap://OTHER/Inbox' }),
      row(4, { mailboxUrl: 'imap://ACCOUNT/Sent' }),
      row(5, { mailboxUrl: 'imap://ACCOUNT/Drafts' }),
    ]);
    const through = mailHighWatermark(db);
    db.exec(
      'INSERT INTO messages(ROWID,message_id,date_received,mailbox,deleted,flags,read,flagged) VALUES(99,99,100,1,0,0,0,0)',
    );
    let after = 0;
    const ids: number[] = [];
    for (;;) {
      const p = readMailPage(db, { account: 'ACCOUNT', after, through, since: 0, limit: 2 });
      ids.push(...p.rows.map((r) => r.rowid));
      after = p.cursor;
      if (p.done) break;
    }
    expect(ids).toEqual([1, 2, 4, 5]);
    expect(
      readMailPage(db, {
        account: 'ACCOUNT',
        after: through,
        through: mailHighWatermark(db),
        since: 0,
        limit: 200,
      }).rows.map((r) => r.rowid),
    ).toEqual([99]);
    db.exec("UPDATE subjects SET subject='edited'");
    expect(readExactMail(db, 1)?.subject).toBe('edited');
    db.prepare('UPDATE mailboxes SET url=? WHERE url=?').run('imap://ACCOUNT/Renamed', 'imap://ACCOUNT/INBOX');
    expect(readExactMail(db, 1)!.rowid).toBe(1);
    db.close();
  });
  it('excludes new spam/deleted/unknown-date records while exact reads retain deletion evidence', () => {
    const db = buildFixtureEnvelopeIndex([
      row(1, { mailboxUrl: 'imap://ACCOUNT/Junk' }),
      row(2, { deleted: 1 }),
      row(3, { dateReceivedSec: 0 }),
      row(4),
    ]);
    expect(
      readMailPage(db, { account: 'ACCOUNT', after: 0, through: 4, since: 0, limit: 200 }).rows.map((r) => r.rowid),
    ).toEqual([4]);
    expect(readExactMail(db, 2)?.deleted).toBe(true);
    expect(readExactMail(db, 3)?.receivedAt).toBeNull();
    expect(readExactMail(db, 9)).toBeNull();
    db.close();
  });
  it('does not impose the legacy 100000-row ceiling', () => {
    const db = buildFixtureEnvelopeIndex([row(1)]);
    db.exec(`WITH RECURSIVE n(x) AS (VALUES(2) UNION ALL SELECT x+1 FROM n WHERE x<100005)
   INSERT INTO messages(ROWID,message_id,subject,date_received,mailbox,deleted,flags,read,flagged)
   SELECT x,x,1,100,1,0,0,0,0 FROM n`);
    let count = 0,
      after = 0;
    for (;;) {
      const p = readMailPage(db, { account: 'ACCOUNT', after, through: mailHighWatermark(db), since: 0, limit: 200 });
      count += p.rows.length;
      after = p.cursor;
      if (p.done) break;
    }
    expect(count).toBe(100005);
    db.close();
  });
  it('detects index replacement without touching original data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mail-binding-'));
    try {
      const file = join(dir, 'index');
      writeFileSync(file, 'one');
      const binding = mailStoreBinding(file);
      assertMailStoreBinding(binding);
      writeFileSync(join(dir, 'replacement'), 'two');
      renameSync(join(dir, 'replacement'), file);
      expect(() => assertMailStoreBinding(binding)).toThrow('mail-store-reimport-required');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
it('preserves 64-bit provenance exactly and applies each supported date window', () => {
  const now = 2000000000;
  const db = buildFixtureEnvelopeIndex([
    row(1, { dateReceivedSec: now - 91 * 86400 }),
    row(2, { dateReceivedSec: now - 181 * 86400 }),
    row(3, { dateReceivedSec: now - 366 * 86400 }),
  ]);
  try {
    db.exec('UPDATE messages SET message_id=9223372036854775806,conversation_id=9223372036854775805 WHERE ROWID=1');
    expect(readExactMail(db, 1)).toMatchObject({
      messageId: '9223372036854775806',
      conversationId: '9223372036854775805',
    });
    for (const [days, count] of [
      [90, 0],
      [180, 1],
      [365, 2],
      [730, 3],
    ])
      expect(
        readMailPage(db, { account: 'ACCOUNT', after: 0, through: 3, since: now - days! * 86400, limit: 200 }).rows,
      ).toHaveLength(count!);
  } finally {
    db.close();
  }
});

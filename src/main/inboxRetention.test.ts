import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../db/index';
import { seedRecord } from '../db/rag/testing';
import { setMailStar } from '../db/inbox/inboxMailStars';
import { removeInboxAccountState } from '../db/inbox/inboxRetention';
import { removeSourceRecords } from '../db/source/sourceRetention';
import { snapshotInboxReadJob } from '../db/chat/chatReadJobs';
import { disconnectSource, type RetentionPorts } from './sourceRetention';

let db: Db;
const now = Date.UTC(2026, 9, 12);
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
const count = (table: string, accountId: string) =>
  db.prepare(`SELECT count(*) FROM ${table} WHERE account_id=?`).pluck().get(accountId);

it("Keep leaves a Brief mail star and the account's Mark all read rows; Delete removes them", async () => {
  const mail = seedRecord(db, 'gmail', 'g1'),
    chat = seedRecord(db, 'imessage', 'm1');
  setMailStar(db, { source: 'gmail', accountId: mail.account_id, identity: { kind: 'record', id: mail.id } }, true);
  const job = snapshotInboxReadJob(
    db,
    { choice: { kind: 'all' }, accountIds: [mail.account_id, chat.account_id], recordIds: [mail.id, chat.id] },
    now,
  );
  db.prepare("UPDATE chat_mark_read_jobs SET state='paused' WHERE id=?").run(job.id);
  // The ports run the backfill worker's delete-source-data stage in order: Inbox state, then records.
  const ports: RetentionPorts = {
    quiesce: async () => {},
    release: async () => {},
    deleteRecords: async (_s, account) => {
      await removeInboxAccountState(db, account);
      removeSourceRecords(db, 'gmail', account);
    },
    cleanupFiles: async () => {},
  };
  expect(await disconnectSource(db, 'gmail', 'keep', ports, mail.account_id)).toEqual({ cleanup: 'complete' });
  expect(count('inbox_mail_stars', mail.account_id)).toBe(1);
  expect(count('chat_mark_read_records', mail.account_id)).toBe(1);
  expect(await disconnectSource(db, 'gmail', 'delete', ports, mail.account_id)).toEqual({ cleanup: 'complete' });
  expect(count('inbox_mail_stars', mail.account_id)).toBe(0);
  expect(count('chat_mark_read_accounts', mail.account_id)).toBe(0);
  expect(count('chat_mark_read_records', mail.account_id)).toBe(0);
  expect(count('chat_mark_read_records', chat.account_id)).toBe(1);
});

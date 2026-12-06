import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { listMailStars, mailStarSql, setMailStar } from './inboxMailStars';
let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());
const mail = (key: string, thread: string | null, revision = 1) =>
  seedRecord(db, 'gmail', key, {
    revision,
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = thread;
        p.labels = [];
      }
    },
  });
it('stars and unstars a thread and a threadless message, idempotently, writing no source row', () => {
  const a = mail('a', 't1'),
    b = mail('b', null);
  const labels = db.prepare('SELECT * FROM gmail_message_labels ORDER BY record_id,label').all();
  const thread = { source: 'gmail' as const, accountId: a.account_id, identity: { kind: 'native' as const, id: 't1' } };
  const single = { source: 'gmail' as const, accountId: b.account_id, identity: { kind: 'record' as const, id: b.id } };
  setMailStar(db, thread, true, 1);
  setMailStar(db, thread, true, 2);
  setMailStar(db, single, true, 3);
  expect(listMailStars(db, a.account_id)).toEqual([
    { identityKind: 'native', identityId: 't1', createdAt: 1 },
    { identityKind: 'record', identityId: b.id, createdAt: 3 },
  ]);
  setMailStar(db, single, false);
  expect(listMailStars(db, a.account_id)).toEqual([{ identityKind: 'native', identityId: 't1', createdAt: 1 }]);
  expect(db.prepare('SELECT * FROM gmail_message_labels ORDER BY record_id,label').all()).toEqual(labels);
});
// Value: protects=a star placed on a threadless message can be removed after the message gains a thread (dec-mail-star-record-key); fails_when=unstar deletes only the native key; why_new=Review Focus 3; seam=none
it('unstarring the thread also removes a record star placed before the thread id arrived', () => {
  const lone = mail('lone', null);
  setMailStar(db, { source: 'gmail', accountId: lone.account_id, identity: { kind: 'record', id: lone.id } }, true, 1);
  mail('lone', 't9', 2); // a later import gives it a thread
  mail('reply', 't9');
  setMailStar(db, { source: 'gmail', accountId: lone.account_id, identity: { kind: 'native', id: 't9' } }, false);
  expect(listMailStars(db, lone.account_id)).toEqual([]);
});
it('refuses a chat source, a missing conversation and a removing account', () => {
  const a = mail('a', 't1');
  expect(() =>
    setMailStar(db, { source: 'slack', accountId: a.account_id, identity: { kind: 'native', id: 'C' } }, true),
  ).toThrow('inbox-star-unsupported');
  expect(() =>
    setMailStar(db, { source: 'gmail', accountId: a.account_id, identity: { kind: 'native', id: 'nope' } }, true),
  ).toThrow('inbox-star-target-missing');
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(a.account_id);
  expect(() =>
    setMailStar(db, { source: 'gmail', accountId: a.account_id, identity: { kind: 'native', id: 't1' } }, true),
  ).toThrow('inbox-account-removing');
});
it('mailStarSql selects a starred thread’s messages and a starred message, for its account only', () => {
  const a = mail('a', 't1'),
    reply = mail('reply', 't1'),
    lone = mail('lone', null);
  mail('other', 't2');
  setMailStar(db, { source: 'gmail', accountId: a.account_id, identity: { kind: 'native', id: 't1' } }, true, 1);
  setMailStar(db, { source: 'gmail', accountId: a.account_id, identity: { kind: 'record', id: lone.id } }, true, 2);
  const ids = (account: string) =>
    (db.prepare(mailStarSql('gmail')).all({ account }) as { record_id: string }[]).map((r) => r.record_id).sort();
  expect(ids(a.account_id)).toEqual([a.id, reply.id, lone.id].sort());
  expect(ids('another-account')).toEqual([]);
  expect(() => db.prepare(mailStarSql('apple-mail'))).not.toThrow();
});
// Value: protects=a Brief star on Outlook mail is written only for a conversation with a message in a held folder, and
// mailStarSql reads Outlook through its own history index; fails_when=isMail refuses Outlook or a Deleted Items-only
// thread can be starred; why_new=add-microsoft-outlook-mail 7.2; seam=none
it('stars an Outlook thread with a held message, and refuses one held only in Deleted Items', () => {
  const kept = seedRecord(db, 'outlook-mail', 'kept', {
    edit: (p) => {
      if (p.source === 'outlook-mail') p.threadId = 'conv-kept';
    },
  });
  seedRecord(db, 'outlook-mail', 'binned', {
    folder: { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
    edit: (p) => {
      if (p.source === 'outlook-mail') p.threadId = 'conv-binned';
    },
  });
  const ref = (id: string) =>
    ({ source: 'outlook-mail', accountId: kept.account_id, identity: { kind: 'native', id } }) as const;
  setMailStar(db, ref('conv-kept'), true, 1);
  expect(() => setMailStar(db, ref('conv-binned'), true, 2)).toThrow('inbox-star-target-missing');
  expect(listMailStars(db, kept.account_id)).toEqual([
    { identityKind: 'native', identityId: 'conv-kept', createdAt: 1 },
  ]);
  expect(
    (db.prepare(mailStarSql('outlook-mail')).all({ account: kept.account_id }) as { record_id: string }[]).map(
      (r) => r.record_id,
    ),
  ).toEqual([kept.id]);
});

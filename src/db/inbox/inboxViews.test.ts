import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { inboxViewFilter } from './inboxViews';

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());

it("binds only the qualified Apple Mail account's role mailboxes, never every account's", () => {
  const box = (key: string, mailbox: string, account: string) =>
    seedRecord(db, 'apple-mail', key, {
      accountKey: account,
      edit: (p) => {
        if (p.source === 'apple-mail') p.mailboxKey = mailbox;
      },
    }).account_id;
  const a = box('a1', 'imap://a/Sent', 'a');
  box('a2', 'imap://a/Drafts', 'a');
  const b = box('b1', 'imap://b/Sent%20Messages', 'b');
  const bound = (id: string, view: 'sent' | 'drafts') =>
    JSON.parse(String(inboxViewFilter(db, { id, source: 'apple-mail' }, view).params?.roleMailboxes)) as string[];
  expect(bound(a, 'sent')).toEqual(['imap://a/Sent']);
  expect(bound(b, 'sent')).toEqual(['imap://b/Sent%20Messages']);
  expect(bound(a, 'drafts')).toEqual(['imap://a/Drafts']);
  expect(bound(b, 'drafts')).toEqual([]);
});

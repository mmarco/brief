import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { appleMailRoleMailboxKeys, classifyAppleMailMailbox } from './appleMailMailboxRole';
it.each([
  ['imap://acct/Sent%20Messages', 'sent'],
  ['imap://acct/Sent', 'sent'],
  ['IMAP://acct/sent%20items', 'sent'],
  ['imap://acct/%5BGmail%5D/Sent%20Mail', 'sent'],
  ['imap://acct/[Gmail]/Drafts', 'drafts'],
  ['imap://acct/%5BGoogle%20Mail%5D/Sent%20Mail', 'sent'],
  ['imap://acct/INBOX.Sent', 'sent'],
  ['imap://acct/INBOX/Drafts', 'drafts'],
  ['imap://acct/Itens%20Enviados', 'sent'],
  ['imap://acct/Mensagens%20Enviadas', 'sent'],
  ['imap://acct/Rascunhos', 'drafts'],
  ['imap://acct/Borradores', 'drafts'],
  ['imap://acct/Elementos%20enviados', 'sent'],
  ['local://acct/Drafts', 'drafts'],
  ['imap://acct/Deleted%20Messages', 'trash'],
  ['imap://acct/%5BGmail%5D/Trash', 'trash'],
  ['imap://acct/[Gmail]/Bin', 'trash'],
  ['imap://acct/Deleted%20Items', 'trash'],
  ['imap://acct/INBOX.Trash', 'trash'],
  ['imap://acct/Lixeira', 'trash'],
  ['imap://acct/Itens%20Exclu%C3%ADdos', 'trash'],
  ['imap://acct/Papelera', 'trash'],
  ['imap://acct/Clients/Trash', null],
  ['local://acct/Outbox', null],
  ['local://acct/SendLater', null],
  ['imap://acct/Clients/Sent', null],
  ['imap://acct/INBOX', null],
  ['imap://acct/Sent%ZZ', null],
  ['ews://acct/Sent%20Items', null],
  ['imap:///Sent', null],
  ['imap://acct', null],
  ['Sent', null],
] as const)('%s is %s', (url, role) => expect(classifyAppleMailMailbox(url)).toBe(role));

let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());
it('finds each account’s role mailboxes from its distinct keys only', () => {
  const box = (key: string, mailbox: string, account: string) =>
    seedRecord(db, 'apple-mail', key, {
      accountKey: account,
      edit: (p) => {
        if (p.source === 'apple-mail') p.mailboxKey = mailbox;
      },
    });
  const a = box('a1', 'imap://a/Sent%20Messages', 'a').account_id;
  box('a2', 'imap://a/Sent%20Messages', 'a');
  box('a3', 'imap://a/INBOX', 'a');
  box('a4', 'imap://a/Drafts', 'a');
  const b = box('b1', 'imap://b/%5BGmail%5D/Sent%20Mail', 'b').account_id;
  expect(appleMailRoleMailboxKeys(db, 'sent', [a])).toEqual(['imap://a/Sent%20Messages']);
  expect(appleMailRoleMailboxKeys(db, 'sent', [a, b]).sort()).toEqual([
    'imap://a/Sent%20Messages',
    'imap://b/%5BGmail%5D/Sent%20Mail',
  ]);
  expect(appleMailRoleMailboxKeys(db, 'drafts', [b])).toEqual([]);
  expect(appleMailRoleMailboxKeys(db, 'drafts', [])).toEqual([]);
});
it('names a mailbox key two accounts share once', () => {
  const box = (key: string, account: string) =>
    seedRecord(db, 'apple-mail', key, {
      accountKey: account,
      edit: (p) => {
        if (p.source === 'apple-mail') p.mailboxKey = 'imap://shared/Sent';
      },
    }).account_id;
  expect(appleMailRoleMailboxKeys(db, 'sent', [box('a', 'a'), box('b', 'b')])).toEqual(['imap://shared/Sent']);
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setDefaultLevels } from '../contacts/contactGroups';
import { stepContactProjection } from '../contacts/contactProjection';
import { listInspectedContent } from '../source/sourceInspection';
import { listInboxConversations } from './inboxConversations';
import { setRecordRead } from './recordReadState';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { setIdentityHolders } from '../contacts/contactShares';
import { getContact } from '../contacts/contacts';

const sources = ['gmail', 'apple-mail', 'outlook-mail'] as const;
type MailSource = (typeof sources)[number];
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, 1);
});
afterEach(() => db.close());

function mail(
  source: MailSource,
  key: string,
  name: string | null,
  options: { thread?: string; timestamp?: number; outgoing?: boolean; noSender?: boolean; revision?: number } = {},
) {
  if (options.outgoing) {
    const own = ensureSourceAccount(db, 'gmail', 'updates@partner.example');
    setSourceEnabled(db, own.id, true);
  }
  return seedRecord(db, source, key, {
    ...(options.revision === undefined ? {} : { revision: options.revision }),
    edit: (p) => {
      if (p.source !== 'gmail' && p.source !== 'apple-mail' && p.source !== 'outlook-mail') return;
      p.threadId = options.thread ?? key;
      p.timestamp = options.timestamp ?? 100;
      p.participants = options.noSender
        ? []
        : [
            { role: 'sender', kind: 'email', value: 'updates@partner.example', ...(name === null ? {} : { name }) },
            { role: 'to', kind: 'email', value: 'reader@example.test', name: 'Reader' },
          ];
      if (p.source === 'gmail') p.labels = ['INBOX', 'UNREAD'];
      if (p.source === 'apple-mail') {
        p.mailboxKey = 'imap://account/Inbox';
        p.read = false;
      }
      if (p.source === 'outlook-mail') {
        p.folder = { id: 'inbox', role: 'inbox', name: 'Inbox', held: true };
        p.isRead = false;
      }
    },
  });
}

async function settle() {
  for (let i = 0; i < 12; i++) await stepContactProjection(db, 'US');
}

function card(name = 'Anna Lopez') {
  seedRecord(db, 'apple-contacts', 'anna', {
    edit: (p) => {
      if (p.source !== 'apple-contacts') return;
      p.displayName = name;
      p.title = name;
      p.identifiers = [
        { kind: 'email', label: 'work', value: 'updates@partner.example', normalizedValue: 'updates@partner.example' },
      ];
    },
  });
}

describe.each(sources)('%s Inbox email names', (source) => {
  const rows = (unread = false) => listInboxConversations(db, { source, limit: 50, unread }, 1000).rows;

  it('uses the stored From name before Contact projection completes', () => {
    mail(source, 'updates', 'Partner Updates');
    expect(rows()[0]?.representative.who).toMatchObject({
      name: 'Partner Updates',
      identity: 'updates@partner.example',
      contact: null,
    });
  });

  it('keeps the eligible Contact name ahead of the email name', async () => {
    card();
    mail(source, 'updates', 'Anna at Partner');
    await settle();
    expect(rows()[0]?.representative.who).toMatchObject({ name: 'Anna Lopez', contact: { verified: true } });
  });

  it('uses each representative name without borrowing from another email', async () => {
    mail(source, 'billing', 'Partner Billing');
    mail(source, 'support', 'Partner Support');
    mail(source, 'nameless', null);
    await settle();
    const names = Object.fromEntries(rows().map((r) => [r.representative.id, r.representative.who?.name]));
    expect(names).toEqual({
      [`${source}:billing`]: 'Partner Billing',
      [`${source}:support`]: 'Partner Support',
      [`${source}:nameless`]: 'updates@partner.example',
    });
  });

  it.each([
    [null, 'updates@partner.example'],
    ['  \t\n ', 'updates@partner.example'],
    ['\u0000', 'updates@partner.example'],
    ['  João 你好  ', 'João 你好'],
    ['<b>Partner</b>', '<b>Partner</b>'],
  ])('keeps a truthful plain-text fallback for %j', (name, expected) => {
    mail(source, 'updates', name);
    expect(rows()[0]?.representative.who?.name).toBe(expected);
  });

  it('does not rename Content or change Contact evidence', async () => {
    const record = mail(source, 'updates', 'Anna Lopez');
    await settle();
    const request = { source, accountId: record.account_id, limit: 50 };
    const before = listInspectedContent(db, request).rows;
    const who = rows()[0]?.representative.who;
    expect(who).toMatchObject({
      name: 'Anna Lopez',
      identity: 'updates@partner.example',
      contact: { verified: false },
    });
    expect(listInspectedContent(db, request).rows).toEqual(before);
    expect(before[0]?.who?.name).toBe('updates@partner.example');
    expect(who?.contact?.avatarUri).toBeNull();
    expect(getContact(db, who!.contact!.id)?.status).toBe('unknown');
  });

  it.each([null, 'Partner desk'])('preserves shared addresses labelled %j', async (label) => {
    card();
    seedRecord(db, 'apple-contacts', 'other', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Bob Chen';
        p.title = 'Bob Chen';
        p.identifiers = [
          { kind: 'email', label: 'work', value: 'bob@example.test', normalizedValue: 'bob@example.test' },
        ];
      },
    });
    mail(source, 'shared', 'Anna at Partner');
    await settle();
    const ids = db
      .prepare(
        "SELECT contact_id FROM contact_identities WHERE identity_value IN ('updates@partner.example','bob@example.test')",
      )
      .pluck()
      .all() as string[];
    setIdentityHolders(db, { kind: 'email', value: 'updates@partner.example' }, ids, label, 500);
    expect(rows()[0]?.representative.who).toMatchObject({
      name: label ?? 'updates@partner.example',
      contact: null,
      shared: { label },
    });
  });

  it('uses held names while the connection reports an error', () => {
    const record = mail(source, 'offline', 'Partner Updates');
    db.prepare("UPDATE source_connections SET phase='error' WHERE account_id=?").run(record.account_id);
    expect(rows()[0]?.representative.who?.name).toBe('Partner Updates');
  });

  it('uses the latest incoming preview while opening the older unread target', () => {
    const older = mail(source, 'older', 'Older sender', { thread: 'same', timestamp: 100 });
    const latest = mail(source, 'latest', 'Latest sender', { thread: 'same', timestamp: 200 });
    setRecordRead(db, latest.id, true, 300);
    const row = rows(true)[0]!;
    expect(row.representative.id).toBe(latest.id);
    expect(row.representative.who?.name).toBe('Latest sender');
    expect(row.targetId).toBe(older.id);
    expect(row.messageCount).toBe(1);
    expect(row.unreadCount).toBe(1);
  });

  it('preserves outgoing recipient labels', async () => {
    mail(source, 'outgoing', 'Do not show me', { outgoing: true });
    await settle();
    expect(rows()[0]?.representative.who).toMatchObject({ name: 'reader@example.test', to: true });
  });

  it('does not invent a sender from a name when no sender exists', () => {
    mail(source, 'absent', 'Imaginary sender', { noSender: true });
    expect(rows()[0]?.representative.who).toBeNull();
  });

  it('refreshes the name after a source revision and a Contact commit', async () => {
    mail(source, 'updates', 'Partner Billing');
    expect(rows()[0]?.representative.who?.name).toBe('Partner Billing');
    mail(source, 'updates', 'Partner Support', { revision: 2 });
    expect(rows()[0]?.representative.who?.name).toBe('Partner Support');
    card();
    await settle();
    expect(rows()[0]?.representative.who?.name).toBe('Anna Lopez');
  });
});

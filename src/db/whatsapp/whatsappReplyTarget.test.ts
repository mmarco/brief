import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import type { SourceRecord } from '../source/sourceRecords';
import { prepareWhatsappQuote, prepareWhatsappReaction, validateWhatsappQuote } from './whatsappReplyTarget';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

it('prepares the exact stored chat, message and native sender, not display text', () => {
  const record = seedRecord(db, 'whatsapp', 'same preview');
  const quote = prepareWhatsappQuote(db, record.id);
  expect(quote).toMatchObject({
    accountId: record.account_id,
    chatJid: '14155552671@s.whatsapp.net',
    recordId: record.id,
    messageId: 'same preview',
    senderJid: '14155552671@s.whatsapp.net',
  });
  expect(validateWhatsappQuote(db, quote, quote.accountId, quote.chatJid)).toEqual(quote);
  expect(() =>
    validateWhatsappQuote(db, { ...quote, senderJid: 'other@s.whatsapp.net' }, quote.accountId, quote.chatJid),
  ).toThrow();
  expect(() => validateWhatsappQuote(db, quote, 'other-account', quote.chatJid)).toThrow();
  expect(() => validateWhatsappQuote(db, quote, quote.accountId, 'other@s.whatsapp.net')).toThrow();
});

// add-emoji-reactions-and-picker D4: the reaction target comes from the stored message, as a quote does.
describe('prepareWhatsappReaction', () => {
  const GROUP = '120363000000000001@g.us';
  const BEN = { jid: '14155552672@s.whatsapp.net', kind: 'phone' as const, value: '+14155552672', name: 'Ben' };
  const ME = { jid: '14155552699@s.whatsapp.net', kind: 'phone' as const, value: '+14155552699', name: null };
  const linked = (accountId: string, linkState: 'linked' | 'logged-out' = 'linked'): void => {
    db.prepare(
      `INSERT OR REPLACE INTO whatsapp_stores(store_id,account_id,store_epoch,own_jid,link_state,created_at,linked_at)
       VALUES(?,?,'epoch-1',?,?,1,1)`,
    ).run(`store-${accountId}`, accountId, ME.jid, linkState);
    setSourceEnabled(db, accountId, true);
  };
  const groupMessage = (key: string, fromMe: boolean): SourceRecord =>
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.chatKey = GROUP;
        p.nativeKey = JSON.stringify([GROUP, key]);
        p.chat = { kind: 'group', name: 'Family', members: [BEN] };
        p.direction = fromMe ? 'outgoing' : 'incoming';
        p.participants = fromMe
          ? [
              { role: 'sender', self: true, party: ME },
              { role: 'to', self: false, party: BEN },
            ]
          : [
              { role: 'sender', self: false, party: BEN },
              { role: 'to', self: true, party: ME },
            ];
      },
    });

  it('targets a direct message by its chat and message, with no sender', () => {
    const record = seedRecord(db, 'whatsapp', 'direct-1');
    linked(record.account_id);
    expect(prepareWhatsappReaction(db, record.id)).toEqual({
      accountId: record.account_id,
      chatJid: '14155552671@s.whatsapp.net',
      messageId: 'direct-1',
      senderJid: null,
    });
  });

  it("names the sender's bare JID for another person's group message, and the linked JID for the user's own", () => {
    const theirs = groupMessage('fam-1', false);
    linked(theirs.account_id);
    expect(prepareWhatsappReaction(db, theirs.id)).toEqual({
      accountId: theirs.account_id,
      chatJid: GROUP,
      messageId: 'fam-1',
      senderJid: BEN.jid,
    });
    const mine = groupMessage('fam-2', true);
    expect(prepareWhatsappReaction(db, mine.id)).toMatchObject({ chatJid: GROUP, senderJid: ME.jid });
  });

  it('refuses a deleted record, a message deleted at the source and a record Brief does not hold', () => {
    const record = seedRecord(db, 'whatsapp', 'gone');
    linked(record.account_id);
    expect(prepareWhatsappReaction(db, 'whatsapp:missing')).toEqual({ refused: 'target-unavailable' });
    db.prepare('UPDATE whatsapp_messages SET deleted_at=1,deletion_reason=? WHERE record_id=?').run(
      'sender-deleted',
      record.id,
    );
    expect(prepareWhatsappReaction(db, record.id)).toEqual({ refused: 'target-unavailable' });
    const other = seedRecord(db, 'whatsapp', 'removed');
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(other.id);
    expect(prepareWhatsappReaction(db, other.id)).toEqual({ refused: 'target-unavailable' });
  });

  it('refuses a disabled, link-lost, store-less or deleting account', () => {
    const record = seedRecord(db, 'whatsapp', 'account');
    expect(prepareWhatsappReaction(db, record.id)).toEqual({ refused: 'account-unavailable' });
    linked(record.account_id);
    expect(prepareWhatsappReaction(db, record.id)).toMatchObject({ messageId: 'account' });
    setSourceEnabled(db, record.account_id, false);
    expect(prepareWhatsappReaction(db, record.id)).toEqual({ refused: 'account-unavailable' });
    linked(record.account_id, 'logged-out');
    expect(prepareWhatsappReaction(db, record.id)).toEqual({ refused: 'account-unavailable' });
    linked(record.account_id);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
    expect(prepareWhatsappReaction(db, record.id)).toEqual({ refused: 'account-unavailable' });
  });

  it('prepares its statement once per connection: main reads it for every live message of a reader page', () => {
    const record = seedRecord(db, 'whatsapp', 'cached');
    linked(record.account_id);
    prepareWhatsappReaction(db, record.id);
    const prepare = vi.spyOn(db, 'prepare');
    for (let i = 0; i < 3; i++) expect(prepareWhatsappReaction(db, record.id)).toMatchObject({ messageId: 'cached' });
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockRestore();
  });
});

it('refuses missing, tombstoned and revised message facts', () => {
  const record = seedRecord(db, 'whatsapp', 'quote');
  const quote = prepareWhatsappQuote(db, record.id);
  expect(() => prepareWhatsappQuote(db, 'missing')).toThrow('whatsapp-quote-unavailable');
  db.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(record.id);
  expect(() => validateWhatsappQuote(db, quote, quote.accountId, quote.chatJid)).toThrow();
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(record.id);
  expect(() => prepareWhatsappQuote(db, record.id)).toThrow('whatsapp-quote-unavailable');
});

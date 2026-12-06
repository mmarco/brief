/**
 * Delete contact… and what the Contact page added to a Contact (add-contact-ask-and-reply D146, D148): the saved Ask
 * chats stay, their links to the deleted Contact and its reply choices go in the same transaction.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { createContact } from './contactShares';
import { contactDetailsRevision, deleteContact } from './contactProfiles';
import { createChatWithFirstTurn, listChats } from '../ask/chats';
import { contactAskChats } from '../ask/chatContactLinks';
import { setContactReplyChannel } from './contactReplyChannels';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

it('delete keeps the chat but drops its link', () => {
  const ana = createContact(
    db,
    { name: 'Ana Costa', identities: [{ kind: 'email', value: 'ana@example.test', placement: 'move' }] },
    1,
  );
  const { chatId } = createChatWithFirstTurn(db, { question: 'What did Ana send?', contactId: ana }, 2);
  expect(contactAskChats(db, ana)).toHaveLength(1);
  setContactReplyChannel(
    db,
    { contactId: ana, source: 'gmail', accountId: 'acc', address: 'ana@example.test', draftRef: 'compose-1' },
    2,
  );

  expect(deleteContact(db, ana, contactDetailsRevision(db, ana), 3).exists).toBe(false);

  const row = listChats(db, { limit: 10 }).rows.find((r) => r.id === chatId);
  expect(row).toBeDefined();
  expect(row).not.toHaveProperty('contactName');
  expect(contactAskChats(db, ana)).toEqual([]);
  expect(db.prepare('SELECT count(*) FROM chat_contact_links').pluck().get()).toBe(0);
  // Its reply choices go with it (D148).
  expect(db.prepare('SELECT count(*) FROM contact_reply_channels').pluck().get()).toBe(0);
});

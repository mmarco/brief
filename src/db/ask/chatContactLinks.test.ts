/**
 * Saved Ask chats linked to a Contact (add-contact-ask-and-reply D146): the link is written with the first turn,
 * keeps the raw Contact id, and every read follows contact_id_redirects, so a merge needs no write and a split
 * leaves the link with the original id.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { createChatWithFirstTurn, listChats } from './chats';
import { contactAskChats, contactFocusOf } from './chatContactLinks';
import { createContact } from '../contacts/contactShares';
import { mergeContacts, splitContactIdentity } from '../contacts/contactDecisions';
import { resolveContactId } from '../contacts/contactClustering';
import { updateContactProfile } from '../contacts/contactProfiles';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { seedRecord } from '../rag/testing';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const person = (name: string, emails: string[], now = 1): string =>
  createContact(
    db,
    { name, identities: emails.map((value) => ({ kind: 'email' as const, value, placement: 'move' as const })) },
    now,
  );
const nameOf = (id: string): string =>
  db.prepare('SELECT display_name FROM contacts WHERE id=?').pluck().get(id) as string;
const ask = (contactId: string | undefined, now: number, question = 'q'): string =>
  createChatWithFirstTurn(db, { question, ...(contactId === undefined ? {} : { contactId }) }, now).chatId;
const holderOf = (value: string): string =>
  db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
async function drain(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}

it('links the chat it creates', () => {
  const ana = person('Ana Costa', ['ana@example.test']);
  const chatId = ask(ana, 10);
  const rows = contactAskChats(db, ana);
  expect(rows.map((r) => r.id)).toEqual([chatId]);
  expect(rows[0]).toMatchObject({ contactId: ana, contactName: 'Ana Costa', messageCount: 1, lastActiveAt: 10 });
  expect(db.prepare('SELECT contact_id,linked_at FROM chat_contact_links WHERE chat_id=?').get(chatId)).toEqual({
    contact_id: ana,
    linked_at: 10,
  });
  // A chat asked from no Contact has no link and no Contact fields.
  const plain = ask(undefined, 11);
  const listed = listChats(db, { limit: 10 }).rows.find((r) => r.id === plain)!;
  expect(listed).not.toHaveProperty('contactId');
  expect(listed).not.toHaveProperty('contactName');
});

it('follows a merge', () => {
  const ana = person('Ana Costa', ['ana@work.test'], 1);
  const other = person('Ana C', ['ana@home.test'], 2);
  const fromAna = ask(ana, 10);
  const fromOther = ask(other, 11);
  const survivor = mergeContacts(db, ana, other, 20);
  const loser = survivor === ana ? other : ana;
  expect(resolveContactId(db, loser)).toBe(survivor);

  // Asked by either id, the survivor's chats are both, newest first.
  expect(contactAskChats(db, survivor).map((r) => r.id)).toEqual([fromOther, fromAna]);
  expect(contactAskChats(db, loser).map((r) => r.id)).toEqual([fromOther, fromAna]);
  // The rail names the survivor for both.
  const rows = listChats(db, { limit: 10 }).rows;
  for (const id of [fromAna, fromOther])
    expect(rows.find((r) => r.id === id)).toMatchObject({ contactId: survivor, contactName: nameOf(survivor) });
});

it('split keeps the original', async () => {
  // One card holds two addresses, so Brief groups them by its own rules; a split then cuts one away.
  seedRecord(db, 'apple-contacts', 'ana', {
    edit: (card) => {
      if (card.source !== 'apple-contacts') throw Error('fixture');
      card.displayName = 'Ana Costa';
      card.identifiers = [
        { kind: 'email', label: 'work', value: 'ana@work.test', normalizedValue: 'ana@work.test' },
        { kind: 'email', label: 'home', value: 'ana@home.test', normalizedValue: 'ana@home.test' },
      ];
    },
  });
  await drain();
  const ana = holderOf('ana@work.test');
  expect(holderOf('ana@home.test')).toBe(ana);
  const chatId = ask(ana, 10);
  const moved = splitContactIdentity(db, ana, { kind: 'email', value: 'ana@home.test' }, 20);
  expect(moved).not.toBe(ana);
  expect(holderOf('ana@work.test')).toBe(ana);
  expect(contactAskChats(db, ana).map((r) => r.id)).toEqual([chatId]);
  expect(contactAskChats(db, moved)).toEqual([]);
});

it('focus resolves the current name', () => {
  const ana = person('Ana Costa', ['ana@example.test', 'a.costa@example.test']);
  const chatId = ask(ana, 10);
  const renamed = updateContactProfile(db, ana, { name: 'Ana Morgan' }, 20);
  expect(contactFocusOf(db, chatId)).toEqual({
    contactId: renamed,
    name: 'Ana Morgan',
    identities: [
      { kind: 'email', value: 'a.costa@example.test' },
      { kind: 'email', value: 'ana@example.test' },
    ],
  });
});

it('unlinked chat has no focus', () => {
  person('Ana Costa', ['ana@example.test']);
  expect(contactFocusOf(db, ask(undefined, 10))).toBeNull();
  expect(contactFocusOf(db, 'no-such-chat')).toBeNull();
});

it('orders by last activity', () => {
  const ana = person('Ana Costa', ['ana@example.test']);
  const older = ask(ana, 10);
  const newer = ask(ana, 20);
  const unrelated = person('Bea', ['bea@example.test'], 2);
  ask(unrelated, 30);
  expect(contactAskChats(db, ana).map((r) => r.id)).toEqual([newer, older]);
  expect(contactAskChats(db, ana, 1).map((r) => r.id)).toEqual([newer]);
});

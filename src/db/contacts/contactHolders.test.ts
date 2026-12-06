/**
 * The many-to-many association (add-contact-management, D124): a record from
 * a shared identity reaches every holder through every reader that joins a
 * party to a Contact, and is counted once where records are counted.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { countRecords } from '../recordCounts';
import { listRecords } from '../recordListing';
import { recordsOfContacts } from './contactRelations';
import { currentSourceContactStats, getContact } from './contacts';
import { holdersOf, setIdentityHolders } from './contactShares';
import { updateContactProfile } from './contactProfiles';
import { findPeople } from './personResolution';
import { contactsOfRecord, rowPerson } from './recordContacts';
import { partyRows } from '../searchPlace';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

async function settle(): Promise<void> {
  await indexAll(db);
  await stepContactProjection(db, 'US');
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}
function landline(): { helena: string; joao: string; text: string } {
  for (const [key, name] of [
    ['helena', 'Helena Morgan'],
    ['joao', 'João Morgan'],
  ] as const)
    seedRecord(db, 'apple-contacts', key, {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = name;
        p.identifiers = [{ kind: 'phone', label: 'home', value: '(415) 555-0100', normalizedValue: '+14155550100' }];
      },
    });
  const text = seedRecord(db, 'imessage', 't1', {
    edit: (p) => {
      if (p.source !== 'imessage') return;
      const handle = { handle: '+14155550100', kind: 'phone' as const, value: '+14155550100' };
      p.chat = { ...p.chat, identifier: '+14155550100', members: [handle] };
      p.participants = [
        { role: 'sender', self: false, handle },
        { role: 'to', self: true, handle: null },
      ];
    },
  });
  return { helena: '', joao: '', text: text.id };
}
const ids = (): { helena: string; joao: string } => {
  const holders = holdersOf(db, { kind: 'phone', value: '+14155550100' });
  return {
    helena: holders.find((h) => h.name === 'Helena Morgan')!.id,
    joao: holders.find((h) => h.name === 'João Morgan')!.id,
  };
};

it('reaches both holders in history counts, listings, record walks and Contact stats, counting the record once', async () => {
  const { text } = landline();
  await settle();
  const { helena, joao } = ids();
  expect(helena).not.toBe(joao);
  // Each holder's own scope finds the message.
  for (const id of [helena, joao]) {
    expect(listRecords(db, { participant: { contactId: id }, limit: 50 }).records.map((r) => r.recordId)).toEqual([
      text,
    ]);
    expect(currentSourceContactStats(db, Date.now(), [id]).get(id)!.contentCount).toBe(1);
    expect(getContact(db, id)).toMatchObject({
      contentCount: 1,
      identifiers: [{ kind: 'phone', value: '+14155550100' }],
    });
  }
  // Walked from both holders, the record comes back once, naming both.
  expect(recordsOfContacts(db, [helena, joao], 10)).toEqual([{ recordId: text, contactIds: [helena, joao].sort() }]);
  // Counted by Contact, it counts for each holder; the total counts records.
  const counts = countRecords(db, { sources: ['imessage'] }, 'contact', 20, 'UTC');
  expect(counts.total).toBe(1);
  expect(counts.groups.map((g) => [g.name, g.count]).sort()).toEqual([
    ['Helena Morgan', 1],
    ['João Morgan', 1],
  ]);
  // The number finds both; each name finds its own person.
  expect(
    findPeople(db, '(415) 555-0100', 'US')
      .candidates.map((c) => c.contactId)
      .sort(),
  ).toEqual([helena, joao].sort());
  expect(findPeople(db, 'Helena', 'US').candidates.map((c) => c.contactId)).toEqual([helena]);
  // Content does not credit the message to one holder.
  const sender = contactsOfRecord(db, text).parties.find((p) => p.role === 'sender')!;
  expect(sender.contact).toBeNull();
  expect(sender.shared?.holders.map((h) => h.name)).toEqual(['Helena Morgan', 'João Morgan']);
});

it('Inbox and Content rows name a shared number by its label, and a Contact by the name the user gave it, never by a sender', async () => {
  const { text } = landline();
  const mail = seedRecord(db, 'gmail', 'm1', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Somebody Else' }];
    },
  });
  const spoof = seedRecord(db, 'gmail', 'm2', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.participants = [{ role: 'sender', kind: 'email', value: 'stranger@spam.test', name: 'Ana Morgan' }];
    },
  });
  await settle();
  const { helena, joao } = ids();
  setIdentityHolders(db, { kind: 'phone', value: '+14155550100' }, [helena, joao], "Parents' home", Date.now());
  const row = rowPerson(contactsOfRecord(db, text), { chat: { kind: 'direct', name: null } });
  expect(row).toMatchObject({
    kind: 'person',
    name: "Parents' home",
    contact: null,
    shared: { label: "Parents' home" },
  });
  // The user names the sender of m1; the stranger who wrote that name stays an address.
  const ana = (
    db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana@example.test'").get() as {
      contact_id: string;
    }
  ).contact_id;
  updateContactProfile(db, ana, { name: 'Ana Morgan' }, Date.now());
  expect(rowPerson(contactsOfRecord(db, mail.id))).toMatchObject({
    name: 'Ana Morgan',
    contact: { id: ana, verified: true },
  });
  expect(rowPerson(contactsOfRecord(db, spoof.id))).toMatchObject({ name: 'stranger@spam.test' });
  // Search's place line names the shared number by its label too.
  const revision = (db.prepare('SELECT revision FROM source_records WHERE id=?').get(text) as { revision: number })
    .revision;
  expect(
    [
      ...partyRows(db, [{ id: text, revision }])
        .get(text)!
        .values(),
    ].map((r) => r.contactName),
  ).toContain("Parents' home");
  // The person leg walks from either holder to the landline's message.
  expect(recordsOfContacts(db, [helena], 10).map((r) => r.recordId)).toContain(text);
});

/**
 * Every reader associates a record's parties with Contacts the same way:
 * through identities, card or not, read live (read-contacts-through-identities).
 * These are the four cases a 2026-09-26 probe found broken while two readers
 * used a card-match table instead.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { listRecords } from '../recordListing';
import { indexAll, seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { listContactInteractions } from './contactRelations';
import { getContactComposition } from './contactComposition';
import { mergeContacts } from './contactDecisions';
import { listSourceEventsInRange } from '../source/sourceCalendar';
import type { SourcePayload } from '../../source/contract';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const at = (ms: number) => (p: SourcePayload) => {
  const any = p as unknown as Record<string, unknown>;
  for (const key of ['timestamp', 'sentAt', 'receivedAt', 'createdAt', 'modifiedAt']) if (key in any) any[key] = ms;
};
/** Until record work AND identifier work are done: stopping on the first alone flakes. */
async function drainContacts(): Promise<void> {
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}
const contactOf = (value: string): string =>
  (db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').get(value) as { contact_id: string })
    .contact_id;
const mail = (key: string, from: string, name: string, ms: number) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      at(ms)(p);
      if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: from, name }];
    },
  });
const card = (key: string, name: string, email: string) =>
  seedRecord(db, 'apple-contacts', key, {
    edit: (p) => {
      if (p.source === 'apple-contacts') {
        p.displayName = name;
        p.identifiers = [{ kind: 'email', label: 'work', value: email, normalizedValue: email }];
      }
    },
  });
const listed = (contactId: string) =>
  listRecords(db, { participant: { contactId }, limit: 50 }).records.map((r) => r.recordId);
const history = (contactId: string) =>
  listContactInteractions(db, contactId, { limit: 50 }).items.map((i) => i.recordId);

beforeEach(async () => {
  await stepContactProjection(db, 'US');
}); // creates the projection target, as boot does

it('lists the records of a Contact with no card', async () => {
  mail('from-bob', 'bob@example.test', 'Bob Stone', 2000);
  await indexAll(db);
  await drainContacts();
  const bob = contactOf('bob@example.test');
  expect(history(bob)).toEqual(['gmail:from-bob']);
  expect(listed(bob)).toEqual(history(bob));
});

it('lists a card-less address merged into a carded Contact', async () => {
  card('ana', 'Ana Costa', 'ana@work.test');
  mail('from-work', 'ana@work.test', 'Ana Costa', 2000);
  mail('from-home', 'ana.home@example.test', 'A. C.', 1000);
  await indexAll(db);
  await drainContacts();
  const survivor = mergeContacts(db, contactOf('ana@work.test'), contactOf('ana.home@example.test'), 5000);
  expect(listed(survivor)).toEqual(['gmail:from-work', 'gmail:from-home']);
  expect(listed(survivor)).toEqual(history(survivor));
});

it('follows a merge redirect, as get_contact does', async () => {
  card('ana-1', 'Ana Costa', 'ana@work.test');
  card('ana-2', 'Costa Household', 'ana@home.test');
  mail('from-work', 'ana@work.test', 'Ana Costa', 2000);
  mail('from-home', 'ana@home.test', 'Costa Household', 1000);
  await indexAll(db);
  await drainContacts();
  const a = contactOf('ana@work.test'),
    b = contactOf('ana@home.test');
  expect(a).not.toBe(b);
  const survivor = mergeContacts(db, a, b, 5000);
  const gone = survivor === a ? b : a;
  expect(getContactComposition(db, gone)?.contactId).toBe(survivor);
  expect(listed(gone)).toEqual(['gmail:from-work', 'gmail:from-home']);
  expect(listed(gone)).toEqual(listed(survivor));
});

// Value: protects=source-today "Attendee without a card" on the calendar range read that stays (add-inbox-priorities
// D12); fails_when=the range read links only carded attendees; why_new=task 7.1 moves the case off the deleted Today read
it('links a calendar-range attendee with no card to their Contact', async () => {
  const now = Date.parse('2026-09-26T15:00:00Z');
  card('ana', 'Ana Costa', 'ana@work.test');
  seedRecord(db, 'google-calendar', 'standup', {
    edit: (p) => {
      if (p.source !== 'google-calendar') return;
      p.start = { instant: now, date: null, timeZone: 'UTC' };
      p.end = { instant: now + 1_800_000, date: null, timeZone: 'UTC' };
      const party = (email: string, name: string) => ({
        role: 'attendee' as const,
        email,
        value: email,
        name,
        self: false,
        resource: false,
        optional: false,
        responseStatus: null,
        comment: null,
        additionalGuests: null,
      });
      p.participants = [party('ana@work.test', 'Ana Costa'), party('bob@example.test', 'Bob Stone')];
    },
  });
  await drainContacts();
  const [event] = listSourceEventsInRange(db, now - 3_600_000, now + 3_600_000, 'UTC');
  const links = new Map((event?.attendeeParties ?? []).map((p) => [p.value, p.contacts.map((c) => c.id)]));
  expect(links.get('ana@work.test')).toEqual([contactOf('ana@work.test')]);
  expect(links.get('bob@example.test')).toEqual([contactOf('bob@example.test')]);
});

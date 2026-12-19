/** restructure-people-three-tabs task 3.4: the People › Review queue reads. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { projectionStatus } from '../source/sourceProjection';
import { runContactClustering } from './contactClustering';
import { setContactKind } from './contactEntityKind';
import { contactNameReviewRevision, dismissContactNameSuggestion } from './contactNameReviews';
import { contactNameSuggestions } from './contactNameSuggestions';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { setContactAttention, setContactHidden } from './contactProfiles';
import { contactRecognitionIncomplete } from './contactRecognition';
import { createContact } from './contactShares';
import { listPeopleReview, peopleReviewCounts, peopleReviewItem } from './peopleReview';

const ME = 'me@example.test';
const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
async function drain(): Promise<void> {
  await indexAll(db);
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
  }
}
function mail(key: string, at: number, sender: string, to: string[] = [ME], name?: string): string {
  return seedRecord(db, 'gmail', key, {
    accountKey: ME,
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.timestamp = at;
      p.threadId = `t-${key}`;
      p.labels = ['INBOX'];
      p.participants = [
        { role: 'sender', kind: 'email', value: sender, ...(name ? { name } : {}) },
        ...to.map((value) => ({ role: 'to' as const, kind: 'email' as const, value })),
      ];
    },
  }).id;
}
const contactOf = (email: string): string =>
  db
    .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
    .pluck()
    .get(email) as string;
const queue = (section: 'new-senders' | 'same-person') =>
  listPeopleReview(db, { section, limit: 50, now: NOW }).items.map((item) =>
    item.kind === 'suggested-group' ? item.suggestionId : item.contactId,
  );

it('counts a card match once and opens it from any member across queue pages', async () => {
  const names = ['Maya Chen', 'Maya Lin Chen', 'Chen Maya', 'Anna Diaz', 'Diaz Anna'];
  names.forEach((name, i) => {
    const value = `person${i}@example.test`;
    seedRecord(db, 'apple-contacts', String(i), {
      edit(p) {
        if (p.source !== 'apple-contacts') return;
        p.displayName = p.title = name;
        p.identifiers = [{ kind: 'email', value, normalizedValue: value, label: 'home' }];
      },
    });
  });
  await drain();
  expect(peopleReviewCounts(db, NOW)).toMatchObject({ samePerson: 2, total: 2 });
  const first = listPeopleReview(db, { section: 'same-person', now: NOW, limit: 1 });
  const last = listPeopleReview(db, { section: 'same-person', now: NOW, limit: 1, cursor: first.nextCursor! });
  expect(last.nextCursor).toBeNull();
  const group = peopleReviewItem(db, { kind: 'name-match', id: contactOf('person2@example.test') }, NOW);
  expect(group?.kind).toBe('name-match');
  expect([first.items[0], last.items[0]]).toContainEqual(group);
  expect(peopleReviewItem(db, { kind: 'name-match', id: contactOf('person0@example.test') }, NOW)).toEqual(group);
});

it('lists an Unknown person with a held incoming Direct message in the last 30 days, newest first', async () => {
  mail('recent', NOW - DAY, 'recent@example.test');
  const latest = mail('recent-2', NOW - 1_000, 'recent@example.test');
  mail('older', NOW - 29 * DAY, 'older@example.test');
  mail('too-old', NOW - 31 * DAY, 'too-old@example.test');
  // A message to the user and another person is a Group conversation, not a Direct message.
  mail('group-only', NOW - DAY, 'group-only@example.test', [ME, 'other@example.test']);
  mail('service', NOW - DAY, 'service@example.test');
  mail('hidden', NOW - DAY, 'hidden@example.test');
  mail('decided', NOW - DAY, 'decided@example.test');
  await drain();
  setContactKind(db, contactOf('service@example.test'), 'service', 2);
  // The user's kind applies after the clustering pass that the write queues.
  runContactClustering(db, 3, { force: true });
  setContactHidden(db, contactOf('hidden@example.test'), true, 2);
  setContactAttention(db, contactOf('decided@example.test'), 'never', 2);
  expect(queue('new-senders')).toEqual([contactOf('recent@example.test'), contactOf('older@example.test')]);
  const first = listPeopleReview(db, { section: 'new-senders', limit: 50, now: NOW }).items[0]!;
  expect(first).toMatchObject({
    kind: 'new-sender',
    identity: { kind: 'email', value: 'recent@example.test' },
    identifier: 'recent@example.test',
    messageCount: 2,
    decided: false,
    latest: { recordId: latest, source: 'gmail', at: NOW - 1_000 },
  });
  if (first.kind !== 'new-sender') throw Error('unexpected item');
  expect(first.revision).toBe(contactNameReviewRevision(db, first.contactId, first.identity));
  expect(peopleReviewCounts(db, NOW)).toMatchObject({ newSenders: 2, samePerson: 0, suggestedGroups: 0, total: 2 });
  expect(peopleReviewCounts(db, NOW).incomplete).toBe(contactRecognitionIncomplete(db));
});

it('pages new senders without a repeat', async () => {
  for (let i = 0; i < 5; i++) mail(`p${i}`, NOW - 1_000 - i, `p${i}@example.test`);
  await drain();
  const first = listPeopleReview(db, { section: 'new-senders', limit: 3, now: NOW });
  const second = listPeopleReview(db, { section: 'new-senders', limit: 3, now: NOW, cursor: first.nextCursor! });
  expect(first.items).toHaveLength(3);
  expect(second.items).toHaveLength(2);
  expect(second.nextCursor).toBeNull();
  const ids = [...first.items, ...second.items].map((item) => (item.kind === 'new-sender' ? item.contactId : ''));
  expect(new Set(ids).size).toBe(5);
  expect(() => listPeopleReview(db, { section: 'same-person', limit: 3, now: NOW, cursor: first.nextCursor! })).toThrow(
    'invalid-review-cursor',
  );
});

it('puts a sender whose suggested name matches exactly one Known Contact in Possibly the same person only', async () => {
  const sam = createContact(
    db,
    { name: 'Sam Okafor', identities: [{ kind: 'email', value: 'sam@home.example', placement: 'move' }] },
    1,
  );
  createContact(db, { name: 'Alex Kim' }, 1);
  createContact(db, { name: 'Alex Kim' }, 1);
  mail('sam', NOW - DAY, 'sam.o@harbor.example', [ME], 'Sam Okafor');
  mail('alex', NOW - DAY, 'alex@elsewhere.example', [ME], 'Alex Kim');
  await drain();
  const unknownSam = contactOf('sam.o@harbor.example');
  expect(queue('same-person')).toEqual([unknownSam]);
  // Two Known Contacts share the name Alex Kim, so that sender is a new sender, not a duplicate.
  expect(queue('new-senders')).toEqual([contactOf('alex@elsewhere.example')]);
  const item = listPeopleReview(db, { section: 'same-person', limit: 50, now: NOW }).items[0]!;
  expect(item).toMatchObject({
    kind: 'same-person',
    identity: { kind: 'email', value: 'sam.o@harbor.example' },
    target: { contactId: sam, displayName: 'Sam Okafor' },
    suggestion: { name: 'Sam Okafor' },
  });
  expect(peopleReviewCounts(db, NOW)).toMatchObject({ newSenders: 1, samePerson: 1, total: 2 });
  // Different people: the dismissed suggestion does not come back; the sender is then a new sender.
  const suggestion = contactNameSuggestions(db, unknownSam)[0]!;
  dismissContactNameSuggestion(
    db,
    unknownSam,
    suggestion.id,
    contactNameReviewRevision(db, unknownSam, suggestion.identity),
    3,
  );
  expect(queue('same-person')).toEqual([]);
  expect(queue('new-senders')).toContain(unknownSam);
});

it('lists a sender identity that two Contacts hold once for each Contact', async () => {
  mail('shared', NOW - DAY, 'shared@example.test');
  await drain();
  const first = contactOf('shared@example.test');
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('second-holder','Second',1,1)").run();
  db.prepare(
    "INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES('email','shared@example.test','second-holder',1)",
  ).run();
  const ids = queue('new-senders');
  expect(ids.sort()).toEqual([first, 'second-holder'].sort());
});

it('opens one sender for Review again, and answers null for a missing or merged-away Contact', async () => {
  mail('again', NOW - DAY, 'again@example.test');
  await drain();
  const id = contactOf('again@example.test');
  setContactAttention(db, id, 'never', 2);
  expect(queue('new-senders')).toEqual([]);
  expect(peopleReviewItem(db, { kind: 'contact', id }, NOW)).toMatchObject({
    kind: 'new-sender',
    contactId: id,
    decided: true,
    messageCount: 1,
  });
  expect(peopleReviewItem(db, { kind: 'contact', id: 'missing' }, NOW)).toBeNull();
  db.prepare("INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES('gone',?,1)").run(id);
  expect(peopleReviewItem(db, { kind: 'contact', id: 'gone' }, NOW)).toBeNull();
  expect(peopleReviewItem(db, { kind: 'suggestion', id: 'missing' }, NOW)).toBeNull();
});

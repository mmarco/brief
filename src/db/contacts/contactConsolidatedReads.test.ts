/**
 * The Contacts read side over identities (canonical-contact-dedup): a
 * card-less person has a page and a count, a consolidated person counts a
 * record once, and the list filters by kind.
 */
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { getContact, listContactsPage } from './contacts';
import { listContactInteractions } from './contactRelations';
import { listContactDecisions, mergeContacts, splitContactIdentity, undoContactDecision } from './contactDecisions';
import type { SourcePayload } from '../../source/contract';

function insert(db: Db, payload: SourcePayload, revision = 1): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, record, 0);
  })();
  return record;
}
async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
function mail(
  nativeKey: string,
  timestamp: number,
  participants: Array<{ role: 'sender' | 'to'; value: string; name?: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, 'gmail');
  if (payload.source !== 'gmail') throw Error('fixture');
  payload.timestamp = timestamp;
  payload.receivedAt = timestamp;
  payload.sentAt = timestamp;
  payload.participants = participants.map((p) => ({
    role: p.role,
    kind: 'email' as const,
    value: p.value,
    ...(p.name ? { name: p.name } : {}),
  }));
  return payload;
}
const contactOf = (db: Db, value: string): string =>
  (db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').get(value) as { contact_id: string })
    .contact_id;

it('gives a sender with no card a Contact, a count and a history page', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, mail('m1', 1000, [{ role: 'sender', value: 'ana@example.test', name: 'Ana Silva' }]));
    insert(db, mail('m2', 2000, [{ role: 'sender', value: 'ana@example.test', name: 'Ana Silva' }]));
    await drain(db);
    const id = contactOf(db, 'ana@example.test');
    const detail = getContact(db, id);
    expect(detail?.displayName).toBe('ana@example.test');
    expect(detail).not.toBeNull();
    expect(detail?.contentCount).toBe(2);
    expect(detail?.kind).toBe('person');
    expect(detail?.nameKnown).toBe(false);
    expect(detail?.identifiers).toEqual([{ kind: 'email', value: 'ana@example.test', source: null }]);
    expect(listContactInteractions(db, id, { limit: 10 }).items).toHaveLength(2);
  } finally {
    db.close();
  }
});

it('counts a record once for a Contact that holds both of its addresses', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(
      db,
      mail('m1', 1000, [
        { role: 'sender', value: 'bob@work.test', name: 'Bob Smith' },
        { role: 'to', value: 'bob@home.test', name: 'Bob Smith' },
      ]),
    );
    await drain(db);
    const id = mergeContacts(db, contactOf(db, 'bob@work.test'), contactOf(db, 'bob@home.test'), Date.now());
    expect(contactOf(db, 'bob@home.test')).toBe(id);
    expect(getContact(db, id)?.contentCount).toBe(1);
    expect(listContactInteractions(db, id, { limit: 10 }).items).toHaveLength(1);
    expect(
      getContact(db, id)
        ?.identifiers.map((i) => i.value)
        .sort(),
    ).toEqual(['bob@home.test', 'bob@work.test']);
  } finally {
    db.close();
  }
});

it('leaves a future occurrence out of the last interaction time', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const future = Date.now() + 7 * 24 * 60 * 60 * 1000;
    insert(db, mail('past', Date.now() - 1000, [{ role: 'sender', value: 'ana@example.test', name: 'Ana Silva' }]));
    insert(db, mail('future', future, [{ role: 'sender', value: 'ana@example.test', name: 'Ana Silva' }]));
    await drain(db);
    const detail = getContact(db, contactOf(db, 'ana@example.test'));
    expect(detail?.contentCount).toBe(2);
    expect(detail?.lastInteractionAt).toBeLessThan(Date.now());
  } finally {
    db.close();
  }
});

it('filters the list by kind and reports every count', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, mail('m1', 1000, [{ role: 'sender', value: 'ana@example.test', name: 'Ana Silva' }]));
    insert(db, mail('m2', 2000, [{ role: 'sender', value: 'no-reply@shop.test', name: 'Shop Orders' }]));
    await drain(db);
    const people = listContactsPage(db, { limit: 10 });
    expect(people.counts).toEqual({ all: 2, people: 1, services: 1 });
    expect(people.items.map((i) => i.displayName)).toEqual(['ana@example.test']);
    expect(people.total).toBe(1);
    expect(listContactsPage(db, { limit: 10, filter: 'services' }).items.map((i) => i.kind)).toEqual(['service']);
    expect(listContactsPage(db, { limit: 10, filter: 'all' }).items).toHaveLength(2);
  } finally {
    db.close();
  }
});

it('opens a merged-away Contact through its redirect', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, mail('m1', 1000, [{ role: 'sender', value: 'bob@work.test', name: 'Bob Smith' }]));
    insert(db, mail('m2', 2000, [{ role: 'sender', value: 'rob@home.test', name: 'Roberto Silva' }]));
    await drain(db);
    const left = contactOf(db, 'bob@work.test'),
      right = contactOf(db, 'rob@home.test');
    const survivor = mergeContacts(db, left, right, Date.now());
    const gone = survivor === left ? right : left;
    expect(getContact(db, gone)?.id).toBe(survivor);
    expect(getContact(db, survivor)?.identityCount).toBe(2);
  } finally {
    db.close();
  }
});

// Value: protects=a Contact's count and history are read through its current holders, so they follow a split and its undo; fails_when=counts or history keep a split identity's records on the old Contact, or the undo leaves them apart; why_new=only merge was covered (D8); seam=none
it('history and counts follow a split and its undo', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    // One card holds two addresses; mail reaches the person at each.
    const card = fixturePayload('ana', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Ana Costa';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'ana@work.test', normalizedValue: 'ana@work.test' },
      { kind: 'email', label: 'home', value: 'ana@home.test', normalizedValue: 'ana@home.test' },
    ];
    insert(db, card);
    insert(db, mail('m1', 1000, [{ role: 'sender', value: 'ana@work.test', name: 'Ana Costa' }]));
    insert(db, mail('m2', 2000, [{ role: 'sender', value: 'ana@home.test', name: 'Ana Costa' }]));
    insert(db, mail('m3', 3000, [{ role: 'sender', value: 'ana@home.test', name: 'Ana Costa' }]));
    await drain(db);
    const history = (id: string) =>
      listContactInteractions(db, id, { limit: 10 })
        .items.map((i) => i.recordId)
        .sort();
    const ana = contactOf(db, 'ana@work.test');
    expect(contactOf(db, 'ana@home.test')).toBe(ana);
    expect(getContact(db, ana)?.contentCount).toBe(3);
    expect(history(ana)).toEqual(['gmail:m1', 'gmail:m2', 'gmail:m3']);
    expect(listContactsPage(db, { limit: 10 }).counts?.people).toBe(1);

    splitContactIdentity(db, ana, { kind: 'email', value: 'ana@home.test' }, Date.now());
    // Resolve the holders by reading: the split address went to a new Contact.
    const home = contactOf(db, 'ana@home.test');
    expect(home).not.toBe(ana);
    expect(contactOf(db, 'ana@work.test')).toBe(ana);
    expect(getContact(db, ana)?.contentCount).toBe(1);
    expect(history(ana)).toEqual(['gmail:m1']);
    expect(getContact(db, home)?.contentCount).toBe(2);
    expect(history(home)).toEqual(['gmail:m2', 'gmail:m3']);
    expect(listContactsPage(db, { limit: 10 }).counts?.people).toBe(2);

    // A split writes one cut per identity it was grouped with (the card and the
    // work address), listed together as one correction; its one Undo gives the
    // identity back to the card's rule.
    const corrections = listContactDecisions(db, ana);
    expect(corrections).toHaveLength(1);
    expect(corrections[0]!.decision).toBe('split');
    expect(corrections[0]!.pairs).toHaveLength(2);
    undoContactDecision(db, corrections[0]!, Date.now());
    expect(listContactDecisions(db, ana)).toEqual([]);
    const together = contactOf(db, 'ana@home.test');
    expect(contactOf(db, 'ana@work.test')).toBe(together);
    expect(together).toBe(ana);
    expect(getContact(db, together)?.contentCount).toBe(3);
    expect(history(together)).toEqual(['gmail:m1', 'gmail:m2', 'gmail:m3']);
    expect(listContactsPage(db, { limit: 10 }).counts?.people).toBe(1);
  } finally {
    db.close();
  }
});

it('counts nothing as zero rather than nothing at all', () => {
  // sum() over an empty Contacts list is NULL in SQLite, and the list renders
  // these numbers; an empty profile must not hand the renderer a null.
  const db = open(':memory:');
  try {
    expect(listContactsPage(db, { limit: 10 })).toMatchObject({
      items: [],
      total: 0,
      counts: { all: 0, people: 0, services: 0 },
    });
  } finally {
    db.close();
  }
});

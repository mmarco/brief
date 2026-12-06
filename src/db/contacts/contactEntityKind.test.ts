/**
 * Person or service (canonical-contact-dedup): each reason, and the user's
 * override outranking every guess.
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
import { runContactClustering } from './contactClustering';
import { mergeContacts } from './contactDecisions';
import { setContactKind, BULK_MIN_RECORDS, contactKindSql } from './contactEntityKind';
import { listContactsPage } from './contacts';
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
  participants: Array<{ role: 'sender' | 'to'; value: string; name?: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, 'gmail');
  if (payload.source !== 'gmail') throw Error('fixture');
  payload.participants = participants.map((p) => ({
    role: p.role,
    kind: 'email' as const,
    value: p.value,
    ...(p.name ? { name: p.name } : {}),
  }));
  return payload;
}
const kind = (db: Db, value: string): { entity_kind: string; entity_reason: string } =>
  db.prepare('SELECT entity_kind,entity_reason FROM contact_identities WHERE identity_value=?').get(value) as never;

it('guesses a service from the address, from one-way bulk traffic, and never for a card', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(
      db,
      mail('m1', [
        { role: 'sender', value: 'no-reply@shop.test', name: 'Shop Orders' },
        { role: 'to', value: 'ana@example.test', name: 'Ana Silva' },
      ]),
    );
    for (let i = 0; i < BULK_MIN_RECORDS; i++)
      insert(db, mail(`bulk${i}`, [{ role: 'sender', value: 'weekly@paper.test', name: 'Daily Digest' }]));
    // A card of a support address: the user keeps it, so it is a person.
    const card = fixturePayload('card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Helpdesk Helen';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'support@vendor.test', normalizedValue: 'support@vendor.test' },
    ];
    insert(db, card);
    await drain(db);

    expect(kind(db, 'no-reply@shop.test')).toEqual({ entity_kind: 'service', entity_reason: 'address-pattern' });
    expect(kind(db, 'weekly@paper.test')).toEqual({ entity_kind: 'service', entity_reason: 'one-way-bulk' });
    expect(kind(db, 'support@vendor.test')).toEqual({ entity_kind: 'person', entity_reason: 'card' });
    expect(kind(db, 'ana@example.test')).toEqual({ entity_kind: 'person', entity_reason: 'person' });
  } finally {
    db.close();
  }
});

it('keeps the user’s kind through a rebuild without joining observed names', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, mail('m1', [{ role: 'sender', value: 'news@paper.test', name: 'Robin Reader' }]));
    insert(db, mail('m2', [{ role: 'sender', value: 'robin@home.test', name: 'Robin Reader' }]));
    await drain(db);
    // 'news' is a service address, so its name is not evidence: two Contacts.
    expect(kind(db, 'news@paper.test').entity_kind).toBe('service');
    const service = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='news@paper.test'")
      .get() as { contact_id: string };
    const person = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='robin@home.test'")
      .get() as { contact_id: string };
    expect(service.contact_id).not.toBe(person.contact_id);

    expect(setContactKind(db, service.contact_id, 'person', Date.now())).toBe(1);
    runContactClustering(db, Date.now());
    expect(kind(db, 'news@paper.test')).toEqual({ entity_kind: 'person', entity_reason: 'user' });
    // A user kind choice does not approve the sender-written name as a merge edge.
    expect(
      (
        db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='news@paper.test'").get() as {
          contact_id: string;
        }
      ).contact_id,
    ).not.toBe(
      (
        db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='robin@home.test'").get() as {
          contact_id: string;
        }
      ).contact_id,
    );

    // A full rebuild keeps the user's word.
    runContactClustering(db, Date.now(), { force: true });
    expect(kind(db, 'news@paper.test')).toEqual({ entity_kind: 'person', entity_reason: 'user' });
  } finally {
    db.close();
  }
});

it('reads a many-address bulk sender as a service without disturbing the evidence', async () => {
  // A user-linked newsletter spans many addresses, each seen only a few
  // times. No single address trips the per-identity bulk rule.
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    for (let i = 0; i < BULK_MIN_RECORDS + 2; i++)
      insert(db, mail(`digest${i}`, [{ role: 'sender', value: `topic-${i}@newsletter.test`, name: 'Daily Reader' }]));
    insert(
      db,
      mail('friend', [
        { role: 'sender', value: 'ana@example.test', name: 'Ana Silva' },
        { role: 'to', value: 'ana@example.test', name: 'Ana Silva' },
      ]),
    );
    await drain(db);

    let bulk = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='topic-1@newsletter.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    for (let i = 0; i < BULK_MIN_RECORDS + 2; i++) {
      const next = (
        db
          .prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?')
          .get(`topic-${i}@newsletter.test`) as {
          contact_id: string;
        }
      ).contact_id;
      if (next !== bulk) bulk = mergeContacts(db, bulk, next, Date.now());
    }
    // One explicitly linked Contact, and every identity still a person:
    // the evidence is untouched, so the group does not oscillate.
    expect(db.prepare('SELECT count(*) n FROM contact_identities WHERE contact_id=?').get(bulk)).toEqual({
      n: BULK_MIN_RECORDS + 2,
    });
    expect(
      db.prepare("SELECT count(*) n FROM contact_identities WHERE contact_id=? AND entity_kind='service'").get(bulk),
    ).toEqual({ n: 0 });
    // But the list reads it as a service, so it stays out of People.
    expect(listContactsPage(db, { limit: 50, filter: 'services' }).items.map((i) => i.id)).toEqual([bulk]);
    expect(listContactsPage(db, { limit: 50 }).items.map((i) => i.displayName)).toEqual(['ana@example.test']);

    // Running the pass again changes nothing: no flip-flop.
    runContactClustering(db, Date.now(), { force: true });
    expect(db.prepare('SELECT count(*) n FROM contact_identities WHERE contact_id=?').get(bulk)).toEqual({
      n: BULK_MIN_RECORDS + 2,
    });
    expect(listContactsPage(db, { limit: 50, filter: 'services' }).items.map((i) => i.id)).toEqual([bulk]);
  } finally {
    db.close();
  }
});

it('reads the bulk threshold exactly, and lets a card or one received record keep a person (speed-up-contact-kind-rule)', async () => {
  // The listing rule tests a card and any non-sender row before it counts,
  // and counts only up to BULK_MIN_RECORDS: the same kinds, at 19, 20 and 21.
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const sends = (value: string, n: number): void => {
      for (let i = 0; i < n; i++) insert(db, mail(`${value}-${i}`, [{ role: 'sender', value }]));
    };
    sends('nineteen@bulk.test', BULK_MIN_RECORDS - 1);
    sends('twenty@bulk.test', BULK_MIN_RECORDS);
    sends('twentyone@bulk.test', BULK_MIN_RECORDS + 1);
    sends('carded@bulk.test', 100);
    const card = fixturePayload('card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Carded Sender';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'carded@bulk.test', normalizedValue: 'carded@bulk.test' },
    ];
    insert(db, card);
    sends('replied@bulk.test', 100);
    insert(
      db,
      mail('replied-to', [
        { role: 'sender', value: 'ana@example.test' },
        { role: 'to', value: 'replied@bulk.test' },
      ]),
    );
    await drain(db);

    const listed = (value: string): string =>
      (
        db
          .prepare(
            `SELECT ${contactKindSql('c', db)} kind FROM contacts c
   WHERE c.id=(SELECT contact_id FROM contact_identities WHERE identity_value=?)`,
          )
          .get(value) as { kind: string }
      ).kind;
    expect(listed('nineteen@bulk.test')).toBe('person');
    expect(listed('twenty@bulk.test')).toBe('service');
    expect(listed('twentyone@bulk.test')).toBe('service');
    expect(listed('carded@bulk.test')).toBe('person');
    expect(listed('replied@bulk.test')).toBe('person');
    // The card really is on that Contact, so the card test is what kept it a person.
    expect(
      db
        .prepare(
          `SELECT count(*) n FROM contact_identities WHERE identity_kind='card'
   AND contact_id=(SELECT contact_id FROM contact_identities WHERE identity_value='carded@bulk.test')`,
        )
        .get(),
    ).toEqual({ n: 1 });
  } finally {
    db.close();
  }
});

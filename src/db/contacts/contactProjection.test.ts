import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { setSourceEnabled } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import type { SourcePayload } from '../../source/contract';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error(
    `contact projection did not settle: ${JSON.stringify(db.prepare('SELECT state,error_code,attempts,count(*) n FROM source_projection_work WHERE target_id=? GROUP BY state,error_code,attempts').all(CONTACT_TARGET))}`,
  );
}
/** The Contacts a record's parties belong to, through their identities (read-contacts-through-identities). */
function contactsOfRecord(db: Db, recordId: string): string[] {
  return (
    db
      .prepare(
        `SELECT DISTINCT i.contact_id FROM source_participant_identifiers p
  JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
  JOIN contact_identities i ON i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value
  WHERE p.record_id=? AND p.self=0 AND p.resource=0 ORDER BY i.contact_id`,
      )
      .all(recordId) as { contact_id: string }[]
  ).map((r) => r.contact_id);
}
const cardContact = (db: Db, recordId: string): string | undefined =>
  (
    db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(recordId) as
      { contact_id: string } | undefined
  )?.contact_id;

it('consolidates cards that share an identifier, keeping each card and relation in either import order', async () => {
  const outcomes: number[][] = [];
  for (const order of ['participant-first', 'card-first'] as const) {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      if (order === 'participant-first') {
        const mail = fixturePayload('mail', 'gmail');
        if (mail.source !== 'gmail') throw Error('fixture');
        mail.participants = [{ role: 'sender', kind: 'email', value: 'shared@example.test' }];
        insert(db, mail);
        await drain(db);
      }
      const apple = fixturePayload('card', 'apple-contacts');
      if (apple.source !== 'apple-contacts') throw Error('fixture');
      apple.identifiers = [
        { kind: 'email', label: 'work', value: 'shared@example.test', normalizedValue: 'shared@example.test' },
      ];
      insert(db, apple);
      const google = fixturePayload('card', 'google-contacts');
      if (google.source !== 'google-contacts') throw Error('fixture');
      google.identifiers = [
        { kind: 'email', label: 'work', value: 'shared@example.test', normalizedValue: 'shared@example.test' },
      ];
      insert(db, google);
      if (order === 'card-first') {
        await drain(db);
        const mail = fixturePayload('mail', 'gmail');
        if (mail.source !== 'gmail') throw Error('fixture');
        mail.participants = [{ role: 'sender', kind: 'email', value: 'shared@example.test' }];
        insert(db, mail);
      }
      await drain(db);
      const mailId = (db.prepare("SELECT id FROM source_records WHERE kind='gmail'").get() as { id: string }).id;
      const counts = [
        (db.prepare('SELECT count(*) n FROM contact_source_cards').get() as { n: number }).n,
        contactsOfRecord(db, mailId).length,
      ];
      outcomes.push(counts);
      // canonical-contact-dedup: the shared address makes them one person, while
      // both cards keep their own row, source and account.
      expect(db.prepare('SELECT count(DISTINCT contact_id) n FROM contact_source_cards').get()).toEqual({ n: 1 });
      expect(db.prepare('SELECT count(DISTINCT source) n FROM contact_source_cards').get()).toEqual({ n: 2 });
    } finally {
      db.close();
    }
  }
  expect(outcomes).toEqual([
    [2, 1],
    [2, 1],
  ]);
});

it('replays durable work after a close and replaces stale generation jobs without reminting a Contact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contact-projection-'));
  const path = join(dir, 'brief.db');
  let db = open(path);
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('stable', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'stable@example.test', normalizedValue: 'stable@example.test' },
    ];
    const record = insert(db, card);
    const accountId = record.account_id;
    setSourceEnabled(db, accountId, true);
    db.close();
    db = open(path);
    await drain(db);
    const first = db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(record.id) as {
      contact_id: string;
    };
    expect(first.contact_id).toBeTruthy();
    setSourceEnabled(db, accountId, false);
    await drain(db);
    expect(db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(record.id)).toEqual(first);
    expect(db.prepare('SELECT count(*) n FROM contacts').get()).toEqual({ n: 1 });
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('invalidates old and new identifiers while keeping multi-card ambiguity and raw non-person parties', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const apple = fixturePayload('a', 'apple-contacts');
    if (apple.source !== 'apple-contacts') throw Error('fixture');
    apple.identifiers = [
      { kind: 'email', label: 'work', value: 'old@example.test', normalizedValue: 'old@example.test' },
    ];
    const appleRecord = insert(db, apple);
    const google = fixturePayload('g', 'google-contacts');
    if (google.source !== 'google-contacts') throw Error('fixture');
    google.identifiers = [
      { kind: 'email', label: 'work', value: 'old@example.test', normalizedValue: 'old@example.test' },
    ];
    insert(db, google);
    const mail = fixturePayload('m', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [
      { role: 'sender', kind: 'email', value: 'old@example.test' },
      { role: 'cc', kind: 'email', value: 'old@example.test' },
      { role: 'to', kind: 'handle', value: 'old@example.test' },
    ];
    const mailRecord = insert(db, mail);
    await drain(db);
    // Two cards, one person: every party (the handle reads as the same address)
    // belongs to the one Contact the shared address made, which holds both cards.
    expect(contactsOfRecord(db, mailRecord.id)).toEqual([cardContact(db, appleRecord.id)]);
    expect(db.prepare('SELECT count(DISTINCT contact_id) n FROM contact_source_cards').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) n FROM contact_source_cards').get()).toEqual({ n: 2 });
    expect(
      db.prepare('SELECT count(*) n FROM source_participant_identifiers WHERE record_id=?').get(mailRecord.id),
    ).toEqual({ n: 3 });
    const edited = {
      ...apple,
      identifiers: [
        { kind: 'email' as const, label: 'work', value: 'new@example.test', normalizedValue: 'new@example.test' },
      ],
    };
    insert(db, edited, 2);
    await drain(db);
    // The old address is still on the Google card, so the mail stays with it.
    expect(contactsOfRecord(db, mailRecord.id)).toHaveLength(1);
    const nextMail = {
      ...mail,
      participants: [{ role: 'sender' as const, kind: 'email' as const, value: 'new@example.test' }],
    };
    insert(db, nextMail, 2);
    await drain(db);
    expect(contactsOfRecord(db, mailRecord.id)).toEqual([cardContact(db, appleRecord.id)]);
    const thirdCard = {
      ...apple,
      identifiers: [
        { kind: 'email' as const, label: 'work', value: 'third@example.test', normalizedValue: 'third@example.test' },
      ],
    };
    const thirdMail = {
      ...mail,
      participants: [{ role: 'sender' as const, kind: 'email' as const, value: 'third@example.test' }],
    };
    insert(db, thirdCard, 3);
    insert(db, thirdMail, 3);
    await drain(db);
    expect(contactsOfRecord(db, mailRecord.id)).toEqual([cardContact(db, appleRecord.id)]);
    const deleted = { ...appleRecord, revision: 4, state: 'deleted' as const };
    db.transaction(() => {
      putSourceRecord(db, deleted);
      enqueueProjection(db, deleted, 0);
    })();
    await drain(db);
    // With the card gone, the address is a Contact of its own that holds no card.
    const own = contactsOfRecord(db, mailRecord.id);
    expect(own).toHaveLength(1);
    expect(db.prepare('SELECT count(*) n FROM contact_source_cards WHERE contact_id=?').get(own[0])).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it('keeps the consolidated Contact when one of two cards sharing an identifier is deleted', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const apple = fixturePayload('a', 'apple-contacts');
    if (apple.source !== 'apple-contacts') throw Error('fixture');
    apple.identifiers = [
      { kind: 'email', label: 'work', value: 'shared@example.test', normalizedValue: 'shared@example.test' },
    ];
    const first = insert(db, apple);
    const google = fixturePayload('g', 'google-contacts');
    if (google.source !== 'google-contacts') throw Error('fixture');
    google.identifiers = [
      { kind: 'email', label: 'work', value: 'shared@example.test', normalizedValue: 'shared@example.test' },
    ];
    const second = insert(db, google);
    const mail = fixturePayload('m', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'shared@example.test' }];
    const message = insert(db, mail);
    await drain(db);
    const firstContact = (
      db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(first.id) as {
        contact_id: string;
      }
    ).contact_id;
    const secondContact = (
      db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(second.id) as {
        contact_id: string;
      }
    ).contact_id;
    // The shared address made them one person (canonical-contact-dedup).
    expect(firstContact).toBe(secondContact);
    const deleted = { ...first, state: 'deleted' as const, revision: first.revision + 1 };
    db.transaction(() => {
      putSourceRecord(db, deleted);
      enqueueProjection(db, deleted, 0);
    })();
    await drain(db);
    expect(db.prepare('SELECT id FROM contacts ORDER BY id').all()).toEqual([{ id: secondContact }]);
    expect(contactsOfRecord(db, message.id)).toEqual([secondContact]);
    expect(db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(first.id)).toBeUndefined();
    expect(db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(second.id)).toEqual({
      contact_id: secondContact,
    });
  } finally {
    db.close();
  }
});

it('preserves a Contact the user renamed after its source card is deleted', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('owned', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    const record = insert(db, card);
    await drain(db);
    const contactId = (
      db.prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?').get(record.id) as {
        contact_id: string;
      }
    ).contact_id;
    db.prepare("UPDATE contacts SET display_name='Renamed by the user' WHERE id=?").run(contactId);
    const deleted = { ...record, state: 'deleted' as const, revision: record.revision + 1 };
    db.transaction(() => {
      putSourceRecord(db, deleted);
      enqueueProjection(db, deleted, 0);
    })();
    await drain(db);
    expect(db.prepare('SELECT id,display_name FROM contacts WHERE id=?').get(contactId)).toEqual({
      id: contactId,
      display_name: 'Renamed by the user',
    });
    expect(db.prepare('SELECT count(*) n FROM contact_source_cards').get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it('retains self and resource parties raw without assigning a Contact', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('card', 'google-contacts');
    if (card.source !== 'google-contacts') throw Error('fixture');
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'shared@example.test', normalizedValue: 'shared@example.test' },
    ];
    insert(db, card);
    const calendar = fixturePayload('event', 'google-calendar');
    if (calendar.source !== 'google-calendar') throw Error('fixture');
    calendar.participants = [
      {
        role: 'organizer',
        email: 'shared@example.test',
        value: 'shared@example.test',
        name: null,
        self: true,
        resource: false,
        optional: false,
        responseStatus: null,
        comment: null,
        additionalGuests: null,
      },
      {
        role: 'attendee',
        email: 'shared@example.test',
        value: 'shared@example.test',
        name: null,
        self: false,
        resource: true,
        optional: false,
        responseStatus: null,
        comment: null,
        additionalGuests: null,
      },
    ];
    const event = insert(db, calendar);
    await drain(db);
    expect(
      db
        .prepare('SELECT role,self,resource FROM source_participant_identifiers WHERE record_id=? ORDER BY ordinal')
        .all(event.id),
    ).toEqual([
      { role: 'organizer', self: 1, resource: 0 },
      { role: 'attendee', self: 0, resource: 1 },
    ]);
    expect(contactsOfRecord(db, event.id)).toEqual([]);
  } finally {
    db.close();
  }
});

it('reports committed naming publication once and leaves repeated current polls quiet', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const { seedRecord } = await import('../rag/testing');
    seedRecord(db, 'imessage', 'naming-event');
    let changed = false;
    for (let i = 0; i < 30; i++) changed = (await stepContactProjection(db, 'US')) || changed;
    expect(changed).toBe(true);
    expect(await stepContactProjection(db, 'US')).toBe(false);
    expect(await stepContactProjection(db, 'US')).toBe(false);
  } finally {
    db.close();
  }
});

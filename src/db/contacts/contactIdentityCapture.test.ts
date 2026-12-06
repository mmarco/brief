/**
 * Identity capture (canonical-contact-dedup): what the projection records for
 * a card, a mail participant and an iMessage handle, and what it refuses to
 * record for the user's own address or a meeting room.
 */
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_RECIPE, CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import type { SourcePayload } from '../../source/contract';
import { nameKeyFor, identityFor, fallbackTitle } from './contactIdentityNames';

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
  throw Error('contact projection did not settle');
}
const identities = (
  db: Db,
): Array<{
  identity_kind: string;
  identity_value: string;
  display_name: string | null;
  name_source: string;
  name_key: string | null;
}> =>
  db
    .prepare(
      'SELECT identity_kind,identity_value,display_name,name_source,name_key FROM contact_identities ORDER BY identity_kind,identity_value',
    )
    .all() as never;

it('records an identity per card, per card identifier and per named participant', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US'); // creates the projection target work enqueues into
    const card = fixturePayload('card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Bob Smith';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'bob@example.test', normalizedValue: 'bob@example.test' },
      { kind: 'phone', label: 'home', value: '(508) 555-1234', normalizedValue: '+15085551234' },
    ];
    const cardRecord = insert(db, card);
    const mail = fixturePayload('mail', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Silva' }];
    insert(db, mail);
    await drain(db);

    expect(identities(db)).toEqual([
      {
        identity_kind: 'card',
        identity_value: cardRecord.id,
        display_name: 'Bob Smith',
        name_source: 'card',
        name_key: 'bob smith',
      },
      {
        identity_kind: 'email',
        identity_value: 'ana@example.test',
        display_name: 'Ana Silva',
        name_source: 'record',
        name_key: 'ana silva',
      },
      {
        identity_kind: 'email',
        identity_value: 'bob@example.test',
        display_name: 'Bob Smith',
        name_source: 'card',
        name_key: 'bob smith',
      },
      {
        identity_kind: 'phone',
        identity_value: '+15085551234',
        display_name: 'Bob Smith',
        name_source: 'card',
        name_key: 'bob smith',
      },
    ]);
    // Every identity has a Contact: Bob's card, address and phone are one
    // person, and the sender nobody has a card for is another.
    expect(db.prepare('SELECT count(DISTINCT contact_id) n FROM contact_identities').get()).toEqual({ n: 2 });
    // The party row carries the name and its identity key.
    expect(
      db
        .prepare(
          "SELECT display_name,identity_kind,identity_value FROM source_participant_identifiers WHERE kind='email' AND value='ana@example.test'",
        )
        .get(),
    ).toEqual({ display_name: 'Ana Silva', identity_kind: 'email', identity_value: 'ana@example.test' });
  } finally {
    db.close();
  }
});

it('gives an iMessage handle an identity and leaves self and resource parties out', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const message = fixturePayload('chat', 'imessage');
    if (message.source !== 'imessage') throw Error('fixture');
    insert(db, message);
    const invite = fixturePayload('meeting', 'google-calendar');
    if (invite.source !== 'google-calendar') throw Error('fixture');
    invite.participants = [
      {
        role: 'organizer',
        email: 'ana@example.test',
        value: 'ana@example.test',
        name: 'Ana Silva',
        self: false,
        resource: false,
        optional: false,
        responseStatus: null,
        comment: null,
        additionalGuests: null,
      },
      {
        role: 'attendee',
        email: 'me@example.test',
        value: 'me@example.test',
        name: 'Me',
        self: true,
        resource: false,
        optional: false,
        responseStatus: null,
        comment: null,
        additionalGuests: null,
      },
      {
        role: 'attendee',
        email: 'room@example.test',
        value: 'room@example.test',
        name: 'Big Room',
        self: false,
        resource: true,
        optional: false,
        responseStatus: null,
        comment: null,
        additionalGuests: null,
      },
    ];
    insert(db, invite);
    await drain(db);

    const values = identities(db).map((r) => `${r.identity_kind}:${r.identity_value}`);
    // The chat handle is a phone number, so it is a phone identity, not a handle.
    expect(values).toEqual(['email:ana@example.test', 'phone:+15555550100']);
    expect(
      db
        .prepare(
          "SELECT identity_kind,identity_value FROM source_participant_identifiers WHERE value='me@example.test'",
        )
        .get(),
    ).toEqual({ identity_kind: null, identity_value: null });
    expect(
      db
        .prepare(
          "SELECT identity_kind,identity_value FROM source_participant_identifiers WHERE value='room@example.test'",
        )
        .get(),
    ).toEqual({ identity_kind: null, identity_value: null });
    // Both stay readable on the record.
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM source_participant_identifiers WHERE value IN ('me@example.test','room@example.test')",
        )
        .get(),
    ).toEqual({ n: 2 });
  } finally {
    db.close();
  }
});

it('does not let a record rename a card, and takes a name that arrives later', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US'); // creates the projection target work enqueues into
    const card = fixturePayload('card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Bob Smith';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'bob@example.test', normalizedValue: 'bob@example.test' },
    ];
    insert(db, card);
    const nameless = fixturePayload('m1', 'gmail');
    if (nameless.source !== 'gmail') throw Error('fixture');
    nameless.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test' }];
    insert(db, nameless);
    await drain(db);
    const anaFirst = db
      .prepare("SELECT display_name,name_key FROM contact_identities WHERE identity_value='ana@example.test'")
      .get();
    expect(anaFirst).toEqual({ display_name: null, name_key: null });
    expect(fallbackTitle({ kind: 'email', value: 'ana@example.test' })).toBe('ana@example.test');

    const renaming = fixturePayload('m2', 'gmail');
    if (renaming.source !== 'gmail') throw Error('fixture');
    renaming.participants = [
      { role: 'sender', kind: 'email', value: 'bob@example.test', name: 'Bobby From Work' },
      { role: 'to', kind: 'email', value: 'ana@example.test', name: 'Ana Silva' },
    ];
    insert(db, renaming);
    await drain(db);

    expect(
      db
        .prepare("SELECT display_name,name_source FROM contact_identities WHERE identity_value='bob@example.test'")
        .get(),
    ).toEqual({ display_name: 'Bob Smith', name_source: 'card' });
    expect(
      db
        .prepare(
          "SELECT display_name,name_source,name_key FROM contact_identities WHERE identity_value='ana@example.test'",
        )
        .get(),
    ).toEqual({ display_name: 'Ana Silva', name_source: 'record', name_key: 'ana silva' });
  } finally {
    db.close();
  }
});

it('keys names only when they can be evidence', () => {
  expect(nameKeyFor('Bob Smith')).toBe('bob smith');
  expect(nameKeyFor('José Álvarez')).toBe('jose alvarez');
  expect(nameKeyFor('Ana')).toBeNull();
  expect(nameKeyFor('Mom')).toBeNull();
  expect(nameKeyFor('No Reply')).toBeNull();
  expect(nameKeyFor('Customer Support')).toBeNull();
  expect(nameKeyFor('bob@example.test', ['bob@example.test'])).toBeNull();
  expect(nameKeyFor(null)).toBeNull();
});

it('resolves a handle that reads as an address or a number to that identity', () => {
  expect(identityFor('handle', 'Bob@Example.Test', 'US')).toEqual({ kind: 'email', value: 'bob@example.test' });
  expect(identityFor('handle', '(508) 555-1234', 'US')).toEqual({ kind: 'phone', value: '+15085551234' });
  expect(identityFor('handle', 'some-handle', 'US')).toEqual({ kind: 'handle', value: 'some-handle' });
  expect(identityFor('email', '  NOBODY ', 'US')).toBeNull();
});

it('replays every account when the projection recipe changes, keeping Contact identities', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Bob Smith';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'bob@example.test', normalizedValue: 'bob@example.test' },
    ];
    insert(db, card);
    const mail = fixturePayload('mail', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Silva' }];
    insert(db, mail);
    await drain(db);
    const before = db.prepare('SELECT contact_id FROM contact_source_cards').get() as { contact_id: string };

    // A profile projected by the previous recipe: identities were never written.
    db.prepare("UPDATE source_projection_targets SET recipe='exact-card-associations-v1' WHERE id=?").run(
      CONTACT_TARGET,
    );
    db.prepare('DELETE FROM contact_identities').run();
    db.prepare(
      'UPDATE source_participant_identifiers SET display_name=NULL,identity_kind=NULL,identity_value=NULL',
    ).run();
    await drain(db);

    expect(db.prepare('SELECT recipe FROM source_projection_targets WHERE id=?').get(CONTACT_TARGET)).toEqual({
      recipe: CONTACT_RECIPE,
    });
    expect(identities(db).map((r) => `${r.identity_kind}:${r.identity_value}`)).toEqual([
      'card:apple-contacts:card',
      'email:ana@example.test',
      'email:bob@example.test',
    ]);
    // The card keeps the Contact id a saved Brief or citation may point at.
    expect(db.prepare('SELECT contact_id FROM contact_source_cards').get()).toEqual(before);
    expect(
      db.prepare("SELECT display_name FROM source_participant_identifiers WHERE value='ana@example.test'").get(),
    ).toEqual({ display_name: 'Ana Silva' });
  } finally {
    db.close();
  }
});

import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { bindAppleNotesAccount, bindAppleNotesStore } from '../apple/appleNotes';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { CONTACT_KNOWN_SQL, CONTACT_STATUS_KNOWN_SQL, contactRecognitionOf } from './contactRecognition';
import { createContact } from './contactShares';
import { mergeContacts } from './contactDecisions';
import { updateContactProfile } from './contactProfiles';
import { approveContactName, contactNameReviewRevision } from './contactNameReviews';
import { contactByIdentity, recordContacts } from './recordContacts';
import { getContact, listContactsPage } from './contacts';
import type { SourcePayload } from '../../source/contract';

function insert(db: Db, payload: SourcePayload): SourceRecord {
  if (payload.source === 'apple-notes')
    payload.storeEpoch = bindAppleNotesStore(
      db,
      { path: '/fixture/notes', device: 'fixture-device', inode: 'fixture-inode' },
      true,
    ).epoch;
  const accountKey =
    payload.source === 'apple-notes'
      ? `${payload.storeEpoch}:${payload.accountKey}`
      : payload.source === 'obsidian'
        ? payload.accountKey
        : payload.source;
  const account = ensureSourceAccount(db, payload.source, accountKey);
  if (payload.source === 'apple-notes') bindAppleNotesAccount(db, account.id, payload.storeEpoch, payload.accountKey);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision: 1,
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

function contactOf(db: Db, kind: string, value: string): string {
  return (
    db
      .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
      .get(kind, value) as { contact_id: string }
  ).contact_id;
}

function knownFromSql(db: Db, id: string): boolean {
  const row = db.prepare(`SELECT ${CONTACT_KNOWN_SQL(db)} AS known FROM contacts c WHERE c.id=?`).get(id) as {
    known: number;
  };
  return row.known === 1;
}

function statusKnownFromSql(db: Db, id: string): boolean {
  const row = db.prepare(`SELECT ${CONTACT_STATUS_KNOWN_SQL(db)} AS known FROM contacts c WHERE c.id=?`).get(id) as {
    known: number;
  };
  return row.known === 1;
}

it('recognizes an eligible card even when it has no usable name', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('nameless', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = '';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'nameless@example.test', normalizedValue: 'nameless@example.test' },
    ];
    insert(db, card);
    await drain(db);
    const id = contactOf(db, 'email', 'nameless@example.test');
    expect(contactRecognitionOf(db, [id]).get(id)).toEqual({
      status: 'known',
      nameKnown: false,
      officialNameSource: 'identifier',
      incomplete: false,
    });
    expect(knownFromSql(db, id)).toBe(true);
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(id)).toEqual({
      display_name: 'nameless@example.test',
    });
    expect(getContact(db, id)?.nameKnown).toBe(false);
  } finally {
    db.close();
  }
});

it.each(['apple-contacts', 'google-contacts'] as const)('recognizes a current named %s card', async (source) => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('named', source);
    const record = insert(db, card);
    await drain(db);
    const id = contactOf(db, 'card', record.id);
    expect(contactRecognitionOf(db, [id]).get(id)).toEqual({
      status: 'known',
      nameKnown: true,
      officialNameSource: 'profile',
      incomplete: false,
    });
    expect(getContact(db, id)?.nameKnown).toBe(true);
  } finally {
    db.close();
  }
});

it('keeps a committed card name Known while an unrelated new account awaits projection', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('verified-before-message', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Ana Costa';
    const record = insert(db, card);
    await drain(db);
    const id = contactOf(db, 'card', record.id);
    insert(db, fixturePayload('unrelated-pending', 'gmail'));
    expect(contactProjectionStatus(db).pending).toBeGreaterThan(0);
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'known',
      nameKnown: true,
      officialNameSource: 'profile',
      incomplete: true,
    });
    expect(statusKnownFromSql(db, id)).toBe(true);
  } finally {
    db.close();
  }
});

it.each(['apple-calendar', 'google-calendar', 'whatsapp'] as const)(
  'keeps %s participant labels as unapproved suggestions',
  async (source) => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      const payload = fixturePayload('candidate', source);
      if (payload.source === 'apple-calendar' || payload.source === 'google-calendar')
        payload.participants[0]!.name = 'Alex Rivers';
      insert(db, payload);
      await drain(db);
      const contacts = db.prepare('SELECT id,display_name FROM contacts').all() as Array<{
        id: string;
        display_name: string;
      }>;
      expect(contacts).toHaveLength(1);
      const only = contacts[0]!;
      expect(contactRecognitionOf(db, [only.id]).get(only.id)).toEqual({
        status: 'unknown',
        nameKnown: false,
        officialNameSource: 'identifier',
        incomplete: false,
      });
      expect(only.display_name).toBe(source === 'whatsapp' ? '(415) 555-2671' : 'a@example.test');
    } finally {
      db.close();
    }
  },
);

it.each(['apple-notes', 'obsidian'] as const)('does not promote %s documents to Contacts', async (source) => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    insert(db, fixturePayload('note', source));
    await drain(db);
    expect(db.prepare('SELECT id FROM contacts').all()).toEqual([]);
  } finally {
    db.close();
  }
});

it('reports recognition as incomplete until a changed projection recipe is repaired', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const record = insert(db, fixturePayload('recipe', 'apple-contacts'));
    await drain(db);
    const id = contactOf(db, 'card', record.id);
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v2' WHERE id=?").run(
      CONTACT_TARGET,
    );
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({ status: 'unknown', incomplete: true });
    expect(contactRecognitionOf(db, [id]).get(id)?.nameKnown).toBe(false);
    expect(statusKnownFromSql(db, id)).toBe(false);
    await drain(db);
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({ status: 'known', incomplete: false });
    expect(statusKnownFromSql(db, id)).toBe(true);
  } finally {
    db.close();
  }
});

it('makes an explicit name Known immediately during an old-recipe pending replay', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const mail = fixturePayload('pending-approval', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'pending@example.test', name: 'Observed Name' }];
    insert(db, mail);
    for (let i = 0; i < 110; i++) {
      const filler = fixturePayload(`approval-filler-${i}`, 'gmail');
      if (filler.source !== 'gmail') throw Error('fixture');
      filler.participants = [];
      insert(db, filler);
    }
    await drain(db);
    const id = contactOf(db, 'email', 'pending@example.test');
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v2' WHERE id=?").run(
      CONTACT_TARGET,
    );
    await stepContactProjection(db, 'US');
    expect(contactProjectionStatus(db).pending).toBeGreaterThan(0);
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'unknown',
      nameKnown: false,
      incomplete: true,
    });
    expect(statusKnownFromSql(db, id)).toBe(false);
    const identity = { kind: 'email' as const, value: 'pending@example.test' };
    approveContactName(
      db,
      { contactId: id, identity, name: 'Chosen Name', expectedRevision: contactNameReviewRevision(db, id, identity) },
      20,
    );
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'known',
      nameKnown: true,
      officialNameSource: 'user',
      incomplete: true,
    });
    expect(statusKnownFromSql(db, id)).toBe(true);
  } finally {
    db.close();
  }
});

it('makes an explicit name Known immediately while old-recipe clustering is refused', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const mail = fixturePayload('refused-approval', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'refused@example.test', name: 'Observed Name' }];
    insert(db, mail);
    await drain(db);
    const id = contactOf(db, 'email', 'refused@example.test');
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v2' WHERE id=?").run(
      CONTACT_TARGET,
    );
    db.prepare('UPDATE contact_cluster_state SET refused=1 WHERE id=1').run();
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'unknown',
      nameKnown: false,
      incomplete: true,
    });
    expect(statusKnownFromSql(db, id)).toBe(false);
    const identity = { kind: 'email' as const, value: 'refused@example.test' };
    approveContactName(
      db,
      { contactId: id, identity, name: 'Chosen Name', expectedRevision: contactNameReviewRevision(db, id, identity) },
      20,
    );
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'known',
      nameKnown: true,
      officialNameSource: 'user',
      incomplete: true,
    });
    expect(statusKnownFromSql(db, id)).toBe(true);
  } finally {
    db.close();
  }
});

it('marks a legacy card and observed-sender cluster unverified before the first repair step', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Alex Rivers';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'card@example.test', normalizedValue: 'card@example.test' },
    ];
    insert(db, card);
    const mail = fixturePayload('observed', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'sender@example.test', name: 'Alex Rivers' }];
    const observedRecord = insert(db, mail);
    await drain(db);
    const cardId = contactOf(db, 'email', 'card@example.test');
    const senderId = contactOf(db, 'email', 'sender@example.test');
    expect(cardId).not.toBe(senderId);
    db.prepare('UPDATE contact_identities SET contact_id=? WHERE contact_id=?').run(cardId, senderId);
    db.prepare('UPDATE contact_identity_holders SET contact_id=? WHERE contact_id=?').run(cardId, senderId);
    db.prepare('DELETE FROM contacts WHERE id=?').run(senderId);
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v2' WHERE id=?").run(
      CONTACT_TARGET,
    );
    const page = listContactsPage(db, { filter: 'all', limit: 50 });
    expect(page.updating).toBe(true);
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.nameKnown).toBe(false);
    expect(getContact(db, cardId)?.nameKnown).toBe(false);
    const observedParty = recordContacts(db, [observedRecord.id]).get(observedRecord.id)?.parties[0];
    expect(observedParty?.contact?.name).toBeNull();
    expect(observedParty?.contact?.verified).toBe(false);
  } finally {
    db.close();
  }
});

it.each([
  ['email', 'ana@example.test', 'ana@example.test', 'ana@example.test'],
  ['phone', '+14155552671', '+14155552671', '(415) 555-2671'],
  ['phone', '+14155552671', '(415) 555-2671', '(415) 555-2671'],
  ['phone', '+442079460018', '020 7946 0018', '+442079460018'],
] as const)('does not verify a card label equal to its own %s identifier', async (kind, value, label, title) => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('identifier-label', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = label;
    card.identifiers = [{ kind, label: 'work', value, normalizedValue: value }];
    const record = insert(db, card);
    await drain(db);
    const id = contactOf(db, 'card', record.id);
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'known',
      nameKnown: false,
      officialNameSource: 'identifier',
    });
    expect(getContact(db, id)?.nameKnown).toBe(false);
    expect(getContact(db, id)?.displayName).toBe(title);
    expect(listContactsPage(db, { filter: 'all', limit: 50 }).items.find((item) => item.id === id)?.nameKnown).toBe(
      false,
    );
    expect(contactByIdentity(db, value)).toMatchObject({ name: null, verified: false });
  } finally {
    db.close();
  }
});

it('keeps a literal card name containing digits verified', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('literal-number-name', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Studio 415';
    card.identifiers = [{ kind: 'phone', label: 'work', value: '+14155552671', normalizedValue: '+14155552671' }];
    const record = insert(db, card);
    await drain(db);
    const id = contactOf(db, 'card', record.id);
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'known',
      nameKnown: true,
      officialNameSource: 'profile',
    });
    expect(getContact(db, id)).toMatchObject({ displayName: 'Studio 415', nameKnown: true });
    expect(contactByIdentity(db, '+14155552671')).toMatchObject({ name: 'Studio 415', verified: true });
  } finally {
    db.close();
  }
});

it('resumes a bounded legacy card-and-sender repair without losing anchors, decisions, history or redirects', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const card = fixturePayload('repair-card', 'apple-contacts');
    if (card.source !== 'apple-contacts') throw Error('fixture');
    card.displayName = 'Alex Rivers';
    card.identifiers = [
      { kind: 'email', label: 'work', value: 'card@example.test', normalizedValue: 'card@example.test' },
    ];
    insert(db, card);
    for (const [key, address] of [
      ['alias', 'alias@example.test'],
      ['observed', 'sender@example.test'],
    ] as const) {
      const mail = fixturePayload(key, 'gmail');
      if (mail.source !== 'gmail') throw Error('fixture');
      mail.participants = [{ role: 'sender', kind: 'email', value: address, name: 'Alex Rivers' }];
      insert(db, mail);
    }
    // More than one replay page, with the observed sender after the first page.
    for (let i = 0; i < 110; i++) {
      const filler = fixturePayload(`filler-${String(i).padStart(3, '0')}`, 'gmail');
      if (filler.source !== 'gmail') throw Error('fixture');
      filler.participants = [];
      insert(db, filler);
    }
    await drain(db);
    const cardId = contactOf(db, 'email', 'card@example.test');
    const aliasId = contactOf(db, 'email', 'alias@example.test');
    const senderId = contactOf(db, 'email', 'sender@example.test');
    db.prepare('UPDATE contacts SET created_at=1 WHERE id=?').run(cardId);
    const anchored = mergeContacts(db, cardId, aliasId, Date.now());
    updateContactProfile(db, anchored, { relationship: 'Friend' }, Date.now());
    // Simulate the v2 same-observed-name link that had also absorbed this sender.
    db.prepare('UPDATE contact_identities SET contact_id=? WHERE contact_id=?').run(anchored, senderId);
    db.prepare('UPDATE contact_identity_holders SET contact_id=? WHERE contact_id=?').run(anchored, senderId);
    db.prepare('DELETE FROM contacts WHERE id=?').run(senderId);
    db.prepare('INSERT OR REPLACE INTO contact_id_redirects VALUES(?,?,?)').run(senderId, anchored, Date.now());
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v2' WHERE id=?").run(
      CONTACT_TARGET,
    );
    await stepContactProjection(db, 'US');
    expect(contactProjectionStatus(db).pending).toBeGreaterThan(0);
    expect(listContactsPage(db, { filter: 'all', limit: 50 }).updating).toBe(true);
    expect(contactRecognitionOf(db, [anchored]).get(anchored)).toMatchObject({
      status: 'unknown',
      incomplete: true,
    });
    await drain(db);
    const repaired = contactOf(db, 'email', 'sender@example.test');
    expect(repaired).not.toBe(anchored);
    expect(contactOf(db, 'email', 'card@example.test')).toBe(anchored);
    expect(contactOf(db, 'email', 'alias@example.test')).toBe(anchored);
    expect(getContact(db, anchored)?.relationship).toBe('Friend');
    expect(getContact(db, senderId)?.id).toBe(anchored);
    expect(getContact(db, repaired)?.contentCount).toBe(1);
    expect(getContact(db, repaired)?.displayName).toBe('sender@example.test');
    expect(listContactsPage(db, { filter: 'all', limit: 50 }).updating).toBeUndefined();
    await stepContactProjection(db, 'US');
    expect(contactOf(db, 'email', 'sender@example.test')).toBe(repaired);
  } finally {
    db.close();
  }
});

it('separates a legacy observed-name cluster during recipe repair while keeping its anchored ID', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    for (const [key, address] of [
      ['first', 'first@example.test'],
      ['second', 'second@example.test'],
    ] as const) {
      const mail = fixturePayload(key, 'gmail');
      if (mail.source !== 'gmail') throw Error('fixture');
      mail.participants = [{ role: 'sender', kind: 'email', value: address, name: 'Alex Rivers' }];
      insert(db, mail);
    }
    await drain(db);
    const anchored = contactOf(db, 'email', 'first@example.test');
    const departed = contactOf(db, 'email', 'second@example.test');
    expect(anchored).not.toBe(departed);
    db.prepare('UPDATE contacts SET created_at=1 WHERE id=?').run(anchored);
    db.prepare('UPDATE contact_identities SET contact_id=? WHERE contact_id=?').run(anchored, departed);
    db.prepare('UPDATE contact_identity_holders SET contact_id=? WHERE contact_id=?').run(anchored, departed);
    db.prepare('DELETE FROM contacts WHERE id=?').run(departed);
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v2' WHERE id=?").run(
      CONTACT_TARGET,
    );
    expect(contactRecognitionOf(db, [anchored]).get(anchored)).toMatchObject({ incomplete: true });
    await drain(db);
    expect(contactOf(db, 'email', 'first@example.test')).toBe(anchored);
    const repaired = contactOf(db, 'email', 'second@example.test');
    expect(repaired).not.toBe(anchored);
    expect(getContact(db, anchored)?.displayName).toBe('first@example.test');
    expect(getContact(db, repaired)?.displayName).toBe('second@example.test');
    await stepContactProjection(db, 'US');
    expect(contactOf(db, 'email', 'second@example.test')).toBe(repaired);
  } finally {
    db.close();
  }
});

it('keeps a message-only name unapproved and uses its identifier as title', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const mail = fixturePayload('sender', 'gmail');
    if (mail.source !== 'gmail') throw Error('fixture');
    mail.participants = [{ role: 'sender', kind: 'email', value: 'sender@example.test', name: 'Alex Rivers' }];
    insert(db, mail);
    await drain(db);
    const id = contactOf(db, 'email', 'sender@example.test');
    expect(contactRecognitionOf(db, [id]).get(id)).toEqual({
      status: 'unknown',
      nameKnown: false,
      officialNameSource: 'identifier',
      incomplete: false,
    });
    expect(knownFromSql(db, id)).toBe(false);
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(id)).toEqual({
      display_name: 'sender@example.test',
    });
    expect(getContact(db, id)?.nameKnown).toBe(false);
  } finally {
    db.close();
  }
});

it('recognizes a user-created name', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const id = createContact(db, { name: 'Chosen Name' }, Date.now());
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'known',
      nameKnown: true,
      officialNameSource: 'user',
      incomplete: false,
    });
    expect(knownFromSql(db, id)).toBe(true);
    expect(getContact(db, id)?.displayName).toBe('Chosen Name');
  } finally {
    db.close();
  }
});

it('keeps a user-created name Known before the first projection target exists', () => {
  const db = open(':memory:');
  try {
    const id = createContact(db, { name: 'Chosen Name' }, 10);
    expect(contactRecognitionOf(db, [id]).get(id)).toMatchObject({
      status: 'known',
      nameKnown: true,
      officialNameSource: 'user',
      incomplete: true,
    });
    expect(statusKnownFromSql(db, id)).toBe(true);
  } finally {
    db.close();
  }
});

it('keeps a nameless user-created Contact Known during repair without calling its identifier a verified name', async () => {
  const db = open(':memory:');
  try {
    await stepContactProjection(db, 'US');
    const id = createContact(db, { name: 'Chosen Name' }, 10);
    updateContactProfile(db, id, { name: null }, 11);
    db.prepare("UPDATE source_projection_targets SET recipe='consolidated-identities-v2' WHERE id=?").run(
      CONTACT_TARGET,
    );
    expect(contactRecognitionOf(db, [id]).get(id)).toEqual({
      status: 'known',
      nameKnown: false,
      officialNameSource: 'identifier',
      incomplete: true,
    });
    expect(statusKnownFromSql(db, id)).toBe(true);
  } finally {
    db.close();
  }
});

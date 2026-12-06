/**
 * The user's own Contacts (add-contact-management): create, name, relate,
 * attach, share, detach, merge, split, delete and hide, and groups with their
 * levels. Each through the real projection and clustering passes.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection, projectionStatus } from '../source/sourceProjection';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from './contactProjection';
import { runContactClustering, resolveContactId } from './contactClustering';
import {
  listContactDecisions,
  mergeContacts,
  previewContactMerge,
  recordContactMerge,
  recordContactSplit,
  recordContactUndo,
  settleContactDecision,
  splitContactIdentity,
} from './contactDecisions';
import {
  ContactProfileError,
  contactDetailsRevision,
  deleteContact,
  resetContactDetails,
  profileOfContact,
  setContactHidden,
  setContactAttention,
  updateContactProfile,
} from './contactProfiles';
import {
  attachIdentity,
  createContact,
  detachIdentity,
  holdersOf,
  listIdentitiesPage,
  parseIdentity,
  previewIdentity,
  setIdentityHolders,
} from './contactShares';
import { MalformedCursorError } from '../_cursor';
import {
  ContactGroupError,
  addToGroup,
  createGroup,
  deleteGroup,
  effectiveLevelOf,
  effectiveLevelSql,
  groupsOfContact,
  identityLevel,
  listGroups,
  moveGroup,
  removeFromGroup,
  renameGroup,
  reorderGroups,
  setDefaultLevels,
  setGroupLevel,
  resolveContactGroup,
  groupScopeName,
  contactIdsOfPeopleScope,
  attentionGroups,
  attentionGroupScope,
  contactAttentionOf,
  listPinnedGroupsPage,
  setContactGroupPresentation,
} from './contactGroups';
import { setChatFavorite } from '../chat/chatLocalState';
import { contactRecognitionOf } from './contactRecognition';
import { approveContactName, contactNameReviewRevision, undoContactNameReview } from './contactNameReviews';
import { contactNameSuggestions } from './contactNameSuggestions';
import { setContactKind } from './contactEntityKind';
import { findPeople } from './personResolution';
import { listContactInteractions, contactSourceCounts } from './contactRelations';
import { getContactComposition } from './contactComposition';
import { getContact, listContactsPage, listPeopleByGroup, listPeopleFavoritesPage } from './contacts';
import { publishImportedGroupSnapshot } from './contactImportedGroups';
import { beginSourceDisconnect, finishSourceAccountDeletion, removeSourceRecords } from '../source/sourceRetention';
import type { SourcePayload } from '../../source/contract';

const NOW = 1_800_000_000_000;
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
function card(
  nativeKey: string,
  source: 'apple-contacts' | 'google-contacts',
  name: string,
  identifiers: Array<{ kind: 'email' | 'phone'; value: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, source);
  if (payload.source !== 'apple-contacts' && payload.source !== 'google-contacts') throw Error('fixture');
  payload.displayName = name;
  payload.identifiers = identifiers.map((i) => ({
    kind: i.kind,
    label: 'home',
    value: i.value,
    normalizedValue: i.value,
  }));
  return payload;
}
function mail(nativeKey: string, sender: string, name?: string): SourcePayload {
  const payload = fixturePayload(nativeKey, 'gmail');
  if (payload.source !== 'gmail') throw Error('fixture');
  payload.participants = [{ role: 'sender', kind: 'email', value: sender, ...(name ? { name } : {}) }];
  return payload;
}
function text(nativeKey: string, phone: string): SourcePayload {
  const payload = fixturePayload(nativeKey, 'imessage');
  if (payload.source !== 'imessage') throw Error('fixture');
  const handle = { handle: phone, kind: 'phone' as const, value: phone };
  payload.chat = { ...payload.chat, identifier: phone, members: [handle] };
  payload.participants = [
    { role: 'sender', self: false, handle },
    { role: 'to', self: true, handle: null },
  ];
  return payload;
}
const contactOf = (db: Db, kind: string, value: string): string =>
  (
    db
      .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
      .get(kind, value) as { contact_id: string }
  ).contact_id;
/** The Contact an id names now: the oldest survives a merge (contactClustering.ts), the others redirect to it. */
const now = (db: Db, id: string): string => resolveContactId(db, id);
const name = (db: Db, id: string): string =>
  (db.prepare('SELECT display_name FROM contacts WHERE id=?').get(resolveContactId(db, id)) as { display_name: string })
    .display_name;
const exists = (db: Db, id: string): boolean => !!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(id);
async function fresh(): Promise<Db> {
  const db = open(':memory:');
  await stepContactProjection(db, 'US');
  return db;
}

it('share detach move merge leaves only intended Contacts and preserves local profiles', async () => {
  const db = await fresh();
  try {
    const alpha = { kind: 'email' as const, value: 'uat-alpha@example.test' };
    const a = createContact(db, { name: 'UAT Alpha', identities: [{ ...alpha, placement: 'move' }] }, NOW);
    const b = createContact(
      db,
      { name: 'UAT Beta', identities: [{ kind: 'email', value: 'uat-beta@example.test', placement: 'move' }] },
      NOW + 1,
    );
    const empty = createContact(db, { name: 'Legitimate empty', relationship: 'Friend' }, NOW + 2);
    setContactAttention(db, empty, 'never', NOW + 3);
    setContactHidden(db, empty, true, NOW + 3);
    insert(db, mail('uat-preserved', alpha.value));
    await drain(db);
    const sources = db.prepare('SELECT * FROM source_records ORDER BY id').all();
    const group = createGroup(db, 'UAT friends', NOW + 4);
    addToGroup(db, group.id, a, NOW + 5);
    addToGroup(db, group.id, empty, NOW + 5);
    updateContactProfile(db, a, { name: 'UAT Contact Renamed', relationship: 'Friend' }, NOW + 6);
    const checkpoint = (step: string): void => {
      expect(db.prepare('SELECT id,display_name FROM contacts ORDER BY id').all(), step).toHaveLength(3);
      expect(profileOfContact(db, empty)).toMatchObject({
        name: 'Legitimate empty',
        relationship: 'Friend',
        attention_override: 'never',
        hidden: 1,
      });
      expect(getContactComposition(db, empty)?.identities).toEqual([]);
      expect(groupsOfContact(db, empty).map((g) => g.id)).toEqual([group.id]);
      expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(sources);
    };
    checkpoint('created');
    attachIdentity(db, b, alpha, 'share', NOW + 7);
    checkpoint('shared');
    expect(
      holdersOf(db, alpha)
        .map((h) => h.id)
        .sort(),
    ).toEqual([a, b].sort());
    detachIdentity(db, b, alpha, NOW + 8);
    checkpoint('detached');
    attachIdentity(db, b, alpha, 'move', NOW + 9);
    checkpoint('moved');
    const remainingA = findPeople(db, 'UAT Contact Renamed', 'US').candidates[0]!.contactId;
    expect(profileOfContact(db, remainingA)).toMatchObject({ name: 'UAT Contact Renamed', relationship: 'Friend' });
    const beforeStale = db.serialize();
    expect(() => attachIdentity(db, remainingA, alpha, 'move', NOW + 10, [remainingA])).toThrow('holders-changed');
    expect(db.serialize()).toEqual(beforeStale);
    const survivor = mergeContacts(db, resolveContactId(db, b), remainingA, NOW + 10);
    expect(db.prepare('SELECT id,display_name FROM contacts ORDER BY id').all(), 'merged').toHaveLength(2);
    expect(resolveContactId(db, a)).toBe(survivor);
    expect(resolveContactId(db, b)).toBe(survivor);
    expect(resolveContactId(db, remainingA)).toBe(survivor);
    for (const value of [alpha.value, 'uat-beta@example.test']) {
      expect(previewIdentity(db, 'email', value, 'US').holders.map((h) => h.id)).toEqual([survivor]);
    }
    expect(profileOfContact(db, survivor)).toMatchObject({ relationship: 'Friend' });
    expect(groupsOfContact(db, survivor).map((g) => g.id)).toContain(group.id);
    expect(groupsOfContact(db, empty).map((g) => g.id)).toEqual([group.id]);
    expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(sources);
    expect(contactSourceCounts(db, survivor)).toEqual({ gmail: 1 });
  } finally {
    db.close();
  }
});

it('does not fold profiles from a legacy pending merge whose placed anchor did not join', async () => {
  const db = await fresh();
  try {
    const a = createContact(db, { name: 'Legacy A' }, NOW);
    const b = createContact(
      db,
      { name: 'Legacy B', identities: [{ kind: 'email', value: 'legacy@example.test', placement: 'move' }] },
      NOW + 1,
    );
    const work = recordContactMerge(db, a, b, previewContactMerge(db, a, b).digest, NOW + 2);
    const fold = work.fold!;
    recordContactUndo(db, { decision: 'merge', decidedAt: NOW + 2, pairs: [{ a: fold.anchor, b: fold.otherAnchor }] });
    fold.otherAnchor = { kind: 'email', value: 'legacy@example.test' };
    db.prepare(
      "INSERT OR REPLACE INTO contact_decisions(a_kind,a_value,b_kind,b_value,decision,created_at) VALUES(?,?,?,?,'merge',?)",
    ).run(fold.otherAnchor.kind, fold.otherAnchor.value, fold.anchor.kind, fold.anchor.value, NOW + 2);
    settleContactDecision(db, NOW + 3, work);
    expect(profileOfContact(db, a)).toMatchObject({ name: 'Legacy A' });
    expect(profileOfContact(db, b)).toMatchObject({ name: 'Legacy B' });
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(2);
  } finally {
    db.close();
  }
});

it('does not guess a survivor for an already emptied row without operation provenance', async () => {
  const db = await fresh();
  try {
    const empty = createContact(db, { name: 'Legitimate empty', relationship: 'Friend' }, NOW);
    const group = createGroup(db, 'Empty person group', NOW);
    addToGroup(db, group.id, empty, NOW);
    // Shape left by the old fold: its profile/decision have already gone.
    // There is no durable link from this row to a particular surviving person.
    db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(
      'affected-row',
      'Old local name',
      NOW,
      NOW,
    );
    const before = db.prepare('SELECT * FROM contacts ORDER BY id').all();
    for (let pass = 0; pass < 2; pass++) {
      runContactClustering(db, NOW + pass + 1, { force: true });
      expect(db.prepare('SELECT * FROM contacts ORDER BY id').all()).toEqual(before);
      expect(profileOfContact(db, empty)).toMatchObject({ name: 'Legitimate empty', relationship: 'Friend' });
      expect(groupsOfContact(db, empty).map((g) => g.id)).toEqual([group.id]);
      expect(
        db.prepare('SELECT * FROM contact_id_redirects WHERE old_contact_id=?').get('affected-row'),
      ).toBeUndefined();
    }
  } finally {
    db.close();
  }
});

it('creates a Contact with no identity: listed, a person, found by name, kept by every clustering pass', async () => {
  const db = await fresh();
  try {
    const id = createContact(db, { name: '  Dr. Ines   Rocha ', relationship: 'Doctor' }, NOW);
    runContactClustering(db, NOW + 1, { force: true });
    expect(name(db, id)).toBe('Dr. Ines Rocha');
    expect(profileOfContact(db, id)).toMatchObject({
      name: 'Dr. Ines Rocha',
      relationship: 'Doctor',
      relationship_kind: 'doctor',
      origin: 'created',
    });
    expect(getContactComposition(db, id)).toMatchObject({ contactId: id, kind: 'person', identities: [] });
    expect(findPeople(db, 'ines', 'US').candidates.map((c) => c.contactId)).toEqual([id]);
    expect(listContactInteractions(db, id, { limit: 50 }).items).toEqual([]);
  } finally {
    db.close();
  }
});

it('projects an imported native group beside a same-name local group and rejects source-owned edits', async () => {
  const db = await fresh();
  try {
    const record = insert(
      db,
      card('native-a', 'apple-contacts', 'Ana', [{ kind: 'email', value: 'ana@example.test' }]),
    );
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    updateContactProfile(db, ana, { relationship: 'Partner' }, NOW);
    const account = db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(record.account_id) as {
      account_key: string;
    };
    setSourceEnabled(db, record.account_id, true);
    const connection = db
      .prepare('SELECT generation FROM source_connections WHERE account_id=?')
      .get(record.account_id) as {
      generation: number;
    };
    const local = createGroup(db, 'Friends', NOW);
    expect(
      publishImportedGroupSnapshot(db, {
        source: 'apple-contacts',
        accountId: record.account_id,
        accountKey: account.account_key,
        generation: String(connection.generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'native-friends',
            name: 'Friends',
            nativeMemberCardKeys: ['native-a'],
            memberTotal: 1,
            membersComplete: true,
            isFavorite: false,
          },
        ],
      }),
    ).toBe(true);
    const groups = listGroups(db).groups;
    expect(groups).toHaveLength(2);
    expect(listGroups(db).ungrouped.people).toBe(0);
    const imported = groups.find((group) => group.origin === 'imported');
    expect(imported).toMatchObject({
      name: 'Friends',
      memberCount: 1,
      memberTotal: 1,
      relationships: ['Partner'],
      readOnly: true,
    });
    expect(imported?.id).not.toBe(local.id);
    expect(groupsOfContact(db, ana).map((group) => group.id)).toEqual([imported!.id]);
    expect(() => resolveContactGroup(db, 'Friends')).toThrow(/ambiguous-group-name/);
    expect(resolveContactGroup(db, groupScopeName(imported!)).id).toBe(imported!.id);
    expect(contactIdsOfPeopleScope(db, { group: groupScopeName(imported!) })).toEqual([ana]);
    expect(() => contactIdsOfPeopleScope(db, { group: 'Friends' })).toThrow(/ambiguous-group-name/);
    expect(
      listContactsPage(db, { filter: 'people', group: imported!.id, limit: 50 }).items.map((item) => item.id),
    ).toEqual([ana]);
    setGroupLevel(db, imported!.id, 'quiet', NOW);
    expect(effectiveLevelOf(db, [ana]).get(ana)).toMatchObject({ level: 'quiet' });
    expect(
      db.prepare(`SELECT ${effectiveLevelSql('c', "'person'", db)} level FROM contacts c WHERE c.id=?`).get(ana),
    ).toEqual({ level: 'quiet' });
    expect(db.prepare('SELECT attention FROM contact_imported_group_settings').get()).toEqual({ attention: 'never' });
    expect(attentionGroups(db).rows.find((row) => row.id === imported!.id)).toMatchObject({
      count: 1,
      level: 'never',
      origin: 'imported',
      scopeName: imported!.scopeName,
      source: 'apple-contacts',
      accountKey: account.account_key,
      readOnly: true,
      memberTotal: 1,
      unresolvedCount: 0,
      incomplete: false,
    });
    expect(attentionGroups(db).rows.find((row) => row.id === 'everyone')).toMatchObject({ count: 0 });
    const scoped = attentionGroupScope(imported!.id, "'person'", db);
    expect(db.prepare(`SELECT id FROM contacts c WHERE ${scoped.sql}`).all(...scoped.params)).toEqual([{ id: ana }]);
    expect(() => renameGroup(db, imported!.id, 'Changed', NOW)).toThrow(/imported-group-read-only/);
    expect(() => addToGroup(db, imported!.id, ana, NOW)).toThrow(/imported-group-read-only/);
    expect(() => removeFromGroup(db, imported!.id, ana)).toThrow(/imported-group-read-only/);
    expect(() => deleteGroup(db, imported!.id)).toThrow(/imported-group-read-only/);
  } finally {
    db.close();
  }
});

it('resolves shared native-card holders, marks missing cards incomplete, and keeps settings after source deletion', async () => {
  const db = await fresh();
  try {
    const record = insert(
      db,
      card('native-shared', 'apple-contacts', 'Ana', [{ kind: 'email', value: 'ana@example.test' }]),
    );
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    const bob = createContact(db, { name: 'Bob' }, NOW);
    db.prepare(
      `INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared)
      VALUES('card',?,?,1)`,
    ).run(record.id, bob);
    setSourceEnabled(db, record.account_id, true);
    const account = db
      .prepare(
        `SELECT a.account_key,c.generation FROM source_accounts a
      JOIN source_connections c ON c.account_id=a.id WHERE a.id=?`,
      )
      .get(record.account_id) as {
      account_key: string;
      generation: number;
    };
    expect(
      publishImportedGroupSnapshot(db, {
        source: 'apple-contacts',
        accountId: record.account_id,
        accountKey: account.account_key,
        generation: String(account.generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'native-team',
            name: 'Team',
            nativeMemberCardKeys: ['native-shared', 'missing-card'],
            memberTotal: 2,
            membersComplete: true,
            isFavorite: false,
          },
        ],
      }),
    ).toBe(true);
    const imported = listGroups(db).groups.find((group) => group.origin === 'imported')!;
    expect(imported).toMatchObject({ memberCount: 2, memberTotal: 2, unresolvedCount: 1, incomplete: true });
    expect(attentionGroups(db).rows.find((row) => row.id === imported.id)).toMatchObject({
      count: 2,
      origin: 'imported',
      source: 'apple-contacts',
      accountKey: account.account_key,
      readOnly: true,
      memberTotal: 2,
      unresolvedCount: 1,
      incomplete: true,
    });
    expect(
      publishImportedGroupSnapshot(db, {
        source: 'apple-contacts',
        accountId: record.account_id,
        accountKey: account.account_key,
        generation: String(account.generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'native-team',
            name: 'Team',
            nativeMemberCardKeys: ['native-shared', 'missing-card'],
            memberTotal: null,
            membersComplete: false,
            isFavorite: false,
          },
        ],
      }),
    ).toBe(true);
    expect(attentionGroups(db).rows.find((row) => row.id === imported.id)).toMatchObject({
      count: 2,
      memberTotal: null,
      unresolvedCount: 1,
      incomplete: true,
    });
    expect(groupsOfContact(db, ana).map((group) => group.id)).toContain(imported.id);
    expect(groupsOfContact(db, bob).map((group) => group.id)).toContain(imported.id);
    setGroupLevel(db, imported.id, 'forward', NOW);
    beginSourceDisconnect(db, 'apple-contacts', 'delete');
    expect(listGroups(db).groups.find((group) => group.origin === 'imported')).toBeUndefined();
    removeSourceRecords(db, 'apple-contacts', record.account_id);
    finishSourceAccountDeletion(db, 'apple-contacts', record.account_id);
    expect(listGroups(db).groups.find((group) => group.origin === 'imported')).toBeUndefined();
    expect(db.prepare('SELECT attention FROM contact_imported_group_settings').get()).toEqual({ attention: 'always' });
  } finally {
    db.close();
  }
});

it('refuses an empty or placeholder name and a relationship over 40 characters, writing nothing', async () => {
  const db = await fresh();
  try {
    expect(() => createContact(db, { name: '   ' }, NOW)).toThrow(ContactProfileError);
    expect(() => createContact(db, { name: '(No name)' }, NOW)).toThrow(/name-required/);
    expect(() => createContact(db, { name: 'Ana', relationship: 'x'.repeat(41) }, NOW)).toThrow(
      /relationship-too-long/,
    );
    expect(() => createContact(db, { name: 'Ana', groupIds: ['missing'] }, NOW)).toThrow(ContactGroupError);
    expect(db.prepare('SELECT count(*) FROM contacts').pluck().get()).toBe(0);
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});

it('parses typed identities: a phone must be a valid number, an email must look like one', () => {
  expect(parseIdentity('phone', '555-01', 'US')).toEqual({ identity: null, error: 'invalid-phone' });
  expect(parseIdentity('phone', '(415) 555-0100', 'US')).toEqual({
    identity: { kind: 'phone', value: '+14155550100' },
    error: null,
  });
  expect(parseIdentity('email', 'Ana@Example.COM', 'US')).toEqual({
    identity: { kind: 'email', value: 'ana@example.com' },
    error: null,
  });
  expect(parseIdentity('email', 'not an address', 'US').error).toBe('invalid-email');
  expect(parseIdentity('handle', '  ', 'US').error).toBe('empty');
});

it('a cousin known only by a WhatsApp-style number: the unnamed Contact becomes the new one, with its messages', async () => {
  const db = await fresh();
  try {
    insert(db, text('t1', '+351912345678'));
    insert(db, text('t2', '+351912345678'));
    await drain(db);
    const unnamed = contactOf(db, 'phone', '+351912345678');
    expect(previewIdentity(db, 'phone', '+351 912 345 678', 'US')).toMatchObject({
      identity: { kind: 'phone', value: '+351912345678' },
      holders: [{ id: unnamed, nameKnown: false }],
      records: 2,
      sources: ['imessage'],
    });
    const marta = createContact(
      db,
      {
        name: 'Marta Silva',
        relationship: 'Cousin',
        identities: [{ kind: 'phone', value: '+351912345678', placement: 'move' }],
      },
      NOW,
    );
    expect(contactOf(db, 'phone', '+351912345678')).toBe(marta);
    // The unnamed Contact became Marta: no nameless Contact for the number is left.
    expect(name(db, unnamed)).toBe('Marta Silva');
    expect(db.prepare("SELECT count(*) FROM contacts WHERE display_name='+351912345678'").pluck().get()).toBe(0);
    expect(contactSourceCounts(db, marta)).toEqual({ imessage: 2 });
    expect(getContactComposition(db, marta)).toMatchObject({
      created: true,
      identities: [{ kind: 'phone', value: '+351912345678', origin: 'attached', shared: null }],
    });
  } finally {
    db.close();
  }
});

it('an address someone else holds, shared with both: its records reach both, marked shared, and nobody merges', async () => {
  const db = await fresh();
  try {
    insert(
      db,
      card('rui', 'apple-contacts', 'Rui Silva', [
        { kind: 'email', value: 'silva.family@gmail.com' },
        { kind: 'email', value: 'rui@work.test' },
      ]),
    );
    insert(db, mail('m1', 'silva.family@gmail.com', 'The Silvas'));
    await drain(db);
    const rui = contactOf(db, 'email', 'rui@work.test');
    const marta = createContact(
      db,
      { name: 'Marta Silva', identities: [{ kind: 'email', value: 'silva.family@gmail.com', placement: 'share' }] },
      NOW,
    );
    expect(marta).not.toBe(rui);
    expect(
      holdersOf(db, { kind: 'email', value: 'silva.family@gmail.com' })
        .map((h) => h.id)
        .sort(),
    ).toEqual([marta, rui].sort());
    for (const id of [marta, rui]) {
      const items = listContactInteractions(db, id, { limit: 50 }).items;
      expect(items).toHaveLength(1);
      const sender = items[0]!.parties.find((p) => p.role === 'sender')!;
      expect(sender).toMatchObject({ matchedHere: true, matchCount: 2, name: 'silva.family@gmail.com' });
      expect(sender.shared!.holders.map((h) => h.name).sort()).toEqual(['Marta Silva', 'Rui Silva']);
    }
    // A label names it; a rebuild keeps everything.
    setIdentityHolders(db, { kind: 'email', value: 'silva.family@gmail.com' }, [marta, rui], 'The Silvas at home', NOW);
    runContactClustering(db, NOW + 1, { force: true });
    const sender = listContactInteractions(db, rui, { limit: 50 }).items[0]!.parties.find((p) => p.role === 'sender')!;
    expect(sender).toMatchObject({ name: 'The Silvas at home', shared: { label: 'The Silvas at home' } });
    expect(contactOf(db, 'email', 'rui@work.test')).toBe(rui);
    // Searching either holder's name finds them; the address finds both.
    expect(
      findPeople(db, 'silva.family@gmail.com', 'US')
        .candidates.map((c) => c.contactId)
        .sort(),
    ).toEqual([marta, rui].sort());
  } finally {
    db.close();
  }
});

it('a placed shared address never merges two cards that both list it', async () => {
  const db = await fresh();
  try {
    insert(
      db,
      card('dan', 'apple-contacts', 'Daniel Ortiz', [
        { kind: 'email', value: 'office-of-cio@acme.test' },
        { kind: 'email', value: 'dan@acme.test' },
      ]),
    );
    insert(
      db,
      card('lena', 'apple-contacts', 'Lena Park', [
        { kind: 'email', value: 'office-of-cio@acme.test' },
        { kind: 'email', value: 'lena@acme.test' },
      ]),
    );
    await drain(db);
    // Today a shared address merges them.
    expect(contactOf(db, 'email', 'dan@acme.test')).toBe(contactOf(db, 'email', 'lena@acme.test'));
    const together = contactOf(db, 'email', 'dan@acme.test');
    // The user splits them, then says the office address is theirs together.
    splitContactIdentity(db, together, { kind: 'email', value: 'lena@acme.test' }, NOW);
    const dan = contactOf(db, 'email', 'dan@acme.test');
    const lena = contactOf(db, 'email', 'lena@acme.test');
    setIdentityHolders(db, { kind: 'email', value: 'office-of-cio@acme.test' }, [dan, lena], null, NOW);
    runContactClustering(db, NOW + 1, { force: true });
    expect(contactOf(db, 'email', 'dan@acme.test')).not.toBe(contactOf(db, 'email', 'lena@acme.test'));
    expect(holdersOf(db, { kind: 'email', value: 'office-of-cio@acme.test' })).toHaveLength(2);
  } finally {
    db.close();
  }
});

it('setIdentityHolders refuses when a holder was added or removed since the row was shown', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'ana@example.test'));
    insert(db, mail('m2', 'bob@example.test'));
    insert(db, mail('m3', 'cy@example.test'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    const bob = contactOf(db, 'email', 'bob@example.test');
    const cy = contactOf(db, 'email', 'cy@example.test');
    const house = { kind: 'email' as const, value: 'house@example.test' };
    const holderIds = (): string[] =>
      holdersOf(db, house)
        .map((h) => h.id)
        .sort();
    setIdentityHolders(db, house, [ana, bob], 'Home', NOW);
    const shown = holderIds();
    expect(shown).toEqual([ana, bob].sort());

    // A holder added meanwhile: the choice made from the old row is refused, nothing changes.
    setIdentityHolders(db, house, [ana, bob, cy], undefined, NOW + 1);
    expect(() => setIdentityHolders(db, house, [ana], null, NOW + 2, shown)).toThrow('holders-changed');
    expect(holderIds()).toEqual([ana, bob, cy].sort());

    // A holder removed meanwhile: refused too.
    const shownThree = holderIds();
    setIdentityHolders(db, house, [ana, cy], undefined, NOW + 3);
    expect(() => setIdentityHolders(db, house, [bob], null, NOW + 4, shownThree)).toThrow('holders-changed');
    expect(holderIds()).toEqual([ana, cy].sort());

    // The holders the row shows now are accepted, in any order.
    setIdentityHolders(db, house, [bob], null, NOW + 5, [cy, ana]);
    expect(holderIds()).toEqual([now(db, bob)]);
  } finally {
    db.close();
  }
});

it('names a Contact over its card, clears back to it, and a stranger with the same display name does not merge', async () => {
  const db = await fresh();
  try {
    insert(db, card('ana', 'apple-contacts', 'Ana L. Morgan', [{ kind: 'email', value: 'ana@example.test' }]));
    insert(db, mail('m1', 'stranger@spam.test', 'Ana Morgan'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    updateContactProfile(db, ana, { name: 'Ana Morgan', relationship: 'partner' }, NOW);
    runContactClustering(db, NOW + 1, { force: true });
    expect(name(db, ana)).toBe('Ana Morgan');
    expect(profileOfContact(db, ana)).toMatchObject({ relationship: 'partner', relationship_kind: 'partner' });
    expect(contactOf(db, 'email', 'stranger@spam.test')).not.toBe(contactOf(db, 'email', 'ana@example.test'));
    updateContactProfile(db, ana, { name: null }, NOW + 2);
    expect(name(db, ana)).toBe('Ana L. Morgan');
    updateContactProfile(db, ana, { relationship: 'Godmother' }, NOW + 3);
    expect(profileOfContact(db, ana)).toMatchObject({ relationship: 'Godmother', relationship_kind: 'other' });
    updateContactProfile(db, ana, { relationship: null }, NOW + 4);
    expect(profileOfContact(db, ana)).toMatchObject({ relationship: null, relationship_kind: null });
  } finally {
    db.close();
  }
});

it('attaches an address Brief missed, keeps it through a reimport, and detaching gives it back to the rules', async () => {
  const db = await fresh();
  try {
    insert(db, card('ana', 'apple-contacts', 'Ana Morgan', [{ kind: 'email', value: 'ana@example.test' }]));
    insert(db, mail('m1', 'ana@studio.test'));
    insert(db, mail('m2', 'ana@studio.test'));
    await drain(db);
    let ana = contactOf(db, 'email', 'ana@example.test');
    attachIdentity(db, ana, { kind: 'email', value: 'ana@studio.test' }, 'move', NOW);
    ana = now(db, ana);
    expect(contactOf(db, 'email', 'ana@studio.test')).toBe(ana);
    expect(contactSourceCounts(db, ana)).toEqual({ gmail: 2 });
    insert(db, card('ana', 'apple-contacts', 'Ana Morgan', [{ kind: 'email', value: 'ana@example.test' }]), 2);
    await drain(db);
    expect(contactOf(db, 'email', 'ana@studio.test')).toBe(ana);
    detachIdentity(db, ana, { kind: 'email', value: 'ana@studio.test' }, NOW);
    ana = contactOf(db, 'email', 'ana@example.test');
    expect(contactOf(db, 'email', 'ana@studio.test')).not.toBe(ana);
    expect(contactSourceCounts(db, ana)).toEqual({});
    // Detaching an identity Brief matched by its rules is a split.
    insert(
      db,
      card('ana', 'apple-contacts', 'Ana Morgan', [
        { kind: 'email', value: 'ana@example.test' },
        { kind: 'email', value: 'ana@old.test' },
      ]),
      3,
    );
    await drain(db);
    detachIdentity(db, ana, { kind: 'email', value: 'ana@old.test' }, NOW);
    expect(contactOf(db, 'email', 'ana@old.test')).not.toBe(ana);
    expect(db.prepare("SELECT count(*) FROM contact_decisions WHERE decision='split'").pluck().get()).toBeGreaterThan(
      0,
    );
  } finally {
    db.close();
  }
});

it('leaving a shared address keeps it with the other holder, no longer shared', async () => {
  const db = await fresh();
  try {
    insert(db, card('ana', 'apple-contacts', 'Ana Morgan', [{ kind: 'email', value: 'ana@example.test' }]));
    insert(db, card('pedro', 'apple-contacts', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
    insert(db, mail('m1', 'person-3@example.invalid'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test'),
      pedro = contactOf(db, 'email', 'pedro@example.test');
    attachIdentity(db, pedro, { kind: 'email', value: 'person-3@example.invalid' }, 'move', NOW);
    attachIdentity(db, ana, { kind: 'email', value: 'person-3@example.invalid' }, 'share', NOW);
    const [a, p] = [contactOf(db, 'email', 'ana@example.test'), contactOf(db, 'email', 'pedro@example.test')];
    expect(
      holdersOf(db, { kind: 'email', value: 'person-3@example.invalid' })
        .map((h) => h.id)
        .sort(),
    ).toEqual([a, p].sort());
    detachIdentity(db, a, { kind: 'email', value: 'person-3@example.invalid' }, NOW);
    expect(holdersOf(db, { kind: 'email', value: 'person-3@example.invalid' }).map((h) => h.id)).toEqual([
      contactOf(db, 'email', 'pedro@example.test'),
    ]);
    expect(
      db
        .prepare("SELECT shared FROM contact_identity_holders WHERE identity_value='person-3@example.invalid'")
        .pluck()
        .all(),
    ).toEqual([0]);
    expect(contactSourceCounts(db, contactOf(db, 'email', 'ana@example.test'))).toEqual({});
  } finally {
    db.close();
  }
});

it('a phone on two cards is shared: both pages show its messages, and detaching it from one leaves it with the other', async () => {
  const db = await fresh();
  try {
    insert(db, card('helena', 'apple-contacts', 'Helena Morgan', [{ kind: 'phone', value: '+14155550100' }]));
    insert(db, card('joao', 'apple-contacts', 'João Morgan', [{ kind: 'phone', value: '+14155550100' }]));
    insert(db, text('t1', '+14155550100'));
    await drain(db);
    const holders = holdersOf(db, { kind: 'phone', value: '+14155550100' });
    expect(holders.map((h) => h.name)).toEqual(['Helena Morgan', 'João Morgan']);
    for (const holder of holders) expect(contactSourceCounts(db, holder.id)).toEqual({ imessage: 1 });
    // Helena's identities say the line is shared with João.
    const phone = getContactComposition(db, holders[0]!.id)!.identities.find((i) => i.kind === 'phone')!;
    expect(phone).toMatchObject({
      origin: 'shared',
      attachedRule: 'shared',
      shared: { label: null, holders: [{ name: 'João Morgan' }] },
    });
    // Searching a holder's name finds the person; the number finds both.
    expect(findPeople(db, '+1 415 555 0100', 'US').candidates).toHaveLength(2);
    detachIdentity(db, holders[0]!.id, { kind: 'phone', value: '+14155550100' }, NOW);
    expect(holdersOf(db, { kind: 'phone', value: '+14155550100' }).map((h) => h.name)).toEqual(['João Morgan']);
    expect(contactSourceCounts(db, holders[0]!.id)).toEqual({});
  } finally {
    db.close();
  }
});

it('the Contact reads say what Reset gives back: only identities the user placed, and whether it is a favorite (BUG-008)', async () => {
  const db = await fresh();
  try {
    insert(db, card('helena', 'apple-contacts', 'Helena Morgan', [{ kind: 'phone', value: '+14155550100' }]));
    insert(db, card('joao', 'apple-contacts', 'João Morgan', [{ kind: 'phone', value: '+14155550100' }]));
    insert(db, mail('m1', 'helena@work.test'));
    insert(db, mail('m2', 'person-1@example.invalid'));
    await drain(db);
    let helena = contactOf(db, 'phone', '+14155550100');
    const joao = holdersOf(db, { kind: 'phone', value: '+14155550100' }).find((h) => h.id !== helena)!.id;
    attachIdentity(db, helena, { kind: 'email', value: 'helena@work.test' }, 'move', NOW);
    helena = now(db, helena);
    setIdentityHolders(db, { kind: 'email', value: 'person-1@example.invalid' }, [helena, joao], null, NOW);
    helena = now(db, helena);
    setChatFavorite(db, { kind: 'contact', contactId: helena }, true, NOW);
    const placed = Object.fromEntries(
      getContactComposition(db, helena)!.identities.map((i) => [
        i.value,
        { origin: i.origin, placedByUser: i.placedByUser },
      ]),
    );
    // The cards' shared line is Brief's own sharing, which Reset keeps; the moved and shared addresses are the user's.
    expect(placed['+14155550100']).toEqual({ origin: 'shared', placedByUser: false });
    expect(placed['helena@work.test']).toEqual({ origin: 'attached', placedByUser: true });
    expect(placed['person-1@example.invalid']).toEqual({ origin: 'shared', placedByUser: true });
    expect(getContact(db, helena)!.favorite).toBe(true);
    expect(getContact(db, joao)!.favorite).toBe(false);
  } finally {
    db.close();
  }
});

it('merging two edited Contacts: the survivor’s details win, empty ones fill, groups combine', async () => {
  const db = await fresh();
  try {
    insert(db, card('pedro', 'apple-contacts', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
    insert(db, mail('m1', 'pm@other.test'));
    await drain(db);
    const pedro = contactOf(db, 'email', 'pedro@example.test'),
      other = contactOf(db, 'email', 'pm@other.test');
    const family = createGroup(db, 'Close family', NOW),
      friends = createGroup(db, 'Friends', NOW);
    updateContactProfile(db, pedro, { relationship: 'Brother' }, NOW);
    addToGroup(db, family.id, pedro, NOW);
    updateContactProfile(db, other, { name: 'Pedro M.' }, NOW);
    addToGroup(db, friends.id, other, NOW);
    // Whichever id survives (the oldest), each side filled a field the other lacked.
    const survivor = mergeContacts(db, pedro, other, NOW + 1);
    expect([pedro, other]).toContain(survivor);
    expect(profileOfContact(db, survivor)).toMatchObject({ relationship: 'Brother', name: 'Pedro M.' });
    expect(groupsOfContact(db, survivor).map((g) => g.name)).toEqual(['Close family', 'Friends']);
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(1);
    expect(name(db, survivor)).toBe('Pedro M.');
  } finally {
    db.close();
  }
});

// Value: protects=a merge's fold of the user's details runs only if the merge still holds when the worker settles it, so an Undo made before the pass keeps both people's details; fails_when=settleContactDecision folds whatever the pass found; why_new=decisions became two steps across processes (refactoring-roadmap-2026-10 D8) and the Red Team found the gap; seam=none
it('an Undo made before the worker settles a merge keeps both Contacts and their own details', async () => {
  const db = await fresh();
  try {
    insert(db, card('pedro', 'apple-contacts', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
    insert(db, mail('m1', 'pm@other.test'));
    await drain(db);
    const pedro = contactOf(db, 'email', 'pedro@example.test'),
      other = contactOf(db, 'email', 'pm@other.test');
    updateContactProfile(db, pedro, { relationship: 'Brother' }, NOW);
    updateContactProfile(db, other, { name: 'Pedro M.' }, NOW);
    // Main commits the merge, then the Undo, before the worker's pass for the merge runs.
    const work = recordContactMerge(db, pedro, other, previewContactMerge(db, pedro, other).digest, NOW + 1);
    expect(work.fold).toBeDefined();
    const merge = listContactDecisions(db, pedro).find((d) => d.decision === 'merge')!;
    recordContactUndo(db, merge);
    settleContactDecision(db, NOW + 2, work);
    settleContactDecision(db, NOW + 3, {});
    const after = {
      pedro: contactOf(db, 'email', 'pedro@example.test'),
      other: contactOf(db, 'email', 'pm@other.test'),
    };
    expect(after.pedro).not.toBe(after.other);
    expect(profileOfContact(db, after.pedro)).toMatchObject({ relationship: 'Brother' });
    expect(profileOfContact(db, after.other)).toMatchObject({ name: 'Pedro M.' });
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(2);
  } finally {
    db.close();
  }
});

// Value: protects=when the Contact merged INTO survives (it is older), the worker's fold keeps its details over the page's own on a conflict ("the survivor's details win"); fails_when=settleContactDecision picks the survivor from the merge's left side, or inverts kept and folded; why_new=the fold moved into settleContactDecision, which now finds the survivor through the left anchor's holder after the pass (refactoring-roadmap-2026-10 D8), and the existing merge test fills disjoint fields, so either side winning passes it; seam=none
it('a merge into an older Contact keeps that Contact’s details on a conflict', async () => {
  const db = await fresh();
  try {
    insert(db, card('pedro', 'apple-contacts', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
    insert(db, mail('m1', 'pm@other.test'));
    await drain(db);
    const pedro = contactOf(db, 'email', 'pedro@example.test'),
      older = contactOf(db, 'email', 'pm@other.test');
    // The Contact chosen in the picker is the older one, so its id survives the merge.
    db.prepare('UPDATE contacts SET created_at=1 WHERE id=?').run(older);
    updateContactProfile(db, pedro, { relationship: 'Brother' }, NOW);
    updateContactProfile(db, older, { relationship: 'Colleague', name: 'Pedro M.' }, NOW);
    const work = recordContactMerge(db, pedro, older, previewContactMerge(db, pedro, older).digest, NOW + 1);
    settleContactDecision(db, NOW + 2, work);
    expect(contactOf(db, 'email', 'pedro@example.test')).toBe(older);
    expect(now(db, pedro)).toBe(older);
    expect(profileOfContact(db, older)).toMatchObject({ relationship: 'Colleague', name: 'Pedro M.' });
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});

/** Two edited Contacts that conflict, merged by main: the older Contact survives, but Pedro's profile is the older profile. */
async function editedMerge(db: Db, extra: () => void = () => undefined) {
  insert(db, card('pedro', 'apple-contacts', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
  insert(db, mail('m1', 'pm@other.test'));
  extra();
  await drain(db);
  const pedro = contactOf(db, 'email', 'pedro@example.test'),
    older = contactOf(db, 'email', 'pm@other.test');
  db.prepare('UPDATE contacts SET created_at=1 WHERE id=?').run(older);
  const family = createGroup(db, 'Close family', NOW),
    friends = createGroup(db, 'Friends', NOW);
  updateContactProfile(db, pedro, { relationship: 'Brother' }, NOW);
  setContactAttention(db, pedro, 'always', NOW);
  addToGroup(db, family.id, pedro, NOW);
  updateContactProfile(db, older, { relationship: 'Colleague', name: 'Pedro M.' }, NOW + 1);
  addToGroup(db, friends.id, older, NOW + 1);
  const work = recordContactMerge(db, pedro, older, previewContactMerge(db, pedro, older).digest, NOW + 2);
  expect(work.fold).toBeDefined();
  return { pedro, older, work };
}
/** What the merged Contact shows: whether the survivor kept its ID, its name, details, groups, and how many profiles it holds. */
function shownMerge(db: Db, id: string, survivor: string) {
  const profile = profileOfContact(db, id);
  return {
    survivorKept: resolveContactId(db, id) === survivor,
    displayName: name(db, id),
    name: profile?.name,
    relationship: profile?.relationship,
    override: profile?.attention_override,
    groups: groupsOfContact(db, id).map((g) => g.name),
    profiles: db
      .prepare("SELECT count(*) FROM contact_identity_holders WHERE contact_id=? AND identity_kind='local'")
      .pluck()
      .get(resolveContactId(db, id)),
  };
}
/** The folded Contact as the worker's settle with main's work leaves it, with no quit: the survivor's details win. */
const FOLDED = {
  survivorKept: true,
  displayName: 'Pedro M.',
  name: 'Pedro M.',
  relationship: 'Colleague',
  override: 'always',
  groups: ['Close family', 'Friends'],
  profiles: 1,
};
/**
 * Run `before` on a real profile file, close it as a quit does (main's in-memory work is gone with the
 * process), reopen it and run `after`, as the relaunched app would.
 */
async function acrossQuit<T>(
  before: (db: Db) => Promise<T>,
  after: (db: Db, state: T) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'brief-fold-quit-'));
  const file = join(dir, 'brief.db');
  try {
    let state: T;
    const first = open(file);
    try {
      await stepContactProjection(first, 'US');
      state = await before(first);
    } finally {
      first.close();
    }
    const second = open(file);
    try {
      await after(second, state);
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Value: protects=a merge's fold of two edited Contacts completes when Brief quits after main committed the merge and before the worker's pass, so the relaunched pass shows what it would have without the quit (contact-management "Quit before the merge's pass"); fails_when=the fold exists only in the in-memory work main hands the worker, so the boot projection only regroups and the older profile's fields stand over the survivor's; why_new=complete-uat-ws04-contacts-groups D6, test first; seam=a real profile file closed and reopened
it("a merge's fold completes when the pass runs after a relaunch", async () => {
  // Without a quit: the worker settles the merge with main's work.
  const steady = await fresh();
  try {
    const { pedro, older, work } = await editedMerge(steady);
    settleContactDecision(steady, NOW + 3, work);
    expect(shownMerge(steady, pedro, older)).toEqual(FOLDED);
  } finally {
    steady.close();
  }
  await acrossQuit(
    (db) => editedMerge(db),
    async (db, { pedro, older }) => {
      // The relaunched backfill worker's Contact projection (`project-contacts`) runs the pass the merge owed.
      await drain(db);
      expect(shownMerge(db, pedro, older)).toEqual(FOLDED);
    },
  );
});

// Value: protects=a pending merge that one of main's own synchronous passes joins (Change… on the Identities page here; Reset, Delete, Attach and New contact run the same pass) is folded with its survivor's details, so a quit before the worker's settle loses nothing; fails_when=main's passes regroup without settling, so the merged Contact keeps two profiles for good once main's work is gone; why_new=complete-uat-ws04-contacts-groups 3.7 review; seam=a real profile file closed and reopened
it("a merge joined by one of main's own passes before a quit keeps its fold", async () => {
  await acrossQuit(
    async (db) => {
      const merged = await editedMerge(db, () => insert(db, mail('m9', 'zed@other.test')));
      const zed = { kind: 'email' as const, value: 'zed@other.test' };
      setIdentityHolders(db, zed, [contactOf(db, 'email', 'zed@other.test')], undefined, NOW + 3);
      expect(resolveContactId(db, merged.pedro)).toBe(resolveContactId(db, merged.older));
      return merged;
    },
    async (db, { pedro, older }) => {
      await drain(db);
      expect(shownMerge(db, pedro, older)).toEqual(FOLDED);
    },
  );
});

// Value: protects=a merged Contact left holding two profiles by a pass that did not settle (an older build's, or any regroup that skips the settle) is folded by the next pass into one, showing exactly what the page showed; fails_when=only folds captured before their pass are made, so such a Contact keeps two profiles for good; why_new=complete-uat-ws04-contacts-groups D6's post-pass rule (3.7 review); seam=none
it('a merged Contact left with two profiles by an earlier pass is folded by the next one', async () => {
  const db = await fresh();
  try {
    const { pedro, older } = await editedMerge(db);
    // A pass that only regroups joins the two Contacts and leaves both profiles.
    runContactClustering(db, NOW + 3);
    expect(resolveContactId(db, pedro)).toBe(older);
    const before = shownMerge(db, pedro, older);
    expect(before.profiles).toBe(2);
    settleContactDecision(db, NOW + 4);
    // Which side each profile came from is no longer known, so the fields the page showed stand.
    expect(shownMerge(db, pedro, older)).toEqual({ ...before, profiles: 1 });
  } finally {
    db.close();
  }
});

/** Two card Contacts, Bob older than Roberto; their IDs. */
async function bobAndRoberto(db: Db): Promise<{ bob: string; rob: string }> {
  insert(db, card('bob', 'apple-contacts', 'Bob Smith', [{ kind: 'email', value: 'bob@work.test' }]));
  insert(db, card('rob', 'apple-contacts', 'Roberto Silva', [{ kind: 'email', value: 'rob@home.test' }]));
  await drain(db);
  const bob = contactOf(db, 'email', 'bob@work.test'),
    rob = contactOf(db, 'email', 'rob@home.test');
  db.prepare('UPDATE contacts SET created_at=1 WHERE id=?').run(bob);
  return { bob, rob };
}

// Value: protects=a hidden Contact merged into a named survivor stays hidden, since not hidden is the empty value the merge fills from the other side (contact-management hidden is durable); fails_when=the fold keeps only the survivor's name, relationship and override, so the hidden profile's removal lists the merged Contact in People again; why_new=WS-04 final review I1, test first; seam=none
it('a hidden Contact merged into a named survivor stays hidden', async () => {
  const db = await fresh();
  try {
    const { bob, rob } = await bobAndRoberto(db);
    updateContactProfile(db, bob, { name: 'Bobby' }, NOW);
    setContactHidden(db, rob, true, NOW + 1);
    const preview = previewContactMerge(db, rob, bob);
    expect(preview.survivorId).toBe(bob);
    const merged = mergeContacts(db, rob, bob, NOW + 2, preview.digest);
    expect(profileOfContact(db, merged)).toMatchObject({ name: 'Bobby', hidden: 1 });
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});

// Value: protects=the first pass after an upgrade folds an older build's merge join without changing what the Contact shows: hidden stays hidden and a Contact the user made known stays known, so it is not muted by the Unknown default; fails_when=the D6 repair fold drops the removed profile's hidden and known_by_user; why_new=WS-04 final review I1, test first; seam=none
it("the repair fold of an older build's merge join keeps hidden and known", async () => {
  const db = await fresh();
  try {
    const { bob, rob } = await bobAndRoberto(db);
    updateContactProfile(db, bob, { relationship: 'Friend' }, NOW);
    updateContactProfile(db, rob, { name: 'Robbie' }, NOW + 1);
    // Clearing the name keeps the Contact known by the user.
    updateContactProfile(db, rob, { name: null }, NOW + 2);
    setContactHidden(db, rob, true, NOW + 3);
    recordContactMerge(db, rob, bob, previewContactMerge(db, rob, bob).digest, NOW + 4);
    // An older build's pass: it joins the two Contacts and leaves both profiles.
    runContactClustering(db, NOW + 5, { force: true });
    const joined = contactOf(db, 'email', 'bob@work.test');
    expect(joined).toBe(contactOf(db, 'email', 'rob@home.test'));
    const before = profileOfContact(db, joined);
    expect(before).toMatchObject({ hidden: 1, known_by_user: 1 });
    settleContactDecision(db, NOW + 6);
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(1);
    expect(profileOfContact(db, joined)).toEqual({ ...before, updated_at: NOW + 6 });
  } finally {
    db.close();
  }
});

// Value: protects=an Undo main committed before the quit means the relaunched pass folds nothing and each person keeps their own details (contact-consolidation Undo); fails_when=the owed-fold read folds a merge that no longer stands; why_new=complete-uat-ws04-contacts-groups 3.7 review; seam=a real profile file closed and reopened
it('an Undo committed before a quit leaves both Contacts and their details after the relaunch', async () => {
  await acrossQuit(
    async (db) => {
      const merged = await editedMerge(db);
      recordContactUndo(
        db,
        listContactDecisions(db, merged.pedro).find((d) => d.decision === 'merge')!,
      );
      return merged;
    },
    async (db) => {
      await drain(db);
      const pedro = contactOf(db, 'email', 'pedro@example.test'),
        other = contactOf(db, 'email', 'pm@other.test');
      expect(pedro).not.toBe(other);
      expect(profileOfContact(db, pedro)).toMatchObject({ relationship: 'Brother', attention_override: 'always' });
      expect(profileOfContact(db, other)).toMatchObject({ relationship: 'Colleague', name: 'Pedro M.' });
      expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(2);
    },
  );
});

// Value: protects=a standing merge the pass does not join folds nothing, and a pass with nothing owed writes nothing, however often the projection runs; fails_when=the owed-fold read folds Contacts that stayed apart, or rewrites rows on every pass; why_new=complete-uat-ws04-contacts-groups 3.7 review; seam=none
it('a standing merge the pass does not join folds nothing, and writes nothing on a later pass', async () => {
  const db = await fresh();
  try {
    const a = createContact(db, { name: 'Legacy A' }, NOW);
    const b = createContact(
      db,
      { name: 'Legacy B', identities: [{ kind: 'email', value: 'legacy@example.test', placement: 'move' }] },
      NOW + 1,
    );
    // A merge row naming a's local identity and an address the user placed on b: never evidence, so never joined.
    db.prepare(
      "INSERT INTO contact_decisions(a_kind,a_value,b_kind,b_value,decision,created_at) VALUES('email',?,'local',?,'merge',?)",
    ).run('legacy@example.test', profileOfContact(db, a)!.local_id, NOW + 2);
    db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
    await drain(db);
    const profiles = () => db.prepare('SELECT * FROM contact_profiles ORDER BY local_id').all();
    const kept = profiles();
    expect(kept).toHaveLength(2);
    expect(resolveContactId(db, a)).not.toBe(resolveContactId(db, b));
    const changes = () => db.prepare('SELECT total_changes()').pluck().get() as number;
    const start = changes();
    settleContactDecision(db, NOW + 3);
    settleContactDecision(db, NOW + 4);
    expect(changes()).toBe(start);
    expect(profiles()).toEqual(kept);
  } finally {
    db.close();
  }
});

// Value: protects=a split of the other Contact's merge anchor, made while the merge's pass is pending, keeps that Contact's details with it (the Red Team's four-step case); fails_when=the worker folds every captured profile whatever moved since; why_new=the fold runs after a pass in another process (refactoring-roadmap-2026-10 D8); seam=none
it("a split of the other Contact's anchor before the merge's pass keeps each person's details", async () => {
  const db = await fresh();
  try {
    insert(db, card('pedro', 'apple-contacts', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
    // Paulo is one Contact from two addresses that carry the same name.
    insert(db, mail('m1', 'pm@other.test', 'Paulo Mendes'));
    insert(db, mail('m2', 'pm2@other.test', 'Paulo Mendes'));
    await drain(db);
    const pedro = contactOf(db, 'email', 'pedro@example.test'),
      paulo = mergeContacts(db, contactOf(db, 'email', 'pm@other.test'), contactOf(db, 'email', 'pm2@other.test'), NOW);
    expect(contactOf(db, 'email', 'pm2@other.test')).toBe(paulo);
    updateContactProfile(db, pedro, { relationship: 'Brother' }, NOW);
    updateContactProfile(db, paulo, { relationship: 'Colleague' }, NOW);
    // 1. The user merges Pedro and Paulo; main commits it, the worker's pass has not run.
    const work = recordContactMerge(db, pedro, paulo, previewContactMerge(db, pedro, paulo).digest, NOW + 1);
    expect(work.fold?.otherAnchor).toEqual({ kind: 'email', value: 'pm2@other.test' });
    // 2-3. On Paulo's page, still separate, the user takes out the address the merge named.
    recordContactSplit(db, paulo, { kind: 'email', value: 'pm2@other.test' }, NOW + 2);
    // 4. The worker's pass for the merge runs: that address goes with Pedro, Paulo stays himself.
    settleContactDecision(db, NOW + 3, work);
    const pauloNow = contactOf(db, 'email', 'pm@other.test');
    expect(contactOf(db, 'email', 'pm2@other.test')).toBe(contactOf(db, 'email', 'pedro@example.test'));
    expect(pauloNow).not.toBe(contactOf(db, 'email', 'pedro@example.test'));
    expect(profileOfContact(db, contactOf(db, 'email', 'pedro@example.test'))).toMatchObject({
      relationship: 'Brother',
    });
    expect(profileOfContact(db, pauloNow)).toMatchObject({ relationship: 'Colleague' });
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(2);
  } finally {
    db.close();
  }
});

it('a split keeps the details with the Contact that keeps its id, even when their anchor leaves', async () => {
  const db = await fresh();
  try {
    insert(
      db,
      card('bob', 'apple-contacts', 'Bob Smith', [
        { kind: 'email', value: 'bob@work.test' },
        { kind: 'email', value: 'bob@home.test' },
      ]),
    );
    insert(db, mail('m1', 'bob@home.test', 'Bob Smith'));
    await drain(db);
    const bob = contactOf(db, 'email', 'bob@work.test');
    updateContactProfile(db, bob, { relationship: 'Colleague' }, NOW);
    setContactAttention(db, bob, 'never', NOW);
    const anchor = db.prepare('SELECT anchor_kind,anchor_value FROM contact_profiles').get() as {
      anchor_kind: string;
      anchor_value: string;
    };
    expect(anchor.anchor_kind).toBe('card');
    // Take the card out: the details stay with the Contact the user is looking at.
    const moved = splitContactIdentity(db, bob, { kind: 'card', value: anchor.anchor_value }, NOW);
    expect(moved).not.toBe(bob);
    expect(profileOfContact(db, bob)).toMatchObject({ relationship: 'Colleague', attention_override: 'never' });
    expect(profileOfContact(db, moved)).toBeNull();
    runContactClustering(db, NOW + 1, { force: true });
    expect(profileOfContact(db, bob)).toMatchObject({ relationship: 'Colleague', attention_override: 'never' });
  } finally {
    db.close();
  }
});

it('delete of a created Contact returns its identities to the rules with no empty Contact', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'ines@clinic.test'));
    await drain(db);
    const ines = createContact(
      db,
      { name: 'Dr. Ines Rocha', identities: [{ kind: 'email', value: 'ines@clinic.test', placement: 'move' }] },
      NOW,
    );
    const result = deleteContact(db, ines, contactDetailsRevision(db, ines), NOW);
    expect(result.exists).toBe(false);
    expect(exists(db, ines)).toBe(false);
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(0);
    const back = contactOf(db, 'email', 'ines@clinic.test');
    expect(back).not.toBe(ines);
    expect(contactSourceCounts(db, back)).toEqual({ gmail: 1 });
    expect(findPeople(db, 'Ines Rocha', 'US').candidates).toEqual([]);
    // No empty Contact remains: every Contact holds an identity or a card.
    expect(
      db
        .prepare(
          `SELECT count(*) FROM contacts c WHERE NOT EXISTS(SELECT 1 FROM contact_identity_holders h WHERE h.contact_id=c.id)
           AND NOT EXISTS(SELECT 1 FROM contact_source_cards s WHERE s.contact_id=c.id)`,
        )
        .pluck()
        .get(),
    ).toBe(0);
  } finally {
    db.close();
  }
});

it('getContact reports a detailsRevision that changes with each detail edit and holder change', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'tom@acme.test'));
    insert(db, mail('m2', 'ana@example.test'));
    await drain(db);
    const tom = contactOf(db, 'email', 'tom@acme.test');
    const ana = contactOf(db, 'email', 'ana@example.test');
    const seen = new Set<string>();
    const revision = (): string => {
      const detail = getContact(db, tom)!;
      expect(detail.detailsRevision).toBe(contactDetailsRevision(db, tom));
      return detail.detailsRevision;
    };
    const changes = (step: string, change: () => void): void => {
      seen.add(revision());
      change();
      expect(seen.has(revision()), step).toBe(false);
    };
    // Reading twice changes nothing.
    expect(revision()).toBe(revision());
    const vips = createGroup(db, 'Work VIPs', NOW);
    changes('name', () => updateContactProfile(db, tom, { name: 'Tom B.' }, NOW + 1));
    changes('relationship', () => updateContactProfile(db, tom, { relationship: 'Colleague' }, NOW + 2));
    changes('group', () => addToGroup(db, vips.id, tom, NOW + 3));
    changes('override', () => setContactAttention(db, tom, 'always', NOW + 4));
    changes('hidden', () => setContactHidden(db, tom, true, NOW + 5));
    changes('shared holder', () =>
      setIdentityHolders(db, { kind: 'email', value: 'tom@acme.test' }, [tom, ana], null, NOW + 6),
    );
    changes('attached identity', () =>
      attachIdentity(db, tom, { kind: 'email', value: 'tom@becker.test' }, 'move', NOW + 7),
    );
  } finally {
    db.close();
  }
});

it('delete refuses a Contact Brief built', async () => {
  const db = await fresh();
  try {
    insert(db, card('tom', 'apple-contacts', 'Tom Becker', [{ kind: 'email', value: 'tom@acme.test' }]));
    insert(db, mail('m1', 'tom@acme.test'));
    await drain(db);
    const tom = contactOf(db, 'email', 'tom@acme.test');
    const vips = createGroup(db, 'Work VIPs', NOW);
    updateContactProfile(db, tom, { name: 'Tom B.', relationship: 'Colleague' }, NOW);
    addToGroup(db, vips.id, tom, NOW);
    const snapshot = (): unknown => [
      db.prepare('SELECT * FROM contact_profiles ORDER BY local_id').all(),
      db.prepare('SELECT * FROM contact_group_members ORDER BY group_id,local_id').all(),
      db.prepare('SELECT id,display_name FROM contacts ORDER BY id').all(),
    ];
    const before = snapshot();
    expect(() => deleteContact(db, tom, contactDetailsRevision(db, tom), NOW + 1)).toThrow(
      new ContactProfileError('not-created'),
    );
    expect(snapshot()).toEqual(before);
    expect(profileOfContact(db, tom)).toMatchObject({ name: 'Tom B.', relationship: 'Colleague' });
  } finally {
    db.close();
  }
});

it('delete refuses a stale revision', async () => {
  const db = await fresh();
  try {
    const ines = createContact(db, { name: 'Dr. Ines Rocha' }, NOW);
    const revision = contactDetailsRevision(db, ines);
    updateContactProfile(db, ines, { relationship: 'Doctor' }, NOW + 1);
    expect(() => deleteContact(db, ines, revision, NOW + 2)).toThrow(new ContactProfileError('details-changed'));
    expect(exists(db, ines)).toBe(true);
    expect(profileOfContact(db, ines)).toMatchObject({ name: 'Dr. Ines Rocha', relationship: 'Doctor' });
  } finally {
    db.close();
  }
});

it('reset clears name, relationship, Groups, attached and shared identities and override, and keeps records, splits, favorite, kind and dismissals', async () => {
  const db = await fresh();
  try {
    insert(
      db,
      card('tom', 'apple-contacts', 'Tom Becker', [
        { kind: 'email', value: 'tom@acme.test' },
        { kind: 'email', value: 'tom@old.test' },
      ]),
    );
    insert(db, mail('m1', 'tom@acme.test'));
    insert(db, mail('m2', 'tom@becker.test'));
    insert(db, mail('m3', 'ana@example.test', 'Ana Morgan'));
    insert(db, mail('m4', 'desk@acme.test'));
    await drain(db);
    let tom = contactOf(db, 'email', 'tom@acme.test');
    const ana = contactOf(db, 'email', 'ana@example.test');
    splitContactIdentity(db, tom, { kind: 'email', value: 'tom@old.test' }, NOW);
    const count = (sql: string): unknown => db.prepare(sql).pluck().get();
    const splits = count("SELECT count(*) FROM contact_decisions WHERE decision='split'");
    const vips = createGroup(db, 'Work VIPs', NOW);
    updateContactProfile(db, tom, { relationship: 'Colleague', name: 'Tom B.' }, NOW);
    addToGroup(db, vips.id, tom, NOW);
    setContactAttention(db, tom, 'always', NOW);
    attachIdentity(db, tom, { kind: 'email', value: 'tom@becker.test' }, 'move', NOW);
    tom = now(db, tom);
    const desk = { kind: 'email' as const, value: 'desk@acme.test' };
    setIdentityHolders(db, desk, [tom, now(db, ana)], 'Front desk', NOW);
    tom = now(db, tom);
    setChatFavorite(db, { kind: 'contact', contactId: tom }, true, NOW);
    setContactKind(db, tom, 'service', NOW);
    db.prepare(
      "INSERT INTO contact_name_dismissals(identity_kind,identity_value,name_key,dismissed_at) VALUES('email','tom@acme.test','tommy',?)",
    ).run(NOW);
    const records = count('SELECT count(*) FROM source_records');
    const favorites = db.prepare('SELECT * FROM chat_favorites').all();
    const kinds = db.prepare('SELECT * FROM contact_identity_kinds').all();
    const result = resetContactDetails(db, tom, contactDetailsRevision(db, tom), NOW + 1);
    tom = contactOf(db, 'email', 'tom@acme.test');
    expect(result).toEqual({ contactId: tom, exists: true });
    expect(name(db, tom)).toBe('Tom Becker');
    expect(profileOfContact(db, tom)).toBeNull();
    expect(groupsOfContact(db, tom)).toEqual([]);
    expect(count('SELECT count(*) FROM contact_profiles WHERE attention_override IS NOT NULL')).toBe(0);
    expect(contactOf(db, 'email', 'tom@becker.test')).not.toBe(tom);
    expect(holdersOf(db, desk).map((h) => h.id)).toEqual([now(db, ana)]);
    expect(count('SELECT count(*) FROM contact_share_labels')).toBe(0);
    // Kept: records, splits, the favorite, the kind and the dismissed suggestion.
    expect(count('SELECT count(*) FROM source_records')).toBe(records);
    expect(count("SELECT count(*) FROM contact_decisions WHERE decision='split'")).toBe(splits);
    expect(db.prepare('SELECT * FROM chat_favorites').all()).toEqual(favorites);
    expect(db.prepare('SELECT * FROM contact_identity_kinds').all()).toEqual(kinds);
    expect(count('SELECT count(*) FROM contact_name_dismissals')).toBe(1);
    expect(contactSourceCounts(db, tom)).toEqual({ gmail: 1 });
    // The address split off earlier is still on Tom's card, so it is a Tom Becker too.
    expect(findPeople(db, 'Tom Becker', 'US').candidates.map((c) => c.contactId)).toContain(tom);
  } finally {
    db.close();
  }
});

it('reset keeps a hidden Contact hidden', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'ana@example.test'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    updateContactProfile(db, ana, { name: 'Ana Morgan', relationship: 'Partner' }, NOW);
    setContactHidden(db, ana, true, NOW);
    const result = resetContactDetails(db, ana, contactDetailsRevision(db, ana), NOW + 1);
    expect(profileOfContact(db, result.contactId)).toMatchObject({ name: null, relationship: null, hidden: 1 });
    expect(listContactsPage(db, { limit: 50, filter: 'all' }).items.some((c) => c.id === result.contactId)).toBe(false);
    setContactHidden(db, result.contactId, false, NOW + 2);
    expect(profileOfContact(db, result.contactId)).toMatchObject({ name: null, relationship: null, hidden: 0 });
  } finally {
    db.close();
  }
});

it('reset commits the hidden state with the removal, so a regrouping that fails leaves the Contact hidden', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'ana@example.test'));
    insert(db, mail('m2', 'ana.other@example.test'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    updateContactProfile(db, ana, { name: 'Ana Morgan', relationship: 'Partner' }, NOW);
    // An address the user attached: Reset gives it back, so the regrouping must move it.
    attachIdentity(db, ana, { kind: 'email', value: 'ana.other@example.test' }, 'move', NOW);
    setContactHidden(db, ana, true, NOW);
    const id = now(db, ana);
    // The regrouping fails at its first move (a crash after the commit looks the same).
    db.exec(
      "CREATE TEMP TRIGGER fail_regroup BEFORE UPDATE OF contact_id ON contact_identities BEGIN SELECT RAISE(ABORT,'regroup failed'); END",
    );
    expect(() => resetContactDetails(db, id, contactDetailsRevision(db, id), NOW + 1)).toThrow('regroup failed');
    expect(profileOfContact(db, id)).toMatchObject({ name: null, relationship: null, hidden: 1 });
    expect(listContactsPage(db, { limit: 50, filter: 'all' }).items.some((c) => c.id === id)).toBe(false);
    // The pass runs later: the hidden profile stays with Ana, and the address it gave back is not hidden.
    db.exec('DROP TRIGGER fail_regroup');
    runContactClustering(db, NOW + 2, { force: true });
    const after = contactOf(db, 'email', 'ana@example.test');
    const other = contactOf(db, 'email', 'ana.other@example.test');
    expect(other).not.toBe(after);
    expect(profileOfContact(db, after)).toMatchObject({ name: null, relationship: null, hidden: 1 });
    expect(profileOfContact(db, other)).toBeNull();
  } finally {
    db.close();
  }
});

it('reset keeps hidden on the Contact built from its own records when an attached address was there first', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'zed@example.test'));
    insert(db, mail('m2', 'aaa@example.test'));
    await drain(db);
    const zed = contactOf(db, 'email', 'zed@example.test');
    // Attach first, then edit: aaa@ sorts first, so the profile may be anchored to the attached address.
    attachIdentity(db, zed, { kind: 'email', value: 'aaa@example.test' }, 'move', NOW);
    const id = now(db, zed);
    expect(contactOf(db, 'email', 'aaa@example.test')).toBe(id);
    updateContactProfile(db, id, { name: 'Zed Person' }, NOW + 1);
    setContactHidden(db, id, true, NOW + 2);
    const result = resetContactDetails(db, id, contactDetailsRevision(db, id), NOW + 3);
    const zedHolder = contactOf(db, 'email', 'zed@example.test');
    const aaaHolder = contactOf(db, 'email', 'aaa@example.test');
    expect(aaaHolder).not.toBe(zedHolder);
    expect(zedHolder).toBe(id);
    expect(now(db, id)).toBe(zedHolder);
    expect(result).toEqual({ contactId: zedHolder, exists: true });
    expect(profileOfContact(db, zedHolder)).toMatchObject({ name: null, hidden: 1 });
    expect(profileOfContact(db, aaaHolder)?.hidden ?? 0).toBe(0);
    const listed = listContactsPage(db, { limit: 50, filter: 'all' }).items.map((c) => c.id);
    expect(listed).toContain(aaaHolder);
    expect(listed).not.toContain(zedHolder);
  } finally {
    db.close();
  }
});

it('a third move-attach lands on the same Contact', async () => {
  const db = await fresh();
  try {
    for (const [key, sender] of [
      ['m1', 'zed@example.test'],
      ['m2', 'aaa@example.test'],
      ['m3', 'bbb@example.test'],
      ['m4', 'ccc@example.test'],
    ] as const)
      insert(db, mail(key, sender));
    await drain(db);
    const zed = contactOf(db, 'email', 'zed@example.test');
    // After one attach the Contact's own address carries the 'user-attach' edge, so it must still anchor the next ones.
    for (const value of ['aaa@example.test', 'bbb@example.test', 'ccc@example.test'])
      attachIdentity(db, now(db, zed), { kind: 'email', value }, 'move', NOW);
    const id = now(db, zed);
    for (const value of ['zed@example.test', 'aaa@example.test', 'bbb@example.test', 'ccc@example.test'])
      expect(contactOf(db, 'email', value)).toBe(id);
    // No other Contact was made for a Brief-local anchor along the way.
    const locals = db
      .prepare("SELECT DISTINCT contact_id FROM contact_identities WHERE identity_kind='local'")
      .pluck()
      .all() as string[];
    expect(locals.filter((c) => c !== id)).toEqual([]);
  } finally {
    db.close();
  }
});

it('reset keeps the ID with the Contact built from its own records when the given-back addresses outnumber it', async () => {
  const db = await fresh();
  try {
    insert(db, card('zed', 'apple-contacts', 'Zed Zulu', [{ kind: 'email', value: 'zed@example.test' }]));
    const given = ['aaa@example.test', 'bbb@example.test', 'ccc@example.test', 'ddd@example.test'];
    insert(
      db,
      card(
        'ann',
        'apple-contacts',
        'Ann Other',
        given.map((value) => ({ kind: 'email' as const, value })),
      ),
    );
    await drain(db);
    const zed = contactOf(db, 'email', 'zed@example.test');
    for (const value of given) attachIdentity(db, now(db, zed), { kind: 'email', value }, 'move', NOW);
    const id = now(db, zed);
    for (const value of given) expect(contactOf(db, 'email', value)).toBe(id);
    updateContactProfile(db, id, { name: 'Zed Person' }, NOW + 1);
    setContactHidden(db, id, true, NOW + 2);
    const result = resetContactDetails(db, id, contactDetailsRevision(db, id), NOW + 3);
    const zedHolder = contactOf(db, 'email', 'zed@example.test');
    const annHolder = contactOf(db, 'email', 'aaa@example.test');
    expect(annHolder).not.toBe(zedHolder);
    expect(zedHolder).toBe(id);
    expect(result).toEqual({ contactId: id, exists: true });
    expect(profileOfContact(db, id)).toMatchObject({ name: null, hidden: 1 });
    expect(name(db, annHolder)).toBe('Ann Other');
    expect(profileOfContact(db, annHolder)?.hidden ?? 0).toBe(0);
  } finally {
    db.close();
  }
});

it('a split whose leaving identities outnumber the remainder leaves the original ID with the remainder', async () => {
  const db = await fresh();
  try {
    const zedCard = insert(
      db,
      card('zed', 'apple-contacts', 'Zed Zulu', [{ kind: 'email', value: 'zed@example.test' }]),
    );
    await drain(db);
    const zed = contactOf(db, 'email', 'zed@example.test');
    const addresses = ['aaa@example.test', 'bbb@example.test', 'ccc@example.test', 'ddd@example.test'];
    const annCard = insert(
      db,
      card(
        'ann',
        'apple-contacts',
        'Ann Other',
        addresses.map((value) => ({ kind: 'email' as const, value })),
      ),
    );
    await drain(db);
    // The user merges Zed with Ann: the older Contact, Zed's, keeps its ID.
    expect(mergeContacts(db, zed, contactOf(db, 'email', 'aaa@example.test'), NOW)).toBe(zed);
    for (const value of addresses) expect(contactOf(db, 'email', value)).toBe(zed);
    // Taking Ann's card out takes its four addresses with it: five identities leave, two stay.
    const moved = splitContactIdentity(db, zed, { kind: 'card', value: annCard.id }, NOW + 1);
    expect(moved).not.toBe(zed);
    expect(contactOf(db, 'card', zedCard.id)).toBe(zed);
    expect(contactOf(db, 'email', 'zed@example.test')).toBe(zed);
    expect(resolveContactId(db, zed)).toBe(zed);
    expect(contactOf(db, 'card', annCard.id)).toBe(moved);
    for (const value of addresses) expect(contactOf(db, 'email', value)).toBe(moved);
  } finally {
    db.close();
  }
});

it('reset of a Contact left with only the user’s details reports that it no longer exists', async () => {
  const db = await fresh();
  try {
    const record = insert(db, mail('m1', 'ana@example.test', 'Ana Morgan'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    updateContactProfile(db, ana, { relationship: 'Partner' }, NOW);
    setContactHidden(db, ana, true, NOW);
    beginSourceDisconnect(db, 'gmail', 'delete', record.account_id);
    removeSourceRecords(db, 'gmail', record.account_id);
    finishSourceAccountDeletion(db, 'gmail', record.account_id);
    await drain(db);
    const kept = now(db, ana);
    expect(profileOfContact(db, kept)).toMatchObject({ relationship: 'Partner' });
    const result = resetContactDetails(db, kept, contactDetailsRevision(db, kept), NOW + 1);
    expect(result).toEqual({ contactId: kept, exists: false });
    expect(exists(db, kept)).toBe(false);
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(0);
  } finally {
    db.close();
  }
});

it('reset clears every folded profile', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'ana@home.test'));
    insert(db, mail('m2', 'ana@work.test'));
    await drain(db);
    const home = contactOf(db, 'email', 'ana@home.test'),
      work = contactOf(db, 'email', 'ana@work.test');
    const family = createGroup(db, 'Close family', NOW),
      office = createGroup(db, 'Office', NOW);
    updateContactProfile(db, home, { name: 'Ana at home', relationship: 'Partner' }, NOW);
    addToGroup(db, family.id, home, NOW);
    setContactAttention(db, home, 'always', NOW);
    updateContactProfile(db, work, { name: 'Ana at work', relationship: 'Colleague' }, NOW);
    addToGroup(db, office.id, work, NOW);
    setContactAttention(db, work, 'never', NOW);
    // A card listing both addresses joins them; both edited profiles now sit on one Contact.
    insert(
      db,
      card('ana', 'apple-contacts', 'Ana Morgan', [
        { kind: 'email', value: 'ana@home.test' },
        { kind: 'email', value: 'ana@work.test' },
      ]),
    );
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@home.test');
    expect(contactOf(db, 'email', 'ana@work.test')).toBe(ana);
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(2);
    resetContactDetails(db, ana, contactDetailsRevision(db, ana), NOW + 1);
    runContactClustering(db, NOW + 2, { force: true });
    const after = contactOf(db, 'email', 'ana@home.test');
    expect(contactOf(db, 'email', 'ana@work.test')).toBe(after);
    expect(profileOfContact(db, after)).toBeNull();
    expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(0);
    expect(groupsOfContact(db, after)).toEqual([]);
    expect(name(db, after)).toBe('Ana Morgan');
  } finally {
    db.close();
  }
});

it('reset of an approved message-only Contact makes it Unknown and refuses the approval Undo as stale', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'ana@example.test', 'Ana Morgan'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    const identity = { kind: 'email' as const, value: 'ana@example.test' };
    expect(contactRecognitionOf(db, [ana]).get(ana)?.status).toBe('unknown');
    const approval = approveContactName(
      db,
      { contactId: ana, identity, name: 'Ana Morgan', expectedRevision: contactNameReviewRevision(db, ana, identity) },
      NOW,
    );
    expect(contactRecognitionOf(db, [ana]).get(ana)?.status).toBe('known');
    const { contactId } = resetContactDetails(db, ana, contactDetailsRevision(db, ana), NOW + 1);
    expect(contactRecognitionOf(db, [contactId]).get(contactId)).toMatchObject({ status: 'unknown', nameKnown: false });
    expect(getContact(db, contactId)?.displayName).toBe('ana@example.test');
    expect(contactNameSuggestions(db, contactId).map((s) => s.name)).toEqual(['Ana Morgan']);
    expect(contactAttentionOf(db, [contactId]).get(contactId)).toMatchObject({
      explicit: false,
      source: { kind: 'unknown' },
    });
    expect(() => undoContactNameReview(db, approval.receiptId, NOW + 2)).toThrow('stale-review');
    expect(contactRecognitionOf(db, [contactId]).get(contactId)?.status).toBe('unknown');
  } finally {
    db.close();
  }
});

it('reset refuses a created Contact', async () => {
  const db = await fresh();
  try {
    const ines = createContact(db, { name: 'Dr. Ines Rocha', relationship: 'Doctor' }, NOW);
    const before = db.prepare('SELECT * FROM contact_profiles').all();
    expect(() => resetContactDetails(db, ines, contactDetailsRevision(db, ines), NOW + 1)).toThrow(
      new ContactProfileError('created-contact'),
    );
    expect(db.prepare('SELECT * FROM contact_profiles').all()).toEqual(before);
    expect(exists(db, ines)).toBe(true);
  } finally {
    db.close();
  }
});

it('reset refuses a stale revision and changes nothing', async () => {
  const db = await fresh();
  try {
    insert(db, card('tom', 'apple-contacts', 'Tom Becker', [{ kind: 'email', value: 'tom@acme.test' }]));
    insert(db, mail('m1', 'pedro@example.test'));
    await drain(db);
    const tom = contactOf(db, 'email', 'tom@acme.test');
    const pedro = contactOf(db, 'email', 'pedro@example.test');
    updateContactProfile(db, tom, { name: 'Tom B.' }, NOW);
    const snapshot = (): unknown => [
      db.prepare('SELECT * FROM contact_profiles ORDER BY local_id').all(),
      db.prepare('SELECT * FROM contact_group_members ORDER BY group_id,local_id').all(),
      db.prepare('SELECT id,display_name FROM contacts ORDER BY id').all(),
    ];
    const stale = (change: () => void): void => {
      const revision = contactDetailsRevision(db, tom);
      change();
      const before = snapshot();
      expect(() => resetContactDetails(db, tom, revision, NOW + 9)).toThrow(new ContactProfileError('details-changed'));
      expect(snapshot()).toEqual(before);
    };
    // A changed Group.
    const vips = createGroup(db, 'Work VIPs', NOW);
    stale(() => addToGroup(db, vips.id, tom, NOW + 1));
    // A changed name.
    stale(() => updateContactProfile(db, tom, { name: 'Thomas Becker' }, NOW + 2));
    // Merged away into another Contact.
    stale(() => mergeContacts(db, pedro, tom, NOW + 3));
    expect(profileOfContact(db, now(db, tom))).toMatchObject({ name: 'Thomas Becker' });
  } finally {
    db.close();
  }
});

it('keeps the user’s details through a Disconnect that deletes their only records, and reconnecting rejoins them', async () => {
  const db = await fresh();
  try {
    const record = insert(db, mail('m1', 'ana@example.test', 'Ana Morgan'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    const family = createGroup(db, 'Close family', NOW);
    updateContactProfile(db, ana, { relationship: 'Partner' }, NOW);
    setContactAttention(db, ana, 'never', NOW);
    addToGroup(db, family.id, ana, NOW);
    beginSourceDisconnect(db, 'gmail', 'delete', record.account_id);
    removeSourceRecords(db, 'gmail', record.account_id);
    finishSourceAccountDeletion(db, 'gmail', record.account_id);
    await drain(db);
    runContactClustering(db, NOW + 1, { force: true });
    expect(exists(db, ana)).toBe(true);
    expect(profileOfContact(db, ana)).toMatchObject({ relationship: 'Partner', attention_override: 'never' });
    expect(groupsOfContact(db, ana).map((g) => g.name)).toEqual(['Close family']);
    expect(contactSourceCounts(db, ana)).toEqual({});
    // The same address comes back: the same Contact.
    setSourceEnabled(db, record.account_id, true);
    insert(db, mail('m2', 'ana@example.test', 'Ana Morgan'));
    await drain(db);
    expect(contactOf(db, 'email', 'ana@example.test')).toBe(ana);
    expect(contactSourceCounts(db, ana)).toEqual({ gmail: 1 });
  } finally {
    db.close();
  }
});

it('keeps attention overrides and records through a retained disconnect', async () => {
  const db = await fresh();
  try {
    const record = insert(db, mail('keep', 'ana@example.test', 'Ana'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    setContactAttention(db, ana, 'never', NOW);
    beginSourceDisconnect(db, 'gmail', 'keep', record.account_id);
    await drain(db);
    runContactClustering(db, NOW + 1, { force: true });
    expect(profileOfContact(db, ana)).toMatchObject({ attention_override: 'never' });
    expect(contactSourceCounts(db, ana)).toEqual({ gmail: 1 });
  } finally {
    db.close();
  }
});

// Value: protects=the user's details and attached identities follow the person when the card they were anchored to is deleted; fails_when=a dead anchor is left in place and the details detach onto an empty Contact; why_new=the Disconnect test above anchors to an address that comes back, never to a card that goes; seam=none
it('keeps the details and an attached address with the person when the card they were anchored to is deleted', async () => {
  const db = await fresh();
  try {
    const cardRecord = insert(
      db,
      card('ana', 'apple-contacts', 'Ana Morgan', [{ kind: 'email', value: 'ana@example.test' }]),
    );
    insert(db, mail('m1', 'ana@example.test', 'Ana Morgan'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    const family = createGroup(db, 'Close family', NOW);
    // Edited while the card holds the Contact: the details and the attachment are anchored to the card.
    updateContactProfile(db, ana, { relationship: 'Partner' }, NOW);
    setContactAttention(db, ana, 'never', NOW);
    addToGroup(db, family.id, ana, NOW);
    attachIdentity(db, ana, { kind: 'email', value: 'ana@work.test' }, 'move', NOW);
    expect(db.prepare('SELECT anchor_kind FROM contact_profiles').pluck().get()).toBe('card');
    // The card is deleted (Apple Contacts disconnected, deleting its data); Ana's mail keeps her address alive.
    beginSourceDisconnect(db, 'apple-contacts', 'delete');
    removeSourceRecords(db, 'apple-contacts', cardRecord.account_id);
    finishSourceAccountDeletion(db, 'apple-contacts', cardRecord.account_id);
    await drain(db);
    runContactClustering(db, NOW + 1, { force: true });
    const person = contactOf(db, 'email', 'ana@example.test');
    expect(profileOfContact(db, person)).toMatchObject({ relationship: 'Partner', attention_override: 'never' });
    expect(groupsOfContact(db, person).map((g) => g.name)).toEqual(['Close family']);
    expect(holdersOf(db, { kind: 'email', value: 'ana@work.test' }).map((h) => h.id)).toEqual([person]);
    expect(db.prepare('SELECT anchor_kind,anchor_value FROM contact_profiles').get()).toEqual({
      anchor_kind: 'email',
      anchor_value: 'ana@example.test',
    });
  } finally {
    db.close();
  }
});

// Value: protects=a person People hides reads as hidden on their page too, after evidence joins a hidden and a visible edited Contact; fails_when=the page reads visible-if-any while the list hides-if-any; why_new=the hide tests cover one profile only; seam=none
it('reads a Contact as hidden on its page exactly when People leaves it out, after evidence joins a hidden and a visible one', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'ana@home.test'));
    insert(db, mail('m2', 'ana@work.test'));
    await drain(db);
    const home = contactOf(db, 'email', 'ana@home.test'),
      work = contactOf(db, 'email', 'ana@work.test');
    updateContactProfile(db, home, { relationship: 'Partner' }, NOW);
    setContactHidden(db, work, true, NOW);
    // A card listing both addresses joins them; both profiles now sit on one Contact.
    insert(
      db,
      card('ana', 'apple-contacts', 'Ana Morgan', [
        { kind: 'email', value: 'ana@home.test' },
        { kind: 'email', value: 'ana@work.test' },
      ]),
    );
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@home.test');
    expect(contactOf(db, 'email', 'ana@work.test')).toBe(ana);
    const listed = listContactsPage(db, { limit: 50, filter: 'all' }).items.some((c) => c.id === ana);
    expect(listed).toBe(false);
    expect(profileOfContact(db, ana)?.hidden).toBe(1);
  } finally {
    db.close();
  }
});

// Value: protects=a New contact or Attach choice made from a preview never takes an address from a named person who appeared since; fails_when=the write ignores the holders the user saw; why_new=the create and attach tests preview and write with nothing in between; seam=none
it('refuses a create or an attach when a named Contact took the address since its preview, and allows it once seen', async () => {
  const db = await fresh();
  try {
    insert(db, mail('m1', 'pat@example.test'));
    await drain(db);
    // The user previews the address: only an unnamed Contact holds it, so Create will move it without asking.
    const seen = previewIdentity(db, 'email', 'pat@example.test', 'US')
      .holders.filter((h) => h.nameKnown)
      .map((h) => h.id);
    expect(seen).toEqual([]);
    // Meanwhile a card names its holder.
    insert(db, card('pat', 'apple-contacts', 'Pat Lima', [{ kind: 'email', value: 'pat@example.test' }]));
    await drain(db);
    const pat = contactOf(db, 'email', 'pat@example.test');
    const before = db.prepare('SELECT count(*) FROM contacts').pluck().get();
    expect(() =>
      createContact(
        db,
        {
          name: 'Patricia',
          identities: [{ kind: 'email', value: 'pat@example.test', placement: 'move', knownHolders: seen }],
        },
        NOW,
      ),
    ).toThrow('holders-changed');
    expect(db.prepare('SELECT count(*) FROM contacts').pluck().get()).toBe(before);
    const other = createContact(db, { name: 'Someone' }, NOW);
    expect(() => attachIdentity(db, other, { kind: 'email', value: 'pat@example.test' }, 'move', NOW, seen)).toThrow(
      'holders-changed',
    );
    expect(holdersOf(db, { kind: 'email', value: 'pat@example.test' }).map((h) => h.id)).toEqual([pat]);
    // Seen in a fresh preview, the same choice goes through.
    attachIdentity(db, other, { kind: 'email', value: 'pat@example.test' }, 'share', NOW, [pat]);
    expect(
      holdersOf(db, { kind: 'email', value: 'pat@example.test' })
        .map((h) => h.id)
        .sort(),
    ).toEqual([now(db, other), pat].sort());
  } finally {
    db.close();
  }
});

it('groups: unique names, ranks, levels, membership and the effective level rule', async () => {
  const db = await fresh();
  try {
    insert(db, card('pedro', 'apple-contacts', 'Pedro Morgan', [{ kind: 'email', value: 'pedro@example.test' }]));
    insert(db, mail('m1', 'carla@letters.test', 'Carla Lopes'));
    for (let i = 0; i < 20; i++) insert(db, mail(`n${i}`, 'noreply@bulk.test', 'Bulk'));
    // Carla needs a source card to exercise the Known Everyone default.
    insert(db, card('carla', 'apple-contacts', 'Carla Lopes', [{ kind: 'email', value: 'carla@letters.test' }]));
    await drain(db);
    const pedro = contactOf(db, 'email', 'pedro@example.test');
    const family = createGroup(db, 'Close family', NOW);
    const recruiters = createGroup(db, 'Recruiters', NOW);
    const friends = createGroup(db, 'Friends', NOW);
    expect(() => createGroup(db, 'close  FAMILY', NOW)).toThrow(/name-taken/);
    expect(() => createGroup(db, '  ', NOW)).toThrow(/name-required/);
    expect(() => renameGroup(db, friends.id, 'Close family', NOW)).toThrow(/name-taken/);
    expect(listGroups(db).groups.map((g) => [g.name, g.rank, g.level])).toEqual([
      ['Close family', 0, 'usual'],
      ['Recruiters', 1, 'usual'],
      ['Friends', 2, 'usual'],
    ]);
    setGroupLevel(db, family.id, 'forward', NOW);
    setGroupLevel(db, recruiters.id, 'quiet', NOW);
    setGroupLevel(db, friends.id, 'forward', NOW);

    // Two groups: the most attentive setting wins; rank is presentation only.
    addToGroup(db, family.id, pedro, NOW);
    addToGroup(db, friends.id, pedro, NOW);
    expect(effectiveLevelOf(db, [pedro]).get(pedro)).toEqual({
      level: 'forward',
      source: { kind: 'group', groupId: family.id, name: 'Close family', rank: 0 },
    });
    removeFromGroup(db, family.id, pedro);
    addToGroup(db, recruiters.id, pedro, NOW);
    expect(effectiveLevelOf(db, [pedro]).get(pedro)!.level).toBe('forward');
    // Keyboard reorder: Friends moves first without changing attention.
    moveGroup(db, friends.id, -1, NOW);
    moveGroup(db, friends.id, -1, NOW);
    expect(listGroups(db).groups.map((g) => g.name)).toEqual(['Friends', 'Close family', 'Recruiters']);
    expect(effectiveLevelOf(db, [pedro]).get(pedro)!.level).toBe('forward');
    expect(() => reorderGroups(db, [friends.id], NOW)).toThrow(/order-mismatch/);

    // No group: a service takes the Services level, a person the Everyone else level.
    const bulk = contactOf(db, 'email', 'noreply@bulk.test');
    setContactKind(db, bulk, 'service', NOW);
    // Naming an Unknown service makes it known without an override: it inherits the Services rule.
    updateContactProfile(db, bulk, { name: 'Bulk' }, NOW);
    expect(profileOfContact(db, bulk)?.attention_override).toBeNull();
    expect(effectiveLevelOf(db, [bulk]).get(bulk)).toEqual({ level: 'quiet', source: { kind: 'services' } });
    setDefaultLevels(db, { services: 'usual', everyone: 'forward' }, NOW);
    expect(effectiveLevelOf(db, [bulk]).get(bulk)!.level).toBe('usual');
    const news = contactOf(db, 'email', 'carla@letters.test');
    expect(effectiveLevelOf(db, [news]).get(news)).toEqual({ level: 'forward', source: { kind: 'everyone' } });

    // A shared identity takes the most attentive effective holder.
    setDefaultLevels(db, { everyone: 'usual' }, NOW);
    setIdentityHolders(db, { kind: 'email', value: 'carla@letters.test' }, [pedro, news], null, NOW);
    expect(identityLevel(db, { kind: 'email', value: 'carla@letters.test' })).toBe('forward');

    // Deleting a group leaves its members' other details.
    updateContactProfile(db, pedro, { relationship: 'Brother' }, NOW);
    deleteGroup(db, friends.id);
    expect(groupsOfContact(db, pedro).map((g) => g.name)).toEqual(['Recruiters']);
    expect(profileOfContact(db, pedro)).toMatchObject({ relationship: 'Brother' });
    expect(listGroups(db).groups.map((g) => [g.name, g.rank])).toEqual([
      ['Close family', 0],
      ['Recruiters', 1],
    ]);
    expect(listGroups(db).groups.find((g) => g.name === 'Recruiters')).toMatchObject({
      memberCount: 1,
      relationships: ['Brother'],
    });
  } finally {
    db.close();
  }
});

it('a Disconnect that keeps the data changes none of the user’s Contact rows', async () => {
  const db = await fresh();
  try {
    const record = insert(db, mail('m1', 'ana@example.test', 'Ana Morgan'));
    insert(db, mail('m2', 'person-3@example.invalid'));
    await drain(db);
    const ana = contactOf(db, 'email', 'ana@example.test');
    const pedro = createContact(db, { name: 'Pedro Morgan' }, NOW);
    const family = createGroup(db, 'Close family', NOW);
    updateContactProfile(db, ana, { relationship: 'Partner' }, NOW);
    setContactAttention(db, ana, 'never', NOW);
    addToGroup(db, family.id, ana, NOW);
    setIdentityHolders(db, { kind: 'email', value: 'person-3@example.invalid' }, [ana, pedro], 'Morgan family', NOW);
    const rows = () =>
      [
        'contact_profiles',
        'contact_groups',
        'contact_group_members',
        'contact_shares',
        'contact_share_labels',
        'contact_priority_defaults',
      ].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
    const before = rows();
    beginSourceDisconnect(db, 'gmail', 'keep', record.account_id);
    await drain(db);
    runContactClustering(db, NOW + 1, { force: true });
    expect(rows()).toEqual(before);
  } finally {
    db.close();
  }
});

it('People: group tabs page by cursor, By group sections show the first five, rows carry relationship, groups and level, hidden Contacts are left out', async () => {
  const db = await fresh();
  try {
    const family = createGroup(db, 'Close family', NOW),
      team = createGroup(db, 'Product team', NOW);
    setGroupLevel(db, family.id, 'forward', NOW);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++)
      ids.push(createContact(db, { name: `Member ${String(i).padStart(2, '0')}`, groupIds: [team.id] }, NOW));
    const ana = createContact(db, { name: 'Ana Morgan', relationship: 'Partner', groupIds: [family.id, team.id] }, NOW);
    const loner = createContact(db, { name: 'Zed Loner' }, NOW);
    const hidden = createContact(db, { name: 'Hidden Person' }, NOW);
    setContactHidden(db, hidden, true, NOW);

    const all = listContactsPage(db, { limit: 50, filter: 'people' });
    expect(all.items.map((i) => i.displayName)).not.toContain('Hidden Person');
    expect(all.total).toBe(9);
    expect(all.items.find((i) => i.id === ana)).toMatchObject({
      relationship: 'Partner',
      level: 'forward',
      groups: [{ name: 'Close family' }, { name: 'Product team' }],
    });
    expect(all.items.find((i) => i.id === loner)).toMatchObject({ relationship: null, groups: [], level: 'usual' });

    // A group tab pages by cursor, A–Z, with its own count.
    const first = listContactsPage(db, { limit: 5, filter: 'people', group: team.id });
    expect(first).toMatchObject({ total: 8 });
    expect(first.items.map((i) => i.displayName)).toEqual([
      'Ana Morgan',
      'Member 00',
      'Member 01',
      'Member 02',
      'Member 03',
    ]);
    const second = listContactsPage(db, { limit: 5, filter: 'people', group: team.id, cursor: first.nextCursor! });
    expect(second.items.map((i) => i.displayName)).toEqual(['Member 04', 'Member 05', 'Member 06']);
    expect(second.nextCursor).toBeNull();
    expect(
      listContactsPage(db, { limit: 50, filter: 'people', group: 'none' }).items.map((i) => i.displayName),
    ).toEqual(['Zed Loner']);

    const byGroup = listPeopleByGroup(db, { filter: 'people' });
    expect(byGroup.sections.map((s) => [s.group.name, s.total, s.members.length])).toEqual([
      ['Close family', 1, 1],
      ['Product team', 8, 5],
    ]);
    expect(byGroup.everyoneElse).toBe(1);
    expect(byGroup.defaults).toEqual({ everyone: 'usual', services: 'quiet', favorites: 'forward', unknown: 'quiet' });

    // The Contact page reads the details and where the level comes from.
    expect(getContact(db, ana)).toMatchObject({
      profile: { name: 'Ana Morgan', relationship: 'Partner', created: true, hidden: false, cardName: null },
      level: 'forward',
      levelSource: { kind: 'group', name: 'Close family' },
    });
    // A clustering pass owed says Contacts are being updated.
    db.prepare('UPDATE contact_cluster_state SET dirty=1').run();
    expect(listContactsPage(db, { limit: 1 }).updating).toBe(true);
  } finally {
    db.close();
  }
});

it('Identities: tabs with counts, every holder per row, a 120-row cursor walk and a refused cursor from another tab', async () => {
  const db = await fresh();
  try {
    insert(db, card('helena', 'apple-contacts', 'Helena Morgan', [{ kind: 'phone', value: '+14155550100' }]));
    insert(db, card('joao', 'apple-contacts', 'João Morgan', [{ kind: 'phone', value: '+14155550100' }]));
    for (let i = 0; i < 120; i++) insert(db, mail(`m${i}`, `person${String(i).padStart(3, '0')}@example.test`));
    insert(db, mail('studio', 'ana@studio.test'));
    await drain(db);
    const ana = createContact(
      db,
      { name: 'Ana Morgan', identities: [{ kind: 'email', value: 'ana@studio.test', placement: 'move' }] },
      NOW,
    );
    const first = listIdentitiesPage(db, { filter: 'all', limit: 50 });
    expect(first.counts).toEqual({ all: 122, shared: 1, attached: 1, unnamed: 120 });
    expect(first.updating).toBe(false);
    const seen = [...first.items];
    let cursor = first.nextCursor;
    while (cursor) {
      const next = listIdentitiesPage(db, { filter: 'all', limit: 50, cursor });
      seen.push(...next.items);
      cursor = next.nextCursor;
    }
    expect(seen).toHaveLength(122);
    expect(new Set(seen.map((r) => `${r.kind} ${r.value}`)).size).toBe(122);
    expect(listIdentitiesPage(db, { filter: 'shared', limit: 50 }).items).toMatchObject([
      {
        kind: 'phone',
        value: '+14155550100',
        origin: 'shared',
        holders: [{ name: 'Helena Morgan' }, { name: 'João Morgan' }],
      },
    ]);
    expect(listIdentitiesPage(db, { filter: 'attached', limit: 50 }).items).toMatchObject([
      { value: 'ana@studio.test', origin: 'attached', records: 1, sources: ['gmail'], holders: [{ id: ana }] },
    ]);
    expect(() => listIdentitiesPage(db, { filter: 'shared', limit: 50, cursor: first.nextCursor! })).toThrow(
      MalformedCursorError,
    );
  } finally {
    db.close();
  }
});

it('Groups: archive and pin are presentation only and keep members, level, attention and Ask names', async () => {
  const db = await fresh();
  try {
    const recruiters = createGroup(db, 'Recruiters', NOW);
    setGroupLevel(db, recruiters.id, 'quiet', NOW);
    const ana = createContact(db, { name: 'Ana Recruiter', groupIds: [recruiters.id] }, NOW);
    const levelBefore = effectiveLevelOf(db, [ana]).get(ana);
    setContactGroupPresentation(db, { groupId: recruiters.id, archived: true }, NOW + 1);
    const archived = listGroups(db).groups.find((g) => g.id === recruiters.id)!;
    expect(archived).toMatchObject({ archived: true, favorite: false, level: 'quiet', memberCount: 1 });
    expect(effectiveLevelOf(db, [ana]).get(ana)).toEqual(levelBefore);
    // Ask still resolves an archived Group by name.
    expect(resolveContactGroup(db, 'Recruiters').id).toBe(recruiters.id);
    expect(groupsOfContact(db, ana).map((g) => g.id)).toEqual([recruiters.id]);
    // A pin does not favorite its members.
    setContactGroupPresentation(db, { groupId: recruiters.id, favorite: true }, NOW + 2);
    expect(listPinnedGroupsPage(db).groups.map((g) => [g.id, g.preview.map((m) => m.id)])).toEqual([
      [recruiters.id, [ana]],
    ]);
    expect(contactAttentionOf(db, [ana]).get(ana)?.source).not.toEqual({ kind: 'favorites' });
    expect(listPeopleFavoritesPage(db, { now: NOW }).total).toBe(0);
    setContactGroupPresentation(db, { groupId: recruiters.id, archived: false }, NOW + 3);
    expect(listGroups(db).groups.find((g) => g.id === recruiters.id)).toMatchObject({
      archived: false,
      favorite: true,
    });
    expect(() => setContactGroupPresentation(db, { groupId: 'missing', favorite: true }, NOW)).toThrow(
      'group-not-found',
    );
  } finally {
    db.close();
  }
});

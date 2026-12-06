import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { attachIdentity, createContact, setIdentityHolders } from './contactShares';
import { confirmContactNameLink, previewContactNameLink } from './contactNameReviews';
import {
  setContactAttention,
  profileOfContact,
  setContactHidden,
  deleteContact,
  resetContactDetails,
  contactDetailsRevision,
  updateContactProfile,
} from './contactProfiles';
import {
  addToGroup,
  createGroup,
  effectiveLevelOf,
  effectiveLevelSql,
  identityLevel,
  moveGroup,
  setDefaultLevels,
  contactAttentionOf,
  attentionGroups,
  priorityDefaults,
  knownInheritanceOf,
} from './contactGroups';
import { setContactKind } from './contactEntityKind';
import { contactRecognitionOf } from './contactRecognition';
import { indexAll } from '../rag/testing';
import { projectionStatus } from '../source/sourceProjection';
import { setChatFavorite } from '../chat/chatLocalState';
import { contactKindSql } from './contactEntityKind';
import { seedRecord } from '../rag/testing';
import { contactProjectionStatus, stepContactProjection } from './contactProjection';
import { publishImportedGroupSnapshot } from './contactImportedGroups';
import { setSourceEnabled } from '../source/sourceAccounts';
import { runContactClustering, resolveContactId } from './contactClustering';
import { mergeContacts } from './contactDecisions';
import { attentionPolicy } from '../inbox/inboxAttention';
import { CONTACT_TARGET } from './contactProjection';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
const person = (name: string, email?: string, now = 1): string =>
  createContact(
    db,
    { name, ...(email ? { identities: [{ kind: 'email', value: email, placement: 'move' }] } : {}) },
    now,
  );
function parity(ids: string[]): void {
  for (const id of ids) {
    const expected = effectiveLevelOf(db, [id]).get(id)!.level;
    expect(
      db
        .prepare(`SELECT ${effectiveLevelSql('c', contactKindSql('c', db), db)} FROM contacts c WHERE c.id=?`)
        .pluck()
        .get(id),
    ).toBe(expected);
  }
}
it('resolves override, favorite, strongest Group and defaults equally in SQL and DTOs', () => {
  const ana = person('Ana', 'ana@example.test'),
    service = person('Notifications', 'noreply@example.test', 2);
  const quiet = createGroup(db, 'Recruiters', 3, 'quiet'),
    loud = createGroup(db, 'Friends', 3, 'forward');
  addToGroup(db, quiet.id, ana, 3);
  addToGroup(db, loud.id, ana, 3);
  expect(effectiveLevelOf(db, [ana]).get(ana)!.source).toMatchObject({ kind: 'group', name: 'Friends' });
  parity([ana, service]);
  moveGroup(db, loud.id, -1, 4);
  expect(effectiveLevelOf(db, [ana]).get(ana)!.level).toBe('forward');
  setDefaultLevels(db, { favorites: 'usual' }, 5);
  setChatFavorite(db, { kind: 'contact', contactId: ana }, true, 5);
  expect(contactAttentionOf(db, [ana]).get(ana)).toEqual({
    level: 'priorities',
    explicit: false,
    source: { kind: 'favorites' },
    inherited: { level: 'priorities', source: { kind: 'favorites' } },
  });
  parity([ana]);
  setContactAttention(db, ana, 'never', 6);
  setDefaultLevels(db, { favorites: 'forward' }, 7);
  expect(contactAttentionOf(db, [ana]).get(ana)).toEqual({
    level: 'never',
    explicit: true,
    source: { kind: 'personal' },
    inherited: { level: 'always', source: { kind: 'favorites' } },
  });
  parity([ana]);
  setChatFavorite(db, { kind: 'contact', contactId: ana }, false, 8);
  expect(effectiveLevelOf(db, [ana]).get(ana)!.level).toBe('quiet');
  setContactAttention(db, ana, null, 9);
  expect(effectiveLevelOf(db, [ana]).get(ana)!.level).toBe('forward');
  parity([ana, service]);
  expect(effectiveLevelOf(db, [service]).get(service)!.level).toBe('quiet');
  expect(identityLevel(db, { kind: 'email', value: 'unknown@example.test' })).toBe('quiet');
  expect(priorityDefaults(db).unknown).toBe('quiet');
  setDefaultLevels(db, { unknown: 'forward' }, 10);
  expect(identityLevel(db, { kind: 'email', value: 'unknown@example.test' })).toBe('forward');
  expect(priorityDefaults(db).unknown).toBe('forward');
});
it('inherits acquired Google Starred membership through Favorites without a local favorite', async () => {
  const card = seedRecord(db, 'google-contacts', 'starred-card');
  setSourceEnabled(db, card.account_id, true);
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (contactProjectionStatus(db).pending === 0) break;
  }
  const account = db
    .prepare(
      'SELECT a.account_key accountKey,c.generation generation FROM source_accounts a JOIN source_connections c ON c.account_id=a.id WHERE a.id=?',
    )
    .get(card.account_id) as { accountKey: string; generation: number };
  expect(
    publishImportedGroupSnapshot(db, {
      source: 'google-contacts',
      accountId: card.account_id,
      accountKey: account.accountKey,
      generation: String(account.generation),
      complete: true,
      groups: [
        {
          nativeGroupId: 'contactGroups/starred',
          name: 'Starred',
          nativeMemberCardKeys: [card.native_key],
          memberTotal: 1,
          membersComplete: true,
          isFavorite: true,
        },
      ],
    }),
  ).toBe(true);
  const contact = db.prepare('SELECT contact_id id FROM contact_source_cards WHERE record_id=?').get(card.id) as {
    id: string;
  };
  expect(db.prepare("SELECT count(*) n FROM chat_favorites WHERE kind='contact'").get()).toEqual({ n: 0 });
  expect(contactAttentionOf(db, [contact.id]).get(contact.id)).toMatchObject({ source: { kind: 'favorites' } });
  expect(new Map(attentionGroups(db).rows.map((row) => [row.id, row])).get('favorites')).toMatchObject({ count: 1 });
  const revision = attentionPolicy(db).revision;
  setChatFavorite(db, { kind: 'contact', contactId: contact.id }, false, 10);
  expect(attentionPolicy(db).revision).toBeGreaterThan(revision);
  expect(contactAttentionOf(db, [contact.id]).get(contact.id)?.source.kind).not.toBe('favorites');
  expect(new Map(attentionGroups(db).rows.map((row) => [row.id, row])).get('favorites')).toMatchObject({ count: 0 });
  setContactAttention(db, contact.id, 'never', 11);
  setChatFavorite(db, { kind: 'contact', contactId: contact.id }, true, 12);
  expect(contactAttentionOf(db, [contact.id]).get(contact.id)).toMatchObject({ level: 'never', explicit: true });
});
it('retains a user-known favorite during recognition repair while card-only status is gated', async () => {
  const ana = person('Ana', 'ana@example.test');
  setChatFavorite(db, { kind: 'contact', contactId: ana }, true, 2);
  await stepContactProjection(db, 'US');
  db.prepare("UPDATE source_projection_targets SET recipe='old-recipe' WHERE id=?").run(CONTACT_TARGET);
  expect(effectiveLevelOf(db, [ana]).get(ana)?.source).toEqual({ kind: 'favorites' });
  parity([ana]);
  const groups = new Map(attentionGroups(db).rows.map((row) => [row.id, row]));
  expect(groups.get('unknown')?.count).toBe(0);
  expect(groups.get('favorites')?.count).toBe(1);
});
it('counts overlapping and empty Groups with the built-ins over visible Contacts once each', () => {
  const ana = person('Ana', 'ana@example.test'),
    bob = person('Bob', 'bob@example.test', 2);
  const carl = person('Carl', 'carl@example.test', 3),
    service = person('Notifications', 'noreply@example.test', 4);
  const hidden = person('Hidden', 'hidden@example.test', 5);
  const quiet = createGroup(db, 'Quiet', 6, 'quiet'),
    forward = createGroup(db, 'Forward', 6, 'forward'),
    empty = createGroup(db, 'Empty', 6);
  addToGroup(db, quiet.id, ana, 7);
  addToGroup(db, forward.id, ana, 7);
  addToGroup(db, quiet.id, hidden, 7);
  // A folded Contact can hold two local profiles in one Group; count the
  // Contact once even though both membership rows join it.
  db.prepare(
    "INSERT INTO contact_identities(identity_kind,identity_value,contact_id,first_seen_at,updated_at) VALUES('local','folded-local',?,7,7)",
  ).run(ana);
  db.prepare(
    "INSERT INTO contact_profiles(local_id,origin,created_at,updated_at) VALUES('folded-local','edited',7,7)",
  ).run();
  db.prepare("INSERT INTO contact_group_members(group_id,local_id,added_at) VALUES(?,'folded-local',7)").run(quiet.id);
  setContactAttention(db, ana, 'never', 8);
  setContactAttention(db, bob, 'never', 8);
  setContactAttention(db, carl, 'always', 8);
  setContactAttention(db, service, 'always', 8);
  setChatFavorite(db, { kind: 'contact', contactId: bob }, true, 8);
  setContactHidden(db, hidden, true, 8);
  const rows = new Map(attentionGroups(db).rows.map((row) => [row.id, row]));
  expect(rows.get(quiet.id)).toMatchObject({ count: 1, exceptions: 0 });
  expect(rows.get(forward.id)).toMatchObject({ count: 1, exceptions: 1 });
  expect(rows.get(empty.id)).toMatchObject({ count: 0, exceptions: 0 });
  expect(rows.get('favorites')).toMatchObject({ count: 1, exceptions: 1 });
  expect(rows.get('services')).toMatchObject({ count: 1, exceptions: 1 });
  expect(rows.get('everyone')).toMatchObject({ count: 1, exceptions: 1 });
  expect(rows.get('unknown')).toMatchObject({ count: 0, exceptions: 0 });
});
it('keeps an explicitly selected inherited value fixed until Reset', () => {
  const id = person('Ana');
  setChatFavorite(db, { kind: 'contact', contactId: id }, true, 2);
  setContactAttention(db, id, 'always', 3);
  setDefaultLevels(db, { favorites: 'quiet' }, 4);
  expect(contactAttentionOf(db, [id]).get(id)!.level).toBe('always');
  setContactAttention(db, id, null, 5);
  expect(contactAttentionOf(db, [id]).get(id)!.level).toBe('never');
  parity([id]);
});
it('uses the strongest shared holder without selecting a person for the identity', () => {
  const ana = person('Ana', 'house@example.test'),
    bob = person('Bob', undefined, 2);
  setIdentityHolders(db, { kind: 'email', value: 'house@example.test' }, [ana, bob], null, 3);
  setContactAttention(db, ana, 'never', 4);
  setContactAttention(db, bob, 'always', 4);
  expect(identityLevel(db, { kind: 'email', value: 'house@example.test' })).toBe('forward');
  parity([ana, bob]);
});
it('preserves survivor overrides through merge/rebuild and clears folded values on reset', () => {
  const ana = person('Ana', 'ana@example.test'),
    other = person('Other', 'other@example.test', 2);
  setContactAttention(db, ana, 'never', 3);
  setContactAttention(db, other, 'always', 4);
  setChatFavorite(db, { kind: 'contact', contactId: other }, true, 4);
  const id = mergeContacts(db, ana, other, 5);
  expect(id).toBe(ana);
  runContactClustering(db, 6, { force: true });
  expect(profileOfContact(db, id)!.attention_override).toBe('never');
  expect(resolveContactId(db, other)).toBe(id);
  setContactAttention(db, id, null, 7);
  runContactClustering(db, 8, { force: true });
  expect(profileOfContact(db, id)!.attention_override).toBeNull();
  expect(contactAttentionOf(db, [id]).get(id)!.source).toEqual({ kind: 'favorites' });
  parity([id]);
});
it('adopts an override when the survivor lacks one, and hide/delete retain distinct semantics', () => {
  const ana = person('Ana', 'ana@example.test'),
    other = person('Other', 'other@example.test', 2);
  setContactAttention(db, other, 'never', 3);
  const id = mergeContacts(db, ana, other, 4);
  expect(profileOfContact(db, id)!.attention_override).toBe('never');
  runContactClustering(db, 5, { force: true });
  expect(profileOfContact(db, id)!.attention_override).toBe('never');
  setContactHidden(db, id, true, 6);
  expect(contactAttentionOf(db, [id]).get(id)!.level).toBe('never');
  // Both were created, so Delete contact… is their action; it clears the override with the Contact.
  const result = deleteContact(db, id, contactDetailsRevision(db, id), 7);
  expect(result.exists).toBe(false);
  expect(overrides()).toBe(0);
  expect(db.prepare('SELECT count(*) FROM contact_profiles').pluck().get()).toBe(0);
});
it('hiding an imported Contact keeps its override and does not mute; reset clears it and recomputes', async () => {
  const id = await unknownSender('ana@example.test');
  updateContactProfile(db, id, { name: 'Ana Morgan' }, 2);
  setContactAttention(db, id, 'always', 3);
  setContactHidden(db, id, true, 4);
  expect(contactAttentionOf(db, [id]).get(id)).toMatchObject({ level: 'always', explicit: true });
  const { contactId } = resetContactDetails(db, id, contactDetailsRevision(db, id), 5);
  expect(profileOfContact(db, contactId)).toMatchObject({ attention_override: null, hidden: 1 });
  expect(overrides()).toBe(0);
  expect(contactAttentionOf(db, [contactId]).get(contactId)).toMatchObject({
    explicit: false,
    source: { kind: 'unknown' },
  });
  parity([contactId]);
});
it('rejects invalid or missing Contact changes without partial state', () => {
  const id = person('Ana');
  setContactAttention(db, id, 'never', 2);
  const revision = db.prepare('SELECT revision FROM inbox_attention_policy').pluck().get();
  expect(() => setContactAttention(db, id, 'invalid' as 'never', 3)).toThrow('invalid-attention');
  expect(() => setContactAttention(db, 'missing', 'always', 3)).toThrow('contact-not-found');
  expect(profileOfContact(db, id)!.attention_override).toBe('never');
  expect(db.prepare('SELECT revision FROM inbox_attention_policy').pluck().get()).toBe(revision);
});

async function project(): Promise<void> {
  await indexAll(db);
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
  }
}
const contactOfEmail = (email: string): string =>
  resolveContactId(
    db,
    (
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='email' AND identity_value=?")
        .get(email) as { contact_id: string }
    ).contact_id,
  );
/** An Unknown Contact that only a message names: no card, no user name. */
async function unknownSender(email: string): Promise<string> {
  seedRecord(db, 'gmail', `sender-${email}`, {
    edit: (payload) => {
      if (payload.source === 'gmail')
        payload.participants = [{ role: 'sender', kind: 'email', value: email, name: 'Seen Name' }];
    },
  });
  await project();
  const id = contactOfEmail(email);
  expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('unknown');
  return id;
}
function addCard(email: string, key = `card-${email}`): ReturnType<typeof seedRecord> {
  return seedRecord(db, 'apple-contacts', key, {
    edit: (payload) => {
      if (payload.source !== 'apple-contacts') return;
      payload.displayName = 'Card Name';
      payload.title = 'Card Name';
      payload.identifiers = [{ kind: 'email', label: 'work', value: email, normalizedValue: email }];
    },
  });
}
const overrides = (): number =>
  db.prepare('SELECT count(*) FROM contact_profiles WHERE attention_override IS NOT NULL').pluck().get() as number;

it('knownInheritanceOf skips the Unknown default', async () => {
  const grouped = await unknownSender('grouped@example.test');
  const service = await unknownSender('alerts@example.test');
  const plain = await unknownSender('plain@example.test');
  const recruiters = createGroup(db, 'Recruiters', 2, 'quiet');
  addToGroup(db, recruiters.id, grouped, 3);
  setContactKind(db, service, 'service', 3);
  setDefaultLevels(db, { services: 'quiet', everyone: 'usual' }, 4);
  for (const id of [grouped, service, plain]) {
    expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('unknown');
    expect(contactAttentionOf(db, [id]).get(id)?.source).toEqual({ kind: 'unknown' });
  }
  expect(knownInheritanceOf(db, grouped)).toEqual({
    level: 'never',
    source: { kind: 'group', groupId: recruiters.id, name: 'Recruiters', rank: recruiters.rank },
  });
  expect(knownInheritanceOf(db, service)).toEqual({ level: 'never', source: { kind: 'services' } });
  expect(knownInheritanceOf(db, plain)).toEqual({ level: 'priorities', source: { kind: 'everyone' } });
  expect(overrides()).toBe(0);
});

it('a qualifying source card releases the Unknown default without an override', async () => {
  const id = await unknownSender('ana@example.test');
  expect(contactAttentionOf(db, [id]).get(id)).toMatchObject({ level: 'never', source: { kind: 'unknown' } });
  addCard('ana@example.test');
  await project();
  const current = contactOfEmail('ana@example.test');
  expect(contactRecognitionOf(db, [current]).get(current)?.status).toBe('known');
  expect(contactAttentionOf(db, [current]).get(current)).toEqual({
    level: 'priorities',
    explicit: false,
    source: { kind: 'everyone' },
    inherited: { level: 'priorities', source: { kind: 'everyone' } },
  });
  expect(overrides()).toBe(0);
});

it('recognition keeps an explicit Never', async () => {
  const id = await unknownSender('ana@example.test');
  setContactAttention(db, id, 'never', 2);
  addCard('ana@example.test');
  await project();
  const current = contactOfEmail('ana@example.test');
  expect(contactRecognitionOf(db, [current]).get(current)?.status).toBe('known');
  expect(contactAttentionOf(db, [current]).get(current)).toEqual({
    level: 'never',
    explicit: true,
    source: { kind: 'personal' },
    inherited: { level: 'priorities', source: { kind: 'everyone' } },
  });
});

it('removing the only card returns a Contact to the Unknown default', async () => {
  const id = await unknownSender('ana@example.test');
  const card = addCard('ana@example.test');
  await project();
  expect(
    contactAttentionOf(db, [contactOfEmail('ana@example.test')]).get(contactOfEmail('ana@example.test')),
  ).toMatchObject({
    source: { kind: 'everyone' },
  });
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(card.id);
  await project();
  const current = contactOfEmail('ana@example.test');
  expect(current).toBeTruthy();
  expect(id).toBeTruthy();
  expect(contactRecognitionOf(db, [current]).get(current)?.status).toBe('unknown');
  expect(contactAttentionOf(db, [current]).get(current)).toEqual({
    level: 'never',
    explicit: false,
    source: { kind: 'unknown' },
    inherited: { level: 'never', source: { kind: 'unknown' } },
  });
  expect(overrides()).toBe(0);
});

// Value: protects=REV-02 recognition by explicit creation writes no attention choice; fails_when=createContact starts
// saving an override (a default Never or any other); why_new=task-1 review gap; seam=none (guard, passed before REV-02)
it('creating a Contact makes it known without an override and it inherits Everyone else', () => {
  const id = person('Created', 'created@example.test');
  expect(contactRecognitionOf(db, [id]).get(id)?.status).toBe('known');
  expect(profileOfContact(db, id)?.attention_override).toBeNull();
  expect(contactAttentionOf(db, [id]).get(id)).toEqual({
    level: 'priorities',
    explicit: false,
    source: { kind: 'everyone' },
    inherited: { level: 'priorities', source: { kind: 'everyone' } },
  });
  expect(overrides()).toBe(0);
});

// Value: protects=spec "Mapping an identity to a known Contact": the mapped sender follows the target's inheritance and
// no override is written on either Contact; fails_when=attach or name-link writes or copies an override, or the sender
// keeps the Unknown default; why_new=task-1 review gap; seam=none (guard, passed before REV-02)
it.each(['attach', 'name-link'] as const)(
  'mapping an unknown sender to a known Contact by %s follows the target Group without an override',
  async (how) => {
    const sender = await unknownSender('sam@example.test');
    const identity = { kind: 'email' as const, value: 'sam@example.test' };
    expect(identityLevel(db, identity)).toBe('quiet');
    const target = person('Target', undefined, 2);
    const friends = createGroup(db, 'Friends', 3, 'forward');
    addToGroup(db, friends.id, target, 3);
    expect(contactAttentionOf(db, [target]).get(target)).toMatchObject({ level: 'always', explicit: false });
    if (how === 'attach') attachIdentity(db, target, identity, 'move', 4);
    else {
      expect(confirmContactNameLink(db, previewContactNameLink(db, sender, target, identity), 4)).toEqual({
        contactId: target,
        pending: true,
      });
      runContactClustering(db, 5, { force: true });
    }
    expect(identityLevel(db, identity)).toBe('forward');
    expect(contactOfEmail('sam@example.test')).toBe(target);
    expect(contactAttentionOf(db, [target]).get(target)).toEqual({
      level: 'always',
      explicit: false,
      source: { kind: 'group', groupId: friends.id, name: 'Friends', rank: friends.rank },
      inherited: {
        level: 'always',
        source: { kind: 'group', groupId: friends.id, name: 'Friends', rank: friends.rank },
      },
    });
    expect(profileOfContact(db, target)?.attention_override).toBeNull();
    expect(profileOfContact(db, resolveContactId(db, sender))?.attention_override ?? null).toBeNull();
    expect(overrides()).toBe(0);
  },
);

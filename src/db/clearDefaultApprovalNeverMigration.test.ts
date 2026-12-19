import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { createContact } from './contacts/contactShares';
import { setContactAttention, setContactHidden, updateContactProfile } from './contacts/contactProfiles';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Seed {
  override: 'always' | 'priorities' | 'never' | null;
  profileUpdatedAt: number;
  receipt?: { createdAt: number; priorAttention: 'always' | 'priorities' | 'never' | null; undoneAt?: number };
}

/** A Contact as an earlier build left it: one local profile and, optionally, its name-approval receipt. */
function seed(db: Db, key: string, value: Seed): void {
  const contactId = `contact-${key}`,
    localId = `local-${key}`;
  db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(contactId, key);
  db.prepare(
    "INSERT INTO contact_identities(identity_kind,identity_value,contact_id,first_seen_at,updated_at) VALUES('local',?,?,1,1)",
  ).run(localId, contactId);
  db.prepare(
    `INSERT INTO contact_profiles(local_id,name,known_by_user,origin,attention_override,created_at,updated_at)
     VALUES(?,?,1,'edited',?,1,?)`,
  ).run(localId, `Name ${key}`, value.override, value.profileUpdatedAt);
  if (value.receipt)
    db.prepare(
      `INSERT INTO contact_name_review_receipts
       (id,contact_id,identity_kind,identity_value,local_id,prior_name,prior_attention,prior_known_by_user,
        saved_revision,holder_fingerprint,created_at,undone_at)
       VALUES(?,?,'email',?,?,NULL,?,0,'digest','holders',?,?)`,
    ).run(
      `receipt-${key}`,
      contactId,
      `${key}@example.test`,
      localId,
      value.receipt.priorAttention,
      value.receipt.createdAt,
      value.receipt.undoneAt ?? null,
    );
}

const profiles = (db: Db): Record<string, unknown> =>
  Object.fromEntries(
    (
      db
        .prepare(
          'SELECT local_id,name,known_by_user,attention_override,updated_at FROM contact_profiles ORDER BY local_id',
        )
        .all() as Array<{ local_id: string }>
    ).map((row) => [row.local_id, row]),
  );

// Value: protects=REV-02's one-time cleanup clears only the Nevers an earlier build's approval wrote by default;
// fails_when=080 is missing, or it clears a manual-editor Never, an approval followed by a later edit, an approval that
// kept an earlier explicit Never, or an undone approval; why_new=clear-default-approval-never; seam=raw rows at 079
it('clears only receipt-matched default Nevers once, keeping every other choice', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-clear-never-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  const old = openAt(path, 79);
  // (a) approval wrote Never by default: no earlier choice, no Undo, no later edit.
  seed(old, 'a', { override: 'never', profileUpdatedAt: 100, receipt: { createdAt: 100, priorAttention: null } });
  // (b) a Never set through the Name in Brief editor or a Contact page: no receipt.
  seed(old, 'b', { override: 'never', profileUpdatedAt: 100 });
  // (c) approval, then a later relationship edit (updated_at moved past the receipt).
  seed(old, 'c', { override: 'never', profileUpdatedAt: 200, receipt: { createdAt: 100, priorAttention: null } });
  // (d) approval that kept an earlier explicit Never.
  seed(old, 'd', { override: 'never', profileUpdatedAt: 100, receipt: { createdAt: 100, priorAttention: 'never' } });
  // (e) an undone approval whose Never came from somewhere else afterwards.
  seed(old, 'e', {
    override: 'never',
    profileUpdatedAt: 100,
    receipt: { createdAt: 100, priorAttention: null, undoneAt: 100 },
  });
  const before = profiles(old);
  expect(applyMigrations(old, MIGRATIONS)).toEqual([
    80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106,
    107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129,
    130, 131, 132,
  ]);
  const after = profiles(old);
  expect(after['local-a']).toEqual({ ...(before['local-a'] as object), attention_override: null });
  for (const key of ['b', 'c', 'd', 'e']) expect(after[`local-${key}`]).toEqual(before[`local-${key}`]);
  expect(old.prepare('SELECT count(*) FROM contact_name_review_receipts').pluck().get()).toBe(4);
  old.close();
  const reopened = open(path);
  try {
    expect(applyMigrations(reopened, MIGRATIONS)).toEqual([]);
    expect(profiles(reopened)).toEqual(after);
  } finally {
    reopened.close();
  }
});

type Override = 'always' | 'priorities' | 'never' | null;
const addContact = (db: Db, id: string): void => {
  db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(id, id);
};
/** A local profile held by `contactId` (the holder row comes from contact_identities' trigger). */
const addProfile = (db: Db, localId: string, contactId: string, override: Override, updatedAt: number): void => {
  db.prepare(
    "INSERT INTO contact_identities(identity_kind,identity_value,contact_id,first_seen_at,updated_at) VALUES('local',?,?,1,1)",
  ).run(localId, contactId);
  db.prepare(
    `INSERT INTO contact_profiles(local_id,name,known_by_user,origin,attention_override,created_at,updated_at)
     VALUES(?,?,1,'edited',?,1,?)`,
  ).run(localId, `Name ${localId}`, override, updatedAt);
};
const addReceipt = (
  db: Db,
  id: string,
  contactId: string,
  localId: string,
  createdAt: number,
  extra: { priorAttention?: Override; undoneAt?: number } = {},
): void => {
  db.prepare(
    `INSERT INTO contact_name_review_receipts
     (id,contact_id,identity_kind,identity_value,local_id,prior_name,prior_attention,prior_known_by_user,
      saved_revision,holder_fingerprint,created_at,undone_at)
     VALUES(?,?,'email',?,?,NULL,?,0,'digest','holders',?,?)`,
  ).run(id, contactId, `${id}@example.test`, localId, extra.priorAttention ?? null, createdAt, extra.undoneAt ?? null);
};
const overrides = (db: Db): Record<string, Override> =>
  Object.fromEntries(
    (
      db.prepare('SELECT local_id,attention_override FROM contact_profiles ORDER BY local_id').all() as Array<{
        local_id: string;
        attention_override: Override;
      }>
    ).map((row) => [row.local_id, row.attention_override]),
  );

// Value: protects=080's latest-receipt, merged-holder, holder and sibling-edit branches, the parts that differ from
// one profile with one receipt; fails_when=080 picks the oldest receipt, clears every Never the Contact holds, drops
// the owner (holder) check or checks only the receipt's own profile for a later edit, or misses a receipt whose
// Contact was merged away; why_new=final review of complete-uat-ws02-inbox-unread-attention; seam=raw rows at 079
it('decides by the latest receipt of the current holder and never clears another Contact profile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-clear-never-edges-'));
  dirs.push(dir);
  const old = openAt(join(dir, 'brief.db'), 79);
  // (i) an older clean approval, then a newer approval that was undone: the latest receipt decides, so it is kept.
  addContact(old, 'contact-i');
  addProfile(old, 'local-i', 'contact-i', 'never', 100);
  addReceipt(old, 'receipt-i-old', 'contact-i', 'local-i', 100);
  addReceipt(old, 'receipt-i-new', 'contact-i', 'local-i', 150, { undoneAt: 160 });
  // (ii) the approval was made on Contact contact-x, since merged into contact-y (redirect; contact-x is gone). The
  // survivor holds both profiles. The receipt clears only the profile it named; the survivor's other Never (from its
  // own older approval) and an unrelated Contact's editor-set Never stay.
  addContact(old, 'contact-y');
  old
    .prepare('INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES(?,?,1)')
    .run('contact-x', 'contact-y');
  addProfile(old, 'local-x', 'contact-y', 'never', 100);
  addProfile(old, 'local-y', 'contact-y', 'never', 50);
  addReceipt(old, 'receipt-y', 'contact-y', 'local-y', 50);
  addReceipt(old, 'receipt-x', 'contact-x', 'local-x', 100);
  addContact(old, 'contact-z');
  addProfile(old, 'local-z', 'contact-z', 'never', 50);
  // (iii) contact-c's latest receipt names a profile now held by contact-w, which edited it after the approval:
  // contact-c's receipt must not clear contact-w's profile, and contact-w's later edit keeps it.
  addContact(old, 'contact-c');
  addContact(old, 'contact-w');
  addProfile(old, 'local-c', 'contact-c', 'never', 100);
  addReceipt(old, 'receipt-c', 'contact-c', 'local-c', 100);
  addProfile(old, 'local-w', 'contact-w', 'never', 200);
  addReceipt(old, 'receipt-cw', 'contact-c', 'local-w', 150);
  // (iv) a clean approval, then an edit on ANOTHER local profile the same Contact holds: kept.
  addContact(old, 'contact-s');
  addProfile(old, 'local-s1', 'contact-s', 'never', 100);
  addProfile(old, 'local-s2', 'contact-s', null, 200);
  addReceipt(old, 'receipt-s', 'contact-s', 'local-s1', 100);
  const before = overrides(old);
  expect(applyMigrations(old, MIGRATIONS)).toEqual([
    80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106,
    107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129,
    130, 131, 132,
  ]);
  expect(overrides(old)).toEqual({ ...before, 'local-x': null });
  old.close();
});

// Value: protects=D7's assumption that a later local edit is visible as a later updated_at; fails_when=a local
// profile writer stops bumping updated_at, so 080 would clear a Never edited after approval; why_new=D7; seam=none
it('every local profile writer bumps updated_at', () => {
  const db = open(':memory:');
  try {
    const id = createContact(db, { name: 'Ana' }, 1);
    const updatedAt = (): number =>
      db
        .prepare(
          "SELECT p.updated_at FROM contact_identity_holders h JOIN contact_profiles p ON p.local_id=h.identity_value WHERE h.contact_id=? AND h.identity_kind='local'",
        )
        .pluck()
        .get(id) as number;
    expect(updatedAt()).toBe(1);
    updateContactProfile(db, id, { name: 'Ana Morgan' }, 2);
    expect(updatedAt()).toBe(2);
    updateContactProfile(db, id, { relationship: 'Colleague' }, 3);
    expect(updatedAt()).toBe(3);
    setContactHidden(db, id, true, 4);
    expect(updatedAt()).toBe(4);
    setContactAttention(db, id, 'never', 5);
    expect(updatedAt()).toBe(5);
    setContactAttention(db, id, null, 6);
    expect(updatedAt()).toBe(6);
  } finally {
    db.close();
  }
});

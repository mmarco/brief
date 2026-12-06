/**
 * The user's own details on a Contact (add-contact-management, D123): the name
 * Brief uses, who the person is to the user, whether the user created them,
 * and whether they are hidden from People.
 *
 * Details are anchored the way decisions are, never by a Contact ID (which
 * moves on merges and splits): each profile has a Brief-local identity
 * ('local', <uuid>) in contact_identities that no source carries. An edited
 * Contact's local identity is tied to the identity it was anchored to
 * (`anchor_kind`, `anchor_value`), so the clustering pass keeps it with that
 * Contact through every rebuild, relaunch and Disconnect; a Contact the user
 * created stands on its local identity alone. Nothing here writes a source
 * table, calls a model or makes a network request.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { localIdsOfContact, markClusterDirty, writeLocalIdentity } from './contactIdentities';
import { fallbackTitle, isPlaceholderName, type IdentityKey } from './contactIdentityNames';
import { renameContact, resolveContactId } from './contactClustering';
import { settleContactDecision } from './contactSettle';
import type { RelationshipKind } from '../../shared/web/contactManagement';
import type { ContactIdentityKey } from '../../shared/web/contactComposition';
import { RELATIONSHIP_MAX, CONTACT_NAME_MAX, relationshipKindOf } from '../../shared/web/contactManagement';
import { ATTENTION_LEVELS, type AttentionLevel } from '../../shared/web/attention';
import { digest, holderFingerprint, localProfileRevision } from './contactRevisions';
import { deleteContactAskLinks } from '../ask/chatContactLinkStore';
import { deleteContactReplyChannels } from './contactReplyChannelStore';

/** Moved to contactIdentities.ts (the settle needs it without this module); re-exported for its readers. */
export { localIdsOfContact };

export class ContactProfileError extends Error {
  constructor(
    readonly code:
      | 'name-required'
      | 'name-too-long'
      | 'relationship-too-long'
      | 'contact-not-found'
      | 'invalid-attention'
      // Reset details… asked of a Contact the user created (Delete contact… is its action).
      | 'created-contact'
      // Delete contact… asked of a Contact Brief built from records (Reset details… is its action).
      | 'not-created'
      // The Contact's details or holders changed after the window's preview, or it was merged away.
      | 'details-changed',
  ) {
    super(code);
    this.name = 'ContactProfileError';
  }
}

export interface ContactProfileRow {
  local_id: string;
  name: string | null;
  known_by_user: number;
  relationship: string | null;
  relationship_kind: RelationshipKind | null;
  origin: 'created' | 'edited';
  hidden: number;
  anchor_kind: IdentityKey['kind'] | null;
  anchor_value: string | null;
  created_at: number;
  updated_at: number;
  attention_override: AttentionLevel | null;
}

/** The name the user typed, trimmed, or an error: never empty, never a placeholder such as "(No name)". */
export function validName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed || isPlaceholderName(trimmed, [])) throw new ContactProfileError('name-required');
  if (trimmed.length > CONTACT_NAME_MAX) throw new ContactProfileError('name-too-long');
  return trimmed;
}

/** A relationship as the user wrote it, trimmed, with its vocabulary word ('other' for the user's own). */
export function validRelationship(text: string): { relationship: string; kind: RelationshipKind } | null {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  if (trimmed.length > RELATIONSHIP_MAX) throw new ContactProfileError('relationship-too-long');
  return { relationship: trimmed, kind: relationshipKindOf(trimmed) };
}

/**
 * The Contact's details. When evidence joined two Contacts that both had
 * details, the oldest profile's fields stand; an empty field takes the
 * other's, as a user merge would leave it.
 */
export function profileOfContact(db: Db, requestedId: string): ContactProfileRow | null {
  const contactId = resolveContactId(db, requestedId);
  const rows = stmt(
    db,
    `SELECT p.* FROM contact_identity_holders h JOIN contact_profiles p ON p.local_id=h.identity_value
  WHERE h.contact_id=? AND h.identity_kind='local' ORDER BY p.created_at,p.local_id`,
  ).all(contactId) as ContactProfileRow[];
  const [first, ...rest] = rows;
  if (!first) return null;
  const merged = { ...first };
  for (const row of rest) {
    if (row.known_by_user === 1) merged.known_by_user = 1;
    if (merged.name === null) merged.name = row.name;
    if (merged.relationship === null) {
      merged.relationship = row.relationship;
      merged.relationship_kind = row.relationship_kind;
    }
    if (merged.attention_override === null) merged.attention_override = row.attention_override;
    // Hidden when any of them was hidden, as People reads it (HIDDEN_SQL, contacts.ts): the page and the list agree.
    if (row.hidden === 1) merged.hidden = 1;
  }
  return merged;
}

/** The identity an edited Contact's details are tied to: its card, else its first address, number or handle. */
function anchorOf(db: Db, contactId: string): IdentityKey | null {
  const row = stmt(
    db,
    `SELECT identity_kind,identity_value FROM contact_identities
  WHERE contact_id=? AND identity_kind<>'local' AND attached_rule<>'shared'
  ORDER BY CASE identity_kind WHEN 'card' THEN 0 ELSE 1 END,identity_kind,identity_value LIMIT 1`,
  ).get(contactId) as { identity_kind: IdentityKey['kind']; identity_value: string } | undefined;
  return row ? { kind: row.identity_kind, value: row.identity_value } : null;
}

/**
 * An identity the rules placed on the Contact: not one the user attached, moved
 * or shared here (a `contact_shares` placement held by this Contact). Not read
 * from `attached_rule`: the 'user-attach' edge can name either end, so the
 * Contact's own address may carry it while the attached one is the 'root'.
 */
export const RULES_PLACED = `i.identity_kind<>'local' AND i.attached_rule<>'shared'
  AND NOT EXISTS(SELECT 1 FROM contact_shares s JOIN contact_identities h ON h.identity_kind=s.holder_kind AND h.identity_value=s.holder_value
    WHERE s.identity_kind=i.identity_kind AND s.identity_value=i.identity_value AND h.contact_id=i.contact_id)`;

/**
 * An identity of the Contact Brief built from its own records, which a Reset
 * leaves on it: the oldest profile's anchor when the rules placed it, else its
 * card, else its first rules-placed address, number or handle. Never one the
 * user attached or shared, which Reset gives back. Read before the details go.
 */
function rulesAnchorOf(db: Db, contactId: string, localIds: readonly string[]): IdentityKey | null {
  for (const id of localIds) {
    const row = stmt(
      db,
      `SELECT i.identity_kind,i.identity_value FROM contact_profiles p JOIN contact_identities i
  ON i.identity_kind=p.anchor_kind AND i.identity_value=p.anchor_value WHERE p.local_id=? AND i.contact_id=? AND ${RULES_PLACED}`,
    ).get(id, contactId) as { identity_kind: IdentityKey['kind']; identity_value: string } | undefined;
    if (row) return { kind: row.identity_kind, value: row.identity_value };
  }
  const row = stmt(
    db,
    `SELECT i.identity_kind,i.identity_value FROM contact_identities i WHERE i.contact_id=? AND ${RULES_PLACED}
  ORDER BY CASE i.identity_kind WHEN 'card' THEN 0 ELSE 1 END,i.identity_kind,i.identity_value LIMIT 1`,
  ).get(contactId) as { identity_kind: IdentityKey['kind']; identity_value: string } | undefined;
  return row ? { kind: row.identity_kind, value: row.identity_value } : null;
}

/** A new edited profile on the Contact, tied to `anchor`. Call inside a transaction. */
function insertProfile(db: Db, contactId: string, anchor: IdentityKey | null, hidden: boolean, now: number): string {
  const localId = randomUUID();
  stmt(
    db,
    `INSERT INTO contact_profiles(local_id,origin,hidden,anchor_kind,anchor_value,created_at,updated_at) VALUES(?,'edited',?,?,?,?,?)`,
  ).run(localId, hidden ? 1 : 0, anchor?.kind ?? null, anchor?.value ?? null, now, now);
  writeLocalIdentity(db, localId, contactId, null, now);
  markClusterDirty(db);
  return localId;
}

/**
 * The Contact's local identity, creating its profile the first time the user
 * gives it a detail. Call inside a transaction.
 */
export function ensureProfile(db: Db, requestedId: string, now: number): string {
  const contactId = resolveContactId(db, requestedId);
  const existing = localIdsOfContact(db, contactId)[0];
  if (existing) return existing;
  if (!stmt(db, 'SELECT 1 FROM contacts WHERE id=?').get(contactId)) throw new ContactProfileError('contact-not-found');
  return insertProfile(db, contactId, anchorOf(db, contactId), false, now);
}

/** A Contact of the user's own, with only a name (and a relationship) so far. Call inside a transaction. */
export function insertCreatedContact(
  db: Db,
  input: { name: string; relationship?: string | null },
  now: number,
): { contactId: string; localId: string } {
  const name = validName(input.name);
  const relationship = input.relationship == null ? null : validRelationship(input.relationship);
  const contactId = randomUUID(),
    localId = randomUUID();
  stmt(db, 'INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(
    contactId,
    name,
    now,
    now,
  );
  stmt(
    db,
    `INSERT INTO contact_profiles(local_id,name,relationship,relationship_kind,origin,created_at,updated_at)
  VALUES(?,?,?,?,'created',?,?)`,
  ).run(localId, name, relationship?.relationship ?? null, relationship?.kind ?? null, now, now);
  writeLocalIdentity(db, localId, contactId, name, now);
  markClusterDirty(db);
  return { contactId, localId };
}

export interface ProfilePatch {
  /** The name Brief uses; null clears it, back to the automatic name. */
  name?: string | null | undefined;
  /** Who this person is to the user; null clears it. */
  relationship?: string | null | undefined;
}

/** Set or clear the name and relationship. Returns the Contact's id. */
export function updateContactProfile(db: Db, requestedId: string, patch: ProfilePatch, now: number): string {
  const name = patch.name === undefined ? undefined : patch.name === null ? null : validName(patch.name);
  const relationship =
    patch.relationship === undefined
      ? undefined
      : patch.relationship === null
        ? null
        : validRelationship(patch.relationship);
  let contactId = '';
  db.transaction(() => {
    // Resolved under the write lock: a merge another process committed first is followed, never written past.
    contactId = resolveContactId(db, requestedId);
    // Naming makes an Unknown Contact known; that releases the Unknown default and writes no attention choice (REV-02).
    const localId = ensureProfile(db, contactId, now);
    // Every profile the Contact holds, so a Contact evidence joined reads one answer.
    for (const id of localIdsOfContact(db, contactId)) {
      if (name !== undefined) {
        stmt(
          db,
          'UPDATE contact_profiles SET name=?,known_by_user=CASE WHEN ?=1 THEN 1 ELSE known_by_user END,updated_at=? WHERE local_id=?',
        ).run(id === localId ? name : null, Number(id === localId && name !== null), now, id);
        writeLocalIdentity(db, id, contactId, id === localId ? name : null, now);
      }
      if (relationship !== undefined)
        stmt(db, 'UPDATE contact_profiles SET relationship=?,relationship_kind=?,updated_at=? WHERE local_id=?').run(
          id === localId ? (relationship?.relationship ?? null) : null,
          id === localId ? (relationship?.kind ?? null) : null,
          now,
          id,
        );
    }
    if (name !== undefined) renameContact(db, contactId, now);
  }).immediate();
  return contactId;
}

/** Hide a Contact from People, or show it again. Search, Inbox, Content and Ask still reach it. */
export function setContactHidden(db: Db, requestedId: string, hidden: boolean, now: number): string {
  let contactId = '';
  db.transaction(() => {
    contactId = resolveContactId(db, requestedId);
    if (!hidden && !localIdsOfContact(db, contactId).length) return;
    ensureProfile(db, contactId, now);
    for (const id of localIdsOfContact(db, contactId))
      stmt(db, 'UPDATE contact_profiles SET hidden=?,updated_at=? WHERE local_id=?').run(hidden ? 1 : 0, now, id);
  }).immediate();
  return contactId;
}

/** A personal choice, or null to restore inheritance across every folded profile. */
export function setContactAttention(db: Db, requestedId: string, value: AttentionLevel | null, now: number): string {
  if (value !== null && !(ATTENTION_LEVELS as readonly string[]).includes(value))
    throw new ContactProfileError('invalid-attention');
  let contactId = '';
  db.transaction(() => {
    contactId = resolveContactId(db, requestedId);
    if (!stmt(db, 'SELECT 1 FROM contacts WHERE id=?').get(contactId))
      throw new ContactProfileError('contact-not-found');
    if (value === null && !localIdsOfContact(db, contactId).length) return;
    const first = ensureProfile(db, contactId, now);
    for (const id of localIdsOfContact(db, contactId))
      stmt(db, 'UPDATE contact_profiles SET attention_override=?,updated_at=? WHERE local_id=?').run(
        id === first ? value : null,
        now,
        id,
      );
  }).immediate();
  return contactId;
}

/**
 * Move an edited Contact's details to stay with the Contact that keeps its ID
 * when a split takes their anchor away (D123). Call inside the split's
 * transaction, before clustering.
 */
export function reanchorProfiles(
  db: Db,
  contactId: string,
  leaving: readonly IdentityKey[],
  staying: readonly IdentityKey[],
): void {
  const gone = new Set(leaving.map((k) => `${k.kind} ${k.value}`));
  const next = staying
    .filter((k) => k.kind !== 'local')
    .sort(
      (a, b) =>
        (a.kind === 'card' ? 0 : 1) - (b.kind === 'card' ? 0 : 1) ||
        (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.value < b.value ? -1 : 1),
    )[0];
  for (const id of localIdsOfContact(db, contactId)) {
    const row = stmt(db, 'SELECT anchor_kind,anchor_value FROM contact_profiles WHERE local_id=?').get(id) as {
      anchor_kind: string | null;
      anchor_value: string | null;
    };
    if (row.anchor_kind === null || !gone.has(`${row.anchor_kind} ${row.anchor_value}`)) continue;
    stmt(db, 'UPDATE contact_profiles SET anchor_kind=?,anchor_value=? WHERE local_id=?').run(
      next?.kind ?? null,
      next?.value ?? null,
      id,
    );
  }
}

/**
 * What the window's preview of Reset details… or Delete contact… showed (D3):
 * the resolved Contact, its local profiles, its local Group memberships and the
 * holders of every identity it holds. A merge, a detail edit, a Group change or
 * a holder change gives another value, and the write is refused.
 */
export function contactDetailsRevision(db: Db, requestedId: string): string {
  const contactId = resolveContactId(db, requestedId);
  const identities = stmt(
    db,
    `SELECT identity_kind AS kind,identity_value AS value FROM contact_identity_holders
  WHERE contact_id=? AND identity_kind<>'local' ORDER BY identity_kind,identity_value`,
  ).all(contactId) as ContactIdentityKey[];
  const groups = stmt(
    db,
    `SELECT m.group_id,m.local_id FROM contact_identity_holders h JOIN contact_group_members m ON m.local_id=h.identity_value
  WHERE h.contact_id=? AND h.identity_kind='local' ORDER BY m.group_id,m.local_id`,
  ).all(contactId);
  return digest([
    contactId,
    localProfileRevision(db, contactId),
    identities.map((identity) => [identity.kind, identity.value, holderFingerprint(db, identity)]),
    groups,
  ]);
}

function isCreated(db: Db, localIds: readonly string[]): boolean {
  return localIds.some(
    (id) =>
      (stmt(db, 'SELECT origin FROM contact_profiles WHERE local_id=?').get(id) as { origin: string }).origin ===
      'created',
  );
}

/** The Contact, resolved under the write lock, or contact-not-found; then the preview's revision, or details-changed. */
function checkedContact(db: Db, requestedId: string, expectedRevision: string): string {
  // Read under the write lock, so a merge committed meanwhile cannot leave this looking at the old Contact.
  const contactId = resolveContactId(db, requestedId);
  if (!stmt(db, 'SELECT 1 FROM contacts WHERE id=?').get(contactId)) throw new ContactProfileError('contact-not-found');
  if (contactDetailsRevision(db, contactId) !== expectedRevision) throw new ContactProfileError('details-changed');
  return contactId;
}

/**
 * Remove everything the user added to a Contact: the placements it holds (a
 * share left with one holder loses its label), each local profile with its
 * local decisions and its local identity (and so its Group memberships). A
 * created Contact first gives back what it held: each identity starts again as
 * its own Contact. Records, cards, splits and merges between source
 * identities, the favorite, the kind and dismissed suggestions stay. Call
 * inside an immediate transaction, then `regroup`.
 */
function removeUserDetails(
  db: Db,
  contactId: string,
  localIds: readonly string[],
  created: boolean,
  now: number,
): void {
  // The placements this Contact is a holder of: its local identities, and any other identity of it that anchors one.
  const anchors = stmt(
    db,
    `SELECT s.identity_kind,s.identity_value,s.holder_kind,s.holder_value FROM contact_shares s
   JOIN contact_identities a ON a.identity_kind=s.holder_kind AND a.identity_value=s.holder_value WHERE a.contact_id=?`,
  ).all(contactId) as Array<{
    identity_kind: string;
    identity_value: string;
    holder_kind: string;
    holder_value: string;
  }>;
  for (const row of anchors) {
    stmt(
      db,
      'DELETE FROM contact_shares WHERE identity_kind=? AND identity_value=? AND holder_kind=? AND holder_value=?',
    ).run(row.identity_kind, row.identity_value, row.holder_kind, row.holder_value);
    const left = (
      stmt(db, 'SELECT count(*) n FROM contact_shares WHERE identity_kind=? AND identity_value=?').get(
        row.identity_kind,
        row.identity_value,
      ) as { n: number }
    ).n;
    if (left < 2)
      stmt(db, 'DELETE FROM contact_share_labels WHERE identity_kind=? AND identity_value=?').run(
        row.identity_kind,
        row.identity_value,
      );
  }
  // A Contact the user created gives back what it held: each identity starts
  // again as its own Contact, and the rules regroup them; the created one goes.
  if (created) {
    const held = stmt(
      db,
      "SELECT identity_kind,identity_value,display_name FROM contact_identities WHERE contact_id=? AND identity_kind<>'local'",
    ).all(contactId) as Array<{
      identity_kind: IdentityKey['kind'];
      identity_value: string;
      display_name: string | null;
    }>;
    for (const row of held) {
      const fresh = randomUUID();
      stmt(db, 'INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(
        fresh,
        row.display_name ?? fallbackTitle({ kind: row.identity_kind, value: row.identity_value }),
        now,
        now,
      );
      stmt(db, 'UPDATE contact_identities SET contact_id=? WHERE identity_kind=? AND identity_value=?').run(
        fresh,
        row.identity_kind,
        row.identity_value,
      );
    }
  }
  for (const id of localIds) {
    stmt(
      db,
      "DELETE FROM contact_decisions WHERE (a_kind='local' AND a_value=?) OR (b_kind='local' AND b_value=?)",
    ).run(id, id);
    stmt(db, 'DELETE FROM contact_profiles WHERE local_id=?').run(id);
    stmt(db, "DELETE FROM contact_identities WHERE identity_kind='local' AND identity_value=?").run(id);
  }
  markClusterDirty(db);
}

/**
 * Regroup by the rules after `removeUserDetails`; a Contact left holding nothing
 * is gone. `givenBack` (identities the user had attached or shared here) never
 * keeps the Contact's ID from what the rules built, as a split's identities do not.
 */
function regroup(
  db: Db,
  contactId: string,
  now: number,
  givenBack: readonly IdentityKey[] = [],
): { contactId: string; exists: boolean } {
  // Through the settle, so a merge this pass joins gets its fold (complete-uat-ws04-contacts-groups D6).
  settleContactDecision(db, now, givenBack.length ? { demote: [...givenBack] } : {});
  const survivor = resolveContactId(db, contactId);
  // What the user created and nothing else holds is gone.
  stmt(
    db,
    `DELETE FROM contacts WHERE id=? AND NOT EXISTS(SELECT 1 FROM contact_identity_holders WHERE contact_id=?)
  AND NOT EXISTS(SELECT 1 FROM contact_identities WHERE contact_id=?) AND NOT EXISTS(SELECT 1 FROM contact_source_cards WHERE contact_id=?)`,
  ).run(survivor, survivor, survivor, survivor);
  return { contactId: survivor, exists: !!stmt(db, 'SELECT 1 FROM contacts WHERE id=?').get(survivor) };
}

/**
 * Reset details… on a Contact Brief built from records (D1): everything the
 * user added goes (name and known-by-user, relationship, local Groups,
 * attached and shared identities, the override, across every folded profile),
 * the rules regroup its identities, and a hidden Contact stays hidden: the
 * same commit that removes the details writes a fresh hidden profile, tied to
 * an identity the rules keep, so a regrouping that fails or never runs cannot
 * leave it listed. Refused, with nothing changed, for a Contact the user
 * created (`created-contact`) or one whose details, holders or ID changed
 * after the preview's `expectedRevision` (`details-changed`). Returns whether
 * the Contact still exists (one left with only the user's details, after a
 * Disconnect that deleted its records, is gone), and its id.
 */
export function resetContactDetails(
  db: Db,
  requestedId: string,
  expectedRevision: string,
  now: number,
): { contactId: string; exists: boolean } {
  let contactId = '',
    hidden = false,
    // Assigned in the transaction's callback, so typed wide (a literal null would narrow it to never).
    anchor = null as IdentityKey | null,
    givenBack: IdentityKey[] = [];
  db.transaction(() => {
    contactId = checkedContact(db, requestedId, expectedRevision);
    const localIds = localIdsOfContact(db, contactId);
    if (isCreated(db, localIds)) throw new ContactProfileError('created-contact');
    hidden = profileOfContact(db, contactId)?.hidden === 1;
    anchor = hidden ? rulesAnchorOf(db, contactId, localIds) : null;
    givenBack = (
      stmt(
        db,
        `SELECT i.identity_kind,i.identity_value FROM contact_identities i
  WHERE i.contact_id=? AND i.identity_kind<>'local' AND NOT (${RULES_PLACED}) ORDER BY i.identity_kind,i.identity_value`,
      ).all(contactId) as Array<{ identity_kind: IdentityKey['kind']; identity_value: string }>
    ).map((row) => ({ kind: row.identity_kind, value: row.identity_value }));
    removeUserDetails(db, contactId, localIds, false, now);
    // With no identity left to tie it to, the Contact goes with the regrouping, and there is nothing to hide.
    if (anchor) insertProfile(db, contactId, anchor, true, now);
  }).immediate();
  const result = regroup(db, contactId, now, givenBack);
  // The hidden profile travels with its anchor; should the Contact holding the anchor end up without it, hide it there.
  if (anchor) {
    const holder = stmt(db, 'SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?').get(
      anchor.kind,
      anchor.value,
    ) as { contact_id: string } | undefined;
    if (holder && profileOfContact(db, holder.contact_id)?.hidden !== 1)
      setContactHidden(db, holder.contact_id, true, now);
  }
  return result;
}

/**
 * Delete contact… on a Contact the user created: it and every detail the user
 * set on it go, the identities it held go back to the rules with their
 * records, and no empty Contact is left. Cards, splits and merges between
 * source identities and saved Ask copies stay. Refused, with nothing changed,
 * for a Contact Brief built from records (`not-created`; Reset details… is its
 * action) or one whose details, holders or ID changed after the preview's
 * `expectedRevision` (`details-changed`). Returns whether the Contact still
 * exists, and its id.
 */
export function deleteContact(
  db: Db,
  requestedId: string,
  expectedRevision: string,
  now: number,
): { contactId: string; exists: boolean } {
  let contactId = '';
  db.transaction(() => {
    contactId = checkedContact(db, requestedId, expectedRevision);
    const localIds = localIdsOfContact(db, contactId);
    if (!isCreated(db, localIds)) throw new ContactProfileError('not-created');
    removeUserDetails(db, contactId, localIds, true, now);
    // The saved Ask chats asked from its page stay, unlinked; its reply choices go (add-contact-ask-and-reply D146).
    deleteContactAskLinks(db, contactId);
    deleteContactReplyChannels(db, contactId);
  }).immediate();
  return regroup(db, contactId, now);
}

/** Hidden in every People/rules count when any constituent profile is hidden. */
export const contactHiddenSql = (
  c: string,
): string => `EXISTS(SELECT 1 FROM contact_identity_holders hh JOIN contact_profiles hp ON hp.local_id=hh.identity_value
 WHERE hh.contact_id=${c}.id AND hh.identity_kind='local' AND hp.hidden=1)`;

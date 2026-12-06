/**
 * The identity store (canonical-contact-dedup): the rows the projection writes
 * and the clustering pass reads.
 *
 * An identity is seen, never invented. `upsertIdentity` records a sighting —
 * the identity key, the name observed with it, where that name came from — and
 * gives the identity a Contact of its own the first time it appears, so a
 * sender is openable before any consolidation has run. Merging identities into
 * one Contact is the clustering pass's job, not this module's.
 *
 * Every write marks the cluster state dirty. Nothing here deletes a Contact.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import {
  fallbackTitle,
  nameKeyFor,
  preferName,
  searchKeyFor,
  type IdentityKey,
  type NameSource,
  type ObservedName,
} from './contactIdentityNames';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { stmt } from '../statements';

export interface IdentityRow {
  identity_kind: IdentityKey['kind'];
  identity_value: string;
  contact_id: string;
  display_name: string | null;
  name_source: NameSource;
  name_key: string | null;
  /** The resolver's folded words (searchKeyFor); NULL until an upgraded profile's fill reaches it. */
  search_key: string | null;
  entity_kind: 'person' | 'service';
  entity_reason: 'card' | 'address-pattern' | 'one-way-bulk' | 'person' | 'user';
  attached_rule: 'root' | 'same-card' | 'shared-email' | 'shared-phone' | 'same-name' | 'user-merge';
  attached_to_kind: IdentityKey['kind'] | null;
  attached_to_value: string | null;
  first_seen_at: number;
  updated_at: number;
}

/**
 * SQL: the identity row `alias` still has a source behind it — an eligible
 * card, an eligible card identifier, or an eligible party of an eligible
 * record. The one rule; the clustering pass prunes by it and person lookup
 * hides by it, so a disconnected-and-deleting account never shows a person
 * whose data is on its way out.
 */
export function liveIdentitySql(alias = 'i', db?: Db): string {
  const card = `EXISTS(SELECT 1 FROM contact_source_cards a
  JOIN source_records r ON r.id=a.record_id JOIN source_connections c ON c.account_id=r.account_id
  WHERE a.record_id=${alias}.identity_value AND a.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)})`;
  const identifier = `EXISTS(SELECT 1 FROM contact_card_identifiers ci
  JOIN contact_source_cards a ON a.record_id=ci.card_record_id
  JOIN source_records r ON r.id=a.record_id JOIN source_connections c ON c.account_id=r.account_id
  WHERE ci.kind=${alias}.identity_kind AND ci.normalized_value=${alias}.identity_value
   AND ci.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)})`;
  const party = `EXISTS(SELECT 1 FROM source_participant_identifiers p
  JOIN source_records r ON r.id=p.record_id JOIN source_connections c ON c.account_id=r.account_id
  WHERE p.identity_kind=${alias}.identity_kind AND p.identity_value=${alias}.identity_value
   AND p.self=0 AND p.resource=0 AND p.source_revision=r.revision AND ${sourceEligibleSql('r', 'c', 'active', db)})`;
  // A Brief-local identity lives while the user's details it anchors do (D123).
  // Historical migration fixtures run the Contact pass before 066 exists.
  const local =
    db && !hasContactManagement(db)
      ? '0'
      : `EXISTS(SELECT 1 FROM contact_profiles lp WHERE lp.local_id=${alias}.identity_value)`;
  // An identity the user placed stays, even before any record carries it, so a later message lands on the right person.
  const placed =
    db && !hasContactManagement(db)
      ? '0'
      : `EXISTS(SELECT 1 FROM contact_shares ls WHERE ls.identity_kind=${alias}.identity_kind AND ls.identity_value=${alias}.identity_value)`;
  return `CASE ${alias}.identity_kind WHEN 'card' THEN ${card} WHEN 'local' THEN ${local} ELSE (${identifier}) OR (${party}) OR (${placed}) END`;
}

export function markClusterDirty(db: Db): void {
  db.prepare('UPDATE contact_cluster_state SET dirty=1 WHERE id=1').run();
}

const keyed = new WeakMap<Db, true>();
/**
 * Whether this profile has `search_key` (migration 042). Historical migration
 * fixtures run the Contact pass on older schemas, as `settleOwnAddresses` notes
 * for 040; a stamped profile with a missing column still throws. Only a yes is
 * cached, because an older profile gains the column when it is next opened.
 */
export function hasSearchKey(db: Db): boolean {
  if (keyed.has(db)) return true;
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=42').get()) return false;
  keyed.set(db, true);
  return true;
}

const managed = new WeakMap<Db, true>();
/** Whether this profile has the user's Contact tables (migration 066); only a yes is cached, as for `hasSearchKey`. */
export function hasContactManagement(db: Db): boolean {
  if (managed.has(db)) return true;
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=66').get()) return false;
  managed.set(db, true);
  return true;
}

/** Identities the key fill writes per pass. */
export const SEARCH_KEY_FILL_PAGE = 2000;

/**
 * Write the search key of up to `limit` identities that have none: an upgraded
 * profile's rows (migration 042) or a future key-recipe reset. Changes no other
 * column and marks nothing dirty, because the key is not clustering evidence.
 * Returns how many it wrote.
 */
export function fillSearchKeys(db: Db, limit = SEARCH_KEY_FILL_PAGE): number {
  if (!hasSearchKey(db)) return 0;
  return db
    .transaction(() => {
      const rows = db
        .prepare<[number], { identity_kind: IdentityKey['kind']; identity_value: string; display_name: string | null }>(
          'SELECT identity_kind,identity_value,display_name FROM contact_identities WHERE search_key IS NULL LIMIT ?',
        )
        .all(limit);
      const write = db.prepare('UPDATE contact_identities SET search_key=? WHERE identity_kind=? AND identity_value=?');
      for (const row of rows)
        write.run(
          searchKeyFor({ kind: row.identity_kind, value: row.identity_value }, row.display_name),
          row.identity_kind,
          row.identity_value,
        );
      return rows.length;
    })
    .immediate();
}

export function getIdentity(db: Db, identity: IdentityKey): IdentityRow | undefined {
  return db
    .prepare<[string, string], IdentityRow>(
      'SELECT * FROM contact_identities WHERE identity_kind=? AND identity_value=?',
    )
    .get(identity.kind, identity.value);
}

export function identitiesOfContact(db: Db, contactId: string): IdentityRow[] {
  return db
    .prepare<[string], IdentityRow>(
      'SELECT * FROM contact_identities WHERE contact_id=? ORDER BY identity_kind,identity_value',
    )
    .all(contactId);
}

/**
 * Record a sighting of `identity`, creating its Contact on first sight.
 *
 * `observed.source` is `card` for a name that came off a contact card and
 * `record` for one a message, invite or note carried; `preferName` keeps a
 * record from renaming a card. A card identity also carries the card's name.
 * `adopt` names a Contact this identity should join instead of minting one.
 */
function writeSearchKey(db: Db, identity: IdentityKey, key: string): void {
  if (hasSearchKey(db))
    db.prepare('UPDATE contact_identities SET search_key=? WHERE identity_kind=? AND identity_value=?').run(
      key,
      identity.kind,
      identity.value,
    );
}

export function upsertIdentity(
  db: Db,
  identity: IdentityKey,
  observed: ObservedName,
  now: number,
  adopt?: string,
): IdentityRow {
  const existing = getIdentity(db, identity);
  const ownValues = identity.kind === 'card' ? [] : [identity.value];
  if (!existing) {
    const current = preferName({ name: null, source: 'none' }, observed, ownValues);
    // `adopt` keeps an existing Contact id — the one a card already minted, and
    // that a saved Brief or citation may point at — instead of minting a new one.
    const adopted = adopt && db.prepare('SELECT 1 FROM contacts WHERE id=?').get(adopt) ? adopt : null;
    const contactId = adopted ?? randomUUID();
    const title = current.name ?? fallbackTitle(identity, observed.name);
    if (!adopted)
      db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(
        contactId,
        title,
        now,
        now,
      );
    db.prepare(
      `INSERT INTO contact_identities
   (identity_kind,identity_value,contact_id,display_name,name_source,name_key,first_seen_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      identity.kind,
      identity.value,
      contactId,
      current.name,
      current.source,
      nameKeyFor(current.name, ownValues),
      now,
      now,
    );
    writeSearchKey(db, identity, searchKeyFor(identity, current.name));
    markClusterDirty(db);
    return getIdentity(db, identity)!;
  }
  const current = preferName({ name: existing.display_name, source: existing.name_source }, observed, ownValues);
  const searchKey = searchKeyFor(identity, current.name);
  if (current.name === existing.display_name && current.source === existing.name_source) {
    // An upgraded profile's key is filled here too when the identity is seen again.
    if (!hasSearchKey(db) || existing.search_key === searchKey) return existing;
    writeSearchKey(db, identity, searchKey);
    return getIdentity(db, identity)!;
  }
  db.prepare(
    'UPDATE contact_identities SET display_name=?,name_source=?,name_key=?,updated_at=? WHERE identity_kind=? AND identity_value=?',
  ).run(current.name, current.source, nameKeyFor(current.name, ownValues), now, identity.kind, identity.value);
  writeSearchKey(db, identity, searchKey);
  markClusterDirty(db);
  return getIdentity(db, identity)!;
}

/** The local identities a Contact holds, oldest profile first. */
export function localIdsOfContact(db: Db, contactId: string): string[] {
  return (
    stmt(
      db,
      `SELECT p.local_id FROM contact_identity_holders h JOIN contact_profiles p ON p.local_id=h.identity_value
  WHERE h.contact_id=? AND h.identity_kind='local' ORDER BY p.created_at,p.local_id`,
    ).all(contactId) as { local_id: string }[]
  ).map((r) => r.local_id);
}

/** Brief's own local identity for a profile, on `contactId`, named as the user named it. */
export function writeLocalIdentity(db: Db, localId: string, contactId: string, name: string | null, now: number): void {
  const identity: IdentityKey = { kind: 'local', value: localId };
  stmt(
    db,
    `INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,name_key,first_seen_at,updated_at)
  VALUES('local',?,?,?,?,NULL,?,?)
  ON CONFLICT(identity_kind,identity_value) DO UPDATE SET display_name=excluded.display_name,name_source=excluded.name_source,updated_at=excluded.updated_at`,
  ).run(localId, contactId, name, name === null ? 'none' : 'user', now, now);
  if (hasSearchKey(db))
    stmt(db, "UPDATE contact_identities SET search_key=? WHERE identity_kind='local' AND identity_value=?").run(
      searchKeyFor(identity, name),
      localId,
    );
}

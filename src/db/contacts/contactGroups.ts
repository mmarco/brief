/**
 * Groups (add-contact-management, D126): user-named, flat, many-to-many sets
 * of Contacts, ranked, each with a level. The product noun Group, never a
 * group chat, a Slack group DM or a channel. Groups organize what Brief brings
 * forward; they never start a workflow, and Brief never fills or empties one.
 *
 * The ONE owner of a Contact's effective level: the level of its
 * personal override, else Favorites, else the most attentive Group, else
 * Services or Everyone else. Rank only orders Groups. Inbox Prioritized reads it from here
 * (effectiveLevelSql, contactAttentionOf in inboxAttention.ts). Today and Search do not use levels yet.
 *
 * Membership is keyed by the member's Brief-local identity (contact_profiles),
 * so it follows the person through merges, splits and rebuilds.
 */
import type { PeopleFavoritesPage } from '../../shared/web/types/contacts.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { ensureProfile, localIdsOfContact, contactHiddenSql } from './contactProfiles';
import { resolveContactId } from './contactClustering';
import { contactKindSql } from './contactEntityKind';
import { CONTACT_STATUS_KNOWN_SQL, contactRecognitionOf } from './contactRecognition';
import {
  importedContactIdsOfGroup,
  importedGroupRows,
  importedGroupCount,
  importedGroupById,
  importedGroupIdentity,
  importedGroupNames,
  importedGroupSummaries,
  importedGroupsOfContacts,
  importedGroupId,
  importedGroupParts,
  isImportedGroupId,
} from './contactImportedGroups';
import {
  CONTACT_LEVELS,
  GROUP_NAME_MAX,
  relationshipKindOf,
  type ContactGroup,
  type ImportedContactGroup,
  type ContactGroupRef,
  type ContactGroupsView,
  type ContactLevel,
  type LevelSource,
  type PriorityDefaults,
  type ContactGroupPresentationPatch,
  type FavoriteOrigin,
  type PinnedContactGroup,
  type PinnedGroupsPage,
} from '../../shared/web/contactManagement';
import type { IdentityKey } from './contactIdentityNames';
import {
  attentionOfLevel,
  levelOfAttention,
  type AttentionLevel,
  type ContactAttention,
  type AttentionGroupsView,
  type AttentionSourceRow,
  type AttentionSources,
} from '../../shared/web/attention';

export class ContactGroupError extends Error {
  constructor(
    readonly code:
      | 'name-required'
      | 'name-too-long'
      | 'name-taken'
      | 'group-not-found'
      | 'invalid-level'
      | 'order-mismatch'
      | 'imported-group-read-only'
      | 'ambiguous-group-name'
      | 'invalid-group-cursor'
      | 'group-limit-too-small'
      | 'groups-changed',
    readonly choices: readonly string[] = [],
  ) {
    super(choices.length ? `${code}: ${choices.join(', ')}` : code);
    this.name = 'ContactGroupError';
  }
}

/** Two names are one group name when they are equal ignoring case, accents' composition and spacing. */
export function groupNameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function validGroupName(name: string): string {
  const trimmed = name.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!trimmed) throw new ContactGroupError('name-required');
  if (trimmed.length > GROUP_NAME_MAX) throw new ContactGroupError('name-too-long');
  return trimmed;
}
function validLevel(level: string): ContactLevel {
  if (!(CONTACT_LEVELS as readonly string[]).includes(level)) throw new ContactGroupError('invalid-level');
  return level as ContactLevel;
}
function requireGroup(db: Db, id: string): { id: string; name: string; rank: number; level: ContactLevel } {
  if (isImportedGroupId(id) && importedGroupIdentity(db, id)) throw new ContactGroupError('imported-group-read-only');
  const row = stmt(db, 'SELECT id,name,rank,level FROM contact_groups WHERE id=?').get(id) as
    { id: string; name: string; rank: number; level: ContactLevel } | undefined;
  if (!row) throw new ContactGroupError('group-not-found');
  return row;
}

/** SQL: the Contact ids in group `?` (bound once), each once. */
export const GROUP_MEMBERS_SQL = `SELECT DISTINCT h.contact_id FROM contact_group_members m
 JOIN contact_identity_holders h ON h.identity_kind='local' AND h.identity_value=m.local_id WHERE m.group_id=?`;

const importedMembersFromSql = (favorite: boolean): string => `FROM contact_imported_group_members im
  JOIN contact_imported_groups ig ON ig.account_id=im.account_id AND ig.native_group_id=im.native_group_id AND ig.is_favorite=${Number(favorite)}
  JOIN source_records ir ON ir.account_id=im.account_id AND ir.native_key=im.native_contact_key
  JOIN source_connections ic ON ic.account_id=ir.account_id
  JOIN contact_source_cards card ON card.record_id=ir.id AND card.source_revision=ir.revision
  JOIN contact_identity_holders ih ON ih.identity_kind='card' AND ih.identity_value=card.record_id`;

const importedMemberSql = (contactId: string, favorite = false): string =>
  `EXISTS(SELECT 1 ${importedMembersFromSql(favorite)}
  WHERE ih.contact_id=${contactId} AND ${sourceEligibleSql('ir', 'ic', 'active')})`;

export function priorityDefaults(db: Db): PriorityDefaults {
  const row = stmt(
    db,
    'SELECT everyone_level,services_level,favorites_attention,unknown_attention FROM contact_priority_defaults WHERE id=1',
  ).get() as
    | {
        everyone_level: ContactLevel;
        services_level: ContactLevel;
        favorites_attention: AttentionLevel;
        unknown_attention: AttentionLevel;
      }
    | undefined;
  return {
    everyone: row?.everyone_level ?? 'usual',
    services: row?.services_level ?? 'quiet',
    favorites: levelOfAttention(row?.favorites_attention ?? 'always'),
    unknown: levelOfAttention(row?.unknown_attention ?? 'never'),
  };
}

/** Every group in rank order with its member count and relationships, the editable built-in defaults, and who is in no group. */
type GroupPageOptions = { cursor?: string | undefined; limit?: number | undefined; scope?: string | undefined };

function groupPageGeneration(db: Db): string {
  const hash = createHash('sha256');
  const policy = db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').pluck().get();
  hash.update(String(policy));
  for (const row of db
    .prepare('SELECT id,name,rank,level,updated_at FROM contact_groups ORDER BY rank,id')
    .iterate() as Iterable<Record<string, unknown>>)
    hash.update(JSON.stringify(row));
  for (const row of db
    .prepare(
      `SELECT m.group_id,m.local_id,h.contact_id,p.relationship
    FROM contact_group_members m
    LEFT JOIN contact_identity_holders h ON h.identity_kind='local' AND h.identity_value=m.local_id
    LEFT JOIN contact_profiles p ON p.local_id=m.local_id
    ORDER BY m.group_id,m.local_id,h.contact_id`,
    )
    .iterate() as Iterable<Record<string, unknown>>)
    hash.update(JSON.stringify(row));
  for (const row of db
    .prepare(
      `SELECT a.id,a.source,a.account_key,c.enabled,c.phase,c.generation
    FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.source IN ('apple-contacts','google-contacts') ORDER BY a.id`,
    )
    .iterate() as Iterable<Record<string, unknown>>)
    hash.update(JSON.stringify(row));
  return hash.digest('hex').slice(0, 24);
}

function groupPageOffset(cursor: string | undefined, generation: string, scope: string): number {
  if (!cursor) return 0;
  if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new ContactGroupError('invalid-group-cursor');
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!decoded || typeof decoded !== 'object') throw new Error('invalid');
    const value = decoded as { v?: unknown; offset?: unknown; generation?: unknown; scope?: unknown };
    if (
      value.v !== 1 ||
      !Number.isSafeInteger(value.offset) ||
      Number(value.offset) < 0 ||
      typeof value.generation !== 'string' ||
      value.scope !== scope
    )
      throw new Error('invalid');
    if (value.generation !== generation) throw new ContactGroupError('groups-changed');
    return Number(value.offset);
  } catch (error) {
    if (error instanceof ContactGroupError) throw error;
    throw new ContactGroupError('invalid-group-cursor');
  }
}

function groupPageCursor(offset: number, generation: string, scope: string): string {
  return Buffer.from(JSON.stringify({ v: 1, offset, generation, scope })).toString('base64url');
}

export function listGroups(db: Db, opts: GroupPageOptions = {}): ContactGroupsView {
  const limit = Math.min(50, Math.max(0, opts.limit ?? 50));
  const generation = groupPageGeneration(db);
  const scope = opts.scope ?? 'groups';
  const offset = groupPageOffset(opts.cursor, generation, scope);
  const localTotal = stmt(db, 'SELECT count(*) FROM contact_groups').pluck().get() as number;
  const importedTotal = importedGroupCount(db);
  if (offset > localTotal + importedTotal) throw new ContactGroupError('groups-changed');
  const localLimit = Math.min(limit, Math.max(0, localTotal - offset));
  const groups = (
    stmt(
      db,
      `SELECT g.id,g.name,g.rank,g.level,
   (SELECT count(DISTINCT h.contact_id) FROM contact_group_members m
     JOIN contact_identity_holders h ON h.identity_kind='local' AND h.identity_value=m.local_id JOIN contacts member ON member.id=h.contact_id WHERE m.group_id=g.id AND NOT ${contactHiddenSql('member')}) member_count
  FROM contact_groups g ORDER BY g.rank,g.id LIMIT ? OFFSET ?`,
    ).all(localLimit, offset) as Array<{
      id: string;
      name: string;
      rank: number;
      level: ContactLevel;
      member_count: number;
    }>
  ).map((g): ContactGroup => ({
    id: g.id,
    name: g.name,
    rank: g.rank,
    level: g.level,
    memberCount: g.member_count,
    relationships: groupRelationships(db, g.id),
  }));
  const ungrouped = stmt(
    db,
    `SELECT COALESCE(sum(kind='person'),0) people,COALESCE(sum(kind='service'),0) services FROM (
   SELECT ${contactKindSql('c', db)} kind FROM contacts c WHERE NOT ${contactHiddenSql('c')} AND NOT EXISTS(SELECT 1 FROM contact_identity_holders h
    JOIN contact_group_members m ON m.local_id=h.identity_value WHERE h.contact_id=c.id AND h.identity_kind='local')
    AND NOT ${importedMemberSql('c.id')})`,
  ).get() as { people: number; services: number };
  const importedLimit = limit - groups.length;
  const importedOffset = Math.max(0, offset - localTotal);
  const imported = importedLimit ? importedGroupRows(db, { limit: importedLimit, offset: importedOffset }) : [];
  const nextOffset = offset + groups.length + imported.length;
  return {
    groups: withPresentation(db, [...groups, ...imported]),
    defaults: priorityDefaults(db),
    ungrouped,
    nextCursor: nextOffset < localTotal + importedTotal ? groupPageCursor(nextOffset, generation, scope) : null,
  };
}

/** A group's members' relationships, most common first. */
function groupRelationships(db: Db, groupId: string): string[] {
  return (
    stmt(
      db,
      `SELECT lower(p.relationship) key,min(p.relationship) relationship,count(*) n FROM contact_group_members m
  JOIN contact_profiles p ON p.local_id=m.local_id WHERE m.group_id=? AND p.relationship IS NOT NULL
  GROUP BY lower(p.relationship) ORDER BY n DESC,key`,
    ).all(groupId) as Array<{ relationship: string }>
  ).map((r) => r.relationship);
}

/** The groups a Contact is in, in presentation rank order. */
export function groupsOfContact(db: Db, requestedId: string): ContactGroupRef[] {
  const contactId = resolveContactId(db, requestedId);
  const local = stmt(
    db,
    `SELECT DISTINCT g.id,g.name,g.rank,g.level FROM contact_identity_holders h
  JOIN contact_group_members m ON m.local_id=h.identity_value JOIN contact_groups g ON g.id=m.group_id
  WHERE h.contact_id=? AND h.identity_kind='local' ORDER BY g.rank,g.id`,
  ).all(contactId) as ContactGroupRef[];
  return [...local, ...(importedGroupsOfContacts(db, [contactId]).get(contactId) ?? [])];
}

/** The groups of several Contacts at once, for a People page. */
export function groupsOfContacts(db: Db, ids: readonly string[]): Map<string, ContactGroupRef[]> {
  const out = new Map<string, ContactGroupRef[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const rows = db
    .prepare(
      `SELECT DISTINCT h.contact_id,g.id,g.name,g.rank,g.level FROM contact_identity_holders h
  JOIN contact_group_members m ON m.local_id=h.identity_value JOIN contact_groups g ON g.id=m.group_id
  WHERE h.identity_kind='local' AND h.contact_id IN (${ids.map(() => '?').join(',')}) ORDER BY g.rank,g.id`,
    )
    .all(...ids) as Array<ContactGroupRef & { contact_id: string }>;
  for (const { contact_id, ...group } of rows) out.get(contact_id)?.push(group);
  const imported = importedGroupsOfContacts(db, ids);
  for (const id of ids) out.get(id)?.push(...(imported.get(id) ?? []));
  return out;
}

/**
 * SQL: Contact `alias`'s effective level, given its kind SQL. The level of its
 * personal override, Favorites, most attentive Group or built-in default.
 */
export function effectiveLevelSql(alias: string, kindSql: string, db: Db): string {
  return `COALESCE((SELECT CASE p.attention_override WHEN 'always' THEN 'forward' WHEN 'priorities' THEN 'usual' WHEN 'never' THEN 'quiet' END
   FROM contact_identity_holders ph JOIN contact_profiles p ON p.local_id=ph.identity_value
   WHERE ph.contact_id=${alias}.id AND ph.identity_kind='local' AND p.attention_override IS NOT NULL ORDER BY p.created_at,p.local_id LIMIT 1),
  CASE WHEN NOT ${CONTACT_STATUS_KNOWN_SQL(db, alias)}
    THEN (SELECT CASE unknown_attention WHEN 'always' THEN 'forward' WHEN 'priorities' THEN 'usual' ELSE 'quiet' END
      FROM contact_priority_defaults WHERE id=1) END,
  CASE WHEN ${contactFavoriteSql(`${alias}.id`)} THEN (SELECT CASE favorites_attention WHEN 'always' THEN 'forward' WHEN 'priorities' THEN 'usual' ELSE 'quiet' END FROM contact_priority_defaults WHERE id=1) END,
  (SELECT candidate.level FROM (
    SELECT g.level level,g.rank sort_rank,g.id sort_id FROM contact_identity_holders lh
      JOIN contact_group_members lm ON lm.local_id=lh.identity_value
      JOIN contact_groups g ON g.id=lm.group_id
      WHERE lh.contact_id=${alias}.id AND lh.identity_kind='local'
    UNION ALL
    SELECT CASE COALESCE(settings.attention,'priorities') WHEN 'always' THEN 'forward' WHEN 'never' THEN 'quiet' ELSE 'usual' END level,
      1000000 sort_rank,ig.native_group_id sort_id
      FROM contact_identity_holders ih
      JOIN contact_source_cards card ON card.record_id=ih.identity_value AND ih.identity_kind='card'
      JOIN source_records ir ON ir.id=card.record_id AND ir.revision=card.source_revision
      JOIN source_connections ic ON ic.account_id=ir.account_id
      JOIN contact_imported_group_members im ON im.account_id=ir.account_id AND im.native_contact_key=ir.native_key
      JOIN contact_imported_groups ig ON ig.account_id=im.account_id AND ig.native_group_id=im.native_group_id AND ig.is_favorite=0
      LEFT JOIN contact_imported_group_settings settings ON settings.source=ig.source AND settings.account_key=ig.account_key AND settings.native_group_id=ig.native_group_id
      WHERE ih.contact_id=${alias}.id AND ${sourceEligibleSql('ir', 'ic', 'active')}
   ) candidate ORDER BY CASE candidate.level WHEN 'forward' THEN 0 WHEN 'usual' THEN 1 ELSE 2 END,candidate.sort_rank,candidate.sort_id LIMIT 1),
  (SELECT CASE WHEN ${kindSql}='service' THEN services_level ELSE everyone_level END FROM contact_priority_defaults WHERE id=1),'usual')`;
}

/** An explicit Brief choice takes precedence over imported Contact stars. */
export function contactFavoriteSql(contactIdSql: string): string {
  return `COALESCE((${localFavoriteChoiceSql(contactIdSql)}),${importedMemberSql(contactIdSql, true)})`;
}

export function contactFavoriteHoldersSql(contactIdSql: string): string {
  return `WITH RECURSIVE favorite_holders(id) AS (
    SELECT ${contactIdSql} UNION SELECT r.old_contact_id FROM contact_id_redirects r JOIN favorite_holders h ON r.contact_id=h.id
  ) SELECT id FROM favorite_holders`;
}

/** A merge uses the latest choice. An exact tie keeps the opt-out. */
function localFavoriteChoiceSql(contactIdSql: string): string {
  return `WITH holders AS (${contactFavoriteHoldersSql(contactIdSql)})
    SELECT favorite FROM (
      SELECT 1 favorite,f.created_at chosen_at FROM chat_favorites f JOIN holders h ON h.id=f.contact_id WHERE f.kind='contact'
      UNION ALL
      SELECT 0 favorite,o.chosen_at FROM contact_favorite_opt_outs o JOIN holders h ON h.id=o.contact_id
    ) ORDER BY chosen_at DESC,favorite LIMIT 1`;
}

export function isContactFavorite(db: Db, contactId: string): boolean {
  return !!stmt(db, `SELECT 1 FROM contacts c WHERE c.id=? AND ${contactFavoriteSql('c.id')}`).get(contactId);
}

export function hasSourceContactFavorite(db: Db, contactId: string): boolean {
  return !!stmt(db, `SELECT ${importedMemberSql('?', true)}`)
    .pluck()
    .get(contactId);
}

export function sourceFavoriteContactIds(db: Db): string[] {
  return stmt(
    db,
    `SELECT DISTINCT c.id ${importedMembersFromSql(true)} JOIN contacts c ON c.id=ih.contact_id
     WHERE ${sourceEligibleSql('ir', 'ic', 'active')} AND NOT ${contactHiddenSql('c')}
       AND COALESCE((${localFavoriteChoiceSql('c.id')}),1)`,
  )
    .pluck()
    .all() as string[];
}

/**
 * Each Contact's favorite origins (refresh-people-and-suggest-groups D2), by the same two predicates as
 * contactFavoriteSql: a Brief favorite, then each source account whose acquired starred list holds the Contact.
 */
export function favoriteOriginsOf(db: Db, ids: readonly string[]): Map<string, FavoriteOrigin[]> {
  const out = new Map<string, FavoriteOrigin[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const list = ids.map(() => '?').join(',');
  for (const row of db
    .prepare(`SELECT c.id FROM contacts c WHERE c.id IN (${list}) AND (${localFavoriteChoiceSql('c.id')})=1`)
    .all(...ids) as Array<{ id: string }>)
    out.get(row.id)!.push({ kind: 'brief' });
  for (const row of db
    .prepare(
      `SELECT DISTINCT ih.contact_id,ig.account_id,COALESCE(a.label,a.account_key) label ${importedMembersFromSql(true)}
  JOIN source_accounts a ON a.id=ig.account_id
  WHERE ih.contact_id IN (${list}) AND ${sourceEligibleSql('ir', 'ic', 'active')}
  ORDER BY ih.contact_id,label,ig.account_id`,
    )
    .all(...ids) as Array<{ contact_id: string; account_id: string; label: string }>)
    out.get(row.contact_id)?.push({
      kind: 'google-contacts',
      accountId: row.account_id,
      accountLabel: row.label,
      readOnly: true,
    });
  return out;
}

/** Google Contacts accounts whose starred list is not completely acquired, so a missing star is not confirmed. */
export function incompleteFavoriteSources(db: Db): PeopleFavoritesPage['incompleteSources'] {
  return (
    db
      .prepare(
        `SELECT a.id,COALESCE(a.label,a.account_key) label FROM source_accounts a
    JOIN source_connections c ON c.account_id=a.id AND c.enabled=1 AND c.phase='idle'
    LEFT JOIN contact_imported_group_state s ON s.account_id=a.id
    WHERE a.source='google-contacts' AND COALESCE(s.complete,0)=0 ORDER BY label,a.id`,
      )
      .all() as Array<{ id: string; label: string }>
  ).map((row) => ({ source: 'google-contacts', accountId: row.id, accountLabel: row.label }));
}

// ─── Group presentation (refresh-people-and-suggest-groups D2) ───────────────────────────────────────────────────

/**
 * Pin or archive a Group in Brief. Presentation only: a pin never favorites the members, archive never changes
 * members, level, rank or attention, and an imported Group keeps its source membership. Only local Groups archive.
 */
export function setContactGroupPresentation(db: Db, patch: ContactGroupPresentationPatch, now: number): void {
  db.transaction(() => {
    const parts = isImportedGroupId(patch.groupId) ? importedGroupParts(patch.groupId) : null;
    if (parts) {
      if (!importedGroupIdentity(db, patch.groupId)) throw new ContactGroupError('group-not-found');
      if (patch.archived !== undefined) throw new ContactGroupError('imported-group-read-only');
      if (patch.favorite === undefined) return;
      db.prepare(
        `INSERT INTO contact_group_presentation_imported(source,account_key,native_group_id,favorite,updated_at)
        VALUES(?,?,?,?,?) ON CONFLICT(source,account_key,native_group_id)
        DO UPDATE SET favorite=excluded.favorite,updated_at=excluded.updated_at`,
      ).run(parts.source, parts.accountKey, parts.nativeGroupId, Number(patch.favorite), now);
      return;
    }
    requireGroup(db, patch.groupId);
    const current = (db
      .prepare('SELECT favorite,archived FROM contact_group_presentation_local WHERE group_id=?')
      .get(patch.groupId) as { favorite: number; archived: number } | undefined) ?? { favorite: 0, archived: 0 };
    db.prepare(
      `INSERT INTO contact_group_presentation_local(group_id,favorite,archived,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(group_id) DO UPDATE SET favorite=excluded.favorite,archived=excluded.archived,updated_at=excluded.updated_at`,
    ).run(
      patch.groupId,
      patch.favorite === undefined ? current.favorite : Number(patch.favorite),
      patch.archived === undefined ? current.archived : Number(patch.archived),
      now,
    );
  }).immediate();
}

/** Decorates Groups with their pin and archive state; a missing row is unpinned and unarchived. */
function withPresentation<T extends ContactGroup>(db: Db, groups: T[]): T[] {
  if (!groups.length) return groups;
  const local = new Map(
    (
      db.prepare('SELECT group_id,favorite,archived FROM contact_group_presentation_local').all() as Array<{
        group_id: string;
        favorite: number;
        archived: number;
      }>
    ).map((row) => [row.group_id, row]),
  );
  const imported = new Set(
    (
      db
        .prepare('SELECT source,account_key,native_group_id FROM contact_group_presentation_imported WHERE favorite=1')
        .all() as Array<{ source: string; account_key: string; native_group_id: string }>
    ).map((row) => importedGroupId(row.source, row.account_key, row.native_group_id)),
  );
  return groups.map((group) =>
    isImportedGroupId(group.id)
      ? { ...group, favorite: imported.has(group.id), archived: false }
      : { ...group, favorite: local.get(group.id)?.favorite === 1, archived: local.get(group.id)?.archived === 1 },
  );
}

const PIN_PREVIEW = 5;

function presentationGeneration(db: Db): string {
  const hash = createHash('sha256');
  hash.update(groupPageGeneration(db));
  for (const row of db
    .prepare('SELECT group_id,favorite,archived FROM contact_group_presentation_local ORDER BY group_id')
    .iterate() as Iterable<Record<string, unknown>>)
    hash.update(JSON.stringify(row));
  for (const row of db
    .prepare(
      'SELECT source,account_key,native_group_id,favorite FROM contact_group_presentation_imported ORDER BY 1,2,3',
    )
    .iterate() as Iterable<Record<string, unknown>>)
    hash.update(JSON.stringify(row));
  return hash.digest('hex').slice(0, 24);
}

/** Groups pinned into Favorites: local in rank order, then imported; 50 per page with an A–Z member preview. */
export function listPinnedGroupsPage(
  db: Db,
  opts: { cursor?: string | undefined; limit?: number | undefined } = {},
): PinnedGroupsPage {
  const limit = Math.min(50, Math.max(1, opts.limit ?? 50));
  const generation = presentationGeneration(db);
  const offset = groupPageOffset(opts.cursor, generation, 'pinned');
  const localIds = (
    db
      .prepare(
        `SELECT g.id FROM contact_groups g JOIN contact_group_presentation_local p ON p.group_id=g.id AND p.favorite=1
    ORDER BY g.rank,g.id`,
      )
      .all() as Array<{ id: string }>
  ).map((row) => row.id);
  const importedIds = (
    db
      .prepare(
        `SELECT p.source,p.account_key,p.native_group_id FROM contact_group_presentation_imported p
    JOIN contact_imported_groups g ON g.source=p.source AND g.account_key=p.account_key AND g.native_group_id=p.native_group_id AND g.is_favorite=0
    JOIN source_connections c ON c.account_id=g.account_id AND c.phase='idle'
    WHERE p.favorite=1 ORDER BY p.source,p.account_key,g.name COLLATE NOCASE,p.native_group_id`,
      )
      .all() as Array<{ source: string; account_key: string; native_group_id: string }>
  ).map((row) => importedGroupId(row.source, row.account_key, row.native_group_id));
  const ids = [...localIds, ...importedIds];
  if (offset > ids.length) throw new ContactGroupError('groups-changed');
  const page = ids.slice(offset, offset + limit);
  const groups: PinnedContactGroup[] = [];
  for (const id of page) {
    const group = isImportedGroupId(id) ? importedGroupById(db, id) : localGroupById(db, id);
    if (!group) continue;
    const [decorated] = withPresentation(db, [group]);
    groups.push({ ...decorated!, preview: groupPreview(db, id) });
  }
  const next = offset + page.length;
  return {
    groups,
    total: ids.length,
    nextCursor: next < ids.length ? groupPageCursor(next, generation, 'pinned') : null,
  };
}

function localGroupById(db: Db, id: string): ContactGroup | null {
  const row = stmt(db, 'SELECT id,name,rank,level FROM contact_groups WHERE id=?').get(id) as
    { id: string; name: string; rank: number; level: ContactLevel } | undefined;
  if (!row) return null;
  const memberCount = stmt(
    db,
    `SELECT count(DISTINCT h.contact_id) FROM contact_group_members m
    JOIN contact_identity_holders h ON h.identity_kind='local' AND h.identity_value=m.local_id
    JOIN contacts member ON member.id=h.contact_id WHERE m.group_id=? AND NOT ${contactHiddenSql('member')}`,
  )
    .pluck()
    .get(id) as number;
  return { ...row, memberCount, relationships: groupRelationships(db, id) };
}

/** The first visible members A–Z, bounded. */
function groupPreview(db: Db, id: string): Array<{ id: string; displayName: string }> {
  const memberIds = isImportedGroupId(id)
    ? importedContactIdsOfGroup(db, id)
    : (stmt(db, GROUP_MEMBERS_SQL).all(id) as Array<{ contact_id: string }>).map((row) => row.contact_id);
  if (!memberIds.length) return [];
  return (
    db
      .prepare(
        `SELECT c.id,c.display_name FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?)) AND NOT ${contactHiddenSql('c')}
    ORDER BY c.display_name COLLATE NOCASE,c.id LIMIT ?`,
      )
      .all(JSON.stringify(memberIds), PIN_PREVIEW) as Array<{ id: string; display_name: string }>
  ).map((row) => ({ id: row.id, displayName: row.display_name }));
}

/** Each Contact's effective level and where it came from. */
export function effectiveLevelOf(
  db: Db,
  ids: readonly string[],
): Map<string, { level: ContactLevel; source: LevelSource }> {
  return new Map([...levelChain(db, ids, true)].map(([id, { level, source }]) => [id, { level, source }]));
}

/**
 * The attention a Contact follows once it is known (REV-02): the same chain as
 * `effectiveLevelOf` with the Unknown contacts default skipped, so its override,
 * Favorites, most attentive Group, then Services or Everyone else. Name review
 * previews it; recognition writes nothing to reach it.
 */
export function knownInheritanceOf(db: Db, contactId: string): { level: AttentionLevel; source: LevelSource } {
  const value = levelChain(db, [contactId], false).get(contactId)!;
  return { level: attentionOfLevel(value.level), source: value.source };
}

type ChainLevel = { level: ContactLevel; source: LevelSource };
/** `inherited` is set only beside a personal override; otherwise the value is itself the inherited one. */
function levelChain(
  db: Db,
  ids: readonly string[],
  unknownDefault: boolean,
): Map<string, ChainLevel & { inherited?: ChainLevel; chain: ChainLevel[] }> {
  const out = new Map<string, ChainLevel & { inherited?: ChainLevel; chain: ChainLevel[] }>();
  if (!ids.length) return out;
  const defaults = priorityDefaults(db);
  const recognition = unknownDefault ? contactRecognitionOf(db, ids) : null;
  const groups = groupsOfContacts(db, ids);
  const kinds = new Map(
    (
      db
        .prepare(
          `SELECT c.id,${contactKindSql('c', db)} kind FROM contacts c WHERE c.id IN (${ids.map(() => '?').join(',')})`,
        )
        .all(...ids) as Array<{ id: string; kind: 'person' | 'service' }>
    ).map((r) => [r.id, r.kind]),
  );
  const favorites = new Set(
    (
      db
        .prepare(
          `SELECT c.id FROM contacts c WHERE c.id IN (${ids.map(() => '?').join(',')}) AND ${contactFavoriteSql('c.id')}`,
        )
        .all(...ids) as { id: string }[]
    ).map((r) => r.id),
  );
  // profileOfContact picks the oldest non-null override across folded local
  // profiles. Read that choice for the whole page before assigning levels.
  const overrides = new Map<string, AttentionLevel>();
  const rows = db
    .prepare(
      `SELECT h.contact_id,p.attention_override FROM contact_identity_holders h
  JOIN contact_profiles p ON p.local_id=h.identity_value
  WHERE h.identity_kind='local' AND h.contact_id IN (${ids.map(() => '?').join(',')})
   AND p.attention_override IS NOT NULL
  ORDER BY h.contact_id,p.created_at,p.local_id`,
    )
    .all(...ids) as Array<{ contact_id: string; attention_override: AttentionLevel }>;
  for (const row of rows) if (!overrides.has(row.contact_id)) overrides.set(row.contact_id, row.attention_override);
  for (const id of ids) {
    const explicit = overrides.get(id);
    const ranked = (groups.get(id) ?? [])
      .slice()
      .sort(
        (a, b) =>
          CONTACT_LEVELS.indexOf(a.level) - CONTACT_LEVELS.indexOf(b.level) ||
          a.rank - b.rank ||
          a.id.localeCompare(b.id),
      );
    // Every source that applies, in precedence order. The first one is what the Contact follows without a personal
    // override, which is what Reset gives. Services or Everyone else applies only when nothing else does.
    const chain: ChainLevel[] = [];
    if (recognition && recognition.get(id)?.status !== 'known')
      chain.push({ level: defaults.unknown!, source: { kind: 'unknown' } });
    if (favorites.has(id)) chain.push({ level: defaults.favorites, source: { kind: 'favorites' } });
    for (const group of ranked)
      chain.push({
        level: group.level,
        source: { kind: 'group', groupId: group.id, name: group.name, rank: group.rank },
      });
    if (!chain.length)
      chain.push(
        kinds.get(id) === 'service'
          ? { level: defaults.services, source: { kind: 'services' } }
          : { level: defaults.everyone, source: { kind: 'everyone' } },
      );
    const inherited = chain[0]!;
    out.set(
      id,
      explicit
        ? { level: levelOfAttention(explicit), source: { kind: 'personal' }, inherited, chain }
        : { ...inherited, chain },
    );
  }
  return out;
}

export function contactAttentionOf(db: Db, ids: readonly string[]): Map<string, ContactAttention> {
  return new Map(
    [...levelChain(db, ids, true)].map(([id, value]) => {
      const inherited = value.inherited ?? value;
      return [
        id,
        {
          level: attentionOfLevel(value.level),
          explicit: value.source.kind === 'personal',
          source: value.source,
          inherited: { level: attentionOfLevel(inherited.level), source: inherited.source },
        },
      ];
    }),
  );
}

/**
 * Every source that applies to one Contact's level, in precedence order, from the same chain that decides the
 * effective level (restructure-people-three-tabs D6). Null when the Contact does not exist.
 */
export function contactAttentionSources(db: Db, requestedId: string): AttentionSources | null {
  if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(requestedId)) return null;
  const value = levelChain(db, [requestedId], true).get(requestedId)!;
  const personal = value.source.kind === 'personal';
  const rows: AttentionSourceRow[] = [
    ...(personal ? [{ level: value.level, source: value.source }] : []),
    ...value.chain,
  ].map((row, index) => ({ source: row.source, level: attentionOfLevel(row.level), decides: index === 0 }));
  const kind = rows[0]!.source.kind;
  return {
    contactId: requestedId,
    level: rows[0]!.level,
    afterReset: attentionOfLevel(value.chain[0]!.level),
    rows,
    rule:
      rows.length > 1 && (kind === 'personal' || kind === 'unknown' || kind === 'favorites' || kind === 'group')
        ? kind
        : null,
  };
}

/**
 * A shared identity's level: the strongest effective level among its holders.
 */
export function identityLevel(db: Db, identity: IdentityKey): ContactLevel {
  const holders = (
    stmt(db, 'SELECT contact_id FROM contact_identity_holders WHERE identity_kind=? AND identity_value=?').all(
      identity.kind,
      identity.value,
    ) as { contact_id: string }[]
  ).map((r) => r.contact_id);
  const levels = effectiveLevelOf(db, holders);
  return (
    [...levels.values()].map((l) => l.level).sort((a, b) => CONTACT_LEVELS.indexOf(a) - CONTACT_LEVELS.indexOf(b))[0] ??
    priorityDefaults(db).unknown!
  );
}

export function createGroup(db: Db, name: string, now: number, level: ContactLevel = 'usual'): ContactGroup {
  const valid = validGroupName(name);
  const id = randomUUID();
  db.transaction(() => {
    if (stmt(db, 'SELECT 1 FROM contact_groups WHERE name_key=?').get(groupNameKey(valid)))
      throw new ContactGroupError('name-taken');
    const rank = (stmt(db, 'SELECT COALESCE(max(rank)+1,0) next FROM contact_groups').get() as { next: number }).next;
    stmt(db, 'INSERT INTO contact_groups(id,name,name_key,rank,level,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(
      id,
      valid,
      groupNameKey(valid),
      rank,
      validLevel(level),
      now,
      now,
    );
  }).immediate();
  return { ...requireGroup(db, id), memberCount: 0, relationships: [] };
}

export function renameGroup(db: Db, id: string, name: string, now: number): void {
  const valid = validGroupName(name);
  db.transaction(() => {
    requireGroup(db, id);
    const taken = stmt(db, 'SELECT id FROM contact_groups WHERE name_key=?').get(groupNameKey(valid)) as
      { id: string } | undefined;
    if (taken && taken.id !== id) throw new ContactGroupError('name-taken');
    stmt(db, 'UPDATE contact_groups SET name=?,name_key=?,updated_at=? WHERE id=?').run(
      valid,
      groupNameKey(valid),
      now,
      id,
    );
  }).immediate();
}

/** Delete a group and its memberships only; the Contacts and everything else about them stay. */
export function deleteGroup(db: Db, id: string): void {
  db.transaction(() => {
    requireGroup(db, id);
    stmt(db, 'DELETE FROM contact_groups WHERE id=?').run(id);
    rewriteRanks(
      db,
      (stmt(db, 'SELECT id FROM contact_groups ORDER BY rank,id').all() as { id: string }[]).map((r) => r.id),
    );
  }).immediate();
}

function rewriteRanks(db: Db, ids: readonly string[]): void {
  const write = stmt(db, 'UPDATE contact_groups SET rank=? WHERE id=?');
  ids.forEach((id, rank) => write.run(rank, id));
}

/** Put the groups in this order: every group, each once. */
export function reorderGroups(db: Db, ids: readonly string[], now: number): void {
  if (ids.some((id) => isImportedGroupId(id) && importedGroupIdentity(db, id)))
    throw new ContactGroupError('imported-group-read-only');
  db.transaction(() => {
    const current = (stmt(db, 'SELECT id FROM contact_groups ORDER BY rank,id').all() as { id: string }[]).map(
      (r) => r.id,
    );
    if (ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every((id) => current.includes(id)))
      throw new ContactGroupError('order-mismatch');
    rewriteRanks(db, ids);
    stmt(db, `UPDATE contact_groups SET updated_at=? WHERE id IN (${ids.map(() => '?').join(',')})`).run(now, ...ids);
  }).immediate();
}

/** Move one group up (-1) or down (+1) a rank: the keyboard's way to reorder. */
export function moveGroup(db: Db, id: string, delta: -1 | 1, now: number): void {
  if (isImportedGroupId(id) && importedGroupIdentity(db, id)) throw new ContactGroupError('imported-group-read-only');
  const ids = (stmt(db, 'SELECT id FROM contact_groups ORDER BY rank,id').all() as { id: string }[]).map((r) => r.id);
  const at = ids.indexOf(id);
  if (at < 0) throw new ContactGroupError('group-not-found');
  const to = at + delta;
  if (to < 0 || to >= ids.length) return;
  [ids[at], ids[to]] = [ids[to]!, ids[at]!];
  reorderGroups(db, ids, now);
}

export function setGroupLevel(db: Db, id: string, level: ContactLevel, now: number): void {
  const imported = isImportedGroupId(id) ? importedGroupIdentity(db, id) : undefined;
  if (imported) {
    const attention = validLevel(level) === 'forward' ? 'always' : level === 'quiet' ? 'never' : 'priorities';
    db.prepare(
      `INSERT INTO contact_imported_group_settings(source,account_key,native_group_id,attention,updated_at)
      VALUES(?,?,?,?,?) ON CONFLICT(source,account_key,native_group_id) DO UPDATE SET
      attention=excluded.attention,updated_at=excluded.updated_at`,
    ).run(imported.source, imported.accountKey, imported.nativeGroupId, attention, now);
    return;
  }
  db.transaction(() => {
    requireGroup(db, id);
    stmt(db, 'UPDATE contact_groups SET level=?,updated_at=? WHERE id=?').run(validLevel(level), now, id);
  }).immediate();
}

/** The levels of Everyone else and Services, the two built-in rows below every group. */
export function setDefaultLevels(
  db: Db,
  patch: {
    everyone?: ContactLevel | undefined;
    services?: ContactLevel | undefined;
    favorites?: ContactLevel | undefined;
    unknown?: ContactLevel | undefined;
  },
  now: number,
): void {
  db.transaction(() => {
    if (patch.everyone !== undefined)
      stmt(db, 'UPDATE contact_priority_defaults SET everyone_level=?,updated_at=? WHERE id=1').run(
        validLevel(patch.everyone),
        now,
      );
    if (patch.services !== undefined)
      stmt(db, 'UPDATE contact_priority_defaults SET services_level=?,updated_at=? WHERE id=1').run(
        validLevel(patch.services),
        now,
      );
    if (patch.favorites !== undefined)
      stmt(db, 'UPDATE contact_priority_defaults SET favorites_attention=?,updated_at=? WHERE id=1').run(
        attentionOfLevel(validLevel(patch.favorites)),
        now,
      );
    if (patch.unknown !== undefined)
      stmt(db, 'UPDATE contact_priority_defaults SET unknown_attention=?,updated_at=? WHERE id=1').run(
        attentionOfLevel(validLevel(patch.unknown)),
        now,
      );
  }).immediate();
}

/** Add a Contact to a group, giving it a profile if it has none. Call inside or outside a transaction. */
export function addToGroup(db: Db, groupId: string, requestedId: string, now: number): void {
  db.transaction(() => {
    requireGroup(db, groupId);
    const localId = ensureProfile(db, requestedId, now);
    stmt(db, 'INSERT OR IGNORE INTO contact_group_members(group_id,local_id,added_at) VALUES(?,?,?)').run(
      groupId,
      localId,
      now,
    );
  }).immediate();
}

/** Take a Contact out of a group, whichever of its profiles holds the membership. */
export function removeFromGroup(db: Db, groupId: string, requestedId: string): void {
  const contactId = resolveContactId(db, requestedId);
  db.transaction(() => {
    requireGroup(db, groupId);
    const remove = stmt(db, 'DELETE FROM contact_group_members WHERE group_id=? AND local_id=?');
    for (const localId of localIdsOfContact(db, contactId)) remove.run(groupId, localId);
  }).immediate();
}

/** The group a name means, ignoring case and spacing, or null. */
/** Complete lightweight names for internal lookup and MCP guidance, separate from the UI page. */
export function allContactGroupNames(db: Db): string[] {
  const local = (stmt(db, 'SELECT name FROM contact_groups ORDER BY rank,id').all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
  return [...local, ...importedGroupNames(db).map((group) => group.name)];
}

export function allContactGroupSummaries(db: Db): Array<{ name: string; level: ContactLevel; memberCount: number }> {
  const local = stmt(
    db,
    `SELECT g.name,g.level,count(DISTINCT CASE WHEN member.id IS NOT NULL AND NOT ${contactHiddenSql('member')} THEN h.contact_id END) member_count
    FROM contact_groups g LEFT JOIN contact_group_members m ON m.group_id=g.id
    LEFT JOIN contact_identity_holders h ON h.identity_kind='local' AND h.identity_value=m.local_id
    LEFT JOIN contacts member ON member.id=h.contact_id
    GROUP BY g.id ORDER BY g.rank,g.id`,
  ).all() as Array<{ name: string; level: ContactLevel; member_count: number }>;
  return [
    ...local.map((row) => ({ name: row.name, level: row.level, memberCount: row.member_count })),
    ...importedGroupSummaries(db),
  ];
}

export function groupByName(db: Db, name: string): { id: string; name: string } | null {
  return (
    (stmt(db, 'SELECT id,name FROM contact_groups WHERE name_key=?').get(groupNameKey(name)) as
      { id: string; name: string } | undefined) ?? null
  );
}

export function groupScopeName(group: ContactGroup): string {
  return group.scopeName ?? group.name;
}

export function resolveContactGroup(db: Db, name: string, localId?: string): ContactGroup {
  const localQualified = /^Brief \/ (.*) \[local:([^\]]+)\]$/.exec(name);
  if (!localId && localQualified) {
    const row = stmt(db, 'SELECT name FROM contact_groups WHERE id=?').get(localQualified[2]) as
      { name: string } | undefined;
    if (row && row.name === localQualified[1]) return resolveContactGroup(db, row.name, localQualified[2]);
  }
  const qualifiedId = /^.* \[(imported:[^\]]+)\]$/.exec(name)?.[1];
  if (qualifiedId) {
    const group = importedGroupById(db, qualifiedId);
    if (group && groupScopeName(group) === name) return group;
  }
  const key = groupNameKey(name);
  const local = localId
    ? { id: localId }
    : (stmt(db, 'SELECT id FROM contact_groups WHERE name_key=?').get(key) as { id: string } | undefined);
  const imported = localId ? [] : importedGroupNames(db).filter((group) => groupNameKey(group.name) === key);
  const choices = [...(local ? [local.id] : []), ...imported.map((group) => group.id)];
  if (choices.length > 1)
    throw new ContactGroupError('ambiguous-group-name', [
      ...(local ? [`Brief / ${name} [local:${local.id}]`] : []),
      ...imported.slice(0, 49).map((group) => `${group.name} [${group.id}]`),
    ]);
  if (!choices.length) throw new ContactGroupError('group-not-found');
  if (imported.length) return importedGroupById(db, imported[0]!.id)!;
  const row = stmt(db, 'SELECT id,name,rank,level FROM contact_groups WHERE id=?').get(local!.id) as {
    id: string;
    name: string;
    rank: number;
    level: ContactLevel;
  };
  const memberCount = (
    stmt(
      db,
      `SELECT count(DISTINCT h.contact_id) n FROM contact_group_members m
    JOIN contact_identity_holders h ON h.identity_kind='local' AND h.identity_value=m.local_id
    JOIN contacts member ON member.id=h.contact_id WHERE m.group_id=? AND NOT ${contactHiddenSql('member')}`,
    ).get(row.id) as { n: number }
  ).n;
  return { ...row, memberCount, relationships: groupRelationships(db, row.id) };
}

/**
 * The Contacts a people scope names (add-contact-management): members of a
 * group, Contacts with a relationship, or both. Read fresh each time, so a
 * paged listing counts a member added between pages from the next page on.
 */
export function contactIdsOfPeopleScope(
  db: Db,
  scope: { group?: string | undefined; relationship?: string | undefined },
): string[] {
  let ids: Set<string> | null = null;
  if (scope.group !== undefined) {
    let group: ContactGroup | null = null;
    try {
      group = resolveContactGroup(db, scope.group);
    } catch (error) {
      if (!(error instanceof ContactGroupError) || error.code !== 'group-not-found') throw error;
    }
    ids = new Set(
      group
        ? group.origin === 'imported'
          ? importedContactIdsOfGroup(db, group.id)
          : (stmt(db, GROUP_MEMBERS_SQL).all(group.id) as { contact_id: string }[]).map((r) => r.contact_id)
        : [],
    );
  }
  if (scope.relationship !== undefined) {
    const word = scope.relationship.trim();
    const kind = relationshipKindOf(word);
    const related = new Set(
      (
        stmt(
          db,
          `SELECT DISTINCT h.contact_id FROM contact_profiles p JOIN contact_identity_holders h ON h.identity_kind='local' AND h.identity_value=p.local_id
   WHERE p.relationship IS NOT NULL AND (lower(p.relationship)=lower(?) OR (?<>'other' AND p.relationship_kind=?))`,
        ).all(word, kind, kind) as { contact_id: string }[]
      ).map((r) => r.contact_id),
    );
    ids = ids ? new Set([...ids].filter((id) => related.has(id))) : related;
  }
  return [...(ids ?? [])].sort();
}

/** Groups rules totals and exceptions use the same visible Contact set as member pages. */
export function attentionGroups(db: Db, opts: GroupPageOptions = {}): AttentionGroupsView {
  const firstPage = !opts.cursor;
  const pageLimit = Math.min(50, Math.max(1, opts.limit ?? 50));
  const defaults = priorityDefaults(db);
  const builtins = [
    { id: 'favorites', name: 'Favorites', level: defaults.favorites },
    { id: 'services', name: 'Services', level: defaults.services },
    { id: 'everyone', name: 'Everyone else', level: defaults.everyone },
    { id: 'unknown', name: 'Unknown', level: defaults.unknown },
  ];
  if (firstPage && pageLimit < builtins.length) throw new ContactGroupError('group-limit-too-small');
  const view = listGroups(db, { ...opts, limit: pageLimit - (firstPage ? builtins.length : 0), scope: 'attention' }),
    kind = contactKindSql('c', db);
  const rows = [...(firstPage ? builtins.slice(0, 1) : []), ...view.groups, ...(firstPage ? builtins.slice(1) : [])];
  // Materialize each visible Contact's effective level once. Group membership is
  // distinct per (Group, Contact), while one Contact may appear in many Groups.
  const counted = db
    .prepare(
      `WITH selected_local AS (SELECT value id FROM json_each(@local)),
  selected_imported AS (SELECT json_extract(value,'$.id') id,
    json_extract(value,'$.accountId') account_id,
    json_extract(value,'$.nativeGroupId') native_group_id,
    json_extract(value,'$.level') level FROM json_each(@imported)),
  visible AS MATERIALIZED (
   SELECT c.id,${kind} kind,${effectiveLevelSql('c', kind, db)} level,${contactFavoriteSql('c.id')} favorite,
     CASE WHEN NOT ${CONTACT_STATUS_KNOWN_SQL(db, 'c')} THEN 1 ELSE 0 END unknown
   FROM contacts c WHERE NOT ${contactHiddenSql('c')}
  ), memberships AS (
   SELECT 'favorites' rule_id,v.id contact_id,v.level FROM visible v WHERE v.favorite
   UNION ALL
   SELECT DISTINCT gm.group_id rule_id,v.id contact_id,v.level FROM visible v
    JOIN contact_identity_holders h ON h.contact_id=v.id AND h.identity_kind='local'
    JOIN contact_group_members gm ON gm.local_id=h.identity_value
    JOIN selected_local sl ON sl.id=gm.group_id
   UNION ALL
   SELECT DISTINCT si.id rule_id,v.id contact_id,v.level FROM visible v
    JOIN contact_identity_holders ih ON ih.contact_id=v.id AND ih.identity_kind='card'
    JOIN contact_source_cards card ON card.record_id=ih.identity_value
    JOIN source_records ir ON ir.id=card.record_id AND ir.revision=card.source_revision
    JOIN source_connections ic ON ic.account_id=ir.account_id
    JOIN contact_imported_group_members im ON im.account_id=ir.account_id AND im.native_contact_key=ir.native_key
    JOIN selected_imported si ON si.account_id=im.account_id AND si.native_group_id=im.native_group_id
    WHERE ic.phase='idle' AND ${sourceEligibleSql('ir', 'ic', 'active', db)}
   UNION ALL
   SELECT 'services' rule_id,v.id contact_id,v.level FROM visible v WHERE v.kind='service'
   UNION ALL
   SELECT 'unknown' rule_id,v.id contact_id,v.level FROM visible v WHERE v.unknown=1
   UNION ALL
   SELECT 'everyone' rule_id,v.id contact_id,v.level FROM visible v WHERE v.kind='person' AND v.unknown=0 AND NOT v.favorite
    AND NOT EXISTS(SELECT 1 FROM contact_identity_holders h JOIN contact_group_members gm ON gm.local_id=h.identity_value
     WHERE h.contact_id=v.id AND h.identity_kind='local') AND NOT ${importedMemberSql('v.id')}
  ), rules AS (
   SELECT 'favorites' id,@favorites level UNION ALL SELECT g.id,g.level FROM contact_groups g JOIN selected_local sl ON sl.id=g.id
   UNION ALL SELECT id,level FROM selected_imported
   UNION ALL SELECT 'services' id,@services level UNION ALL SELECT 'everyone' id,@everyone level
   UNION ALL SELECT 'unknown' id,@unknown level
  )
  SELECT m.rule_id,count(*) count,coalesce(sum(m.level<>r.level),0) exceptions
  FROM memberships m JOIN rules r ON r.id=m.rule_id GROUP BY m.rule_id`,
    )
    .all({
      favorites: view.defaults.favorites,
      services: view.defaults.services,
      everyone: view.defaults.everyone,
      unknown: view.defaults.unknown,
      local: JSON.stringify(view.groups.filter((group) => group.origin !== 'imported').map((group) => group.id)),
      imported: JSON.stringify(
        view.groups
          .filter((group): group is ImportedContactGroup => group.origin === 'imported')
          .map((group) => ({
            id: group.id,
            accountId: group.accountId,
            nativeGroupId: group.nativeGroupId,
            level: group.level,
          })),
      ),
    }) as Array<{ rule_id: string; count: number; exceptions: number }>;
  const totals = new Map(counted.map(({ rule_id, ...value }) => [rule_id, value]));
  // The board's column counts: every visible Contact once, by effective level (first page only).
  const levelTotals: Record<AttentionLevel, number> = { always: 0, priorities: 0, never: 0 };
  if (firstPage)
    for (const row of db
      .prepare(
        `SELECT ${effectiveLevelSql('c', kind, db)} level,count(*) count FROM contacts c
   WHERE NOT ${contactHiddenSql('c')} GROUP BY 1`,
      )
      .all() as Array<{ level: ContactLevel; count: number }>)
      levelTotals[attentionOfLevel(row.level)] = row.count;
  const importedById = new Map(
    view.groups
      .filter((group): group is ImportedContactGroup => group.origin === 'imported')
      .map((group) => [group.id, group]),
  );
  return {
    view,
    nextCursor: view.nextCursor ?? null,
    ...(firstPage ? { levelTotals } : {}),
    rows: rows.map((row) => {
      const imported = importedById.get(row.id);
      return {
        id: row.id,
        name: row.name,
        level: attentionOfLevel(row.level),
        ...(totals.get(row.id) ?? { count: 0, exceptions: 0 }),
        ...('rank' in row ? { origin: imported ? ('imported' as const) : ('local' as const) } : {}),
        ...(imported
          ? {
              scopeName: imported.scopeName,
              source: imported.source,
              accountKey: imported.accountKey,
              readOnly: imported.readOnly,
              memberTotal: imported.memberTotal,
              unresolvedCount: imported.unresolvedCount,
              incomplete: imported.incomplete,
            }
          : {}),
      };
    }),
  };
}
/** Fixed built-in membership or a bound named Group. */
export function attentionGroupScope(id: string, kind: string, db: Db): { sql: string; params: string[] } {
  if (isImportedGroupId(id)) {
    const parts = id.split(':');
    if (parts.length !== 4) return { sql: '0', params: [] };
    try {
      const [source, accountKey, nativeGroupId] = parts.slice(1).map(decodeURIComponent);
      if (!source || !accountKey || !nativeGroupId) return { sql: '0', params: [] };
      return {
        sql: `EXISTS(SELECT 1 FROM contact_imported_groups ig
          JOIN contact_imported_group_members im ON im.account_id=ig.account_id AND im.native_group_id=ig.native_group_id
          JOIN source_records ir ON ir.account_id=im.account_id AND ir.native_key=im.native_contact_key
          JOIN source_connections ic ON ic.account_id=ir.account_id
          JOIN contact_source_cards card ON card.record_id=ir.id AND card.source_revision=ir.revision
          JOIN contact_identity_holders ih ON ih.identity_kind='card' AND ih.identity_value=card.record_id
          WHERE ih.contact_id=c.id AND ig.source=? AND ig.account_key=? AND ig.native_group_id=? AND ig.is_favorite=0
            AND ${sourceEligibleSql('ir', 'ic', 'active')})`,
        params: [source, accountKey, nativeGroupId],
      };
    } catch {
      return { sql: '0', params: [] };
    }
  }
  if (id === 'favorites') return { sql: contactFavoriteSql('c.id'), params: [] };
  if (id === 'services') return { sql: `${kind}='service'`, params: [] };
  if (id === 'unknown') return { sql: `NOT ${CONTACT_STATUS_KNOWN_SQL(db, 'c')}`, params: [] };
  if (id === 'everyone')
    return {
      sql: `${kind}='person' AND ${CONTACT_STATUS_KNOWN_SQL(db, 'c')} AND NOT ${contactFavoriteSql('c.id')} AND NOT EXISTS(SELECT 1 FROM contact_identity_holders h JOIN contact_group_members gm ON gm.local_id=h.identity_value WHERE h.contact_id=c.id AND h.identity_kind='local') AND NOT ${importedMemberSql('c.id')}`,
      params: [],
    };
  return { sql: `c.id IN (${GROUP_MEMBERS_SQL})`, params: [id] };
}

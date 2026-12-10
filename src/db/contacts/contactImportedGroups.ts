import { createHash } from 'node:crypto';
import type { ImportedGroupSnapshot } from '../../shared/web/contactRecognition';
import type { ContactGroupRef, ContactLevel, ImportedContactGroup } from '../../shared/web/contactManagement';
import type { Db } from '../index';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { contactHiddenSql } from './contactProfiles';

type AccountFence = {
  source: string;
  account_key: string;
  enabled: number;
  generation: number;
  phase: string;
};

function validFact(fact: ImportedGroupSnapshot['groups'][number], seen: Set<string>): boolean {
  if (!fact || typeof fact !== 'object' || Array.isArray(fact)) return false;
  if (typeof fact.nativeGroupId !== 'string' || !fact.nativeGroupId || seen.has(fact.nativeGroupId)) return false;
  seen.add(fact.nativeGroupId);
  if (typeof fact.name !== 'string' || !fact.name.trim()) return false;
  if (typeof fact.isFavorite !== 'boolean' || typeof fact.membersComplete !== 'boolean') return false;
  if (fact.memberTotal !== null && (!Number.isSafeInteger(fact.memberTotal) || fact.memberTotal < 0)) return false;
  if (!Array.isArray(fact.nativeMemberCardKeys)) return false;
  const keys = new Set<string>();
  for (const key of fact.nativeMemberCardKeys) {
    if (typeof key !== 'string' || !key || keys.has(key)) return false;
    keys.add(key);
  }
  if (fact.membersComplete && (fact.memberTotal === null || keys.size !== fact.memberTotal)) return false;
  return true;
}

/** A complete provider scope replaces source facts; an incomplete scope only lowers coverage. */
export function publishImportedGroupSnapshot(db: Db, snapshot: ImportedGroupSnapshot): boolean {
  if (
    (snapshot.source !== 'apple-contacts' && snapshot.source !== 'google-contacts') ||
    typeof snapshot.accountId !== 'string' ||
    !snapshot.accountId ||
    typeof snapshot.accountKey !== 'string' ||
    !snapshot.accountKey ||
    typeof snapshot.generation !== 'string' ||
    !snapshot.generation ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.groups)
  )
    return false;
  if (snapshot.complete) {
    const seen = new Set<string>();
    for (const fact of snapshot.groups) if (!validFact(fact, seen)) return false;
  }
  return db
    .transaction(() => {
      const account = db
        .prepare(
          `SELECT a.source,a.account_key,c.enabled,c.generation,c.phase
      FROM source_accounts a JOIN source_connections c ON c.account_id=a.id WHERE a.id=?`,
        )
        .get(snapshot.accountId) as AccountFence | undefined;
      if (
        !account ||
        account.source !== snapshot.source ||
        account.account_key !== snapshot.accountKey ||
        account.enabled !== 1 ||
        account.phase !== 'idle' ||
        String(account.generation) !== snapshot.generation
      )
        return false;

      db.prepare(
        `INSERT INTO contact_imported_group_state(account_id,generation,complete,acquired_at)
      VALUES(?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET
      generation=excluded.generation,complete=excluded.complete,acquired_at=excluded.acquired_at`,
      ).run(snapshot.accountId, snapshot.generation, Number(snapshot.complete), Date.now());
      if (!snapshot.complete) return false;

      db.prepare('DELETE FROM contact_imported_groups WHERE account_id=?').run(snapshot.accountId);
      const insertGroup = db.prepare(`INSERT INTO contact_imported_groups
      (account_id,native_group_id,source,account_key,name,member_total,complete,generation,is_favorite)
      VALUES(?,?,?,?,?,?,?,?,?)`);
      const insertMember = db.prepare(`INSERT INTO contact_imported_group_members
      (account_id,native_group_id,native_contact_key) VALUES(?,?,?)`);
      for (const fact of snapshot.groups) {
        insertGroup.run(
          snapshot.accountId,
          fact.nativeGroupId,
          snapshot.source,
          snapshot.accountKey,
          fact.name,
          fact.memberTotal,
          Number(fact.membersComplete),
          snapshot.generation,
          Number(fact.isFavorite),
        );
        for (const key of fact.nativeMemberCardKeys) insertMember.run(snapshot.accountId, fact.nativeGroupId, key);
      }
      return true;
    })
    .immediate();
}

/**
 * The held group facts of 1 account, in the form that `publishImportedGroupSnapshot` takes. A source that removes a
 * group only on its own evidence (iCloud Contacts) merges a read into these facts and publishes the result whole.
 */
export function importedGroupFacts(db: Db, accountId: string): ImportedGroupSnapshot['groups'] {
  const members = new Map<string, string[]>();
  for (const row of db
    .prepare(
      `SELECT native_group_id,native_contact_key FROM contact_imported_group_members
      WHERE account_id=? ORDER BY native_group_id,native_contact_key`,
    )
    .iterate(accountId) as IterableIterator<{ native_group_id: string; native_contact_key: string }>) {
    const keys = members.get(row.native_group_id) ?? [];
    keys.push(row.native_contact_key);
    members.set(row.native_group_id, keys);
  }
  const groups = db
    .prepare(
      `SELECT native_group_id,name,member_total,complete,is_favorite FROM contact_imported_groups
      WHERE account_id=? ORDER BY native_group_id`,
    )
    .all(accountId) as Array<{
    native_group_id: string;
    name: string;
    member_total: number | null;
    complete: number;
    is_favorite: number;
  }>;
  return groups.map((group) => ({
    nativeGroupId: group.native_group_id,
    name: group.name,
    nativeMemberCardKeys: members.get(group.native_group_id) ?? [],
    memberTotal: group.member_total,
    membersComplete: group.complete === 1,
    isFavorite: group.is_favorite === 1,
  }));
}

/** Stable account signature for committed group facts and coverage, excluding acquisition time. */
export function contactImportedGroupSignature(db: Db, accountId: string): string {
  const hash = createHash('sha256');
  const state = db
    .prepare('SELECT generation,complete FROM contact_imported_group_state WHERE account_id=?')
    .get(accountId);
  hash.update(JSON.stringify(state ?? null));
  for (const [label, sql] of [
    [
      'groups',
      `SELECT native_group_id,source,account_key,name,member_total,complete,generation,is_favorite
      FROM contact_imported_groups WHERE account_id=? ORDER BY native_group_id`,
    ],
    [
      'members',
      `SELECT native_group_id,native_contact_key FROM contact_imported_group_members
      WHERE account_id=? ORDER BY native_group_id,native_contact_key`,
    ],
  ] as const) {
    hash.update(label);
    for (const row of db.prepare(sql).iterate(accountId)) hash.update(JSON.stringify(row)).update('\n');
  }
  return hash.digest('base64url');
}

export interface GoogleGroupCardMembershipPage {
  cards: Array<{ nativeKey: string; groupIds: string[] }>;
  nextCardKey: string | null;
}

/** Read only held, live native cards in bounded key order for group reconciliation. */
export function readGoogleGroupCardMembershipPage(
  db: Db,
  accountId: string,
  afterCardKey = '',
): GoogleGroupCardMembershipPage {
  const rows = db
    .prepare(
      `SELECT c.native_key, c.payload_json FROM google_contacts_cards c
    JOIN source_records r ON r.id=c.record_id AND r.account_id=c.account_id
    WHERE c.account_id=? AND c.native_key>? AND r.state='live'
    ORDER BY c.native_key LIMIT 500`,
    )
    .all(accountId, afterCardKey) as Array<{ native_key: string; payload_json: string }>;
  const cards = rows.map(({ native_key, payload_json }) => {
    const payload: unknown = JSON.parse(payload_json);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      throw Error('invalid-google-card-memberships');
    const fields = (payload as Record<string, unknown>).fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw Error('invalid-google-card-memberships');
    const memberships = (fields as Record<string, unknown>).memberships;
    if (memberships !== undefined && !Array.isArray(memberships)) throw Error('invalid-google-card-memberships');
    const groupIds = new Set<string>();
    for (const membership of memberships ?? []) {
      if (!membership || typeof membership !== 'object' || Array.isArray(membership))
        throw Error('invalid-google-card-memberships');
      const native = (membership as Record<string, unknown>).contactGroupMembership;
      if (native === undefined) continue;
      if (!native || typeof native !== 'object' || Array.isArray(native))
        throw Error('invalid-google-card-memberships');
      const id = (native as Record<string, unknown>).contactGroupResourceName;
      if (typeof id !== 'string' || !/^contactGroups\/[^/]+$/.test(id)) throw Error('invalid-google-card-memberships');
      groupIds.add(id);
    }
    return { nativeKey: native_key, groupIds: [...groupIds] };
  });
  return { cards, nextCardKey: rows.length === 500 ? rows[rows.length - 1]!.native_key : null };
}

export function importedGroupId(source: string, accountKey: string, nativeGroupId: string): string {
  return `imported:${encodeURIComponent(source)}:${encodeURIComponent(accountKey)}:${encodeURIComponent(nativeGroupId)}`;
}

export function isImportedGroupId(id: string): boolean {
  return id.startsWith('imported:');
}

export function importedGroupParts(id: string): { source: string; accountKey: string; nativeGroupId: string } | null {
  const parts = id.split(':');
  if (parts.length !== 4 || parts[0] !== 'imported') return null;
  try {
    const [source, accountKey, nativeGroupId] = parts.slice(1).map(decodeURIComponent);
    return source && accountKey && nativeGroupId && importedGroupId(source, accountKey, nativeGroupId) === id
      ? { source, accountKey, nativeGroupId }
      : null;
  } catch {
    return null;
  }
}

export function importedGroupCount(db: Db): number {
  return db
    .prepare(
      `SELECT count(*) FROM contact_imported_groups g JOIN source_connections c
      ON c.account_id=g.account_id AND c.phase='idle' WHERE g.is_favorite=0`,
    )
    .pluck()
    .get() as number;
}

export function importedGroupIdentity(
  db: Db,
  id: string,
): {
  source: 'apple-contacts' | 'google-contacts';
  accountId: string;
  accountKey: string;
  nativeGroupId: string;
  name: string;
} | null {
  const parts = importedGroupParts(id);
  if (!parts) return null;
  const row = db
    .prepare(
      `SELECT g.source,g.account_id,g.account_key,g.native_group_id,g.name
      FROM contact_imported_groups g JOIN source_connections c ON c.account_id=g.account_id AND c.phase='idle'
      WHERE g.source=? AND g.account_key=? AND g.native_group_id=? AND g.is_favorite=0`,
    )
    .get(parts.source, parts.accountKey, parts.nativeGroupId) as
    | {
        source: 'apple-contacts' | 'google-contacts';
        account_id: string;
        account_key: string;
        native_group_id: string;
        name: string;
      }
    | undefined;
  return row
    ? {
        source: row.source,
        accountId: row.account_id,
        accountKey: row.account_key,
        nativeGroupId: row.native_group_id,
        name: row.name,
      }
    : null;
}

/** Complete lightweight metadata scan for exact lookup; never used to build a UI page. */
export function importedGroupNames(db: Db): Array<{ id: string; name: string }> {
  const rows = db
    .prepare(
      `SELECT g.source,g.account_key,g.native_group_id,g.name FROM contact_imported_groups g
      JOIN source_connections c ON c.account_id=g.account_id AND c.phase='idle'
      WHERE g.is_favorite=0 ORDER BY g.source,g.account_key,g.name COLLATE NOCASE,g.native_group_id`,
    )
    .all() as Array<{ source: string; account_key: string; native_group_id: string; name: string }>;
  return rows.map((row) => ({ id: importedGroupId(row.source, row.account_key, row.native_group_id), name: row.name }));
}

/** Complete summary for internal Ask context; omits per-group relationships and UI page details. */
export function importedGroupSummaries(db: Db): Array<{ name: string; level: ContactLevel; memberCount: number }> {
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const rows = db
    .prepare(
      `SELECT g.name,settings.attention,
    count(DISTINCT CASE WHEN member.id IS NOT NULL AND NOT ${contactHiddenSql('member')} THEN h.contact_id END) member_count
    FROM contact_imported_groups g
    JOIN source_connections connection ON connection.account_id=g.account_id AND connection.phase='idle'
    LEFT JOIN contact_imported_group_settings settings ON settings.source=g.source AND settings.account_key=g.account_key AND settings.native_group_id=g.native_group_id
    LEFT JOIN contact_imported_group_members m ON m.account_id=g.account_id AND m.native_group_id=g.native_group_id
    LEFT JOIN source_records r ON r.account_id=m.account_id AND r.native_key=m.native_contact_key
    LEFT JOIN source_connections c ON c.account_id=r.account_id
    LEFT JOIN contact_source_cards card ON card.record_id=r.id AND card.source_revision=r.revision
    LEFT JOIN contact_identity_holders h ON h.identity_kind='card' AND h.identity_value=card.record_id AND ${eligible}
    LEFT JOIN contacts member ON member.id=h.contact_id
    WHERE g.is_favorite=0
    GROUP BY g.account_id,g.native_group_id
    ORDER BY g.source,g.account_key,g.name COLLATE NOCASE,g.native_group_id`,
    )
    .all() as Array<{
    name: string;
    attention: ImportedGroupRow['attention'];
    member_count: number;
  }>;
  return rows.map((row) => ({
    name: row.name,
    level: levelOfImportedAttention(row.attention),
    memberCount: row.member_count,
  }));
}

type ImportedGroupRow = {
  account_id: string;
  native_group_id: string;
  source: 'apple-contacts' | 'google-contacts';
  account_key: string;
  name: string;
  member_total: number | null;
  complete: number;
  scope_complete: number;
  attention: 'always' | 'priorities' | 'never' | null;
  member_count: number;
  resolved_cards: number;
  native_members: number;
};

const levelOfImportedAttention = (attention: ImportedGroupRow['attention']): ContactLevel =>
  attention === 'always' ? 'forward' : attention === 'never' ? 'quiet' : 'usual';

function importedGroupRelationships(db: Db, accountId: string, nativeGroupId: string): string[] {
  return (
    db
      .prepare(
        `SELECT lower(p.relationship) key,min(p.relationship) relationship,
      count(DISTINCT h.contact_id) n FROM contact_imported_group_members m
    JOIN source_records r ON r.account_id=m.account_id AND r.native_key=m.native_contact_key
    JOIN source_connections c ON c.account_id=r.account_id
    JOIN contact_source_cards card ON card.record_id=r.id AND card.source_revision=r.revision
    JOIN contact_identity_holders h ON h.identity_kind='card' AND h.identity_value=card.record_id
    JOIN contact_identity_holders local ON local.contact_id=h.contact_id AND local.identity_kind='local'
    JOIN contact_profiles p ON p.local_id=local.identity_value
    WHERE m.account_id=? AND m.native_group_id=? AND p.relationship IS NOT NULL
      AND ${sourceEligibleSql('r', 'c', 'active', db)}
    GROUP BY lower(p.relationship) ORDER BY n DESC,key`,
      )
      .all(accountId, nativeGroupId) as Array<{ relationship: string }>
  ).map((row) => row.relationship);
}

export function importedGroupRows(
  db: Db,
  opts: {
    limit?: number;
    offset?: number;
    identity?: { source: string; accountKey: string; nativeGroupId: string };
  } = {},
): ImportedContactGroup[] {
  const localRankOffset = db.prepare('SELECT count(*) FROM contact_groups').pluck().get() as number;
  const limit = Math.min(50, Math.max(1, opts.limit ?? 50));
  const offset = Math.max(0, opts.offset ?? 0);
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const rows = db
    .prepare(
      `SELECT g.account_id,g.native_group_id,g.source,g.account_key,g.name,g.member_total,g.complete,
   COALESCE(s.complete,0) scope_complete, settings.attention,
   (SELECT count(DISTINCT h.contact_id) FROM contact_imported_group_members m
     JOIN source_records r ON r.account_id=m.account_id AND r.native_key=m.native_contact_key
     JOIN source_connections c ON c.account_id=r.account_id
     JOIN contact_source_cards card ON card.record_id=r.id AND card.source_revision=r.revision
     JOIN contact_identity_holders h ON h.identity_kind='card' AND h.identity_value=card.record_id
     JOIN contacts member ON member.id=h.contact_id
     WHERE m.account_id=g.account_id AND m.native_group_id=g.native_group_id
       AND ${eligible} AND NOT ${contactHiddenSql('member')}) member_count,
   (SELECT count(DISTINCT m.native_contact_key) FROM contact_imported_group_members m
     JOIN source_records r ON r.account_id=m.account_id AND r.native_key=m.native_contact_key
     JOIN source_connections c ON c.account_id=r.account_id
     JOIN contact_source_cards card ON card.record_id=r.id AND card.source_revision=r.revision
     JOIN contact_identity_holders h ON h.identity_kind='card' AND h.identity_value=card.record_id
     WHERE m.account_id=g.account_id AND m.native_group_id=g.native_group_id AND ${eligible}) resolved_cards,
   (SELECT count(*) FROM contact_imported_group_members m
     WHERE m.account_id=g.account_id AND m.native_group_id=g.native_group_id) native_members
  FROM contact_imported_groups g
  JOIN source_connections connection ON connection.account_id=g.account_id AND connection.phase='idle'
  LEFT JOIN contact_imported_group_state s ON s.account_id=g.account_id
  LEFT JOIN contact_imported_group_settings settings ON settings.source=g.source AND settings.account_key=g.account_key AND settings.native_group_id=g.native_group_id
  WHERE g.is_favorite=0 ${opts.identity ? 'AND g.source=? AND g.account_key=? AND g.native_group_id=?' : ''}
  ORDER BY g.source,g.account_key,g.name COLLATE NOCASE,g.native_group_id
  LIMIT ? OFFSET ?`,
    )
    .all(
      ...(opts.identity ? [opts.identity.source, opts.identity.accountKey, opts.identity.nativeGroupId] : []),
      limit,
      offset,
    ) as ImportedGroupRow[];
  return rows.map((row, index) => {
    const id = importedGroupId(row.source, row.account_key, row.native_group_id);
    return {
      id,
      name: row.name,
      rank: localRankOffset + offset + index,
      level: levelOfImportedAttention(row.attention),
      memberCount: row.member_count,
      relationships: importedGroupRelationships(db, row.account_id, row.native_group_id),
      origin: 'imported',
      source: row.source,
      accountId: row.account_id,
      accountKey: row.account_key,
      nativeGroupId: row.native_group_id,
      scopeName: `${row.name} [${id}]`,
      readOnly: true,
      memberTotal: row.member_total,
      unresolvedCount: Math.max(0, row.native_members - row.resolved_cards),
      incomplete:
        row.scope_complete !== 1 ||
        row.complete !== 1 ||
        row.member_total === null ||
        row.resolved_cards < row.native_members,
    };
  });
}

export function importedGroupById(db: Db, id: string): ImportedContactGroup | null {
  const identity = importedGroupParts(id);
  return identity ? (importedGroupRows(db, { limit: 1, identity })[0] ?? null) : null;
}

export function importedGroupsOfContacts(db: Db, ids: readonly string[]): Map<string, ContactGroupRef[]> {
  const out = new Map<string, ContactGroupRef[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const localRankOffset = db.prepare('SELECT count(*) FROM contact_groups').pluck().get() as number;
  const rows = db
    .prepare(
      `WITH visible_groups AS (
      SELECT g.account_id,g.native_group_id,g.source,g.account_key,g.name,settings.attention,
        row_number() OVER (ORDER BY g.source,g.account_key,g.name COLLATE NOCASE,g.native_group_id)-1 imported_rank
      FROM contact_imported_groups g
      JOIN source_connections connection ON connection.account_id=g.account_id AND connection.phase='idle'
      LEFT JOIN contact_imported_group_settings settings ON settings.source=g.source AND settings.account_key=g.account_key AND settings.native_group_id=g.native_group_id
      WHERE g.is_favorite=0)
    SELECT DISTINCT h.contact_id,m.account_id,m.native_group_id,g.source,g.account_key,g.name,g.attention,g.imported_rank
    FROM contact_imported_group_members m
    JOIN visible_groups g ON g.account_id=m.account_id AND g.native_group_id=m.native_group_id
    JOIN source_records r ON r.account_id=m.account_id AND r.native_key=m.native_contact_key
    JOIN source_connections c ON c.account_id=r.account_id
    JOIN contact_source_cards card ON card.record_id=r.id AND card.source_revision=r.revision
    JOIN contact_identity_holders h ON h.identity_kind='card' AND h.identity_value=card.record_id
    WHERE h.contact_id IN (${ids.map(() => '?').join(',')}) AND c.phase='idle' AND ${sourceEligibleSql('r', 'c', 'active', db)}
    ORDER BY g.imported_rank,g.native_group_id`,
    )
    .all(...ids) as Array<{
    contact_id: string;
    account_id: string;
    native_group_id: string;
    source: string;
    account_key: string;
    name: string;
    attention: ImportedGroupRow['attention'];
    imported_rank: number;
  }>;
  for (const row of rows) {
    const id = importedGroupId(row.source, row.account_key, row.native_group_id);
    out.get(row.contact_id)?.push({
      id,
      name: row.name,
      rank: localRankOffset + row.imported_rank,
      level: levelOfImportedAttention(row.attention),
      origin: 'imported',
      scopeName: `${row.name} [${id}]`,
    });
  }
  return out;
}

export function importedContactIdsOfGroup(db: Db, id: string): string[] {
  const group = importedGroupIdentity(db, id);
  if (!group) return [];
  return (
    db
      .prepare(
        `SELECT DISTINCT h.contact_id FROM contact_imported_group_members m
    JOIN source_records r ON r.account_id=m.account_id AND r.native_key=m.native_contact_key
    JOIN source_connections c ON c.account_id=r.account_id
    JOIN contact_source_cards card ON card.record_id=r.id AND card.source_revision=r.revision
    JOIN contact_identity_holders h ON h.identity_kind='card' AND h.identity_value=card.record_id
    WHERE m.account_id=? AND m.native_group_id=? AND ${sourceEligibleSql('r', 'c', 'active', db)} ORDER BY h.contact_id`,
      )
      .all(group.accountId, group.nativeGroupId) as Array<{ contact_id: string }>
  ).map((row) => row.contact_id);
}

import { peopleMatchSql } from './personMatch';
import { contactInModeSql, getAccountMode } from '../accountMode';
import { contactNameSuggestions } from './contactNameSuggestions';
import { levelOfAttention, type AttentionLevel } from '../../shared/web/attention';
/**
 * Contact queries — read-side. One module per noun, pure functions taking
 * a `Db`. No ORM, no query builder.
 *
 * Every Contact is projected from source records (canonical-contact-dedup):
 * its interaction count and last interaction come from the source records its
 * identities appear in, counted once per record (`currentSourceContactStats`).
 * The legacy Content joins were removed with migration 035.
 */

import type { Db } from '../index.js';
import type {
  ContactSummary,
  ContactDetail,
  ContactFilter,
  ContactIdentifierRow,
  ContactKind,
  PeopleByGroup,
} from '../../shared/web/types.js';
import { sourceEligibleSql } from '../source/sourceRetrieval.js';
import {
  contactNameIdentifierSql,
  contactRecognitionIncomplete,
  contactRecognitionOf,
  CONTACT_STATUS_KNOWN_SQL,
  officialContactDisplayName,
} from './contactRecognition.js';
import { allDayOfRecordSql } from '../allDayRecords.js';
import { allDayKey, dateOfAllDayKey } from '../../shared/web/allDayDate.js';
import { civilDateAt } from '../../shared/node/time.js';
import { resolveContactId } from './contactClustering.js';
import { contactOrganization } from './contactCardFields.js';
import { contactKindSql } from './contactEntityKind.js';
import { hasContactManagement } from './contactIdentities.js';
import {
  effectiveLevelOf,
  contactAttentionOf,
  knownInheritanceOf,
  effectiveLevelSql,
  attentionGroupScope,
  contactFavoriteSql,
  groupsOfContact,
  groupsOfContacts,
  listGroups,
  favoriteOriginsOf,
  incompleteFavoriteSources,
} from './contactGroups.js';
import type { PeopleFavoritesPage } from '../../shared/web/types/contacts.js';
import { createHash } from 'node:crypto';
import { importedContactIdsOfGroup, isImportedGroupId } from './contactImportedGroups.js';
import { profileOfContact, contactHiddenSql, contactDetailsRevision } from './contactProfiles.js';

export type { ContactSummary, ContactDetail, ContactIdentifierRow };

/** The one Contact-kind rule lives in `contactEntityKind.ts`. */
const KIND_SQL = contactKindSql;
/** The official title is known only when the user named it or a current card supplies it. */
export const NAME_KNOWN_SQL = (db: Db, alias = 'c'): string => `(
  EXISTS(SELECT 1 FROM contact_identities ni WHERE ni.contact_id=${alias}.id
    AND ni.identity_kind='local' AND ni.name_source='user' AND trim(ni.display_name)=trim(${alias}.display_name))
  OR EXISTS(SELECT 1 FROM contact_source_cards ns JOIN source_records nr ON nr.id=ns.record_id
    JOIN source_connections nc ON nc.account_id=nr.account_id
    WHERE ns.contact_id=${alias}.id AND ns.source_revision=nr.revision
      AND ${sourceEligibleSql('nr', 'nc', 'active', db)}
      AND trim(ns.projected_name)=trim(${alias}.display_name)
      AND trim(ns.projected_name) NOT IN ('(No name)','(unnamed card)')
      AND NOT EXISTS(SELECT 1 FROM contact_card_identifiers ci
        WHERE ci.card_record_id=ns.record_id AND ci.source_revision=nr.revision
          AND ${contactNameIdentifierSql(db, 'ns.projected_name', 'ci.normalized_value')}))
)`;
/** The identities a Contact holds, shared ones included; Brief's own local identity is not one the user sees. */
const IDENTITY_COUNT_SQL = (alias = 'c'): string =>
  `(SELECT count(*) FROM contact_identity_holders WHERE contact_id=${alias}.id AND identity_kind<>'local')`;

interface ContactSummaryDbRow {
  id: string;
  display_name: string;
  avatar_uri: string | null;
}

export function listContacts(db: Db): ContactSummary[] {
  const sourceStats = currentSourceContactStats(db);
  const rows = db
    .prepare<[], ContactSummaryDbRow>(
      `SELECT c.id AS id, c.display_name AS display_name, c.avatar_uri AS avatar_uri
         FROM contacts c
        ORDER BY c.display_name COLLATE NOCASE ASC`,
    )
    .all();

  return rows.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    avatarUri: r.avatar_uri,
    ...interactionFields(sourceStats.get(r.id)),
    contentCount: sourceStats.get(r.id)?.contentCount ?? 0,
  }));
}

interface SourceStatRow {
  contact_id: string;
  last_timed: number | null;
  last_all_day: number | null;
  content_count: number;
}
/** A Contact's source activity: its latest past interaction, and whether that was an all-day occurrence (a date key). */
export interface SourceContactStat {
  lastInteractionAt: number | null;
  lastInteractionAllDay: boolean;
  contentCount: number;
}
/** The ContactSummary fields for a stat: the latest interaction and, for an all-day one, its flag. */
export function interactionFields(stat: SourceContactStat | undefined): {
  lastInteractionAt: number | null;
  lastInteractionAllDay?: true;
} {
  return {
    lastInteractionAt: stat?.lastInteractionAt ?? null,
    ...(stat?.lastInteractionAllDay ? { lastInteractionAllDay: true as const } : {}),
  };
}

/**
 * Count each live source record once per Contact, even if several parties match.
 * An all-day occurrence's timestamp is its date key (fix-all-day-calendar-dates):
 * it is past once its date is today or earlier in `zone`, and it is reported as
 * all-day so no reader turns the key into a time.
 */
export function currentSourceContactStats(
  db: Db,
  nowMs = Date.now(),
  ids?: readonly string[],
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
  recordScope?: { sql: string; params: readonly unknown[] },
): Map<string, SourceContactStat> {
  const eligibleRecord = sourceEligibleSql('r', 'c', 'active', db);
  const scoped = ids?.length ? ` AND i.contact_id IN (${ids.map(() => '?').join(',')})` : '';
  const todayKey = allDayKey(civilDateAt(nowMs, zone));
  // Every identity the Contact holds counts, card-backed or not, and a record
  // that matches two of them counts once (canonical-contact-dedup).
  const rows = db
    .prepare<unknown[], SourceStatRow>(
      `WITH matches AS (
    SELECT DISTINCT i.contact_id, r.id AS record_id, p.source_timestamp AS timestamp, ${allDayOfRecordSql('r')} AS all_day
    FROM source_participant_identifiers p
    JOIN contact_identity_holders i ON i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value
    JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
    JOIN source_connections c ON c.account_id=r.account_id
    WHERE p.identity_kind IS NOT NULL AND p.self=0 AND p.resource=0 AND ${eligibleRecord}${scoped}${recordScope ? ` AND ${recordScope.sql}` : ''}
  )
  SELECT contact_id, COUNT(DISTINCT record_id) AS content_count,
    MAX(CASE WHEN all_day=0 AND timestamp<=? THEN timestamp END) AS last_timed,
    MAX(CASE WHEN all_day=1 AND timestamp<=? THEN timestamp END) AS last_all_day
  FROM matches GROUP BY contact_id`,
    )
    .all(...(ids ?? []), ...(recordScope?.params ?? []), nowMs, todayKey);
  // A key and an instant are compared as dates in `zone`: the all-day
  // occurrence is the latest only on a later date than the timed one.
  const latest = (r: SourceStatRow): { lastInteractionAt: number | null; lastInteractionAllDay: boolean } =>
    r.last_all_day !== null &&
    (r.last_timed === null || dateOfAllDayKey(r.last_all_day) > civilDateAt(r.last_timed, zone))
      ? { lastInteractionAt: r.last_all_day, lastInteractionAllDay: true }
      : { lastInteractionAt: r.last_timed, lastInteractionAllDay: false };
  const stats = new Map<string, SourceContactStat>(
    rows.map((r) => [r.contact_id, { ...latest(r), contentCount: r.content_count }]),
  );
  // A Contact with an identity but no interaction yet is still source-backed.
  const held = db
    .prepare<unknown[], { contact_id: string }>(
      `SELECT DISTINCT contact_id FROM contact_identity_holders
    ${ids?.length ? `WHERE contact_id IN (${ids.map(() => '?').join(',')})` : ''}`,
    )
    .all(...(ids ?? []));
  for (const row of held)
    if (!stats.has(row.contact_id))
      stats.set(row.contact_id, { lastInteractionAt: null, lastInteractionAllDay: false, contentCount: 0 });
  return stats;
}

/**
 * Keyset page over the Contacts list.
 *
 * `filter` is the All / People / Services choice; `counts` reports all three
 * so the control can label itself without a second round trip. They and
 * `total` come with a first page, or with `counts: true`; a later page omits
 * them. A Contact is a
 * service only when every identity it holds is one, so the default people view
 * hides bulk senders without hiding anything from search, Ask or history.
 */
/** SQL: Contact `c` is hidden from People (Delete contact… with Hide, or Hide). */
const HIDDEN_SQL = contactHiddenSql;

/** Whether Contact projection or clustering still owes work: People and Identities say so. */
export function clusteringPending(db: Db): boolean {
  return contactRecognitionIncomplete(db);
}

/** Each listed Contact's relationship, groups and effective level, in one read per page. */
function contactDetailsOf(
  db: Db,
  rows: ReadonlyArray<{ id: string; kind: ContactKind }>,
): Map<string, Pick<ContactSummary, 'relationship' | 'groups' | 'level' | 'attention' | 'favorite'>> {
  const out = new Map<string, Pick<ContactSummary, 'relationship' | 'groups' | 'level' | 'attention' | 'favorite'>>();
  if (!rows.length || !hasContactManagement(db)) return out;
  const ids = rows.map((r) => r.id);
  const groups = groupsOfContacts(db, ids);
  const levels = contactAttentionOf(db, ids);
  const favorites = new Set(
    (
      db
        .prepare(
          `SELECT c.id FROM contacts c WHERE c.id IN (${ids.map(() => '?').join(',')}) AND ${contactFavoriteSql('c.id')}`,
        )
        .all(...ids) as { id: string }[]
    ).map((r) => r.id),
  );
  const relationships = new Map(
    (
      db
        .prepare(
          `SELECT h.contact_id,p.relationship FROM contact_identity_holders h JOIN contact_profiles p ON p.local_id=h.identity_value
  WHERE h.identity_kind='local' AND p.relationship IS NOT NULL AND h.contact_id IN (${ids.map(() => '?').join(',')}) ORDER BY p.created_at DESC`,
        )
        .all(...ids) as Array<{ contact_id: string; relationship: string }>
    ).map((r) => [r.contact_id, r.relationship]),
  );
  for (const row of rows) {
    const own = groups.get(row.id) ?? [];
    const effective = levels.get(row.id)!;
    out.set(row.id, {
      relationship: relationships.get(row.id) ?? null,
      groups: own,
      level: levelOfAttention(effective.level),
      attention: effective,
      favorite: favorites.has(row.id),
    });
  }
  return out;
}

/**
 * People's By group order: each group in rank order with its first members A–Z
 * and its count, then how many are in no group. Groups are the user's few;
 * each section is one capped page read.
 */
export function listPeopleByGroup(
  db: Db,
  opts: { filter?: ContactFilter; perGroup?: number; cursor?: string; limit?: number } = {},
): PeopleByGroup {
  const filter = opts.filter ?? 'people';
  const perGroup = Math.min(10, Math.max(1, opts.perGroup ?? 5));
  const view = listGroups(db, { cursor: opts.cursor, limit: opts.limit, scope: `people:${filter}` });
  const sections = view.groups.map((group) => {
    const page = listContactsPage(db, { limit: perGroup, filter, group: group.id });
    return { group, members: page.items, total: page.total ?? 0 };
  });
  const ungrouped = listContactsPage(db, { limit: 1, filter: 'all', group: 'none' }).counts!;
  return {
    sections,
    nextCursor: view.nextCursor ?? null,
    everyoneElse: filter === 'services' ? 0 : ungrouped.people,
    services: filter === 'people' ? 0 : ungrouped.services,
    defaults: view.defaults,
  };
}

export function listContactsPage(
  db: Db,
  opts: {
    limit: number;
    cursor?: string;
    filter?: ContactFilter;
    counts?: boolean;
    group?: string | null;
    query?: string;
    region?: string;
    attention?: AttentionLevel;
    status?: 'known' | 'unknown';
    /** Only Contacts with a personal attention choice (restructure-people-three-tabs D3). */
    explicit?: boolean;
    /** `recent`: latest interaction first, undated last, then name and id. Default `name`. */
    order?: 'recent' | 'name';
    now?: number;
  },
): {
  items: ContactSummary[];
  nextCursor: string | null;
  total?: number;
  counts?: Record<ContactFilter, number>;
  statusCounts?: Record<'all' | 'known' | 'unknown', number>;
  updating?: boolean;
} {
  const limit = Number.isSafeInteger(opts.limit) ? Math.min(50, Math.max(1, opts.limit)) : 50;
  const filter: ContactFilter = opts.filter ?? 'people';
  const cursorScope = JSON.stringify([
    filter,
    opts.status ?? null,
    opts.group ?? null,
    opts.query?.trim() ?? '',
    opts.region ?? 'US',
    opts.attention ?? null,
    getAccountMode(db),
    ...(opts.explicit || opts.order === 'recent' ? [opts.explicit === true, opts.order ?? 'name'] : []),
  ]);
  const recent = opts.order === 'recent';
  let afterName = '',
    afterId = '',
    offset = 0,
    generation = '';
  if (opts.cursor) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(opts.cursor);
    } catch {
      throw Error('invalid-contact-cursor');
    }
    if (recent) {
      // A recent-order continuation is an offset into one ordered set, refused once that set changes.
      if (
        !Array.isArray(parsed) ||
        parsed.length !== 3 ||
        !Number.isSafeInteger(parsed[0]) ||
        (parsed[0] as number) < 0 ||
        typeof parsed[1] !== 'string' ||
        parsed[2] !== cursorScope
      )
        throw Error('invalid-contact-cursor');
      [offset, generation] = parsed as [number, string];
    } else {
      if (
        !Array.isArray(parsed) ||
        ![2, 3].includes(parsed.length) ||
        typeof parsed[0] !== 'string' ||
        typeof parsed[1] !== 'string' ||
        (parsed.length === 3 ? parsed[2] !== cursorScope : !!opts.status || !!opts.explicit)
      )
        throw Error('invalid-contact-cursor');
      [afterName, afterId] = parsed as [string, string];
    }
  }
  const kindSql = KIND_SQL('c', db);
  const filters: Record<ContactFilter, string> = {
    all: '1=1',
    people: `${kindSql}='person'`,
    services: `${kindSql}='service'`,
  };
  const where = [filters[filter]];
  // People leaves out a hidden Contact, and narrows to one group or to no group (add-contact-management).
  const scope: string[] = [],
    scopeParams: unknown[] = [];
  const knownSql = CONTACT_STATUS_KNOWN_SQL(db);
  const statusSql = opts.status ? `${opts.status === 'unknown' ? 'NOT ' : ''}${knownSql}` : null;
  if (statusSql) scope.push(statusSql);
  // The account mode shows a Contact of its accounts (add-account-modes D4).
  const inMode = contactInModeSql(db, 'c.id');
  if (inMode) scope.push(inMode);
  if (hasContactManagement(db)) {
    scope.push(`NOT ${HIDDEN_SQL('c')}`);
    if (opts.group === 'none')
      scope.push(`NOT EXISTS(SELECT 1 FROM contact_identity_holders gh JOIN contact_group_members gm ON gm.local_id=gh.identity_value
   WHERE gh.contact_id=c.id AND gh.identity_kind='local')`);
    else if (opts.group && isImportedGroupId(opts.group)) {
      scope.push('c.id IN (SELECT value FROM json_each(?))');
      scopeParams.push(JSON.stringify(importedContactIdsOfGroup(db, opts.group)));
    } else if (opts.group) {
      const selected = attentionGroupScope(opts.group, kindSql, db);
      scope.push(selected.sql);
      scopeParams.push(...selected.params);
    }
  }
  if (opts.query?.trim()) {
    const hit = peopleMatchSql(db, opts.query, opts.region ?? 'US');
    scope.push(`c.id IN (SELECT contact_id FROM (${hit.sql}))`);
    scopeParams.push(...hit.params);
  }
  if (opts.attention) {
    scope.push(`${effectiveLevelSql('c', kindSql, db)}=?`);
    scopeParams.push(levelOfAttention(opts.attention));
  }
  if (opts.explicit)
    scope.push(`EXISTS(SELECT 1 FROM contact_identity_holders eh JOIN contact_profiles ep ON ep.local_id=eh.identity_value
   WHERE eh.identity_kind='local' AND eh.contact_id=c.id AND ep.attention_override IS NOT NULL)`);
  where.push(...scope);
  // Recent order: the whole scoped set is ordered before the page limit, as People Favorites does.
  let recentIds: string[] | null = null,
    recentGeneration = '';
  if (recent) {
    const all = db
      .prepare<unknown[], { id: string; display_name: string }>(
        `SELECT c.id,c.display_name FROM contacts c WHERE ${where.join(' AND ')}`,
      )
      .all(...scopeParams);
    const stats = all.length
      ? currentSourceContactStats(db, opts.now ?? Date.now(), all.length <= 500 ? all.map((r) => r.id) : undefined)
      : new Map<string, SourceContactStat>();
    const ordered = all
      .map((r) => ({ id: r.id, at: stats.get(r.id)?.lastInteractionAt ?? null, key: foldName(r.display_name) }))
      .sort(
        (a, b) =>
          (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0) ||
          (b.at ?? 0) - (a.at ?? 0) ||
          (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    // The continuation is bound to who is listed, not to when they last wrote: a new interaction reorders people
    // without refusing the next page, and a Contact that joins or leaves the scope starts the list again.
    recentGeneration = createHash('sha256')
      .update(JSON.stringify(ordered.map((r) => r.id).sort()))
      .digest('hex')
      .slice(0, 24);
    if (opts.cursor && (generation !== recentGeneration || offset > ordered.length)) throw Error('contacts-changed');
    recentIds = ordered.map((r) => r.id);
  }
  if (opts.cursor && !recent)
    where.push(
      '(c.display_name COLLATE NOCASE>? COLLATE NOCASE OR (c.display_name COLLATE NOCASE=? COLLATE NOCASE AND c.id>?))',
    );
  const rows = db
    .prepare<
      unknown[],
      {
        id: string;
        display_name: string;
        avatar_uri: string | null;
        kind: ContactKind;
        name_known: number;
        identity_count: number;
      }
    >(
      recentIds
        ? `SELECT c.id,c.display_name,c.avatar_uri,${kindSql} AS kind,${NAME_KNOWN_SQL(db)} AS name_known,${IDENTITY_COUNT_SQL()} AS identity_count
   FROM contacts c JOIN json_each(?) picked ON picked.value=c.id ORDER BY picked.key`
        : `SELECT c.id,c.display_name,c.avatar_uri,${kindSql} AS kind,${NAME_KNOWN_SQL(db)} AS name_known,${IDENTITY_COUNT_SQL()} AS identity_count
   FROM contacts c WHERE ${where.join(' AND ')}
   ORDER BY c.display_name COLLATE NOCASE,c.id LIMIT ?`,
    )
    .all(
      ...(recentIds
        ? [JSON.stringify(recentIds.slice(offset, offset + limit + 1))]
        : [...scopeParams, ...(opts.cursor ? [afterName, afterName, afterId] : []), limit + 1]),
    );
  const page = rows.slice(0, limit);
  const summaries = contactSummaries(db, page, opts.now);
  // The Favorites scope is People Favorites: each row says where its favorite comes from.
  const origins =
    opts.group === 'favorites'
      ? favoriteOriginsOf(
          db,
          page.map((row) => row.id),
        )
      : null;
  const items = origins
    ? summaries.map((summary) => ({ ...summary, favorite: true, favoriteOrigins: origins.get(summary.id) ?? [] }))
    : summaries;
  const updating = clusteringPending(db);
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? recent
        ? JSON.stringify([offset + limit, recentGeneration, cursorScope])
        : JSON.stringify([last.display_name, last.id, cursorScope])
      : null;
  // The counts are nearly all of a page's cost (the kind rule for every
  // Contact): a first page carries them, a later one only when asked, since
  // the list keeps the counts it already has (move-list-reads-off-main D6).
  if (opts.cursor && opts.counts !== true) return { items, nextCursor, ...(updating ? { updating } : {}) };
  const counted = db
    .prepare<unknown[], { people: number; services: number; total: number }>(
      // COALESCE: sum() over an empty Contacts list is NULL, and the list renders
      // these counts.
      `SELECT COALESCE(sum(kind='person'),0) people,COALESCE(sum(kind='service'),0) services,count(*) total
   FROM (SELECT ${kindSql} AS kind FROM contacts c${scope.length ? ` WHERE ${scope.join(' AND ')}` : ''})`,
    )
    .get(...scopeParams)!;
  const statusScope = [filters[filter], ...scope.filter((predicate) => predicate !== statusSql)];
  const statusCounts = db
    .prepare<unknown[], { all: number; known: number }>(
      `SELECT count(*) AS "all",COALESCE(sum(${knownSql}),0) AS known FROM contacts c WHERE ${statusScope.join(' AND ')}`,
    )
    .get(...scopeParams)!;
  return {
    items,
    nextCursor,
    ...(updating ? { updating } : {}),
    total: filter === 'people' ? counted.people : filter === 'services' ? counted.services : counted.total,
    counts: { all: counted.total, people: counted.people, services: counted.services },
    statusCounts: { ...statusCounts, unknown: statusCounts.all - statusCounts.known },
  };
}

interface ContactSummaryRow {
  id: string;
  display_name: string;
  avatar_uri: string | null;
  kind: ContactKind;
  identity_count: number;
}

/** One summary per listed row, in order: interaction, recognition, relationship, groups and level in one read each. */
function contactSummaries(db: Db, page: readonly ContactSummaryRow[], now = Date.now()): ContactSummary[] {
  const ids = page.map((r) => r.id);
  const stats = ids.length ? currentSourceContactStats(db, now, ids) : new Map<string, SourceContactStat>();
  const details = contactDetailsOf(
    db,
    page.map((r) => ({ id: r.id, kind: r.kind })),
  );
  const recognition = contactRecognitionOf(db, ids);
  return page.map((r) => {
    const source = stats.get(r.id);
    return {
      id: r.id,
      displayName: officialContactDisplayName(db, r.id, r.display_name, recognition.get(r.id)!),
      avatarUri: r.avatar_uri,
      contentCount: source?.contentCount ?? 0,
      ...interactionFields(source),
      kind: r.kind,
      nameKnown: recognition.get(r.id)?.nameKnown ?? false,
      status: recognition.get(r.id)?.status ?? 'unknown',
      recognition: recognition.get(r.id)!,
      ...(recognition.get(r.id)?.status === 'unknown' ? { nameSuggestions: contactNameSuggestions(db, r.id) } : {}),
      identityCount: r.identity_count,
      ...details.get(r.id),
    };
  });
}

const foldName = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-US');

/**
 * People › Favorites (refresh-people-and-suggest-groups D2): every favorite Contact by the contactFavoriteSql union,
 * hidden Contacts left out, latest interaction first, undated last, then folded name and ID. The whole favorite set is
 * ordered before the page limit; a continuation is bound to that ordered set and refused once it changes.
 */
export function listPeopleFavoritesPage(
  db: Db,
  opts: { cursor?: string | undefined; limit?: number | undefined; now?: number | undefined } = {},
): PeopleFavoritesPage {
  const limit = Number.isSafeInteger(opts.limit) ? Math.min(50, Math.max(1, opts.limit!)) : 50;
  const now = opts.now ?? Date.now();
  if (!hasContactManagement(db)) return { items: [], total: 0, nextCursor: null, incompleteSources: [] };
  const favoritesInMode = contactInModeSql(db, 'c.id');
  const all = db
    .prepare(
      `SELECT c.id,c.display_name FROM contacts c WHERE NOT ${HIDDEN_SQL('c')} AND ${contactFavoriteSql('c.id')}${favoritesInMode ? ` AND ${favoritesInMode}` : ''}`,
    )
    .all() as Array<{ id: string; display_name: string }>;
  const stats = all.length
    ? currentSourceContactStats(
        db,
        now,
        all.map((r) => r.id),
      )
    : new Map<string, SourceContactStat>();
  const ordered = all
    .map((r) => ({ id: r.id, at: stats.get(r.id)?.lastInteractionAt ?? null, key: foldName(r.display_name) }))
    .sort(
      (a, b) =>
        (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0) ||
        (b.at ?? 0) - (a.at ?? 0) ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const generation = createHash('sha256')
    .update(JSON.stringify(ordered.map((r) => [r.id, r.at])))
    .digest('hex')
    .slice(0, 24);
  let offset = 0;
  if (opts.cursor !== undefined) {
    let decoded: unknown;
    try {
      decoded = JSON.parse(Buffer.from(opts.cursor, 'base64url').toString('utf8'));
    } catch {
      throw Error('invalid-favorites-cursor');
    }
    const value = (decoded ?? {}) as { v?: unknown; offset?: unknown; generation?: unknown };
    if (
      value.v !== 1 ||
      !Number.isSafeInteger(value.offset) ||
      (value.offset as number) < 0 ||
      typeof value.generation !== 'string'
    )
      throw Error('invalid-favorites-cursor');
    if (value.generation !== generation || (value.offset as number) > ordered.length) throw Error('favorites-changed');
    offset = value.offset as number;
  }
  const pageIds = ordered.slice(offset, offset + limit).map((r) => r.id);
  const kindSql = KIND_SQL('c', db);
  const rows = pageIds.length
    ? (db
        .prepare(
          `SELECT c.id,c.display_name,c.avatar_uri,${kindSql} AS kind,${IDENTITY_COUNT_SQL()} AS identity_count
     FROM contacts c WHERE c.id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(pageIds)) as ContactSummaryRow[])
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const page = pageIds.map((id) => byId.get(id)).filter((r): r is ContactSummaryRow => r !== undefined);
  const origins = favoriteOriginsOf(db, pageIds);
  const items = contactSummaries(db, page, now).map((summary) => ({
    ...summary,
    favorite: true,
    favoriteOrigins: origins.get(summary.id) ?? [],
  }));
  const next = offset + pageIds.length;
  return {
    items,
    total: ordered.length,
    nextCursor:
      next < ordered.length
        ? Buffer.from(JSON.stringify({ v: 1, offset: next, generation })).toString('base64url')
        : null,
    incompleteSources: incompleteFavoriteSources(db),
  };
}

interface ContactDetailDbRow {
  id: string;
  display_name: string;
  avatar_uri: string | null;
  metadata_json: string | null;
}

interface IdentifierDbRow {
  kind: string;
  value: string;
  source: string | null;
}

export function getContact(db: Db, requestedId: string): ContactDetail | null {
  // A Contact that merged away resolves to the one that survived, so an older
  // citation, chat copy or link still opens a person rather than nothing.
  const id = resolveContactId(db, requestedId);
  const row = db
    .prepare<[string], ContactDetailDbRow & { kind: ContactKind; name_known: number; identity_count: number }>(
      `SELECT
         c.id            AS id,
         c.display_name  AS display_name,
         c.avatar_uri    AS avatar_uri,
         c.metadata_json AS metadata_json,
         ${KIND_SQL('c', db)}   AS kind,
         ${NAME_KNOWN_SQL(db)} AS name_known,
         ${IDENTITY_COUNT_SQL()} AS identity_count
       FROM contacts c
       WHERE c.id = ?`,
    )
    .get(id);

  if (!row) return null;
  const sourceStats = currentSourceContactStats(db, Date.now(), [id]).get(id);
  const recognition = contactRecognitionOf(db, [id]).get(id)!;

  // Every identity the Contact gathers, card-backed or not, with the card's
  // source when a card holds it.
  const identifiers = db
    .prepare<[string], IdentifierDbRow>(
      `SELECT i.identity_kind AS kind, i.identity_value AS value,
       (SELECT a.source FROM contact_card_identifiers ci
          JOIN contact_source_cards a ON a.record_id=ci.card_record_id
          WHERE ci.kind=i.identity_kind AND ci.normalized_value=i.identity_value
          ORDER BY a.source LIMIT 1) AS source
     FROM contact_identity_holders i
     WHERE i.contact_id=? AND i.identity_kind NOT IN ('card','local')
     ORDER BY i.identity_kind,i.identity_value`,
    )
    .all(id);

  return {
    id: row.id,
    displayName: officialContactDisplayName(db, row.id, row.display_name, recognition),
    avatarUri: row.avatar_uri,
    ...interactionFields(sourceStats),
    contentCount: sourceStats?.contentCount ?? 0,
    kind: row.kind,
    nameKnown: recognition.nameKnown,
    status: recognition.status,
    recognition,
    identityCount: row.identity_count,
    metadataJson: row.metadata_json,
    identifiers,
    organization: contactOrganization(db, id),
    ...managedDetails(db, id, row.kind),
    detailsRevision: contactDetailsRevision(db, id),
  };
}

/** A Contact's details the user set, its groups and its effective level (add-contact-management). */
function managedDetails(
  db: Db,
  id: string,
  kind: ContactKind,
): Pick<
  ContactDetail,
  'profile' | 'relationship' | 'groups' | 'level' | 'levelSource' | 'attention' | 'inheritedAttention' | 'favorite'
> {
  if (!hasContactManagement(db)) return { profile: null };
  const favorite = !!db.prepare(`SELECT 1 FROM contacts c WHERE c.id=? AND ${contactFavoriteSql('c.id')}`).get(id);
  const profile = profileOfContact(db, id);
  const level = effectiveLevelOf(db, [id]).get(id);
  // What the Contact's own cards call it, an address book's before Slack's.
  const card = db
    .prepare(
      `SELECT projected_name FROM contact_source_cards WHERE contact_id=? AND trim(projected_name)<>''
    ORDER BY CASE source WHEN 'slack' THEN 1 ELSE 0 END, record_id LIMIT 1`,
    )
    .get(id) as { projected_name: string } | undefined;
  return {
    profile: profile
      ? {
          name: profile.name,
          relationship: profile.relationship,
          relationshipKind: profile.relationship_kind,
          created: profile.origin === 'created',
          hidden: profile.hidden === 1,
          cardName: card?.projected_name ?? null,
        }
      : null,
    relationship: profile?.relationship ?? null,
    groups: groupsOfContact(db, id),
    favorite,
    ...(level
      ? {
          level: level.level,
          levelSource: level.source,
          attention: contactAttentionOf(db, [id]).get(id)!,
          inheritedAttention: knownInheritanceOf(db, id),
        }
      : { level: kind === 'service' ? 'quiet' : 'usual' }),
  };
}

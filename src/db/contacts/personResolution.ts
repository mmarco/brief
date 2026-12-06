/**
 * The people resolver (read-contacts-through-identities): typed text to
 * Contacts, each once, for global Search's Contacts group and the Ask
 * `find_people` tool. Runs on main's connection: bounded, indexed reads, no
 * writes (`gstack-shortcut(dec-mcp-main-reads)`).
 *
 * It matches identities, then groups them by the Contact that holds them now,
 * so a split or merge applies to the next call and a Contact whose five
 * identities all match is still one result. The text is read one of three ways:
 *
 * - **phone**: only phone characters and at least 4 digits. A valid full
 *   number matches only the Contact holding it; otherwise the digits match
 *   anywhere in a phone identity's key (E.164 or national digits).
 * - **email**: a full address matches only the Contact holding it; one
 *   nobody holds is matched as an address prefix, as it is mid-typing.
 * - **words**: every word must begin a word of some live identity's
 *   `search_key` (`searchKeyFor`) of the same Contact: a folded observed name,
 *   an address (typed with its `@`), a local-part word, phone digits, a handle.
 *
 * An identity with no key yet (an upgraded profile mid-fill) is found by its
 * Contact's display name instead, as Search matched before.
 *
 * Matching is a `LIKE` scan of `contact_identities` per typed word
 * (`gstack-shortcut(dec-contact-search-scan)`): about 55 ms at p95 for a
 * two-letter prefix over 50,000 identities, inside the user's 100 ms bound
 * (`personResolution.latency.test.ts`). An FTS5 table is the way up if a real
 * profile outgrows it; it would be a second derived copy to keep current.
 *
 * Ranking runs in two stages so its costly parts only touch what is shown
 * (`gstack-shortcut(dec-resolver-two-stage)`): stage 1 keeps at most
 * RESOLVER_CANDIDATES Contacts, ordered by a provisional kind read from the
 * identity rows (`entity_kind`), then tier, then name; stage 2 computes the
 * listed kind (`contactKindSql`, which counts records) and the last
 * interaction only for those, then orders people before services, then tier,
 * then recency, then name. A bulk sender whose addresses each look like a
 * person can take a stage-1 slot on a very short prefix and still be listed
 * as a service after the people.
 *
 * Own addresses and resource parties are never identities, so they never
 * match. Nothing here merges Contacts or cards.
 */
import type { Db } from '../index';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { HIDDEN_PHASES_SQL } from '../source/sourceAccounts';
import { liveIdentitySql } from './contactIdentities';
import { contactKindSql } from './contactEntityKind';
import { currentSourceContactStats, interactionFields } from './contacts';
import { foldTokens, type IdentityKind } from './contactIdentityNames';
import { contactNameSuggestions } from './contactNameSuggestions';
import { contactRecognitionOf, officialContactDisplayName } from './contactRecognition';

/** The one folding rule lives in `contactIdentityNames.ts`; kept exported here
 * because the Ask tools and their tests import it from this module. */
export { foldTokens };

/** Contacts stage 1 keeps; only these get the costly kind and recency reads. */
export const RESOLVER_CANDIDATES = 50;
export const FIND_PEOPLE_LIMIT = 20;
export { RESOLVER_MAX_WORDS } from './personMatch';
import { parse, hitsSql, verifiedIdentityNameSql, type Query } from './personMatch';

/** 0: the text is one of its identities in full; 1: a word or digit prefix; 2: display name only (key not filled yet). */
export type MatchTier = 0 | 1 | 2 | 3;
/** Which identity matched, when it was not the Contact's name. */
export interface PersonMatch {
  kind: Exclude<IdentityKind, 'card' | 'local'>;
  value: string;
}
export interface ResolvedPerson {
  contactId: string;
  name: string;
  kind: 'person' | 'service';
  tier: MatchTier;
  matched: PersonMatch | null;
  /** This query matched current observed text only; it is not a verified alias. */
  matchedUnapprovedName?: string;
  lastInteractionAt: number | null;
  contentCount: number;
  /** The latest interaction was an all-day occurrence (a date key): shown as a date. */
  lastInteractionAllDay?: true;
}
export interface Resolved {
  people: ResolvedPerson[];
  /** More matched than `limit` (or than stage 1 kept). */
  truncated: boolean;
  /** Stage 1 kept every match: people sort before services, so the listed eligible people are all of them. */
  exhaustive: boolean;
}
export interface ResolveOptions {
  limit: number;
  /** Only these Contacts (a group's or a relationship's people): narrowed before the candidate limit, so a match among them is never crowded out. */
  within?: readonly string[] | undefined;
  /** Stage-2 recency reader; tests observe how many Contacts reach it. */
  stats?: typeof currentSourceContactStats;
  now?: number;
}

const LIVE = liveIdentitySql('i');

/** Which identity a Contact matched through, or null when its name did. */
function matchedIdentity(db: Db, contactId: string, query: Query): PersonMatch | null {
  if (query.exact) return { kind: query.exact.kind, value: query.exact.value };
  const rows = db
    .prepare<
      [string],
      {
        identity_kind: IdentityKind;
        identity_value: string;
        verified_name: string | null;
        search_key: string | null;
      }
    >(
      // Only live identities: one whose records are pending deletion never matched.
      `SELECT i.identity_kind,i.identity_value,
       CASE WHEN ${verifiedIdentityNameSql(db)} THEN i.display_name ELSE NULL END verified_name,
       i.search_key FROM contact_identities i JOIN contact_identity_holders h ON h.identity_kind=i.identity_kind AND h.identity_value=i.identity_value WHERE h.contact_id=? AND ${LIVE}
   ORDER BY i.identity_kind,i.identity_value`,
    )
    .all(contactId);
  if (query.kind === 'phone') {
    const hit = rows.find(
      (r) => r.identity_kind === 'phone' && (r.search_key ?? r.identity_value.replace('+', '')).includes(query.digits),
    );
    return hit ? { kind: 'phone', value: hit.identity_value } : null;
  }
  const names = rows.flatMap((r) => foldTokens(r.verified_name ?? ''));
  if (query.words.every((word) => names.some((name) => name.startsWith(word)))) return null;
  for (const row of rows) {
    if (row.identity_kind === 'card' || row.identity_kind === 'local' || !row.search_key) continue;
    if (
      query.words.some(
        (word) =>
          row.search_key!.includes(` ${word}`) &&
          !foldTokens(row.verified_name ?? '').some((name) => name.startsWith(word)),
      )
    )
      return { kind: row.identity_kind as PersonMatch['kind'], value: row.identity_value };
  }
  return null;
}

/** Typed text to Contacts, each once, ranked as the module header says. */
export function resolvePeople(db: Db, text: string, region: string, opts: ResolveOptions): Resolved {
  const query = parse(text, region);
  if (!query || opts.limit <= 0) return { people: [], truncated: false, exhaustive: true };
  const hits = hitsSql(db, query);
  if (!hits) return { people: [], truncated: false, exhaustive: true };
  const matchedBy: Query = hits.exact ? query : { ...query, exact: null };
  // Stage 1: cheap, over every hit. Cached bulk kinds stay provisional until
  // stage 2 checks current eligible records, including recent deletions.
  if (opts.within && !opts.within.length) return { people: [], truncated: false, exhaustive: true };
  const within = opts.within ? `WHERE h.contact_id IN (${opts.within.map(() => '?').join(',')})` : '';
  const candidates = db
    .prepare(
      `SELECT h.contact_id id,MIN(h.tier) tier,c.display_name name,
   CASE WHEN EXISTS(SELECT 1 FROM contact_identity_holders kh JOIN contact_identities k ON k.identity_kind=kh.identity_kind AND k.identity_value=kh.identity_value
    WHERE kh.contact_id=h.contact_id AND (k.entity_kind='person' OR k.entity_reason='one-way-bulk')) THEN 0 ELSE 1 END provisional
   FROM (${hits.sql}) h JOIN contacts c ON c.id=h.contact_id ${within}
   GROUP BY h.contact_id ORDER BY provisional,tier,c.display_name COLLATE NOCASE,h.contact_id LIMIT ?`,
    )
    .all(...hits.params, ...(opts.within ?? []), RESOLVER_CANDIDATES + 1) as Array<{
    id: string;
    tier: MatchTier;
    name: string;
  }>;
  const kept = candidates.slice(0, RESOLVER_CANDIDATES);
  if (!kept.length) return { people: [], truncated: false, exhaustive: true };
  // Stage 2: the listed kind and recency, for the kept candidates only.
  const ids = kept.map((c) => c.id),
    list = ids.map(() => '?').join(',');
  const recognition = contactRecognitionOf(db, ids);
  const kinds = new Map(
    (
      db
        .prepare(`SELECT c.id,${contactKindSql('c', db)} kind FROM contacts c WHERE c.id IN (${list})`)
        .all(...ids) as Array<{ id: string; kind: 'person' | 'service' }>
    ).map((r) => [r.id, r.kind]),
  );
  const stats = (opts.stats ?? currentSourceContactStats)(db, opts.now ?? Date.now(), ids);
  const people = kept
    .map((c) => {
      const unapproved =
        c.tier === 3
          ? contactNameSuggestions(db, c.id).find((suggestion) =>
              query.words.every((word) => foldTokens(suggestion.name).some((part) => part.startsWith(word))),
            )
          : undefined;
      return {
        contactId: c.id,
        name: officialContactDisplayName(db, c.id, c.name, recognition.get(c.id)),
        kind: kinds.get(c.id) ?? 'person',
        tier: c.tier,
        matched: c.tier === 3 ? null : matchedIdentity(db, c.id, matchedBy),
        ...(unapproved ? { matchedUnapprovedName: unapproved.name } : {}),
        ...interactionFields(stats.get(c.id)),
        contentCount: stats.get(c.id)?.contentCount ?? 0,
      };
    })
    .filter((person) => person.tier !== 3 || !!person.matchedUnapprovedName)
    .sort(
      (a, b) =>
        Number(a.kind === 'service') - Number(b.kind === 'service') ||
        a.tier - b.tier ||
        (b.lastInteractionAt ?? -1) - (a.lastInteractionAt ?? -1) ||
        a.name.localeCompare(b.name) ||
        a.contactId.localeCompare(b.contactId),
    );
  const exhaustive = candidates.length <= RESOLVER_CANDIDATES;
  return { people: people.slice(0, opts.limit), truncated: !exhaustive || people.length > opts.limit, exhaustive };
}

export interface PersonCandidate {
  contactId: string;
  name: string;
  sources: string[];
  kind: 'person' | 'service';
  identifierCount: number;
  matched: PersonMatch | null;
  matchedUnapprovedName?: string;
}
export interface FoundPeople {
  candidates: PersonCandidate[];
  truncated: boolean;
  contactsConnected: boolean;
}

/**
 * The `find_people` tool: the resolver's matches, each with the sources its
 * identities appear in (so the model can say where it knows the person from)
 * and how many addresses, numbers and handles it holds. Every match is
 * returned, up to `limit`; nothing picks one.
 */
export function findPeople(
  db: Db,
  query: string,
  region: string,
  limit = FIND_PEOPLE_LIMIT,
  within?: readonly string[],
): FoundPeople {
  const contactsConnected = !!db
    .prepare(
      `SELECT 1 FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
  WHERE a.source IN ('apple-contacts','google-contacts') AND c.phase NOT IN ${HIDDEN_PHASES_SQL} LIMIT 1`,
    )
    .get();
  const { people, truncated } = resolvePeople(db, query, region, { limit, within });
  return {
    candidates: people.map((p) => {
      const row = findPeopleDetail(db, p.contactId);
      return {
        contactId: p.contactId,
        name: p.name,
        sources: row.sources,
        kind: p.kind,
        identifierCount: row.identifierCount,
        matched: p.matched,
        ...(p.matchedUnapprovedName ? { matchedUnapprovedName: p.matchedUnapprovedName } : {}),
      };
    }),
    truncated,
    contactsConnected,
  };
}

/** Where a Contact's identities come from and how many it holds, as find_people reports them. */
export function findPeopleDetail(db: Db, contactId: string): { sources: string[]; identifierCount: number } {
  const detail = db.prepare<[{ id: string }], { sources: string | null; identifiers: number }>(`SELECT
   (SELECT count(*) FROM contact_identity_holders i WHERE i.contact_id=@id AND i.identity_kind NOT IN ('card','local')) identifiers,
   (SELECT group_concat(DISTINCT src) FROM (
      SELECT a.source src FROM contact_source_cards a
        JOIN source_records r ON r.id=a.record_id AND r.revision=a.source_revision
        JOIN source_connections c ON c.account_id=r.account_id
       WHERE a.contact_id=@id AND ${sourceEligibleSql('r', 'c', 'active')}
      UNION
      SELECT r.kind src FROM contact_identity_holders i
        JOIN source_participant_identifiers sp ON sp.identity_kind=i.identity_kind AND sp.identity_value=i.identity_value
         AND sp.self=0 AND sp.resource=0
        JOIN source_records r ON r.id=sp.record_id AND r.revision=sp.source_revision
        JOIN source_connections c ON c.account_id=r.account_id
       WHERE i.contact_id=@id AND ${sourceEligibleSql('r', 'c', 'active')})) sources`);
  const row = detail.get({ id: contactId });
  return { sources: row?.sources ? row.sources.split(',') : [], identifierCount: row?.identifiers ?? 0 };
}

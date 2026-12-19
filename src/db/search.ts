import { selectRankedMeetings } from './source/meetingSelection';
/**
 * Global Search (basic-rag-search, read-contacts-through-identities): the
 * people the typed text names, each once, plus the search engine's records.
 *
 * - Contacts come from the people resolver (`personResolution.ts`), which
 *   matches names, addresses, numbers and handles through identities. A card
 *   the engine found (a Slack profile included, src/db/cardRecords.ts) is
 *   listed as its Contact, never as a record row.
 * - Records are one hybrid engine request of the typed text; no filters, no
 *   deadline beyond the engine's own. A Search page tab other than All
 *   (add-search-source-filters) scopes that request, and the person leg, to
 *   the tab's sources before the engine's candidate limits. When the text names one to three
 *   eligible Contacts (a person, or anyone whose full address or number was
 *   typed), their newest records are a third ranked list, fused with the
 *   engine's order by the engine's own RRF constant. The engine and its index
 *   are untouched and hold no Contact data, so a split or merge applies to the
 *   next query without re-indexing anything.
 *
 * A keyword-only answer carries its reason. Runs on main; only the engine
 * request crosses to the retrieval worker.
 */
import type { Db } from './index.js';
import type { ContactSummary, SearchHit, SearchResults, SearchOptions } from '../shared/web/types.js';
import type { RagHit, RagRequest, RagResult } from '../shared/web/ragSearch.js';
import { CURRENT_SOURCE_STATUS } from '../shared/web/sourceLifecycle.js';
import { RAG_K_MAX } from '../shared/web/ragSearch.js';
import { currentSourceContactStats, interactionFields } from './contacts/contacts.js';
import { contactKindSql } from './contacts/contactEntityKind.js';
import { getContactForSourceCard, recordsOfContacts } from './contacts/contactRelations.js';
import { resolvePeople, type Resolved, type ResolvedPerson } from './contacts/personResolution.js';
import { CANDIDATE_POOL, PHRASE_CHUNK_SQL, phraseRecordSql, RRF_K, snippet } from './rag/search.js';
import { parseQuery, phraseAnyExpr } from './rag/query.js';
import { passesRecordFilters, type RecordFilters } from './recordBounds.js';
import type { RagScope } from '../shared/web/ragSearch.js';
import { contactPartySql, peoplePartySql } from './contacts/contactRelations.js';
import { attachPlaces } from './searchPlace.js';
import { attachmentKindFilterParams, attachmentKindFilterSql } from './source/sourceAttachments.js';
import { sourceParticipantRoles } from './contacts/participantRoles.js';
import { retrievalProvenance, sourceEligibleSql } from './source/sourceRetrieval.js';
import { resolveContactId } from './contacts/contactClustering.js';
import { accountModeSql } from './accountMode.js';
import { groupSources } from '../shared/web/searchGroups.js';
import { asksForCards, unaskedCardsSql } from './cardRecords.js';
import { contactRecognitionOf, officialContactDisplayName } from './contacts/contactRecognition.js';
import { contactNameSuggestions } from './contacts/contactNameSuggestions.js';

export type { SearchResults, SearchOptions };
const DEFAULT_PER_GROUP_LIMIT = 8;
/** The most Contacts whose records join the ranking; more means the text names no one in particular. */
export const PERSON_LEG_MAX_CONTACTS = 3;
/** Records the person list offers the fusion, the pool size the engine gives each of its legs. */
const PERSON_POOL = Math.max(CANDIDATE_POOL, 3 * RAG_K_MAX);

// Ask's narrowing of a search: sources and paired date bounds, owned by recordBounds.ts.
export { passesRecordFilters, type RecordFilters };

export interface SearchEnv {
  /** The Mac's region, for reading a typed phone number. */
  region: string;
  now?: () => number;
}

export function resolveSearchContact(db: Db, requested?: string): string | undefined {
  if (requested === undefined) return undefined;
  const contactId = resolveContactId(db, requested);
  if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(contactId))
    throw Error('The selected Contact is unavailable');
  return contactId;
}

export async function searchCurrentSources(
  db: Db,
  query: string,
  retrieval: { query(request: RagRequest): Promise<RagResult> } | undefined,
  opts: SearchOptions | undefined,
  env: SearchEnv,
): Promise<SearchResults> {
  const limit = opts?.perGroupLimit ?? DEFAULT_PER_GROUP_LIMIT;
  if (!Number.isInteger(limit) || limit <= 0 || limit > 50) throw Error('invalid-search-limit');
  const trimmed = query.trim();
  const contactId = resolveSearchContact(db, opts?.contactId);
  const sources = opts?.group ? groupSources(opts.group) : null;
  const scope: RagScope | undefined =
    sources || contactId
      ? {
          ...(sources ? { sources: [...sources] } : {}),
          ...(contactId ? { contactId } : {}),
        }
      : undefined;
  if (!trimmed) {
    if (!contactId) return { contacts: [], contentStatus: 'ok', sourceHits: [] };
    const ids = recordsOfContacts(db, [contactId], RAG_K_MAX, {
      indexed: scope ?? true,
      recordWhere: accountModeSql(db, 'r.account_id'),
    }).map((row) => row.recordId);
    return {
      contacts: [],
      contentStatus: 'ok',
      sourceHits: attachPlaces(db, currentProvenance(db, [...personHits(db, ids).values()])),
    };
  }
  const now = env.now ?? Date.now;
  const people = contactId
    ? { people: [], truncated: false, exhaustive: true }
    : matchPeople(db, trimmed, env.region, limit, now());
  if (!retrieval)
    return { contacts: summaries(db, people.people.slice(0, limit)), contentStatus: 'unavailable', sourceHits: [] };
  let result: RagResult;
  try {
    result = await retrieval.query(
      scope ? { query, k: RAG_K_MAX, mode: 'hybrid', scope } : { query, k: RAG_K_MAX, mode: 'hybrid' },
    );
  } catch {
    return { contacts: summaries(db, people.people.slice(0, limit)), contentStatus: 'unavailable', sourceHits: [] };
  }
  const composed = composeWithPeople(db, people, result.hits, {
    limit,
    foldCards: true,
    now: now(),
    filters: scope,
    requireCurrentHits: contactId !== undefined,
    query: trimmed,
  });
  // Where each record lives, for its row's second line (search-ask-together).
  // gstack-shortcut(dec-search-place-main): read on main, bounded by k.
  const sourceHits = attachPlaces(db, composed.hits);
  // An incomplete index is never shown as a complete no-match.
  return {
    contacts: composed.contacts,
    contentStatus: result.indexing ? 'indexing' : 'ok',
    ...(result.files?.length ? { files: result.files.slice(0, limit) } : {}),
    sourceHits,
    ...(result.warning ? { warning: result.warning } : {}),
  };
}

/**
 * The people typed text names, resolved with enough matches to tell whether
 * it names at most PERSON_LEG_MAX_CONTACTS eligible people. Global Search and
 * Ask's `search` tool both start here (match-identifiers-in-search).
 */
export function matchPeople(db: Db, text: string, region: string, limit: number, now: number): Resolved {
  return resolvePeople(db, peopleText(text).trim(), region, {
    limit: Math.max(limit, PERSON_LEG_MAX_CONTACTS + 1),
    now,
  });
}

/**
 * The text the people resolver matches (REV-29, complete-uat-ws05-search-drive): a query with quoted phrases and
 * other words names people by those other words (`"budget review" Ana Costa`); otherwise the whole text without its
 * quote characters (`"Ana Costa"`). The resolver's own name and identity rules are unchanged.
 */
export function peopleText(text: string): string {
  const { phrases, words } = parseQuery(text);
  return phrases.length && words.length ? words.join(' ') : text.replace(/["“”]/gu, ' ');
}

/**
 * The engine's hits composed with the matched people, for any surface:
 * - Contacts: the resolver's matches, then (with `foldCards`) each card hit's
 *   Contact once, cut to `limit`. A card whose Contact is not projected yet,
 *   or did not fit in `limit`, stays a record row, except a Slack profile
 *   card, which is a record only when `filters` name a card source. Folding
 *   is skipped when the text is a full address or number someone holds: it
 *   names only that Contact, and a card whose text merely contains it (a
 *   split-off number, say) adds no one.
 * - Records: without `foldCards` the card hits stay records. With one to
 *   three eligible people (a person, or anyone matched at tier 0), their
 *   newest records are fused into the engine's order (`fuse`). `filters`
 *   (Ask's sources and dates) apply to both lists before either is cut, so
 *   records outside them never displace ones inside.
 */
export function composeWithPeople(
  db: Db,
  matched: Resolved,
  hits: readonly RagHit[],
  opts: {
    limit: number;
    foldCards: boolean;
    now: number;
    filters?: RagScope | undefined;
    requireCurrentHits?: boolean;
    /** The typed query: its quoted phrases (REV-29) also bind the records the person leg adds. */
    query?: string;
  },
): { contacts: ContactSummary[]; hits: SearchHit[] } {
  const shown = matched.people.slice(0, opts.limit);
  const owners = opts.foldCards ? cardOwners(db, hits) : new Map<string, string>();
  const exact = matched.people.some((p) => p.tier === 0);
  const cards = exact ? [] : cardContacts(hits, owners, new Set(shown.map((p) => p.contactId)));
  const contacts = [...summaries(db, shown), ...cardSummaries(db, cards, opts.now)].slice(0, opts.limit);
  // A card leaves the records only when its Contact is listed (or the text is
  // a full identity, which names only its holder). One not projected yet, or
  // whose Contact did not fit the group, stays a record: no hit is lost.
  const listed = new Set(contacts.map((c) => c.id));
  // A Slack profile card is a record only when a card source is asked for (D117): otherwise it is listed
  // through its Contact (folded above) or not at all (the user's own, one not projected yet, people: false).
  const slackCards = asksForCards(opts.filters?.sources);
  const records = hits.filter((hit) => {
    if (hit.kind === 'card' && hit.source === 'slack' && !slackCards) return false;
    const owner = owners.get(hit.recordId);
    return owner === undefined || !(exact || listed.has(owner));
  });
  // People and exact matches sort first, so when stage 1 kept every match the
  // listed ones are all of them: services past the limit never hide the leg,
  // and more than three means the text names no one in particular.
  // Observed name suggestions can identify a possible Contact in the people
  // list, but cannot pull that Contact's records into a query by themselves.
  const leg = matched.exhaustive
    ? matched.people.filter((p) => p.tier !== 3 && (p.kind === 'person' || p.tier === 0))
    : [];
  const filters = opts.filters ?? {};
  const kept = records.filter(
    (hit) => passesRecordFilters(hit, filters) && matchesStructuredScope(db, hit, filters, opts.requireCurrentHits),
  );
  return {
    contacts,
    hits: currentProvenance<SearchHit>(
      db,
      leg.length >= 1 && leg.length <= PERSON_LEG_MAX_CONTACTS
        ? fuse(db, kept, leg, filters, opts.query === undefined ? [] : parseQuery(opts.query).phrases)
        : kept,
    ),
  };
}

/**
 * The hits as they stand now (retain-deleted-source-records): each with the record's lifecycle read on this side of
 * the engine request, and none whose Delete from Brief was accepted after it was ranked, so a delayed hit is dropped
 * before display or model capture. Bounded by the page (at most RAG_K_MAX rows).
 */
function currentProvenance<T extends Pick<SearchHit, 'recordId' | 'version'>>(db: Db, hits: readonly T[]): T[] {
  const now = retrievalProvenance(db, new Map(hits.map((hit) => [hit.recordId, hit.version?.versionId ?? null])));
  return hits.flatMap((hit) => {
    const known = now.get(hit.recordId);
    return known ? [{ ...hit, ...known }] : [];
  });
}

function avatars(db: Db, ids: readonly string[]): Map<string, string | null> {
  if (!ids.length) return new Map();
  return new Map(
    (
      db
        .prepare(`SELECT id,avatar_uri FROM contacts WHERE id IN (${ids.map(() => '?').join(',')})`)
        .all(...ids) as Array<{ id: string; avatar_uri: string | null }>
    ).map((r) => [r.id, r.avatar_uri]),
  );
}

function summaries(db: Db, people: readonly ResolvedPerson[]): ContactSummary[] {
  const recognition = contactRecognitionOf(
    db,
    people.map((p) => p.contactId),
  );
  const avatar = avatars(
    db,
    people.map((p) => p.contactId),
  );
  return people.map((p) => ({
    id: p.contactId,
    displayName: officialContactDisplayName(db, p.contactId, p.name, recognition.get(p.contactId)),
    ...(recognition.get(p.contactId) ? { recognition: recognition.get(p.contactId)! } : {}),
    status: recognition.get(p.contactId)?.status ?? 'unknown',
    nameKnown: recognition.get(p.contactId)?.nameKnown ?? false,
    nameSuggestions: contactNameSuggestions(db, p.contactId),
    ...(p.matchedUnapprovedName ? { matchedUnapprovedName: p.matchedUnapprovedName } : {}),
    avatarUri: avatar.get(p.contactId) ?? null,
    lastInteractionAt: p.lastInteractionAt,
    ...(p.lastInteractionAllDay ? { lastInteractionAllDay: true as const } : {}),
    contentCount: p.contentCount,
    kind: p.kind,
    ...(p.matched ? { matched: p.matched } : {}),
  }));
}

/** The Contact of each eligible card hit that has one, by record id. */
function cardOwners(db: Db, hits: readonly RagHit[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const hit of hits) {
    if (hit.kind !== 'card') continue;
    const contactId = getContactForSourceCard(db, hit.recordId);
    if (contactId) out.set(hit.recordId, contactId);
  }
  return out;
}

/** Each folded card's Contact once, in hit order, unless the resolver already listed it. */
function cardContacts(
  hits: readonly RagHit[],
  owners: ReadonlyMap<string, string>,
  listed: ReadonlySet<string>,
): Array<{ contactId: string; title: string }> {
  const out: Array<{ contactId: string; title: string }> = [],
    seen = new Set(listed);
  for (const hit of hits) {
    const contactId = owners.get(hit.recordId);
    if (!contactId || seen.has(contactId)) continue;
    seen.add(contactId);
    out.push({ contactId, title: hit.title ?? '' });
  }
  return out;
}

function cardSummaries(
  db: Db,
  cards: ReadonlyArray<{ contactId: string; title: string }>,
  now: number,
): ContactSummary[] {
  if (!cards.length) return [];
  const ids = cards.map((c) => c.contactId),
    list = ids.map(() => '?').join(',');
  const rows = new Map(
    (
      db
        .prepare(
          `SELECT c.id,c.display_name,c.avatar_uri,${contactKindSql('c', db)} kind FROM contacts c WHERE c.id IN (${list})`,
        )
        .all(...ids) as Array<{
        id: string;
        display_name: string;
        avatar_uri: string | null;
        kind: 'person' | 'service';
      }>
    ).map((r) => [r.id, r]),
  );
  const stats = currentSourceContactStats(db, now, ids);
  const recognition = contactRecognitionOf(db, ids);
  return cards.flatMap((card) => {
    const row = rows.get(card.contactId);
    if (!row) return [];
    return [
      {
        id: row.id,
        displayName: officialContactDisplayName(db, row.id, row.display_name, recognition.get(row.id)),
        ...(recognition.get(row.id) ? { recognition: recognition.get(row.id)! } : {}),
        status: recognition.get(row.id)?.status ?? 'unknown',
        nameKnown: recognition.get(row.id)?.nameKnown ?? false,
        nameSuggestions: contactNameSuggestions(db, row.id),
        avatarUri: row.avatar_uri,
        kind: row.kind,
        ...interactionFields(stats.get(row.id)),
        contentCount: stats.get(row.id)?.contentCount ?? 0,
        matched: { kind: 'card' as const, value: card.title },
      },
    ];
  });
}

/**
 * The engine's record order and the matched Contacts' newest records, fused by
 * RRF with the engine's constant: a record in both lists sums both scores and
 * appears once. At most RAG_K_MAX rows, like the engine's own page.
 */
function fuse(
  db: Db,
  engine: readonly RagHit[],
  leg: readonly ResolvedPerson[],
  filters: RagScope,
  phrases: readonly (readonly string[])[] = [],
): SearchHit[] {
  const names = new Map(leg.map((p) => [p.contactId, p.name]));
  // Quoted phrases bind this leg like the engine's (REV-29), before its candidate limit: only records holding every
  // phrase (one phrase: a chunk holding it; several: each somewhere in the record).
  const phrase = phraseAnyExpr(phrases);
  const allPhrases = phraseRecordSql('r.id', phrases);
  const recordWhere = phrase
    ? {
        sql: `r.id IN (SELECT c.record_id FROM rag_chunks c WHERE ${PHRASE_CHUNK_SQL})${allPhrases ? ` AND ${allPhrases.sql}` : ''}`,
        params: [phrase, ...(allPhrases?.params ?? [])],
      }
    : null;
  const personal = recordsOfContacts(
    db,
    leg.map((p) => p.contactId),
    PERSON_POOL,
    { indexed: filters, recordWhere },
  );
  const score = new Map<string, number>(),
    hits = new Map<string, SearchHit>();
  const rrf = (rank: number) => 1 / (RRF_K + rank + 1);
  engine.forEach((hit, rank) => {
    score.set(hit.recordId, rrf(rank));
    hits.set(hit.recordId, { ...hit });
  });
  const missing = personal.filter((p) => !hits.has(p.recordId)).map((p) => p.recordId);
  const built = personHits(db, missing, phrase);
  personal.forEach((record, rank) => {
    const hit = hits.get(record.recordId) ?? built.get(record.recordId);
    if (!hit) return;
    score.set(record.recordId, (score.get(record.recordId) ?? 0) + rrf(rank));
    hits.set(record.recordId, {
      ...hit,
      via: record.contactIds.flatMap((id) => (names.has(id) ? [{ contactId: id, name: names.get(id)! }] : [])),
    });
  });
  // Stable over insertion order (engine first), like the engine's own fusion.
  const ranked = [...score].sort((a, b) => b[1] - a[1]).map(([id, value]) => ({ ...hits.get(id)!, score: value }));
  return selectRankedMeetings(db, ranked, filters.meetings).slice(0, RAG_K_MAX);
}

/** Defensive main-side check for scripted or stale worker hits; worker applies these before ranking. */
function matchesStructuredScope(
  db: Db,
  hit: Pick<RagHit, 'recordId' | 'revision'>,
  scope: RagScope,
  requireCurrent = false,
): boolean {
  if (
    !requireCurrent &&
    !scope.sources?.length &&
    scope.from === undefined &&
    scope.to === undefined &&
    !scope.contactId &&
    !scope.threadKey &&
    !scope.mediaKind &&
    scope.group === undefined &&
    scope.relationship === undefined
  )
    return true;
  const where: string[] = ['d.record_id=?', 'd.revision=?', sourceEligibleSql('r', 'sc', 'retrieval')],
    params: unknown[] = [hit.recordId, hit.revision];
  if (scope.contactId) {
    const roles = sourceParticipantRoles(scope.role);
    where.push(contactPartySql('r', roles.length));
    params.push(scope.contactId, ...roles);
  }
  const people = peoplePartySql(db, 'r', scope);
  if (people) {
    where.push(people.sql);
    params.push(...people.params);
  }
  if (scope.threadKey) {
    where.push('d.thread_key=?');
    params.push(scope.threadKey);
  }
  const cards = unaskedCardsSql('r', scope.sources);
  if (cards) where.push(cards);
  if (scope.mediaKind) {
    where.push(attachmentKindFilterSql('d'));
    params.push(...attachmentKindFilterParams(scope.mediaKind));
  }
  return !!db
    .prepare(
      `SELECT 1 FROM rag_documents d JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision
  JOIN source_connections sc ON sc.account_id=r.account_id
  WHERE ${where.join(' AND ')}`,
    )
    .get(...params);
}

/** Search rows for records only the person list found: the indexed document and its first chunk. */
function personHits(db: Db, recordIds: readonly string[], phrase: string | null = null): Map<string, SearchHit> {
  // With a phrase, the excerpt comes from the first chunk holding it (REV-29).
  const chunk = phrase
    ? `(SELECT c.text FROM rag_chunks c WHERE c.record_id=d.record_id AND ${PHRASE_CHUNK_SQL} ORDER BY c.seq LIMIT 1)`
    : '(SELECT ch.text FROM rag_chunks ch WHERE ch.record_id=d.record_id ORDER BY ch.seq LIMIT 1)';
  const doc = db.prepare(`SELECT d.record_id,d.account_id,d.kind,d.revision,d.title,d.timestamp,d.all_day,d.context,
   d.body_status,${chunk} text FROM rag_documents d WHERE d.record_id=?`);
  const phrases = phrase ? parseQuery(phrase).phrases : [];
  const out = new Map<string, SearchHit>();
  for (const id of recordIds) {
    const row = doc.get(...(phrase ? [phrase, id] : [id])) as
      | {
          record_id: string;
          account_id: string;
          kind: RagHit['source'];
          revision: number;
          title: string;
          timestamp: number | null;
          all_day: number;
          context: RagHit['context'];
          body_status: RagHit['bodyStatus'];
          text: string | null;
        }
      | undefined;
    if (!row) continue;
    out.set(id, {
      recordId: row.record_id,
      accountId: row.account_id,
      source: row.kind,
      kind: 'content',
      revision: row.revision,
      title: row.title || null,
      timestamp: row.timestamp,
      allDay: row.all_day === 1,
      context: row.context,
      bodyStatus: row.body_status,
      snippet: row.text ? snippet(row.text, phrases) : '',
      score: 0,
      matchedBy: 'person',
      // Placeholders: composeWithPeople reads the page's provenance once (currentProvenance), from the record's current
      // version, which is the one its current document was built from.
      version: null,
      sourceStatus: { ...CURRENT_SOURCE_STATUS },
    });
  }
  return out;
}

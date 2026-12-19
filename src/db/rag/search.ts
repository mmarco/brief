import { CALENDAR_KINDS_SQL, meetingBounds, meetingPredicate, selectRankedMeetings } from '../source/meetingSelection';
/**
 * Hybrid search: FTS5 (BM25) + sqlite-vec KNN fused with Reciprocal Rank
 * Fusion, ported from sqlite-rag-mcp `search.py` and `server.py` `run_search`
 * (UPSTREAM.md differences 3 and 4). Synchronous; the caller embeds the query.
 */
import { accountModeSql, accountsInMode } from '../accountMode';
import { searchFiles } from '../fileIndex/search';
import type { Db } from '../index';
import { retrievalProvenance, sourceEligibleSql } from '../source/sourceRetrieval';
import type { RagHit, RagMode, RagResult, RagWarning, RagScope } from '../../shared/web/ragSearch';
import { RAG_K_DEFAULT } from '../../shared/web/ragSearch';
import { recordBoundsSql } from '../recordBounds';
import { contactPartySql, peoplePartySql } from '../contacts/contactRelations';
import { attachmentKindFilterParams, attachmentKindFilterSql } from '../source/sourceAttachments';
import { sourceParticipantRoles } from '../contacts/participantRoles';
import { normalizeQuery, parseQuery, phraseAnyExpr, phraseExpr } from './query';
import { vecBlob } from './schema';
import { SEARCH_GROUPS } from '../../shared/web/searchGroups';
import { cardRecordSql, slackProfileSql, unaskedCardsSql } from '../cardRecords';

/** The sources a Search tab counts: every tab's, never the contact cards. */
const COUNTED_SOURCES = SEARCH_GROUPS.flatMap((group) => group.sources ?? []);

// upstream: search.py:14 (standard RRF damping constant)
export const RRF_K = 60;
// upstream: search.py:15 (hits each ranker contributes before fusion)
export const CANDIDATE_POOL = 30;
// upstream: server.py:24
export const SNIPPET_CHARS = 300;

export interface ChunkHit {
  rowid: number;
  recordId: string;
  seq: number;
  text: string;
  score: number;
  matchedBy: RagHit['matchedBy'];
}

// upstream: search.py:29
const rrfScore = (rank: number): number => 1 / (RRF_K + rank + 1);

/**
 * Current, eligible chunks only (UPSTREAM.md difference 3), for retrieval: current records and records retained
 * Deleted at source, each at its registry revision (a stale document never answers, before or after a lifecycle
 * change). `r`/`sc` name the record and its connection.
 */
const CURRENT = `JOIN rag_documents d ON d.record_id=c.record_id JOIN source_records r ON r.id=d.record_id
  JOIN source_connections sc ON sc.account_id=r.account_id WHERE ${sourceEligibleSql('r', 'sc', 'retrieval')} AND d.revision=r.revision`;

/** Every predicate is attached to current eligible documents before each ranker's LIMIT. */
export function scopedWhere(
  db: Db,
  scope?: RagScope,
  match?: string,
  phrases: readonly (readonly string[])[] = [],
  semantic?: { vector: Float32Array; cutoff: number },
): { sql: string; params: unknown[] } {
  const where: string[] = [],
    params: unknown[] = [];
  // The account mode shows whole accounts (add-account-modes D4), with or without a scope.
  const mode = accountModeSql(db, 'd.account_id');
  if (mode) {
    where.push(mode.sql);
    params.push(...mode.params);
  }
  if (!scope) return { sql: where.length ? ` AND ${where.join(' AND ')}` : '', params };
  if (scope.sources?.length) {
    where.push(`d.kind IN (${scope.sources.map(() => '?').join(',')})`);
    params.push(...scope.sources);
  }
  // `sources: ["slack"]` (the Messages tab, or Ask) means Slack's messages, not its profile cards (D117).
  const cards = unaskedCardsSql('r', scope.sources);
  if (cards) where.push(cards);
  const dates = recordBoundsSql('d', scope);
  if (dates) {
    where.push(dates.sql);
    params.push(...dates.params);
  }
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
  if (scope.mediaKind) {
    where.push(attachmentKindFilterSql('d'));
    params.push(...attachmentKindFilterParams(scope.mediaKind));
  }
  if (
    scope.meetings &&
    (!scope.sources?.length || scope.sources.some((s) => s === 'apple-calendar' || s === 'google-calendar'))
  ) {
    const period = meetingBounds(scope.meetings);
    const candidates = [...where, `d.kind IN (${CALENDAR_KINDS_SQL})`, sourceEligibleSql('r', 'sc', 'retrieval')];
    const args = [...params];
    if (period) {
      candidates.push(period.sql);
      args.push(...period.params);
    }
    if (match) {
      candidates.push(
        'd.record_id IN (SELECT rc.record_id FROM rag_chunks rc JOIN rag_fts ON rag_fts.rowid=rc.id WHERE rag_fts MATCH ?)',
      );
      args.push(match);
    }
    const all = phraseRecordSql('d.record_id', phrases);
    if (all) {
      candidates.push(all.sql);
      args.push(...all.params);
    }
    const selected = meetingPredicate(
      scope.meetings,
      {
        sql: `SELECT d.record_id FROM rag_documents d JOIN source_records r ON r.id=d.record_id AND r.revision=d.revision JOIN source_connections sc ON sc.account_id=r.account_id WHERE ${candidates.join(' AND ')}`,
        params: args,
      },
      semantic && !scope.meetings.expand
        ? {
            sql: `(SELECT CASE WHEN nearest<=? THEN 0 ELSE nearest+1 END FROM (SELECT min(vec_distance_L2(sv.embedding,?)) nearest FROM rag_chunks ch JOIN rag_vec sv ON sv.rowid=ch.id WHERE ch.record_id=e.record_id${match ? ' AND ch.id IN (SELECT rowid FROM rag_fts WHERE rag_fts MATCH ?)' : ''}))`,
            params: [semantic.cutoff, vecBlob(semantic.vector), ...(match ? [match] : [])],
          }
        : undefined,
    );
    where.push(selected.sql);
    params.push(...selected.params);
  }
  return { sql: where.map((w) => ` AND ${w}`).join(''), params };
}

/** BM25 over FTS5. Never raises on a malformed query. upstream: search.py `lexical_search` */
export function lexicalSearch(db: Db, query: string, topK: number = CANDIDATE_POOL, scope?: RagScope): ChunkHit[] {
  const match = normalizeQuery(query);
  if (!match) return [];
  let rows: { rowid: number; rank: number; record_id: string; seq: number; text: string }[];
  try {
    const narrowed = scopedWhere(db, scope, match, parseQuery(query).phrases);
    // Several quoted phrases: every one is required somewhere in the record (REV-29).
    const all = phraseRecordSql('c.record_id', parseQuery(query).phrases);
    if (all) {
      narrowed.sql += ` AND ${all.sql}`;
      narrowed.params.push(...all.params);
    }
    rows = db
      .prepare(
        `SELECT f.rowid rowid,f.rank rank,c.record_id,c.seq,c.text FROM rag_fts f JOIN rag_chunks c ON c.id=f.rowid
      ${CURRENT}${narrowed.sql} AND rag_fts MATCH ? ORDER BY f.rank LIMIT ?`,
      )
      .all(...narrowed.params, match, topK) as typeof rows;
  } catch (error) {
    // The class and SQLite code only: an FTS5 syntax error's message quotes the typed query.
    const code = (error as { code?: unknown } | null)?.code;
    console.warn(
      `[search] FTS query failed: ${error instanceof Error ? error.name : 'unknown'}${typeof code === 'string' && /^SQLITE_[A-Z_]{1,40}$/.test(code) ? ` ${code}` : ''}`,
    );
    return [];
  }
  // FTS5 rank is negative BM25 (lower = better): map to a positive score.
  return rows.map((r) => ({
    rowid: r.rowid,
    recordId: r.record_id,
    seq: r.seq,
    text: r.text,
    score: 1 / (1 - r.rank + 1),
    matchedBy: 'lexical',
  }));
}

/** The most matching records one tab-count pass reads; past it every tab says "N+". */
export const COUNT_CAP = 5000;
/** The most matching chunks it scans, so very long documents cannot stretch the pass either. */
export const COUNT_CHUNK_CAP = 50000;

/**
 * Records per source whose current, eligible indexed text matches the typed
 * words as keywords (add-search-source-filters): the Search page's tab
 * counts. Each record once, however many of its chunks match; meaning-only
 * matches have no count.
 *
 * One pass scans at most `chunkCap` matching chunks and reads at most `cap`
 * distinct matching records across every tab's sources, so neither a very
 * common word nor a few very long documents can hold the retrieval worker's
 * one thread (an uncapped count took ~0.7 s on 200,000 records). FTS drives
 * the scan and the source is filtered after it, so a cap per source would
 * rescan everything for each source below it. When either cap is reached,
 * every counted source is listed in `capped`: its count is a lower bound.
 * Contact cards belong to no tab, Slack's profile cards included (D117). The
 * query is sanitized, so an error here is the database's and propagates: the
 * tabs then show no counts rather than zeros.
 */
export function countBySource(
  db: Db,
  query: string,
  cap: number = COUNT_CAP,
  chunkCap: number = COUNT_CHUNK_CAP,
  contactId?: string,
): { counts: Partial<Record<RagHit['source'], number>>; capped: RagHit['source'][] } {
  const match = normalizeQuery(query);
  const counts: Partial<Record<RagHit['source'], number>> = {};
  if (!match) return { counts, capped: [] };
  const all = phraseRecordSql('c.record_id', parseQuery(query).phrases);
  const mode = accountModeSql(db, 'd.account_id');
  const chunkMatches = contactId
    ? `SELECT rag_fts.rowid FROM rag_fts JOIN rag_chunks c ON c.id=rag_fts.rowid ${CURRENT} AND rag_fts MATCH ? AND ${contactPartySql('r')}${mode ? ` AND ${mode.sql}` : ''} LIMIT ?`
    : 'SELECT rowid FROM rag_fts WHERE rag_fts MATCH ? LIMIT ?';
  const matchArgs = contactId ? [match, contactId, ...(mode?.params ?? [])] : [match];
  const chunks = db
    .prepare(`SELECT count(*) FROM (${chunkMatches})`)
    .pluck()
    .get(...matchArgs, chunkCap + 1) as number;
  const rows = db
    .prepare(
      `SELECT kind, count(*) n FROM (SELECT DISTINCT c.record_id, d.kind kind
      FROM (${chunkMatches}) f JOIN rag_chunks c ON c.id=f.rowid
      ${CURRENT} AND d.kind IN (${COUNTED_SOURCES.map(() => '?').join(',')}) AND NOT ${slackProfileSql('r')}${all ? ` AND ${all.sql}` : ''} ${mode ? ` AND ${mode.sql}` : ''} LIMIT ?) GROUP BY kind`,
    )
    .all(...matchArgs, chunkCap, ...COUNTED_SOURCES, ...(all?.params ?? []), ...(mode?.params ?? []), cap + 1) as {
    kind: RagHit['source'];
    n: number;
  }[];
  let total = 0;
  for (const row of rows) {
    counts[row.kind] = row.n;
    total += row.n;
  }
  // Past either cap the pass stopped early: what it saw is real, and every tab is a lower bound.
  return { counts, capped: total > cap || chunks > chunkCap ? [...COUNTED_SOURCES] : [] };
}

/** Whether a scope narrows the candidates (anything but the card exclusion every scope carries). */
function narrows(scope: RagScope): boolean {
  return (
    !!scope.sources?.length ||
    scope.from !== undefined ||
    scope.to !== undefined ||
    !!scope.contactId ||
    !!scope.threadKey ||
    !!scope.mediaKind ||
    scope.group !== undefined ||
    scope.relationship !== undefined
  );
}

/**
 * The most extra nearest neighbours an empty scope fetches so Slack's profile
 * chunks can be dropped after the global KNN without shortening the pool.
 * vec0 caps k at 4096; the pool is at most 150, so 150 + 500 stays far below.
 */
export const SLACK_CARD_KNN_EXTRA_MAX = 500;

/**
 * Slack profile chunks the global KNN may return, at most
 * SLACK_CARD_KNN_EXTRA_MAX: each profile is one short document (one chunk).
 * Driven from slack_profiles (CROSS JOIN fixes the order) into rag_chunks'
 * (record_id, seq) key and stopped at the cap, so the read costs at most
 * that many profiles and probes, never a pass over the corpus' chunks
 * (scopedSearch.test.ts pins the plan).
 */
export function slackCardChunks(db: Db): number {
  return db
    .prepare(
      `SELECT count(*) FROM (SELECT 1 FROM slack_profiles p CROSS JOIN rag_chunks c ON c.record_id=p.record_id LIMIT ?)`,
    )
    .pluck()
    .get(SLACK_CARD_KNN_EXTRA_MAX) as number;
}

/**
 * The chunk `c` holds a quoted phrase (bound as one FTS5 expression from `phraseAnyExpr`, `[a-z0-9]` pieces only).
 * complete-uat-ws05-search-drive D2.
 */
export const PHRASE_CHUNK_SQL = 'c.id IN (SELECT rowid FROM rag_fts WHERE rag_fts MATCH ?)';

/**
 * The record `recordId` (an SQL expression) holds every quoted phrase somewhere in its current indexed text, each
 * phrase bound as its own FTS5 expression; null for fewer than two phrases, where the chunk's own match already
 * proves it (REV-29: every phrase per record, not per chunk).
 */
export function phraseRecordSql(
  recordId: string,
  phrases: readonly (readonly string[])[],
): { sql: string; params: string[] } | null {
  if (phrases.length < 2) return null;
  return {
    sql: phrases
      .map(
        () =>
          `${recordId} IN (SELECT pc.record_id FROM rag_chunks pc WHERE pc.id IN (SELECT rowid FROM rag_fts WHERE rag_fts MATCH ?))`,
      )
      .join(' AND '),
    params: phrases.map(phraseExpr),
  };
}

/** KNN over sqlite-vec. upstream: search.py `semantic_search` */
// gstack-shortcut(dec-717ff13d): global KNN like upstream, eligibility joined
// afterwards, so chunks of a deleting account can shorten a page until cleanup.
//
// A narrowing scope measures exact distance over its eligible chunks. An empty
// scope (Ask's record-only search: leave out Slack's profile cards, nothing
// else; src/db/cardRecords.ts) keeps the global KNN and over-fetches by the
// Slack profile chunks it could return (at most SLACK_CARD_KNN_EXTRA_MAX), then
// drops them before RRF. Worst case: more than that many profile chunks
// nearer than the pool's last other chunk shorten the semantic leg by the
// excess, like the ineligible chunks above; the keyword leg filters before
// its limit and is never short.
export function semanticSearch(
  db: Db,
  queryVector: Float32Array,
  topK: number = CANDIDATE_POOL,
  scope?: RagScope,
  query?: string,
): ChunkHit[] {
  const queryPhrases = query ? parseQuery(query).phrases : [];
  // Treat the ranker's ordinary nearest-neighbour pool (including distance ties) as semantic matches.
  // Select the earliest matching occurrence in that pool; if only a later exception matches, it can represent the series.
  const neighbourhood =
    scope?.meetings && !scope.meetings.expand && scope.meetings.intent !== 'past'
      ? (db
          .prepare(
            'WITH neighbors AS MATERIALIZED (SELECT distance FROM rag_vec WHERE embedding MATCH ? AND k=? ORDER BY distance) SELECT max(distance) cutoff FROM neighbors',
          )
          .get(vecBlob(queryVector), topK) as { cutoff: number | null })
      : undefined;
  const narrowed = scopedWhere(
    db,
    scope,
    phraseAnyExpr(queryPhrases) ?? undefined,
    queryPhrases,
    neighbourhood?.cutoff != null ? { vector: queryVector, cutoff: neighbourhood.cutoff } : undefined,
  );
  // Under Work or Personal the global KNN also returns chunks of hidden accounts, which the join then drops. Fetch
  // more neighbours (vec0 allows 4096) so the leg is rarely short (add-account-modes D4).
  const modeFetch = accountsInMode(db) ? 8 : 1;
  // A quoted phrase (REV-29) narrows the candidates to the chunks that hold every phrase, before the limit; their
  // exact distance is measured like a narrowing scope's, so no global KNN pool can hide a phrase match, and every
  // chunk this leg returns carries the phrase for its record's excerpt.
  const phrases = query === undefined ? [] : parseQuery(query).phrases;
  const phrase = phraseAnyExpr(phrases);
  if (phrase) {
    narrowed.sql += ` AND ${PHRASE_CHUNK_SQL}`;
    narrowed.params.push(phrase);
    const all = phraseRecordSql('c.record_id', phrases);
    if (all) {
      narrowed.sql += ` AND ${all.sql}`;
      narrowed.params.push(...all.params);
    }
  }
  const exact = () =>
    db
      .prepare(
        `SELECT v.rowid rowid,vec_distance_L2(v.embedding, ?) distance,c.record_id,c.seq,c.text
      FROM rag_chunks c JOIN rag_vec v ON v.rowid=c.id ${CURRENT}${narrowed.sql}
      ORDER BY distance LIMIT ?`,
      )
      .all(vecBlob(queryVector), ...narrowed.params, topK);
  let rows: unknown[];
  if (phrase || (scope && narrows(scope))) {
    rows = exact();
  } else {
    // Keep ordinary Ask on the vec0 KNN index. Widen only if excluded future copies
    // occupied the nearest neighbours. Beyond vec0's limit use the exact scoped read.
    const nearest = db.prepare(`SELECT v.rowid rowid,v.distance distance,c.record_id,c.seq,c.text
      FROM (SELECT rowid,distance FROM rag_vec WHERE embedding MATCH ? AND k=?) v JOIN rag_chunks c ON c.id=v.rowid
      ${CURRENT}${narrowed.sql} ORDER BY v.distance LIMIT ?`);
    let k = Math.min(4096, (topK + (scope || modeFetch > 1 ? slackCardChunks(db) : 0)) * modeFetch);
    for (;;) {
      rows = nearest.all(vecBlob(queryVector), k, ...narrowed.params, topK);
      if (!scope?.meetings || rows.length >= topK || !db.prepare('SELECT 1 FROM rag_chunks LIMIT 1 OFFSET ?').get(k))
        break;
      if (k === 4096) {
        rows = exact();
        break;
      }
      k = Math.min(4096, k * 2);
    }
  }
  const typed = rows as { rowid: number; distance: number; record_id: string; seq: number; text: string }[];
  return typed.map((r) => ({
    rowid: Number(r.rowid),
    recordId: r.record_id,
    seq: r.seq,
    text: r.text,
    score: 1 / (1 + r.distance),
    matchedBy: 'semantic',
  }));
}

/** Fuse semantic and lexical rankings with RRF. upstream: search.py `hybrid_search` */
export function hybridSearch(
  db: Db,
  query: string,
  queryVector: Float32Array,
  topK: number = RAG_K_DEFAULT,
  scope?: RagScope,
): ChunkHit[] {
  const pool = Math.max(CANDIDATE_POOL, topK * 3);
  const semHits = semanticSearch(db, queryVector, pool, scope, query);
  const lexHits = lexicalSearch(db, query, pool, scope);
  const scores = new Map<number, number>(),
    meta = new Map<number, ChunkHit>();
  semHits.forEach((hit, rank) => {
    scores.set(hit.rowid, (scores.get(hit.rowid) ?? 0) + rrfScore(rank));
    meta.set(hit.rowid, hit);
  });
  lexHits.forEach((hit, rank) => {
    scores.set(hit.rowid, (scores.get(hit.rowid) ?? 0) + rrfScore(rank));
    const prior = meta.get(hit.rowid);
    if (prior) meta.set(hit.rowid, { ...prior, matchedBy: 'semantic+lexical' });
    else meta.set(hit.rowid, hit);
  });
  // Stable sort over insertion order, like Python's sorted().
  const ranked = [...scores].sort((a, b) => b[1] - a[1]).map(([rowid, score]) => ({ ...meta.get(rowid)!, score }));
  return selectRankedMeetings(db, ranked, scope?.meetings).slice(0, topK);
}

/** Whitespace collapsed, cut at a word boundary. upstream: server.py `_snippet` */
export function snippet(text: string, phrases: readonly (readonly string[])[] = []): string {
  const collapsed = text.split(/\s+/u).filter(Boolean).join(' ');
  let points = Array.from(collapsed);
  if (points.length <= SNIPPET_CHARS) return collapsed;
  // With quoted phrases (REV-29) the excerpt starts shortly before the first one, so the row shows it.
  const at = firstPhraseAt(points, phrases);
  let lead = '';
  if (at > SNIPPET_LEAD) {
    const from = points.lastIndexOf(' ', at - SNIPPET_LEAD);
    points = points.slice(from >= 0 ? from + 1 : at - SNIPPET_LEAD);
    lead = '… ';
  }
  if (points.length <= SNIPPET_CHARS) return lead + points.join('');
  const head = points.slice(0, SNIPPET_CHARS).join('');
  const cut = head.lastIndexOf(' ');
  return lead + (cut >= 0 ? head.slice(0, cut) : head) + ' …';
}

/** Code points kept before a phrase in its excerpt. */
const SNIPPET_LEAD = 60;

/**
 * The code-point index where the first of `phrases` starts in `points`, folded like the index (lowercase, no
 * diacritics) and matched as whole `[a-z0-9]` words separated by anything else; -1 when none is found.
 */
function firstPhraseAt(points: readonly string[], phrases: readonly (readonly string[])[]): number {
  if (!phrases.length) return -1;
  let folded = '';
  const origin: number[] = [];
  points.forEach((point, i) => {
    for (const ch of point
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{Mn}/gu, '')) {
      folded += ch;
      origin.push(i);
    }
  });
  let best = -1;
  for (const words of phrases) {
    const match = new RegExp(`(?<![a-z0-9])${words.join('[^a-z0-9]+')}(?![a-z0-9])`, 'u').exec(folded);
    if (match && (best < 0 || origin[match.index]! < best)) best = origin[match.index]!;
  }
  return best;
}

interface DocumentRow {
  record_id: string;
  account_id: string;
  kind: RagHit['source'];
  revision: number;
  title: string;
  timestamp: number | null;
  all_day: number;
  context: RagHit['context'];
  body_status: RagHit['bodyStatus'];
  card: number;
  version_id: string | null;
}

/**
 * One result per record, at its best chunk's position, with that chunk's snippet (UPSTREAM.md difference 4), and its
 * provenance: the version its document was built from and the record's lifecycle. A record however many versions it
 * keeps has one document, so it appears once; one purged since it was ranked is dropped.
 */
export function collapseToRecords(db: Db, chunks: readonly ChunkHit[], query?: string): RagHit[] {
  const phrases = query === undefined ? [] : parseQuery(query).phrases;
  const seen = new Set<string>(),
    rows: Array<{ row: DocumentRow; chunk: ChunkHit }> = [];
  // A card is a record property (a Slack profile shares its kind with Slack's messages, D117).
  const doc =
    db.prepare(`SELECT d.record_id,d.account_id,d.kind,d.revision,d.title,d.timestamp,d.all_day,d.context,d.body_status,
    coalesce(${cardRecordSql('r')},0) card,d.version_id FROM rag_documents d LEFT JOIN source_records r ON r.id=d.record_id WHERE d.record_id=?`);
  for (const chunk of chunks) {
    if (seen.has(chunk.recordId)) continue;
    seen.add(chunk.recordId);
    const row = doc.get(chunk.recordId) as DocumentRow | undefined;
    if (row) rows.push({ row, chunk });
  }
  const provenance = retrievalProvenance(db, new Map(rows.map(({ row }) => [row.record_id, row.version_id])));
  const hits: RagHit[] = [];
  for (const { row, chunk } of rows) {
    const known = provenance.get(row.record_id);
    if (!known) continue;
    hits.push({
      recordId: row.record_id,
      accountId: row.account_id,
      source: row.kind,
      kind: row.card || row.kind === 'apple-contacts' || row.kind === 'google-contacts' ? 'card' : 'content',
      revision: row.revision,
      title: row.title || null,
      timestamp: row.timestamp,
      allDay: row.all_day === 1,
      context: row.context,
      bodyStatus: row.body_status,
      snippet: snippet(chunk.text, phrases),
      score: chunk.score,
      matchedBy: chunk.matchedBy,
      ...known,
    });
  }
  return hits;
}

/**
 * Core search logic (upstream: server.py `run_search`). `queryVector` is null
 * when the query could not be embedded, in which case hybrid and semantic
 * requests answer lexically with `fallback` as the warning; a lexical request
 * never carries one.
 */
export function runRagSearch(
  db: Db,
  query: string,
  k: number,
  mode: RagMode,
  queryVector: Float32Array | null,
  fallback: RagWarning = 'model-unavailable',
  indexing = false,
  scope?: RagScope,
): RagResult {
  const modeUsed: RagMode = mode !== 'lexical' && !queryVector ? 'lexical' : mode;
  const chunks =
    modeUsed === 'semantic'
      ? semanticSearch(db, queryVector!, k, scope, query)
      : modeUsed === 'hybrid'
        ? hybridSearch(db, query, queryVector!, k, scope)
        : lexicalSearch(db, query, k, scope);
  const files = searchFiles(db, query, k, modeUsed === 'lexical' ? null : queryVector, scope);
  return {
    ...(files.length ? { files } : {}),
    hits: collapseToRecords(db, chunks, query),
    modeRequested: mode,
    modeUsed,
    ...(modeUsed !== mode ? { warning: fallback } : {}),
    indexing,
  };
}

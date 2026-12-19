import { selectedCalendarRecords } from '../../db/source/meetingSelection';
/**
 * `search`: hybrid retrieval with source, date, Contact and media constraints
 * applied inside each ranker before its candidate pool limit.
 *
 * It also resolves the query to people the way global Search does
 * (match-identifiers-in-search, `composeWithPeople` in src/db/search.ts, the
 * one owner): `people` lists each matched Contact once, a contact-card hit is
 * returned as its Contact unless `sources` asks for cards, and when the query
 * names one to three eligible people their newest records are fused into the
 * results, each naming the Contact it came through.
 */
import type { RagHit, RagWarning } from '../../shared/web/ragSearch';
import { RAG_K_DEFAULT } from '../../shared/web/ragSearch';
import type { Db } from '../../db/index';
import type { Bounds } from './dates';
import { askCited, snippetSent, toolRecord } from './records';
import { composeWithPeople, matchPeople, passesRecordFilters } from '../../db/search';
import { fail, type SegmentOwners, type ToolDeps, type ToolOutcome } from './types';
import { contactNameOwners, matchedNameOwners, nameSuggestionOwners } from '../../db/contacts/contactEvidenceOwners';
import { ownedMatch } from './people';
import type { ContactRecognition } from '../../shared/web/contactRecognition';
import type { RetrievalMetadata } from '../../shared/web/sourceRetrieval';
import type { SearchHit } from '../../shared/web/types';
import type { MediaKind, RagRole } from '../../shared/web/ragSearch';
import { dropPlaceholders, ignoredFields, peopleScopeNote, resolveToolScope } from './scope';
import { sharedPartiesOf } from './records';
import { attachmentKindSummary, readAttachmentFacts } from '../../db/source/sourceAttachments';
import { replyThreadKeysOf, threadKeysOf } from '../../db/threads';
import { asksForCards, holdsSlackCards } from '../../db/cardRecords';
import { parseQuery } from '../../db/rag/query';
import { readFileEvidence } from '../../db/fileIndex/read';
import { fileMatchForTool } from './files';

const SEARCH_DESCRIPTION_BASE =
  "Search currently indexed Content by words and meaning; an address, number or reference can be typed as written. Words in double quotes are a phrase every returned record must contain, together and in that order, however it was found (the result's phrases lists them); leave quotes out for broad matching, and quote only an exact phrase the user gave. For a topic, project or subject, pass people: false so names in the words do not pull in a Contact's records. The query needs at least one word: * is not a wildcard and filter names typed into it are not syntax. Sources, from/to dates, contactId/role, group, relationship and mediaKind are arguments that constrain candidates before ranking; group and relationship are the user's own words about people (Brief's context lists the groups), for a question about \"my family\" or \"my manager\"; ranking has no recency, so pass a from date and an exclusive to date for recent records. Returns at most k ranked records with snippets, source-reported attachment kinds, match reasons and cite tokens; this is not a complete inventory. Google Drive records contain imported names and metadata, plus a file's text only after an explicit get_record read_files; this tool never queries Google's online file-content index, and a Drive hit is not evidence of an unread file's contents. Query-matched Contacts appear under people, and up to three can contribute records within the same scope. A contact card is listed as its Contact unless card sources are requested. Slack (source slack) holds messages of the user's imported work Slack conversations; a message in a reply chain carries replyThreadId, which list_records takes to read that whole Slack thread; its profile cards are cards too, folded into their Contacts and returned as records only when a card source is requested. Use list_records and its cursor for complete indexed listings, get_record for whole text and attachment facts, and calendar_range for overlapping events. An image kind is metadata, not visual interpretation. Indexing or unimported source history limits no-match claims; retained records of disconnected accounts remain readable. A record retained after its source proved it deleted (a WhatsApp message deleted by its sender or the user, a note missing from its Obsidian vault, mail deleted at the provider) is still returned once, as the last version Brief acquired, labelled sourceStatus Deleted at source with its version: historical evidence, never current source state or new activity. A record without sourceStatus is current. Records deleted from Brief, notes excluded in Obsidian and accounts being deleted are never returned. Obsidian notes are the user's own writing, dated by their note date; they have no participants.";

export const SEARCH_DESCRIPTION = `${SEARCH_DESCRIPTION_BASE} Contact matches report known/unknown status, nameKnown, officialNameSource and incomplete recognition. A current observed name suggestion may identify a possible Contact, marked unapproved, but never verifies an alias or contributes that Contact's records through the person leg. Use a Brief or imported Contact Group scopeName from brief_context; a duplicate bare name returns qualified choices. Indexed file matches appear separately under files with exact revision, page, match type, bounded snippet and cite token. A visual match reflects the image embedding, not a complete description. Coverage can be partial or unknown.`;

/** Whether a hit satisfies the source and date constraints (half-open range; undated records drop when bounded). */
export function passesFilters(
  hit: Pick<RagHit, 'source' | 'timestamp' | 'allDay'>,
  filters: { sources?: readonly string[] | undefined } & Bounds,
): boolean {
  return passesRecordFilters(hit, filters);
}

const WARNINGS: Record<RagWarning, string> = {
  'model-disabled':
    'Meaning search is off (no embedding model is enabled in Settings); these are keyword matches only.',
  'model-unavailable':
    'Meaning search is unavailable (the local embedding model is not answering); these are keyword matches only.',
  'embedding-failed': 'The query could not be embedded; these are keyword matches only.',
  'sqlite-vec-unavailable': 'Meaning search is unavailable on this Mac; these are keyword matches only.',
};

export function accountLabels(db: Db, accountIds: readonly string[]): Map<string, string | null> {
  const ids = [...new Set(accountIds)];
  if (!ids.length) return new Map();
  const rows = db
    .prepare(
      `SELECT id,COALESCE(label,account_key) label FROM source_accounts WHERE id IN (${ids.map(() => '?').join(',')})`,
    )
    .all(...ids) as { id: string; label: string | null }[];
  return new Map(rows.map((r) => [r.id, r.label]));
}

/** People listed per call; the person leg itself takes at most three. */
const PEOPLE_LIMIT = 8;
const MATCHED_BY: Record<SearchHit['matchedBy'], string> = {
  'semantic+lexical': 'keyword and meaning',
  semantic: 'meaning',
  lexical: 'keyword',
  person: 'through a person',
};

export interface SearchArgs {
  query: string;
  k?: number | undefined;
  sources?: RetrievalMetadata['source'][] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  contactId?: string | undefined;
  role?: RagRole | undefined;
  threadId?: string | undefined;
  mediaKind?: MediaKind | undefined;
  /** The user's group by name, or a relationship word (add-contact-management). */
  group?: string | undefined;
  relationship?: string | undefined;
  /** false: the engine's records only, no Contact matching or person leg (broaden-ask-tools: topic searches). */
  people?: boolean | undefined;
}

/** The engine is not answering: name what still works (broaden-ask-tools: no error invites the same call again). */
export const SEARCH_UNAVAILABLE =
  'Search is unavailable right now (the search engine is not answering). Use list_records, list_threads or count_records, which keep working, or answer with what you have.';

/** A query with no letter or digit in any script (`*`, punctuation) cannot match anything by words. */
export const SEARCH_NEEDS_WORDS =
  'search needs at least one word (* is not a wildcard). To list records by source, date or Contact, use list_records.';

/** A value sent as is, recorded under `path` with the records it came from (none: it stays text). */
function ownedName<T>(owners: SegmentOwners[], path: Array<string | number>, recordIds: string[], value: T): T {
  if (recordIds.length) owners.push({ path, recordIds });
  return value;
}

/** A Contact's displayed name, with the cards it came from recorded under `path` (a name the user gave has none). */
function ownedDisplayName(
  db: ToolDeps['db'],
  owners: SegmentOwners[],
  path: Array<string | number>,
  contactId: string,
  name: string,
  recognition: ContactRecognition | undefined,
): string {
  const recordIds = contactNameOwners(db, contactId, name, recognition);
  if (recordIds.length) owners.push({ path, recordIds });
  return name;
}

export async function search(deps: ToolDeps, given: SearchArgs, signal?: AbortSignal): Promise<ToolOutcome> {
  const { args, ignored } = dropPlaceholders(given);
  if (!/[\p{L}\p{N}]/u.test(args.query)) return fail(SEARCH_NEEDS_WORDS);
  const k = args.k ?? RAG_K_DEFAULT;
  const resolved = resolveToolScope(deps.db, args, deps.zone);
  if (resolved && 'error' in resolved) return fail(resolved.error);
  const scope = deps.meetings ? { ...resolved, meetings: deps.meetings } : resolved;
  const retrieval = deps.retrieval();
  if (!retrieval) return fail(SEARCH_UNAVAILABLE);
  const filters = scope ?? {};
  // A record-only search folds no card, so Slack's profile cards must leave the engine's candidates before ranking,
  // or many matching profiles could fill the pool (D117). An empty scope does that: every scope leaves them out
  // (src/db/cardRecords.ts): the keyword leg filters them before its limit, and the vector leg keeps the global KNN,
  // over-fetched by the Slack profile chunks and filtered before fusion (semanticSearch). Only when Slack cards are
  // stored; a Brief profile without them sends the unscoped request unchanged.
  const recordOnly = args.people === false && !scope && holdsSlackCards(deps.db);
  const engineScope = scope ?? (recordOnly ? {} : undefined);
  let result;
  try {
    result = await retrieval.query(
      { query: args.query, k, mode: 'hybrid', ...(engineScope ? { scope: engineScope } : {}) },
      signal,
    );
  } catch (err) {
    if (signal?.aborted) throw err;
    return fail(SEARCH_UNAVAILABLE);
  }
  signal?.throwIfAborted();
  // A worker can write concurrently: currency checks and attachment summaries
  // must observe one database snapshot before the returned copies are frozen.
  return deps.db.transaction((): ToolOutcome => {
    const withPeople = args.people !== false;
    // Naming a card source asks for cards as records; `slack` alone means Slack's messages (D117, src/db/cardRecords.ts).
    const foldCards = withPeople && !asksForCards(args.sources);
    const matched = withPeople
      ? matchPeople(deps.db, args.query, deps.region, PEOPLE_LIMIT, deps.now())
      : { people: [], truncated: false, exhaustive: true };
    const composed = composeWithPeople(deps.db, matched, result.hits, {
      limit: PEOPLE_LIMIT,
      foldCards,
      now: deps.now(),
      filters,
      requireCurrentHits: true,
      query: args.query,
    });
    // The quoted phrases every record had to contain (REV-29), as typed words, so the model sees the constraint.
    const phrases = parseQuery(args.query).phrases.map((words) => words.join(' '));
    const calendarHits = composed.hits.filter((h) => h.source === 'apple-calendar' || h.source === 'google-calendar');
    const selected = deps.meetings
      ? selectedCalendarRecords(
          deps.db,
          calendarHits.map((h) => h.recordId),
          deps.meetings,
        )
      : null;
    const kept = composed.hits
      .filter(
        (h) =>
          !selected || (h.source !== 'apple-calendar' && h.source !== 'google-calendar') || selected.has(h.recordId),
      )
      .slice(0, k);
    const labels = accountLabels(
      deps.db,
      kept.map((h) => h.accountId),
    );
    const attachments = new Map(
      kept.map((hit) => [hit.recordId, attachmentKindSummary(readAttachmentFacts(deps.db, hit.source, hit.recordId))]),
    );
    const threads = threadKeysOf(
      deps.db,
      kept.map((hit) => hit.recordId),
    );
    const replyThreads = replyThreadKeysOf(
      deps.db,
      kept.map((hit) => hit.recordId),
    );
    const shared = sharedPartiesOf(
      deps.db,
      kept.map((hit) => hit.recordId),
    );
    // Each hit as Ask receives it: a Teams record under its Teams citation, the one form (unify-teams-shared-surfaces).
    const cited = kept.flatMap((hit) => {
      const value = askCited(deps.db, snippetSent(hit, attachments.get(hit.recordId)), {
        ...toolRecord(
          { ...hit, threadKey: threads.get(hit.recordId), replyThreadKey: replyThreads.get(hit.recordId) },
          labels.get(hit.accountId) ?? null,
          deps.zone,
        ),
        snippet: hit.snippet,
        attachments: attachments.get(hit.recordId),
        matchedBy: MATCHED_BY[hit.matchedBy],
        ...(hit.via?.length ? { people: hit.via } : {}),
        ...(shared.has(hit.recordId) ? { sharedParties: shared.get(hit.recordId) } : {}),
      });
      return value ? [value] : [];
    });
    // Record-derived values and the records each came from (retain-deleted-source-records): Ask's evidence capture.
    const owners: SegmentOwners[] = [];
    const fileMatches = (result.files ?? []).slice(0, k).flatMap((match) => {
      const evidence = readFileEvidence(deps.db, match.id, match.revision, match.page, filters);
      if (!evidence) return [];
      const projected = fileMatchForTool({
        ...match,
        title: evidence.title,
        source: evidence.source,
        recordId: evidence.recordId,
        accountId: evidence.accountId,
        pageCount: evidence.pageCount,
      });
      return [{ evidence, projected }];
    });
    return {
      ok: true,
      sent: cited.map((value) => value.sent),
      files: fileMatches.map(({ evidence, projected }) => ({
        evidence,
        sentText: JSON.stringify(projected),
      })),
      owners,
      data: {
        ...(composed.contacts.length
          ? {
              people: composed.contacts.map((c, i) => ({
                contactId: c.id,
                name: ownedDisplayName(deps.db, owners, ['people', i, 'name'], c.id, c.displayName, c.recognition),
                kind: c.kind ?? 'person',
                contactStatus: c.status ?? 'unknown',
                nameKnown: c.nameKnown ?? false,
                officialNameSource: c.recognition?.officialNameSource ?? 'identifier',
                incomplete: c.recognition?.incomplete ?? true,
                nameSuggestions: (c.nameSuggestions ?? []).map((suggestion, j) => {
                  owners.push({
                    path: ['people', i, 'nameSuggestions', j],
                    recordIds: nameSuggestionOwners(deps.db, suggestion),
                  });
                  return { ...suggestion, unapproved: true };
                }),
                ...(c.matchedUnapprovedName
                  ? {
                      matchedUnapprovedName: ownedName(
                        owners,
                        ['people', i, 'matchedUnapprovedName'],
                        matchedNameOwners(deps.db, c.nameSuggestions ?? [], c.matchedUnapprovedName),
                        c.matchedUnapprovedName,
                      ),
                    }
                  : {}),
                ...(c.matched
                  ? { matched: ownedMatch(deps.db, owners, ['people', i, 'matched'], c.id, c.matched) }
                  : {}),
              })),
            }
          : {}),
        records: cited.map((value) => value.data),
        files: fileMatches.map(({ projected }) => projected),
        scope: filters,
        ...(phrases.length ? { phrases } : {}),
        ...peopleScopeNote(deps.db, scope ?? undefined),
        ...ignoredFields(ignored),
        ranked: true,
        coverage: 'currently-indexed',
        ...(!cited.length && !result.indexing
          ? { emptyNote: 'No currently indexed match in this scope; this does not establish source-wide absence.' }
          : {}),
        ...(result.warning ? { note: WARNINGS[result.warning] } : {}),
        ...(result.indexing
          ? { indexing: true, incomplete: 'Records are still being indexed; results may be incomplete.' }
          : {}),
      },
    };
  })();
}

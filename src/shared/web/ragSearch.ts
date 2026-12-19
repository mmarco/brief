import { isMeetingSelection, type MeetingSelection } from './meetingSelection';
/**
 * The search engine's request and result shapes (openspec basic-rag-search).
 * Shared by the retrieval worker, main, preload and the renderer.
 */
import type { ContentContext } from './context';
import type { ContentBodyStatus } from './types/content';
import { MEDIA_KINDS, type MediaKind, type RetrievalMetadata } from './sourceRetrieval';
import type { RetrievalProvenance } from './sourceLifecycle';
export { MEDIA_KINDS };
export type { MediaKind };

export const RAG_MODES = ['hybrid', 'semantic', 'lexical'] as const;
export type RagMode = (typeof RAG_MODES)[number];
// upstream: server.py:156 (k=8) and :58 (clamped to 1-50)
export const RAG_K_DEFAULT = 8;
export const RAG_K_MAX = 50;
export const RAG_QUERY_MAX_CODEPOINTS = 512;

/** Why a hybrid or semantic request answered lexically. */
export type RagWarning = 'model-disabled' | 'model-unavailable' | 'embedding-failed' | 'sqlite-vec-unavailable';

export const RAG_ROLES = ['sender', 'recipient', 'any', 'organizer', 'attendee'] as const;
export type RagRole = (typeof RAG_ROLES)[number];
/** Resolved once at the MCP boundary; the engine applies every field before candidate limits. */
export interface RagScope {
  meetings?: MeetingSelection;
  from?: number;
  to?: number;
  allDayFrom?: number;
  allDayTo?: number;
  sources?: RetrievalMetadata['source'][];
  contactId?: string;
  role?: RagRole;
  /** A thread's key (src/db/threads.ts): only that mail thread's or chat's records. */
  threadKey?: string;
  mediaKind?: MediaKind;
  /**
   * Only records with a party in the user's group of this name, or whose
   * Contact has this relationship to the user (add-contact-management). Names,
   * not IDs, so a cursor re-reads membership on each page. `role`, without a
   * `contactId`, applies to that party.
   */
  group?: string;
  relationship?: string;
}
export interface RagRequest {
  query: string;
  k?: number;
  mode?: RagMode;
  scope?: RagScope;
}

/**
 * One record a search found. `version` is the acquired version its indexed text is and `sourceStatus` the record's
 * lifecycle: a Deleted at source hit is retained historical evidence (its last acquired version), never current
 * provider state (retain-deleted-source-records).
 */
export interface RagHit extends RetrievalProvenance {
  recordId: string;
  accountId: string;
  source: RetrievalMetadata['source'];
  kind: 'content' | 'card';
  revision: number;
  title: string | null;
  timestamp: number | null;
  context: ContentContext;
  bodyStatus: ContentBodyStatus;
  /** An all-day calendar occurrence: `timestamp` is its all-day date key (shared/web/allDayDate.ts), not an instant. */
  allDay: boolean;
  /** The best chunk's text, whitespace collapsed, about 300 characters. */
  snippet: string;
  score: number;
  matchedBy: 'lexical' | 'semantic' | 'semantic+lexical';
}

export interface RagResult {
  files?: import('./fileIndex').FileMatch[];
  hits: RagHit[];
  modeRequested: RagMode;
  modeUsed: RagMode;
  warning?: RagWarning;
  /** Records are still being indexed or embedded: an empty page is not a complete no-match. */
  indexing: boolean;
}

export interface RagAccountStatus {
  accountId: string;
  source: RetrievalMetadata['source'];
  documents: number;
  chunks: number;
  embedded: number;
}
export interface RagStatus {
  accounts: RagAccountStatus[];
  indexing: boolean;
  semantic: 'ready' | 'disabled' | 'unavailable';
}
/** Keyword-match counts per source kind (add-search-source-filters): records, not chunks; `capped` sources stopped at the cap; lower bounds while `indexing`. */
export interface RagSourceCounts {
  counts: Partial<Record<RagHit['source'], number>>;
  capped: RagHit['source'][];
  indexing: boolean;
}

export function isRagMode(value: unknown): value is RagMode {
  return value === 'hybrid' || value === 'semantic' || value === 'lexical';
}

/** Throws on a malformed request (the worker and main both check it). */
export function validateRagRequest(input: unknown): asserts input is RagRequest {
  if (!input || typeof input !== 'object') throw new Error('invalid-search');
  const r = input as Record<string, unknown>;
  if (typeof r.query !== 'string' || Array.from(r.query).length > RAG_QUERY_MAX_CODEPOINTS)
    throw new Error('invalid-search-query');
  if (r.k !== undefined && (!Number.isInteger(r.k) || (r.k as number) < 1 || (r.k as number) > RAG_K_MAX))
    throw new Error('invalid-search-k');
  if (r.mode !== undefined && !isRagMode(r.mode)) throw new Error('invalid-search-mode');
  if (r.scope !== undefined) {
    if (!r.scope || typeof r.scope !== 'object' || Array.isArray(r.scope)) throw new Error('invalid-search-scope');
    const s = r.scope as Record<string, unknown>;
    if (s.meetings !== undefined && !isMeetingSelection(s.meetings)) throw new Error('invalid-meeting-selection');
    if (
      s.sources !== undefined &&
      (!Array.isArray(s.sources) || !s.sources.length || s.sources.some((x) => typeof x !== 'string'))
    )
      throw new Error('invalid-search-sources');
    for (const key of ['from', 'to', 'allDayFrom', 'allDayTo']) {
      const value = s[key];
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value)))
        throw new Error('invalid-search-bounds');
    }
    if ((s.from === undefined) !== (s.allDayFrom === undefined) || (s.to === undefined) !== (s.allDayTo === undefined))
      throw new Error('invalid-search-bounds');
    if (s.contactId !== undefined && (typeof s.contactId !== 'string' || !s.contactId))
      throw new Error('invalid-search-contactId');
    if (
      s.role !== undefined &&
      (typeof s.role !== 'string' || !RAG_ROLES.includes(s.role as RagRole) || s.contactId === undefined)
    )
      throw new Error('invalid-search-role');
    if (s.threadKey !== undefined && (typeof s.threadKey !== 'string' || !s.threadKey))
      throw new Error('invalid-search-threadKey');
    if (s.mediaKind !== undefined && !MEDIA_KINDS.includes(s.mediaKind as MediaKind))
      throw new Error('invalid-search-mediaKind');
  }
}

import type { MeetingSelection } from '../../shared/web/meetingSelection';
/**
 * The Brief MCP tools' shared shapes (openspec mcp-tool-ask). Handlers are
 * pure functions over these dependencies, so the same handler serves the
 * in-process client now and a network transport later.
 */
import type { DriveReadOutcome } from '../../shared/web/googleDriveRead';
import type { Db } from '../../db/index';
import type { RagRequest, RagResult, RagStatus } from '../../shared/web/ragSearch';
import type { SourceEntry } from '../../shared/web/types';
import type { SourceLifecycleState, SourceVersionRef } from '../../shared/web/sourceLifecycle';
import type { SegmentOwners } from '../../db/ask/sourceEvidence';
import type { ContentContext } from '../../shared/web/context';
import type { ContentBodyStatus } from '../../shared/web/types';
import type { RetrievalMetadata } from '../../shared/web/sourceRetrieval';
import type { RecordScope } from '../../db/recordListing';
import type { CountGroupBy, RecordCounts } from '../../db/recordCounts';
import type { ListThreadsPage, ListThreadsQuery } from '../../db/threadListing';
import type { SentFile } from './files';

/**
 * The record reads that walk a whole scope (count_records, list_threads), run
 * off main's thread by the reader worker (broaden-ask-tools D6: they took
 * about half a second on the owner's profile). Without one the tools read
 * in-process, as tests and scripts do.
 */
export interface ScopeReader {
  countRecords(scope: RecordScope, groupBy: CountGroupBy, limit: number, zone: string): Promise<RecordCounts>;
  listThreads(query: ListThreadsQuery): Promise<ListThreadsPage>;
}

/** The retrieval worker, as main reaches it. */
export interface RetrievalApi {
  query(request: RagRequest, signal?: AbortSignal): Promise<RagResult>;
  status(): Promise<RagStatus>;
}

export interface ToolDeps {
  meetings?: MeetingSelection;
  db: Db;
  /** Undefined while the retrieval worker is not running. */
  retrieval: () => RetrievalApi | undefined;
  now: () => number;
  /** The Mac's IANA time zone. */
  zone: string;
  /** The Mac's region, for phone numbers. */
  region: string;
  /** The reader worker's scope reads; undefined runs them in-process. */
  scopeReader?: (() => ScopeReader | undefined) | undefined;
  /**
   * An explicit read of a Drive record's current text (`get_record` `read_files`, complete-uat-ws05-search-drive
   * D6): main fetches it and commits it as the record's source version. Undefined: reads are unavailable.
   */
  readDriveFile?: ((recordId: string, signal?: AbortSignal) => Promise<{ outcome: DriveReadOutcome }>) | undefined;
}

/**
 * A record whose text reached the model: what Ask freezes as a saved copy.
 * `entry.bodyMd` is exactly the text sent: a snippet, or the whole body.
 */
export interface SentRecord {
  entry: SourceEntry;
  sentAs: 'snippet' | 'whole';
  /**
   * The retained source version the text was read from, when the read carried provenance (retain-deleted-source-records):
   * Ask binds what it froze to that exact version (src/db/ask/sourceEvidence.ts).
   */
  version?: SourceVersionRef | null;
}

/**
 * A record-derived value in a result's data (a thread name, a name suggestion, a card-supplied Contact name or
 * address) and every record it came from: an internal side channel to Ask's evidence capture, never sent to the model
 * (retain-deleted-source-records, src/db/ask/sourceEvidence.ts).
 */
export type { SegmentOwners } from '../../db/ask/sourceEvidence';

export type ToolOutcome =
  | { ok: true; data: Record<string, unknown>; sent: SentRecord[]; files?: SentFile[]; owners?: SegmentOwners[] }
  | { ok: false; error: string };

/** One record as a tool reports it to the model. */
export interface ToolRecord {
  id: string;
  /** The exact citation token for this record. */
  cite: string;
  source: RetrievalMetadata['source'];
  account: string | null;
  title: string | null;
  /**
   * Local ISO 8601 date-time with offset, or null when the record is undated.
   * For an all-day calendar occurrence, its start date (`YYYY-MM-DD`), never a time.
   */
  date: string | null;
  /** Present on an all-day calendar occurrence, whose `date` is a date without a time. */
  allDay?: true;
  context: ContentContext;
  bodyStatus: ContentBodyStatus;
  /** The record's thread (a mail thread or chat), for list_records' and search's threadId. */
  threadId?: string;
  /** A Slack record's reply chain (its parent and replies), for list_records' and count_records' replyThreadId. */
  replyThreadId?: string;
  /**
   * Present only on a record that is not current (retain-deleted-source-records): a record retained after its source
   * proved it deleted is historical evidence, labelled Deleted at source. A record without it is current.
   */
  sourceStatus?: ToolSourceStatus;
  /** With `sourceStatus`: the acquired version the record's text is. */
  version?: SourceVersionRef | null;
}

/** A record's lifecycle as the model reads it: the user's label and when the deletion happened, as local times. */
export interface ToolSourceStatus {
  state: Exclude<SourceLifecycleState, 'current'>;
  /** The words Brief shows the user: "Deleted at source" (or "Deleted from Brief"). */
  label: string;
  /** The source's own deletion reason (for example source-deleted, sender-deleted, missing-from-vault). */
  reason: string | null;
  /** The provider's deletion time; null when the source does not report one (unknown, not "never"). */
  sourceDeletedAt: string | null;
  /** When Brief learned of the deletion. */
  observedAt: string | null;
}

export const fail = (error: string): ToolOutcome => ({ ok: false, error });

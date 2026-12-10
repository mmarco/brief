import type { Db } from '../index';
import type { SourceRecord } from './sourceRecords';
import {
  requireSource,
  type SnapshotScope,
  type SourceKind,
  type SourcePayload,
  type SourceContext,
} from '../../source/contract';
import type { NormalizedContent } from '../../shared/node/contentNormalization';
/** Only this shape crosses into projectors. Never hand them a stored raw payload. */
export interface SourceRead extends NormalizedContent {
  recordId: string;
  accountId: string;
  source: SourceKind;
  revision: number;
  context: SourceContext;
  timestamp: number | null;
}
export interface StoredSource {
  payload: SourcePayload;
  normalized: NormalizedContent;
}
/**
 * The provider check a write came from (complete-uat-ws03-chat-threads-stars D6): `startedAt` is when the driver's
 * run began, before any provider read, so a repository can tell a check that started before a confirmed star write
 * from one that started after it. Absent for a write no check is behind (body hydration, local republication).
 */
export interface SourceCheck {
  startedAt: number;
}
export interface SourceRepository {
  readonly source: SourceKind;
  readonly publicationPolicy: 'per-page' | 'on-complete';
  /** All methods participate in the caller transaction. No independent commit or I/O. */
  write(db: Db, record: SourceRecord, value: StoredSource, check?: SourceCheck): void;
  readStored(db: Db, record: SourceRecord): StoredSource | undefined;
  /**
   * Local hard purge only (account Delete, Delete from Brief): removes the record's storage and queues its owned
   * files. A source's own deletion never calls it: the record and its acquired versions are retained and marked
   * Deleted at source (`retainSourceDeletedRecords`, retain-deleted-source-records).
   */
  remove(db: Db, record: SourceRecord): void;
  /**
   * This delivery saw the record, whether or not its payload changed. Called
   * inside the publishing transaction for every upsert, so a source that
   * reconciles by SIGHTING rather than by deletion can record coverage
   * crash-safely. Apple Calendar uses it: iCloud Calendar does not report a deleted
   * event, so an occurrence a complete walk no longer returns is marked
   * rather than removed, and an unchanged occurrence must still count as
   * seen. Optional: a source that does not reconcile this way omits it, and
   * nothing else in the pipeline changes.
   */
  sighted?(db: Db, record: SourceRecord, value: StoredSource): void;
  /**
   * How a record the source confirmed unreachable (`access-lost`, complete-uat-ws05-search-drive D4) stops being
   * current: Access lost by default, or Deleted at source when the source's owner says the account's own record cannot
   * lose access (a Drive file it owns). Optional: only sources that send `access-lost` implement it.
   */
  unreachableState?(db: Db, record: SourceRecord): RetainedState;
  /**
   * The payload to ingest for an upsert of a record Brief holds: a source may carry forward state its acquisition does
   * not re-deliver (Drive's read text, while the provider version is unchanged; complete-uat-ws05-search-drive D6).
   * Called before the delivery is fingerprinted, so an unchanged result is an unchanged record. Optional.
   */
  carryForward?(db: Db, record: SourceRecord, payload: SourcePayload): SourcePayload;
  /** Reject unsupported scope semantics, including a source without a meaningful timestamp. */
  validateScope(scope: SnapshotScope): void;
  enumerateScope(db: Db, accountId: string, scope: SnapshotScope, afterId: string, limit: number): SourceRecord[];
  /** Pure, whole-snapshot identity preparation. Output is consumed only inside publication. */
  prepareSnapshot?(values: readonly StoredSource[]): unknown;
  publishSnapshot?(db: Db, accountId: string, values: readonly StoredSource[], prepared: unknown): void;
}
export type SourceRepositories = Partial<Record<SourceKind, SourceRepository>>;
/** How a retained record stops being current: proven deleted at source, or Access lost (complete-uat-ws05-search-drive D4). */
export type RetainedState = 'deleted-at-source' | 'access-lost';
export function sourceRepository(repositories: SourceRepositories, source: SourceKind): SourceRepository {
  const repo = repositories[source];
  requireSource(repo && repo.source === source, 'unregistered-source');
  return repo;
}
export function readSource(db: Db, repo: SourceRepository, record: SourceRecord): SourceRead | undefined {
  if (record.state !== 'live') return;
  const stored = repo.readStored(db, record);
  requireSource(stored, 'source-registry-inconsistent');
  return {
    ...stored.normalized,
    recordId: record.id,
    accountId: record.account_id,
    source: record.kind,
    revision: record.revision,
    context: stored.payload.context,
    timestamp: stored.payload.timestamp,
  };
}

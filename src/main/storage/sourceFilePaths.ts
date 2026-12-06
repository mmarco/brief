import type { Db } from '../../db/index';
import type { CleanupRow, FileNameSnapshot, FileOwnership } from '../../db/source/sourceFileJobs';

/** The file-job port shared by naming, relocation, and the source file store. */
export interface SourceFileJob {
  id: string;
  account_id: string;
  generation: number;
  fingerprint: string;
  temp_path: string | null;
  relative_path: string | null;
  requested_at?: number | null;
}
export interface SourceLocalFile {
  id: string;
  account_id: string;
  state: string;
  relative_path: string | null;
  byte_count: number | null;
  digest: string | null;
}
/** One source's file-job tables. Every method runs its own short transaction. */
export interface SourceFileJobs<J extends SourceFileJob> {
  /** The state a verified local file is in ('downloaded', 'copied'). */
  readonly readyState: string;
  readonly db: Db;
  readonly source: string;
  snapshot(id: string): FileNameSnapshot | undefined;
  pathInUse(path: string): boolean;
  pathQueued(path: string): boolean;
  assignPath(job: J, path: string): J;
  relocate(old: FileNameSnapshot, path: string, connectionGeneration: number, ownership: FileOwnership): void;
  queuePathCleanup(account: string, path: string, ownership: FileOwnership): void;
  recover(account: string): void;
  pending(account: string): J | undefined;
  claim(id: string, generation: number, temp: string, relative: string): J;
  current(job: J): boolean;
  preparePublication(job: J, bytes: number, digest: string): void;
  finish(job: J): void;
  fail(job: J, code: string): void;
  /** Returns a claimed job to pending (its paths queued for cleanup) after the pass itself was cancelled. */
  release(job: J): void;
  cleanupPage(account?: string): CleanupRow[];
  finishCleanup(id: string, error?: string): void;
  local(id: string): SourceLocalFile | undefined;
  markMissing(id: string): void;
}

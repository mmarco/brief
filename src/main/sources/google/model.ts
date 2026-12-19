import type { Db } from '../../../db/index.js';
import type { RunBackfillResult } from '../../workers/backfill-protocol.js';
import type { SyncRunResult } from '../../sourceSyncScheduler.js';
import type { GoogleSource } from '../../../db/google/googleAccounts.js';
import type { SourceContext } from '../context.js';
import type { BrowserSessionSpec } from '../../workers/backfill-protocol.js';
import type { GoogleBrowserPort } from './browserGmail.js';

/** The public decisions source-specific behavior callbacks may request. */
export interface GoogleBehaviorContext {
  readonly ctx: SourceContext;
  /** Main's browser session (add-browser-session-sources task 4.5); null in tests. */
  readonly browser?: GoogleBrowserPort | null;
  mark(kind: GoogleSource, key: string, next: Live | null): void;
}

export const SIGN_IN = 'google:sign-in';
export const slot = (kind: GoogleSource, accountId: string): string => `${kind}:${accountId}`;
export const filesSlot = (accountId: string): string => `gmail:files:${accountId}`;
export const liveKey = (kind: GoogleSource, key: string): string => `${kind}\u0000${key}`;

export interface Live {
  state: 'importing' | 'interrupted';
  message?: string;
}

export interface RunAccount {
  id: string;
  key: string;
  generation: number;
}

/** A source owns activation, worker spec and error mapping; the coordinator owns account fencing. */
export interface GoogleSourceBehavior {
  activate(db: Db, key: string, fullReimport: boolean): RunAccount;
  /** Starts eligible held files before a metadata dispatch. Only Gmail supplies this. */
  starting?(shared: GoogleBehaviorContext, db: Db, account: RunAccount): void;
  /** A run in the account's page (add-browser-session-sources task 4.5). */
  run(
    ctx: SourceContext,
    account: RunAccount,
    browser: BrowserSessionSpec,
    signal: AbortSignal,
    fullReimport: boolean,
  ): Promise<RunBackfillResult>;
  completed:
    ((shared: GoogleBehaviorContext, db: Db, account: RunAccount, result: RunBackfillResult) => void) | undefined;
  scheduled: ((shared: GoogleBehaviorContext, db: Db, account: RunAccount, result: SyncRunResult) => void) | undefined;
  failure(shared: GoogleBehaviorContext, key: string, error: unknown): void;
}

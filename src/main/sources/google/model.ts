import type { Db } from '../../../db/index.js';
import type { GmailCredentials, GmailTokens, GoogleScopeName } from '../../../connectors/gmail/auth.js';
import type { RunBackfillResult } from '../../workers/backfill-protocol.js';
import type { SyncRunResult } from '../../sourceSyncScheduler.js';
import type { GoogleSource } from '../../../db/google/googleAccounts.js';
import type { SourceContext } from '../context.js';

/** The public decisions source-specific behavior callbacks may request. */
export interface GoogleBehaviorContext {
  readonly ctx: SourceContext;
  mark(kind: GoogleSource, key: string, next: Live | null): void;
  credentialRevoked(key: string, message: string): void;
}

export const SCOPE: Record<GoogleSource, GoogleScopeName> = {
  gmail: 'gmail',
  'google-calendar': 'calendar',
  'google-contacts': 'contacts',
  'google-drive': 'drive',
};
export const SIGN_IN = 'google:sign-in';
export const slot = (kind: GoogleSource, accountId: string): string => `${kind}:${accountId}`;
export const filesSlot = (accountId: string): string => `gmail:files:${accountId}`;
export const liveKey = (kind: GoogleSource, key: string): string => `${kind}\u0000${key}`;

export interface Live {
  state: 'importing' | 'interrupted' | 'reconnect-needed';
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
  run(
    ctx: SourceContext,
    account: RunAccount,
    credentials: GmailCredentials,
    tokens: GmailTokens,
    signal: AbortSignal,
    fullReimport: boolean,
  ): Promise<RunBackfillResult>;
  completed:
    ((shared: GoogleBehaviorContext, db: Db, account: RunAccount, result: RunBackfillResult) => void) | undefined;
  scheduled: ((shared: GoogleBehaviorContext, db: Db, account: RunAccount, result: SyncRunResult) => void) | undefined;
  failure(shared: GoogleBehaviorContext, key: string, error: unknown): void;
}

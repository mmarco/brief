/**
 * The first part of main's failure path for a failed run of a browser source (`onRunFailure`, src/main/runtime.ts).
 * The schedule owner records source failures before this call or at scheduled settlement. This owner records only
 * legacy shared stops, then gives the current account and category to browser repair. A source-only incompatibility
 * leaves the browser identity connected.
 */
import type { Db } from '../../db/index';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import type { SourceKind } from '../../source/kinds';
import { describeSyncError, safeSyncError, type SyncErrorCategory } from '../sourceSyncErrors';
import { browserAccountOfRun } from './repairIpc';
import { recordBrowserStopSource } from './updateCheck';
import { getSourceConnection } from '../../db/source/sourceAccounts';

/**
 * Classifies a failed browser run for the binding that dispatched it. A stale binding changes no account state.
 */
export function recordBrowserRunStop(
  db: Db,
  source: SourceKind,
  accountId: string,
  generation: number,
  error: unknown,
): { account: BrowserAccountKey; category: SyncErrorCategory } | null {
  try {
    const connection = getSourceConnection(db, accountId);
    if (connection.generation !== generation || connection.enabled !== 1 || connection.phase !== 'idle') return null;
  } catch {
    return null;
  }
  const account = browserAccountOfRun(db, source, accountId);
  if (!account) return null;
  const safe = safeSyncError(error);
  const category = safe.category;
  // The legacy shared identity check still records its stopping source for account recovery.
  try {
    recordBrowserStopSource(db, accountId, category);
  } catch (recordError) {
    console.warn('[browser-session] stop not recorded:', describeSyncError(recordError));
  }
  return { account, category };
}

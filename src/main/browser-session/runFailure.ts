/**
 * The first part of main's failure path for a failed run of a browser source (`onRunFailure`, src/main/runtime.ts). A
 * run whose error is a changed web app records the stop on the source's schedule row (`recordBrowserStopSource`).
 * The caller then gives the account and the category to `browserRepair.runFailed`, which moves a connected account
 * to the state of the error (`recordBrowserFailure`). The acceptance suite runs the same 2 steps
 * (`src/index/testing/browserResilienceHarness.ts`).
 */
import type { Db } from '../../db/index';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import type { SourceKind } from '../../source/kinds';
import { describeSyncError, safeSyncError, type SyncErrorCategory } from '../sourceSyncErrors';
import { browserAccountOfRun } from './repairIpc';
import { recordBrowserStopSource } from './updateCheck';

/**
 * Records the stop of a failed run of `source` for `accountId`. Gives the browser account of the run and the category
 * of the error, or null when the source does not use the browser path.
 */
export function recordBrowserRunStop(
  db: Db,
  source: SourceKind,
  accountId: string,
  error: unknown,
): { account: BrowserAccountKey; category: SyncErrorCategory } | null {
  const account = browserAccountOfRun(db, source, accountId);
  if (!account) return null;
  const category = safeSyncError(error).category;
  // The source whose own read met a changed page: the recovery check runs its read again (D7).
  try {
    recordBrowserStopSource(db, accountId, category);
  } catch (recordError) {
    console.warn('[browser-session] stop not recorded:', describeSyncError(recordError));
  }
  return { account, category };
}

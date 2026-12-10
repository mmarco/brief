/**
 * Apple Calendar account identity and activation.
 *
 * An account is the Apple Account's iCloud Calendar. Its key is the Apple
 * Account's address, as the browser account's (D12).
 *
 * Nothing here enables an account on its own. `activateIcloudCalendarAccount`
 * runs only from an explicit Connect or Reimport. Legacy Content rows, retained
 * records or a checkpoint never enable a source account.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import {
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
  type SourceAccount,
} from '../source/sourceAccounts';
import { requireSource } from '../../source/contract';

export interface AppleCalendarSourceAccount {
  id: string;
  key: string;
  label: string | null;
  generation: number;
}

export interface AppleCalendarAccountState {
  account_id: string;
  window_start: number | null;
  window_end: number | null;
  walk_id: string | null;
  slices_done: number;
  first_walk_complete: number;
  last_run_at: number | null;
  last_error: string | null;
  cutover_phase: 'pending' | 'complete' | 'retired';
  cleanup_error: string | null;
}

export function appleCalendarAccounts(db: Db): SourceAccount[] {
  return db
    .prepare("SELECT * FROM source_accounts WHERE source='apple-calendar' ORDER BY account_key")
    .all() as SourceAccount[];
}

/**
 * Enable the iCloud Calendar account of an Apple Account (add-browser-session-sources task 11.3): its key is the Apple
 * Account's address, as the browser account's, so the 4 Apple sources share 1 key (D12).
 */
export function activateIcloudCalendarAccount(db: Db, address: string): AppleCalendarSourceAccount {
  requireSource(address.length > 0, 'empty-account-key');
  const account = ensureSourceAccount(db, 'apple-calendar', address, address);
  const current = getSourceConnection(db, account.id);
  requireSource(current.phase !== 'deleting', 'apple-calendar-cleanup-pending');
  const connection = current.enabled ? current : setSourceEnabled(db, account.id, true);
  return { id: account.id, key: account.account_key, label: account.label, generation: connection.generation };
}

/** Cancel, a revoked grant or Disconnect: stop this account's import, keep every record. */
export function disableAppleCalendarAccount(db: Db, accountId: string): void {
  setSourceEnabled(db, accountId, false);
}

export function appleCalendarAccountState(db: Db, accountId: string): AppleCalendarAccountState {
  const row = stmt(db, 'SELECT * FROM apple_calendar_account_state WHERE account_id=?').get(accountId) as
    AppleCalendarAccountState | undefined;
  return (
    row ?? {
      account_id: accountId,
      window_start: null,
      window_end: null,
      walk_id: null,
      slices_done: 0,
      first_walk_complete: 0,
      last_run_at: null,
      last_error: null,
      cutover_phase: 'pending',
      cleanup_error: null,
    }
  );
}
/** Merge one run's progress. Fenced: a disconnected or superseded run writes nothing. */
export function updateAppleCalendarAccountState(
  db: Db,
  accountId: string,
  generation: number,
  patch: Partial<Omit<AppleCalendarAccountState, 'account_id'>>,
): void {
  const apply = (): void => {
    const c = getSourceConnection(db, accountId);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    const current = appleCalendarAccountState(db, accountId);
    const next = { ...current, ...patch, account_id: accountId };
    stmt(
      db,
      `INSERT INTO apple_calendar_account_state(account_id,window_start,window_end,walk_id,slices_done,first_walk_complete,last_run_at,last_error,cutover_phase,cleanup_error)
     VALUES(@account_id,@window_start,@window_end,@walk_id,@slices_done,@first_walk_complete,@last_run_at,@last_error,@cutover_phase,@cleanup_error)
     ON CONFLICT(account_id) DO UPDATE SET window_start=excluded.window_start,window_end=excluded.window_end,walk_id=excluded.walk_id,
     slices_done=excluded.slices_done,first_walk_complete=excluded.first_walk_complete,last_run_at=excluded.last_run_at,
     last_error=excluded.last_error,cutover_phase=excluded.cutover_phase,cleanup_error=excluded.cleanup_error`,
    ).run(next);
  };
  db.inTransaction ? apply() : db.transaction(apply).immediate();
}

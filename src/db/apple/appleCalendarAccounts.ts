/**
 * Apple Calendar account identity and activation.
 *
 * An account is ONE EventKit source (EKSource): iCloud, an Exchange account, a
 * CalDAV account such as a Google calendar added to macOS, or the local On My
 * Mac store. Its key is `calendar-account:<EKSource.sourceIdentifier>`; the
 * account's title is only a label, because titles are user-editable and
 * duplicated across Macs. An account removed and re-added in macOS gets a new
 * identifier from EventKit and is therefore a new account
 * (`gstack-shortcut(dec-4a1c7b90)`).
 *
 * Nothing here enables an account on its own. Discovery records what the store
 * exposes; `activateAppleCalendarAccount` runs only from an explicit Connect
 * or Reimport. A macOS grant, legacy Content rows, retained records or a
 * checkpoint never enable a source account.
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

import { APPLE_CALENDAR_ACCOUNT_PREFIX, appleCalendarAccountKey } from '../../source/accountKeys';
export { APPLE_CALENDAR_ACCOUNT_PREFIX, appleCalendarAccountKey };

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
export function enabledAppleCalendarAccounts(db: Db): SourceAccount[] {
  return appleCalendarAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled);
}
export function appleCalendarAccountByKey(db: Db, key: string): SourceAccount | undefined {
  return db.prepare("SELECT * FROM source_accounts WHERE source='apple-calendar' AND account_key=?").get(key) as
    SourceAccount | undefined;
}

export interface DiscoveredAppleCalendarAccount {
  sourceIdentifier: string;
  title: string;
  calendars: number;
}
/**
 * Record the calendar accounts this launch's store exposes, so Settings can
 * offer them. Discovery NEVER enables an account and never deletes one whose
 * records Brief holds: an account that stops appearing keeps its rows and is
 * simply absent from this list.
 */
export function recordDiscoveredAppleCalendarAccounts(
  db: Db,
  discovered: readonly DiscoveredAppleCalendarAccount[],
): SourceAccount[] {
  const seen: SourceAccount[] = [];
  for (const account of discovered) {
    const key = appleCalendarAccountKey(account.sourceIdentifier);
    seen.push(ensureSourceAccount(db, 'apple-calendar', key, account.title.trim() || null));
  }
  return seen;
}

/**
 * Enable one calendar account's import. Accounts are independent: enabling one
 * leaves every other account alone, unlike the single Google credential.
 * Refused while that account's deletion is still pending.
 */
export function activateAppleCalendarAccount(
  db: Db,
  sourceIdentifier: string,
  title?: string,
): AppleCalendarSourceAccount {
  const key = appleCalendarAccountKey(sourceIdentifier);
  const account = ensureSourceAccount(db, 'apple-calendar', key, title?.trim() || null);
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

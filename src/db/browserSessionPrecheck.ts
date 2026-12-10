/**
 * Migration 105's precheck (add-browser-session-sources, tasks 14.2 and 17.13). The browser-session tables are created
 * by 105 only. Unreleased builds of this change numbered the migration 102 (before task 14.2) and 104 (before task
 * 17.13); main then shipped its own 102, 103 and 104. A profile that already holds `browser_accounts` without 105
 * recorded was written by such a build: its 102 or 104 is not main's, so a migration of main would be skipped. Brief
 * refuses it before any change, as for the memory tables of migration 038. Such a test profile needs a new Brief data
 * folder.
 */
import type Database from 'better-sqlite3';

export class BrowserSessionTablesExistError extends Error {
  constructor() {
    super(
      'This Brief profile was written by an unreleased build of the browser-session change (its browser-session migration has another number). Nothing was changed. Use a new Brief data folder.',
    );
    this.name = 'BrowserSessionTablesExistError';
  }
}

export function browserSessionTablesPrecheck(db: Database.Database): void {
  const found = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('browser_accounts','browser_site_data_removals','browser_upgrade_steps')",
    )
    .get();
  if (found) throw new BrowserSessionTablesExistError();
}

/**
 * Migration 106's precheck (tasks 17.11 and 17.13). Only 106 removes `slack_accounts.store_epoch` and
 * `microsoft_accounts.home_account_id`. A profile where they are gone without 106 recorded ran this migration under
 * another number (105 before task 17.13, when main shipped its own 104): such a profile skipped main's 104. Brief
 * refuses it before any change. A new profile has neither table yet and passes.
 */
export class BrowserSessionCleanupDoneError extends Error {
  constructor() {
    super(
      'This Brief profile was written by an unreleased build of the browser-session change (its cleanup migration has another number). Nothing was changed. Use a new Brief data folder.',
    );
    this.name = 'BrowserSessionCleanupDoneError';
  }
}

export function browserSessionCleanupPrecheck(db: Database.Database): void {
  const lacks = (table: string, column: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table) &&
    !db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, column);
  if (lacks('slack_accounts', 'store_epoch') || lacks('microsoft_accounts', 'home_account_id'))
    throw new BrowserSessionCleanupDoneError();
}

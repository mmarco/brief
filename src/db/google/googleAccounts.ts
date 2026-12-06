/**
 * Google accounts across the Google sources (add-multiple-google-accounts).
 * A Google account is its verified address; each source keeps its own account
 * under that key, and Drive is enabled only after its separate grant.
 */
import type { Db } from '../index';
import type { SourceAccount } from '../source/sourceAccounts';
import { stmt } from '../statements';

export const GOOGLE_SOURCES = ['gmail', 'google-calendar', 'google-contacts', 'google-drive'] as const;
export type GoogleSource = (typeof GOOGLE_SOURCES)[number];
export function isGoogleSource(source: string): source is GoogleSource {
  return (GOOGLE_SOURCES as readonly string[]).includes(source);
}

/** Every Google account key Brief has a source account for, in key order. */
export function googleAccountKeys(db: Db): string[] {
  return (
    stmt(
      db,
      `SELECT DISTINCT account_key FROM source_accounts
    WHERE source IN ('gmail','google-calendar','google-contacts','google-drive') ORDER BY account_key`,
    ).all() as Array<{ account_key: string }>
  ).map((row) => row.account_key);
}
/** Keys with at least one enabled Google source account. */
export function enabledGoogleAccountKeys(db: Db): string[] {
  return (
    stmt(
      db,
      `SELECT DISTINCT a.account_key FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.source IN ('gmail','google-calendar','google-contacts','google-drive') AND c.enabled=1 ORDER BY a.account_key`,
    ).all() as Array<{ account_key: string }>
  ).map((row) => row.account_key);
}
/** One Google account's source accounts (zero to four), by source. */
export function googleSourceAccounts(db: Db, key: string): Partial<Record<GoogleSource, SourceAccount>> {
  const rows = stmt(
    db,
    `SELECT * FROM source_accounts WHERE source IN ('gmail','google-calendar','google-contacts','google-drive') AND account_key=?`,
  ).all(key) as SourceAccount[];
  return Object.fromEntries(rows.map((row) => [row.source, row])) as Partial<Record<GoogleSource, SourceAccount>>;
}
/** The Google account a source account belongs to, or null for any other source. */
export function googleKeyOfAccount(db: Db, accountId: string): string | null {
  const row = stmt(db, 'SELECT source, account_key FROM source_accounts WHERE id=?').get(accountId) as
    { source: string; account_key: string } | undefined;
  return row && isGoogleSource(row.source) ? row.account_key : null;
}

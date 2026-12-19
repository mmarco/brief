/**
 * Microsoft accounts (add-microsoft-outlook-mail): one row per signed-in
 * account, keyed `<tenantId>:<address>` (`microsoftAccountKey`), and its
 * verified addresses. Every Microsoft source account (`MICROSOFT_SOURCES`)
 * uses the Microsoft key as its `account_key`.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { MICROSOFT_SOURCES, type MicrosoftAccountType, type MicrosoftSource } from '../../shared/web/microsoft';

export interface MicrosoftAccount {
  key: string;
  address: string;
  tenantId: string;
  type: MicrosoftAccountType;
  tenantDomain: string | null;
}

interface AccountRow {
  account_key: string;
  address: string;
  tenant_id: string;
  account_type: MicrosoftAccountType;
  tenant_domain: string | null;
}
const COLUMNS = 'account_key,address,tenant_id,account_type,tenant_domain';
const fromRow = (r: AccountRow): MicrosoftAccount => ({
  key: r.account_key,
  address: r.address,
  tenantId: r.tenant_id,
  type: r.account_type,
  tenantDomain: r.tenant_domain,
});
const SOURCE_LIST = MICROSOFT_SOURCES.map((s) => `'${s}'`).join(',');

/**
 * A verified sign-in: the account's facts, and `addresses` plus the sign-in
 * address itself added to its held address set, each trimmed and lowercased
 * once (own-address matching compares exactly). Held addresses stay: the
 * browser sign-in reads no alias list, and the aliases that the removed MSAL
 * path stored are still the user's own (task 17.13). Disconnect with deletion
 * removes them with the account.
 */
export function upsertMicrosoftAccount(
  db: Db,
  account: MicrosoftAccount,
  addresses: readonly string[],
  now: number,
): void {
  db.transaction(() => {
    stmt(
      db,
      `INSERT INTO microsoft_accounts(${COLUMNS},created_at,verified_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(account_key) DO UPDATE SET address=excluded.address,tenant_id=excluded.tenant_id,
        account_type=excluded.account_type,tenant_domain=excluded.tenant_domain,verified_at=excluded.verified_at`,
    ).run(account.key, account.address, account.tenantId, account.type, account.tenantDomain, now, now);
    const normalized = new Set(
      [account.address, ...addresses].map((a) => a.trim().toLowerCase()).filter((a) => a.length > 0),
    );
    for (const address of normalized)
      stmt(db, 'INSERT OR IGNORE INTO microsoft_account_addresses(account_key,address) VALUES(?,?)').run(
        account.key,
        address,
      );
  }).immediate();
}

export function microsoftAccount(db: Db, key: string): MicrosoftAccount | null {
  const row = stmt(db, `SELECT ${COLUMNS} FROM microsoft_accounts WHERE account_key=?`).get(key) as
    AccountRow | undefined;
  return row ? fromRow(row) : null;
}

export function microsoftAccounts(db: Db): MicrosoftAccount[] {
  return (stmt(db, `SELECT ${COLUMNS} FROM microsoft_accounts ORDER BY account_key`).all() as AccountRow[]).map(
    fromRow,
  );
}

/**
 * Deleting an account's data: the account and its own addresses go. Its Teams source account goes with it, as the
 * Teams tables went with the Microsoft account before migration 127; callers delete only when Teams holds nothing
 * (`microsoftSiblingSourceHeld`).
 */
export function deleteMicrosoftAccount(db: Db, key: string): void {
  db.transaction(() => {
    stmt(db, "DELETE FROM source_accounts WHERE source='teams' AND account_key=?").run(key);
    stmt(db, 'DELETE FROM microsoft_account_addresses WHERE account_key=?').run(key);
    stmt(db, 'DELETE FROM microsoft_accounts WHERE account_key=?').run(key);
  }).immediate();
}

/** The Microsoft key of a Microsoft source account, or null for any other account. */
export function microsoftKeyOfAccount(db: Db, accountId: string): string | null {
  const row = stmt(
    db,
    `SELECT m.account_key FROM source_accounts a JOIN microsoft_accounts m ON m.account_key=a.account_key
    WHERE a.id=? AND a.source IN (${SOURCE_LIST})`,
  ).get(accountId) as { account_key: string } | undefined;
  return row?.account_key ?? null;
}

/**
 * Whether another Microsoft source still holds an account (enabled or with data kept) on this key, so deleting
 * `releasing`'s data must keep the Microsoft account itself.
 */
export function microsoftSiblingSourceHeld(db: Db, key: string, releasing: MicrosoftSource): boolean {
  for (const source of MICROSOFT_SOURCES) {
    if (source === releasing) continue;
    // A Teams source account stays after a Delete as its generation fence, so it holds the key only while its
    // phase is on or it keeps conversations.
    if (source === 'teams') {
      const account = "(SELECT id FROM source_accounts WHERE source='teams' AND account_key=?)";
      if (stmt(db, `SELECT 1 FROM teams_account_state WHERE account_id=${account} AND phase!='off'`).get(key))
        return true;
      if (stmt(db, `SELECT 1 FROM teams_conversations WHERE account_id=${account} LIMIT 1`).get(key)) return true;
      continue;
    }
    if (stmt(db, 'SELECT 1 FROM source_accounts WHERE source=? AND account_key=?').get(source, key)) return true;
  }
  return false;
}

/**
 * Microsoft accounts (add-microsoft-outlook-mail): one row per signed-in
 * account, keyed `<tenantId>:<address>` (`microsoftAccountKey`), its verified
 * addresses and each source's consent state. Every Microsoft source account
 * (`MICROSOFT_SOURCES`) uses the Microsoft key as its `account_key`.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import {
  MICROSOFT_SOURCES,
  type MicrosoftAccountType,
  type MicrosoftConsentState,
  type MicrosoftSource,
} from '../../shared/web/microsoft';

export interface MicrosoftAccount {
  key: string;
  address: string;
  tenantId: string;
  type: MicrosoftAccountType;
  tenantDomain: string | null;
  homeAccountId: string;
}

interface AccountRow {
  account_key: string;
  address: string;
  tenant_id: string;
  account_type: MicrosoftAccountType;
  tenant_domain: string | null;
  home_account_id: string;
}
const COLUMNS = 'account_key,address,tenant_id,account_type,tenant_domain,home_account_id';
const fromRow = (r: AccountRow): MicrosoftAccount => ({
  key: r.account_key,
  address: r.address,
  tenantId: r.tenant_id,
  type: r.account_type,
  tenantDomain: r.tenant_domain,
  homeAccountId: r.home_account_id,
});
const SOURCE_LIST = MICROSOFT_SOURCES.map((s) => `'${s}'`).join(',');

/**
 * A verified sign-in: the account's facts, and its address set replaced by
 * `addresses` plus the sign-in address itself, each trimmed and lowercased
 * once (own-address matching compares exactly).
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
      `INSERT INTO microsoft_accounts(${COLUMNS},created_at,verified_at) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(account_key) DO UPDATE SET address=excluded.address,tenant_id=excluded.tenant_id,
        account_type=excluded.account_type,tenant_domain=excluded.tenant_domain,
        home_account_id=excluded.home_account_id,verified_at=excluded.verified_at`,
    ).run(
      account.key,
      account.address,
      account.tenantId,
      account.type,
      account.tenantDomain,
      account.homeAccountId,
      now,
      now,
    );
    stmt(db, 'DELETE FROM microsoft_account_addresses WHERE account_key=?').run(account.key);
    const normalized = new Set(
      [account.address, ...addresses].map((a) => a.trim().toLowerCase()).filter((a) => a.length > 0),
    );
    for (const address of normalized)
      stmt(db, 'INSERT INTO microsoft_account_addresses(account_key,address) VALUES(?,?)').run(account.key, address);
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

/** Deleting an account's data: the account, its own addresses and every source's consent state go. */
export function deleteMicrosoftAccount(db: Db, key: string): void {
  db.transaction(() => {
    stmt(db, 'DELETE FROM microsoft_source_consent WHERE account_key=?').run(key);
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

export function microsoftConsent(db: Db, key: string, source: MicrosoftSource): MicrosoftConsentState | null {
  const row = stmt(db, 'SELECT state FROM microsoft_source_consent WHERE account_key=? AND source=?').get(
    key,
    source,
  ) as { state: MicrosoftConsentState } | undefined;
  return row?.state ?? null;
}

export function setMicrosoftConsent(
  db: Db,
  key: string,
  source: MicrosoftSource,
  state: MicrosoftConsentState,
  now: number,
): void {
  stmt(
    db,
    `INSERT INTO microsoft_source_consent(account_key,source,state,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(account_key,source) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at`,
  ).run(key, source, state, now);
}

/**
 * Whether another Microsoft source of the same account still needs the shared
 * credential when `releasing` lets go of it: any other source with an enabled
 * account on this key. Outlook Mail is the only Microsoft source today, so this
 * is false until a second one exists.
 */
export function microsoftSiblingCredentialNeeded(db: Db, key: string, releasing: MicrosoftSource): boolean {
  for (const source of MICROSOFT_SOURCES) {
    if (source === releasing) continue;
    if (
      stmt(
        db,
        `SELECT 1 FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
        WHERE a.source=? AND a.account_key=? AND c.enabled=1`,
      ).get(source, key)
    )
      return true;
  }
  return false;
}

/**
 * Whether another Microsoft source still holds an account (enabled or with data kept) on this key, so deleting
 * `releasing`'s data must keep the Microsoft account itself. False until a second Microsoft source exists.
 */
export function microsoftSiblingSourceHeld(db: Db, key: string, releasing: MicrosoftSource): boolean {
  for (const source of MICROSOFT_SOURCES) {
    if (source === releasing) continue;
    if (stmt(db, 'SELECT 1 FROM source_accounts WHERE source=? AND account_key=?').get(source, key)) return true;
  }
  return false;
}

/** One source's consent state goes (its data was deleted while a sibling source keeps the account). */
export function deleteMicrosoftConsent(db: Db, key: string, source: MicrosoftSource): void {
  stmt(db, 'DELETE FROM microsoft_source_consent WHERE account_key=? AND source=?').run(key, source);
}

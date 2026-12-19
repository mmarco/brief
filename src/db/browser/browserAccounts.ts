/** The browser state of each account in the one Brief-owned browser profile (add-browser-session-sources D7, D9). */
import type { BrowserAccountKey, BrowserAccountState, BrowserProvider } from '../../shared/web/browserSession';
import type { Db } from '../index';
import { stmt } from '../statements';
import { requestSiteDataRemoval } from './browserSiteDataRemovals';

export interface BrowserAccountRow {
  account: BrowserAccountKey;
  state: BrowserAccountState;
  label: string | null;
  signedInAt: number | null;
  updatedAt: number;
}

interface RawRow {
  provider: BrowserProvider;
  account_key: string;
  state: BrowserAccountState;
  identity_label: string | null;
  signed_in_at: number | null;
  updated_at: number;
}

const toRow = (row: RawRow): BrowserAccountRow => ({
  account: { provider: row.provider, accountKey: row.account_key },
  state: row.state,
  label: row.identity_label,
  signedInAt: row.signed_in_at,
  updatedAt: row.updated_at,
});

/**
 * Writes the account's state. `signedIn` records a completed sign-in: its label and time. Without it the stored
 * label and sign-in time stay.
 */
export function setBrowserAccountState(
  db: Db,
  key: BrowserAccountKey,
  state: BrowserAccountState,
  at: number,
  signedIn?: { label: string; signedInAt: number },
): void {
  stmt(
    db,
    `INSERT INTO browser_accounts(provider, account_key, state, identity_label, signed_in_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, account_key) DO UPDATE SET
       state = excluded.state,
       identity_label = coalesce(excluded.identity_label, identity_label),
       signed_in_at = coalesce(excluded.signed_in_at, signed_in_at),
       updated_at = excluded.updated_at`,
  ).run(key.provider, key.accountKey, state, signedIn?.label ?? null, signedIn?.signedInAt ?? null, at);
}

export function browserAccountState(db: Db, key: BrowserAccountKey): BrowserAccountState | null {
  return (
    (stmt(db, 'SELECT state FROM browser_accounts WHERE provider = ? AND account_key = ?')
      .pluck()
      .get(key.provider, key.accountKey) as BrowserAccountState | undefined) ?? null
  );
}

/** The accounts of `provider`, or of every provider, by provider and account key. */
export function browserAccounts(db: Db, provider?: BrowserProvider): BrowserAccountRow[] {
  const rows = provider
    ? stmt(db, 'SELECT * FROM browser_accounts WHERE provider = ? ORDER BY account_key').all(provider)
    : stmt(db, 'SELECT * FROM browser_accounts ORDER BY provider, account_key').all();
  return (rows as RawRow[]).map(toRow);
}

export function browserAccount(db: Db, account: BrowserAccountKey): BrowserAccountRow | null {
  const row = stmt(db, 'SELECT * FROM browser_accounts WHERE provider=? AND account_key=?').get(
    account.provider,
    account.accountKey,
  ) as RawRow | undefined;
  return row ? toRow(row) : null;
}

export function deleteBrowserAccount(db: Db, key: BrowserAccountKey): boolean {
  return (
    stmt(db, 'DELETE FROM browser_accounts WHERE provider = ? AND account_key = ?').run(key.provider, key.accountKey)
      .changes > 0
  );
}

/**
 * The Disconnect of a browser account (add-browser-session-sources D11), in 1 transaction that takes the write lock
 * first: the account row goes and, when no other account of its provider remains, the site-data removal is journaled.
 * A stop after this commit leaves the journal row, and the next browser session completes the removal.
 */
export function releaseBrowserAccount(
  db: Db,
  key: BrowserAccountKey,
  at: number,
): { released: boolean; providerEmpty: boolean; noneLeft: boolean } {
  return db
    .transaction(() => {
      const released = deleteBrowserAccount(db, key);
      if (!released) return { released, providerEmpty: false, noneLeft: false };
      const providerEmpty = stmt(db, 'SELECT 1 FROM browser_accounts WHERE provider = ? LIMIT 1').get(key.provider)
        ? false
        : true;
      if (providerEmpty) requestSiteDataRemoval(db, key.provider, at);
      const noneLeft = stmt(db, 'SELECT 1 FROM browser_accounts LIMIT 1').get() === undefined;
      return { released, providerEmpty, noneLeft };
    })
    .immediate();
}

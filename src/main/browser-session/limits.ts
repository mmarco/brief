/**
 * The account limits of the one shared profile (add-browser-session-sources D2). WhatsApp Web and iCloud hold one
 * session in a profile, so Brief connects at most 1 WhatsApp number and 1 Apple Account. Several Google accounts,
 * Microsoft accounts and Slack workspaces share the profile.
 *
 * An account counts while it is connected in Settings: `connected`, `sign-in-needed` or `needs-update`. A disconnected
 * account has no browser account row, so retained data does not count. An account that waits for Sign in again after
 * the upgrade does not count until it signs in: the first of several upgraded numbers to sign in is kept (D9 step 4).
 */
import type { Db } from '../../db/index';
import { browserAccounts } from '../../db/browser/browserAccounts';
import { whatsappNumber } from '../../db/whatsapp/whatsappAccounts';
import type { BrowserAccountKey, BrowserAccountState, BrowserProvider } from '../../shared/web/browserSession';

/** The most accounts of each provider that the one profile can hold, or null for no limit. */
export const ACCOUNT_LIMITS: Readonly<Record<BrowserProvider, number | null>> = {
  google: null,
  microsoft: null,
  slack: null,
  whatsapp: 1,
  apple: 1,
};

const COUNTED: ReadonlySet<BrowserAccountState> = new Set(['connected', 'sign-in-needed', 'needs-update']);

export type AccountLimit = { kind: 'allowed' } | { kind: 'limit'; connectedLabel: string };

/** Whether another account of `provider` can sign in. `except` is the account that signs in again, which never counts. */
export function accountLimit(db: Db, provider: BrowserProvider, except?: BrowserAccountKey): AccountLimit {
  const limit = ACCOUNT_LIMITS[provider];
  if (limit === null) return { kind: 'allowed' };
  const held = browserAccounts(db, provider).filter(
    (row) => COUNTED.has(row.state) && row.account.accountKey !== except?.accountKey,
  );
  const first = held[0];
  if (held.length < limit || !first) return { kind: 'allowed' };
  return { kind: 'limit', connectedLabel: browserAccountLabel(first.account, first.label) };
}

/** The name Settings shows for a browser account: its signed-in label, or the number or address of its key. */
export function browserAccountLabel(account: BrowserAccountKey, label: string | null): string {
  if (label) return label;
  return account.provider === 'whatsapp' ? whatsappNumber(account.accountKey) : account.accountKey;
}

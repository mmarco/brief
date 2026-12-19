/**
 * Disconnect of a browser-session account (add-browser-session-sources D11). The retention owner
 * (src/main/sourceRetention.ts) stops the account's sources and keeps or deletes its records as today. After that, the
 * account's browser session is released here:
 *
 * - The account's browser account row goes, so no lease is granted to it again, and its request in flight settles.
 *   Brief never uses that session again.
 * - When no other account of that provider remains, the provider's site data is removed through the durable journal.
 *   While another account of the provider remains (several Google or Microsoft accounts, several Slack workspaces),
 *   the site data stays for it, and the disconnected session stays in the profile unused.
 * - When no account of any provider remains, Chrome stops and the whole profile directory is deleted.
 *
 * Nothing is signed out or revoked at the provider.
 */
import type { Db } from '../../db/index';
import { browserAccounts, releaseBrowserAccount } from '../../db/browser/browserAccounts';
import { deleteSignedInRecords } from '../../db/browser/browserSignedInRecords';
import { completeSiteDataRemoval, pendingSiteDataRemovals } from '../../db/browser/browserSiteDataRemovals';
import { enabledSourceAccountWithKey } from '../../db/source/sourceAccounts';
import { teamsSourceState } from '../../db/teams/teamsSourceAccounts';
import type { SourceKind } from '../../source/kinds';
import { BROWSER_SOURCE_PROVIDER, type BrowserAccountKey, type BrowserProvider } from '../../shared/web/browserSession';
import type { LazyBrowserSession } from './index';
import { deleteBrowserProfileIfUnused } from './profile';

/** The source kinds of a provider. */
export function providerSources(provider: BrowserProvider): SourceKind[] {
  return (Object.entries(BROWSER_SOURCE_PROVIDER) as Array<[SourceKind, BrowserProvider]>)
    .filter(([, p]) => p === provider)
    .map(([source]) => source);
}

/**
 * The browser accounts that a Disconnect of `source` for `accountKeys` releases: one for each key that no source of
 * the same provider still has enabled. A Disconnect of Google Drive alone keeps the Google session for Gmail.
 */
export function browserAccountsToRelease(
  db: Db,
  source: SourceKind,
  accountKeys: readonly string[],
): BrowserAccountKey[] {
  const provider = BROWSER_SOURCE_PROVIDER[source];
  if (!provider) return [];
  const sources = providerSources(provider);
  return [...new Set(accountKeys)]
    .filter(
      (key) =>
        !enabledSourceAccountWithKey(db, sources, key) &&
        (provider !== 'microsoft' || !teamsSourceState(db, key).enabled),
    )
    .map((accountKey) => ({ provider, accountKey }));
}

export interface ReleaseBrowserSessionDeps {
  db: Db;
  userData: string;
  /** Main's lazy browser session. A session that was never created holds no lease and runs no Chrome. */
  session: Pick<LazyBrowserSession, 'get' | 'current' | 'shutdown'>;
  now(): number;
  /** The provider's signed-in sessions go with its site data: main forgets the chooser's sessions of it (D3). */
  sessionsGone?(provider: BrowserProvider): void;
}

/** Releases the browser session of a disconnected account. Does nothing for an account without a browser account. */
export async function releaseBrowserSession(
  account: BrowserAccountKey,
  deps: ReleaseBrowserSessionDeps,
): Promise<void> {
  const { db } = deps;
  // 1 transaction: the account row goes, so no lease is granted to it again, and the site-data removal of its
  // provider is journaled when no other account of the provider remains. A stop after it completes the removal at the
  // next start (review 14.1, finding 5).
  const { released, providerEmpty, noneLeft } = releaseBrowserAccount(db, account, deps.now());
  if (!released) return;
  if (providerEmpty) deps.sessionsGone?.(account.provider);
  // The account's request in flight settles before its site data goes.
  await deps.session.current()?.leases.whenReleased(account);
  if (!providerEmpty) return;
  // An account of the provider that connected during the wait keeps the site data, as any other remaining account does.
  if (browserAccounts(db, account.provider).length > 0) {
    completeSiteDataRemoval(db, account.provider);
    return;
  }
  if (noneLeft && browserAccounts(db).length === 0) {
    // The last account of all: Chrome stops and the profile goes, with every provider's site data.
    await deps.session.shutdown();
    await deleteBrowserProfileIfUnused(deps.userData, 0);
    db.transaction(() => {
      deleteSignedInRecords(db);
      for (const { provider } of pendingSiteDataRemovals(db)) completeSiteDataRemoval(db, provider);
    })();
    return;
  }
  try {
    await (await deps.session.get()).removeSiteData(account.provider);
  } catch {
    // Chrome is unavailable or stopped: the journal row stays, and the next browser session completes the removal
    // before it grants any lease of that provider.
  }
}

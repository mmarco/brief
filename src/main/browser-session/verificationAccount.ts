import type { Db } from '../../db/index';
import { browserAccount, browserAccounts } from '../../db/browser/browserAccounts';
import { enabledSourceAccountIdsWithKey, getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import { listSourceSyncHealth, type SourceSyncHealth } from '../../db/source/sourceSyncSchedule';
import type { SourceKind } from '../../source/contract';
import { BROWSER_SOURCE_PROVIDER, type BrowserProvider } from '../../shared/web/browserSession';
import { isAccountAuthenticationFailure } from '../../shared/web/sourceFailureCodes';
import type { VerificationIdentity, VerificationStatus } from './connectionVerification';
import { providerSources } from './disconnect';

// Teams holds its own membership and sync errors. Only the sign-in belongs to the Microsoft account.
export const verificationProvider = (source: SourceKind) =>
  source === 'teams' ? 'microsoft' : BROWSER_SOURCE_PROVIDER[source];
function verificationSources(provider: BrowserProvider): SourceKind[] {
  const sources = providerSources(provider);
  return provider === 'microsoft' ? [...sources, 'teams'] : sources;
}

export function verificationIdentity(
  db: Db,
  provider: BrowserProvider,
  accountKey: string,
): VerificationIdentity | null {
  const row = browserAccount(db, { provider, accountKey });
  if (!row || row.state !== 'connected') return null;
  const accounts = enabledSourceAccountIdsWithKey(db, verificationSources(provider), accountKey)
    .map((id) => ({ id, connection: getSourceConnection(db, id) }))
    .filter(({ connection }) => connection.phase === 'idle');
  if (accounts.length === 0) return null;
  return {
    provider,
    accountKey,
    generation: JSON.stringify([row.updatedAt, ...accounts.map(({ id, connection }) => [id, connection.generation])]),
  };
}

export function verificationIdentities(db: Db): VerificationIdentity[] {
  return browserAccounts(db)
    .map(({ account }) => verificationIdentity(db, account.provider, account.accountKey))
    .filter((identity): identity is VerificationIdentity => identity !== null);
}

export function verificationWarnings(db: Db, provider: BrowserProvider, accountKey: string): SourceSyncHealth[] {
  const ids = new Set(enabledSourceAccountIdsWithKey(db, providerSources(provider), accountKey));
  return listSourceSyncHealth(db).filter(
    (row) =>
      ids.has(row.account_id) &&
      row.blocked_reason === 'reconnect-required' &&
      isAccountAuthenticationFailure(row.error_code),
  );
}

export function verificationStatusFor(
  db: Db,
  source: SourceKind,
  accountKey: string,
  accountId: string,
  status: (identity: VerificationIdentity) => VerificationStatus | null,
): VerificationStatus | undefined {
  const provider = verificationProvider(source);
  if (!provider) return undefined;
  let account: ReturnType<typeof getSourceAccount>;
  let connection: ReturnType<typeof getSourceConnection>;
  try {
    account = getSourceAccount(db, accountId);
    connection = getSourceConnection(db, accountId);
  } catch {
    return undefined;
  }
  if (
    account.source !== source ||
    account.account_key !== accountKey ||
    !connection.enabled ||
    connection.phase !== 'idle'
  )
    return undefined;
  const identity = verificationIdentity(db, provider, accountKey);
  if (!identity) return undefined;
  return status(identity) ?? undefined;
}

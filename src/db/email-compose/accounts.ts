import type { Db } from '../index';
import { getSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { appleMailAccounts } from '../apple/appleMailAccounts';
import { microsoftAccount } from '../microsoft/microsoftAccounts';
import { ownAddresses } from '../contacts/ownAddresses';
import type { MailProvider } from '../../shared/web/emailCompose';
import { requireEmailAccount } from './drafts';

export function emailAccountFacts(db: Db, accountId: string) {
  const row = getSourceAccount(db, accountId),
    connection = getSourceConnection(db, accountId);
  if (!['gmail', 'apple-mail', 'outlook-mail'].includes(row.source)) throw new Error('email-compose-account-changed');
  const provider = row.source as MailProvider;
  const fence = { accountId, provider, generation: connection.generation };
  requireEmailAccount(db, fence);
  const apple = provider === 'apple-mail' ? appleMailAccounts(db).find((account) => account.id === accountId) : null;
  const microsoft = provider === 'outlook-mail' ? microsoftAccount(db, row.account_key) : null;
  const address =
    provider === 'gmail' ? row.account_key : provider === 'apple-mail' ? apple?.own_address : microsoft?.address;
  if (!address || !/^[^\s<>@]+@[^\s<>@]+$/.test(address)) throw new Error('email-compose-account-address-unavailable');
  return {
    ...fence,
    address,
    ownAddresses: [...new Set([address.toLowerCase(), ...ownAddresses(db)])],
    key: row.account_key,
    nativeAccountId: apple?.authority ?? null,
    storeEpoch: apple?.epoch ?? null,
    microsoft: microsoft ?? null,
  };
}

/** Small main-owned connection catalog; never reads message display bodies. */
export function emailAccountIds(db: Db): string[] {
  return (
    db
      .prepare(
        `SELECT a.id FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.source IN ('gmail','apple-mail','outlook-mail') AND c.enabled=1 AND c.phase='idle' ORDER BY a.id LIMIT 100`,
      )
      .all() as { id: string }[]
  ).map((row) => row.id);
}

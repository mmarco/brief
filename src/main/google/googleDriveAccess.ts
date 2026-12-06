/** Account-scoped Drive client with the shared credential refresh fence. */
import type { Db } from '../../db/index';
import { googleDriveAccounts } from '../../db/google/googleDriveAccounts';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { GoogleDriveClient } from '../../connectors/google-drive/api-client';
import { credentialBasis, hasGoogleScope } from '../../connectors/gmail/auth';
import { gmailCredentials, googleConnection } from '../sources/google/group';

export function driveClientForAccount(db: () => Db | undefined, key: string, signal: AbortSignal): GoogleDriveClient {
  const credentials = gmailCredentials(),
    tokens = googleConnection().load(key),
    open = db();
  if (!credentials || !tokens || !hasGoogleScope(tokens, 'drive') || !open) throw new Error('drive-unavailable');
  const account = googleDriveAccounts(open).find((a) => a.account_key === key);
  if (!account || !getSourceConnection(open, account.id).enabled) throw new Error('drive-unavailable');
  const generation = getSourceConnection(open, account.id).generation,
    basis = credentialBasis(tokens);
  return new GoogleDriveClient({
    credentials,
    tokens,
    fetchImpl: fetch,
    signal,
    onTokens: (next) => {
      const current = db();
      googleConnection().acceptRefresh({
        key,
        basis,
        tokens: next,
        current:
          !!current &&
          getSourceConnection(current, account.id).enabled === 1 &&
          getSourceConnection(current, account.id).generation === generation,
      });
    },
  });
}

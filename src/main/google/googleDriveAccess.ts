/** The account-scoped live Drive client: the account's Drive page in the one Brief-owned Chrome. */
import type { Db } from '../../db/index';
import { googleDriveAccounts } from '../../db/google/googleDriveAccounts';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import type { GoogleDriveLiveClient } from './googleDriveLiveClient';
import { googleBrowserPort } from '../sources/google/browserGmail';
import { googleDriveBrowserLiveClient } from './googleDriveBrowserLive';

/**
 * The live Drive client of one account (add-browser-session-sources D14, D15). It throws `drive-unavailable` for an
 * account whose Drive is off or whose session cannot read.
 */
export function driveClientForAccount(
  db: () => Db | undefined,
  key: string,
  signal: AbortSignal,
): GoogleDriveLiveClient {
  const open = db(),
    port = googleBrowserPort();
  const account = open && googleDriveAccounts(open).find((a) => a.account_key === key);
  if (!open || !port || !account || !getSourceConnection(open, account.id).enabled)
    throw new Error('drive-unavailable');
  if (port.state(key.trim().toLowerCase()) !== 'connected') throw new Error('drive-unavailable');
  return googleDriveBrowserLiveClient(port, key, signal);
}

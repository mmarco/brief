/**
 * Boot: the one Google credential an older build stored (`gmail-tokens.bin`)
 * becomes the credential of the Google account it belongs to
 * (add-multiple-google-accounts, design Decision 9). Runs after retention
 * replay and before any Google source resumes.
 *
 * The database says whose it is when exactly one Google account has an
 * enabled source: an older build enabled only the account its credential
 * served. Otherwise (a cancelled import, so nothing is enabled) the file stays
 * unassigned and GoogleConnection verifies it with Google at the next sign-in.
 * gstack-shortcut(dec-f986cc79): until then a paused single-account user sees
 * the account as disconnected with data kept (Reimport) rather than paused.
 */
import type { Db } from '../../db/index';
import { enabledGoogleAccountKeys } from '../../db/google/googleAccounts';
import type { GoogleConnection } from './googleConnection';

export function adoptLegacyGoogleCredential(
  db: Db,
  connection: Pick<GoogleConnection, 'hasLegacy' | 'adoptLegacyAs'>,
  onAdopted: (key: string) => void = () => {},
): string | null {
  if (!connection.hasLegacy()) return null;
  const keys = enabledGoogleAccountKeys(db);
  const key = keys.length === 1 ? keys[0]! : null;
  if (key === null) return null;
  if (connection.adoptLegacyAs(key)) onAdopted(key);
  return key;
}

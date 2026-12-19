import {
  deleteSignedInRecords,
  markSignedInRecordUnusable,
  signedInRecord,
  writeSignedInRecord,
} from '../../db/browser/browserSignedInRecords';
import { pendingSiteDataRemovals } from '../../db/browser/browserSiteDataRemovals';
import type { Db } from '../../db/index';
import type { BrowserProvider } from '../../shared/web/browserSession';
import type { SignedInIdentity } from './identity';

export type IdentitiesBefore = { source: 'none' | 'record'; identities: SignedInIdentity[] } | { source: 'live' };

export function identitiesBefore(db: Db, provider: BrowserProvider, profileExists: boolean): IdentitiesBefore {
  if (!profileExists) {
    deleteSignedInRecords(db);
    return { source: 'none', identities: [] };
  }
  const record = signedInRecord(db, provider);
  if (!record?.usable) return { source: 'live' };
  return { source: 'record', identities: record.identities.map((identity) => ({ ...identity, provider })) };
}

export function recordSignedIn(
  db: Db,
  provider: BrowserProvider,
  identities: readonly SignedInIdentity[],
  at: number,
): void {
  db.transaction(() => {
    if (pendingSiteDataRemovals(db).some((removal) => removal.provider === provider)) return;
    writeSignedInRecord(db, provider, identities, at);
  }).immediate();
}

export function markSessionUnusable(db: Db, providers: readonly BrowserProvider[]): void {
  db.transaction(() => {
    for (const provider of providers) markSignedInRecordUnusable(db, provider);
  })();
}

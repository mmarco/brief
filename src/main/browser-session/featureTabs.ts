import type { Db } from '../../db/index';
import { browserAccounts } from '../../db/browser/browserAccounts';
import { enabledSourceAccountIdsWithKey, getSourceAccount, getSourceConnection } from '../../db/source/sourceAccounts';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import type { SourceKind } from '../../source/contract';
import {
  featureFamilies,
  browserFeatureFor,
  tabForFeature,
  type BrowserFeature,
} from '../../shared/web/browserFeatures';

export interface FeatureTabKey extends BrowserAccountKey {
  feature: BrowserFeature;
  generation: string;
}
interface AccountCapabilities {
  account: BrowserAccountKey;
  revision: number;
  services: readonly { source: string; generation: number }[];
}
export function enabledTabs({ account, revision, services }: AccountCapabilities): FeatureTabKey[] {
  const result: FeatureTabKey[] = [];
  for (const [source, features] of Object.entries(featureFamilies[account.provider])) {
    const service = services.find((s) => s.source === source);
    if (!service) continue;
    for (const op of features) {
      const feature = source + '.' + op;
      if (!browserFeatureFor(account.provider, feature)) continue;
      const tab = tabForFeature(feature);
      if (!result.some((t) => t.feature === tab))
        result.push({ ...account, feature: tab, generation: revision + '/' + service.generation });
    }
  }
  if (result.length) result.unshift({ ...account, feature: 'verify', generation: String(revision) });
  return result;
}

export function connectedTabs(db: Db): FeatureTabKey[] {
  return browserAccounts(db).flatMap(({ account, state, updatedAt }) => {
    if (state !== 'connected') return [];
    const sources = Object.keys(featureFamilies[account.provider]) as SourceKind[];
    const services = enabledSourceAccountIdsWithKey(db, sources, account.accountKey).flatMap((id) => {
      const connection = getSourceConnection(db, id);
      return connection.phase === 'idle'
        ? [{ source: getSourceAccount(db, id).source, generation: connection.generation }]
        : [];
    });
    return enabledTabs({ account, revision: updatedAt, services });
  });
}

import { expect, it } from 'vitest';
import { enabledTabs } from './featureTabs';
import { browserFeatureFor, featureFamilies } from '../../shared/web/browserFeatures';

it('assigns unique enabled targets, with one check per identity', () => {
  const sizes = { microsoft: 6, google: 8, apple: 7, slack: 6, whatsapp: 6 };
  for (const [provider, families] of Object.entries(featureFamilies)) {
    const account = { provider: provider as keyof typeof featureFamilies, accountKey: 'test' };
    const services = Object.keys(families).map((source) => ({ source, generation: 1 }));
    const targets = enabledTabs({ account, services, revision: 1 });
    expect(targets.filter((t) => t.feature === 'verify')).toHaveLength(1);
    expect(targets, provider).toHaveLength(sizes[account.provider]);
    expect(new Set(targets.map((t) => t.feature)).size).toBe(targets.length);
    for (const t of targets) expect(browserFeatureFor(account.provider, t.feature)).toBe(true);
    expect(enabledTabs({ account, services: [], revision: 1 })).toEqual([]);
  }
  expect(browserFeatureFor('microsoft', 'gmail.sync')).toBe(false);
  expect(browserFeatureFor('apple', 'imessage.sync')).toBe(false);
});

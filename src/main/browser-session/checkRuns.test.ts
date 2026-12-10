import { describe, expect, it } from 'vitest';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import type { BackfillSpec } from '../workers/backfill-protocol';
import {
  browserAccountInCheck,
  inBrowserCheck,
  runAsBrowserCheck,
  scheduledBrowserRunAllowed,
  withBrowserCheckPurpose,
} from './checkRuns';

const apple: BrowserAccountKey = { provider: 'apple', accountKey: 'ada@icloud.example' };

// Value: protects=the recovery check of a needs-update account (add-browser-session-sources D7); fails_when=a source
// other than the one that stopped the account runs while it is stopped, or a write could get a check lease;
// why_new=2026-12-08 D7 recovery check; seam=checkRuns
describe('the check run of the source that stopped its account (add-browser-session-sources D7)', () => {
  it('lets a scheduled run start only in a connected account, or as the check run of its own source', async () => {
    expect(scheduledBrowserRunAllowed('connected', 'calendar')).toBe(true);
    expect(scheduledBrowserRunAllowed('needs-update', 'calendar')).toBe(false);

    await runAsBrowserCheck('calendar', apple, async () => {
      expect(inBrowserCheck('calendar')).toBe(true);
      expect(browserAccountInCheck(apple)).toBe(true);
      expect(scheduledBrowserRunAllowed('needs-update', 'calendar')).toBe(true);
      // Another source of the account, or another state, stays refused.
      expect(scheduledBrowserRunAllowed('needs-update', 'mail')).toBe(false);
      expect(scheduledBrowserRunAllowed('sign-in-needed', 'calendar')).toBe(false);
      expect(scheduledBrowserRunAllowed(null, 'calendar')).toBe(false);
      expect(browserAccountInCheck({ provider: 'apple', accountKey: 'other@icloud.example' })).toBe(false);
    });

    expect(inBrowserCheck('calendar')).toBe(false);
    expect(browserAccountInCheck(apple)).toBe(false);
    expect(scheduledBrowserRunAllowed('needs-update', 'calendar')).toBe(false);
  });

  it('ends the check run after a throw', async () => {
    await expect(
      runAsBrowserCheck('calendar', apple, async () => {
        throw new Error('needs-update');
      }),
    ).rejects.toThrow('needs-update');
    expect(inBrowserCheck('calendar')).toBe(false);
  });

  it('gives the run spec of an account in check the lease purpose check, and no other spec', async () => {
    const spec: BackfillSpec = {
      kind: 'apple-contacts',
      sourceModel: { accountId: 'contacts', generation: 1 },
      browser: { endpoint: '', account: apple, origins: PROVIDER_ORIGINS.apple },
    };
    expect(withBrowserCheckPurpose(spec)).toBe(spec);

    await runAsBrowserCheck('contacts', apple, async () => {
      const checked = withBrowserCheckPurpose(spec);
      expect('browser' in checked && checked.browser).toMatchObject({ account: apple, purpose: 'check' });
      // The spec that the source built is not changed.
      expect(spec.browser).not.toHaveProperty('purpose');
    });
  });
});

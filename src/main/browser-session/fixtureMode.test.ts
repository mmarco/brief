import { describe, expect, it } from 'vitest';
import { BROWSER_PROVIDERS, type BrowserProvider } from '../../shared/web/browserSession';
import { PROVIDER_ORIGINS, type ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import { createDevFixtures } from '../devFixtures';
import type { BrowserFixtures, DevFixtures } from '../devFixturePort';
import { BROWSER_FIXTURE_SWITCHES, browserLaunchPlan } from './fixtureMode';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const found = () => ({ kind: 'found' as const, path: CHROME });

/** Dev fixtures whose browser part is a fake: a fixture executable and loopback origins. */
function fakeDevFixtures() {
  let started = 0;
  const loopback = (provider: BrowserProvider): ProviderOriginSet => ({
    signIn: `http://signin.${provider}.localhost:4100`,
    app: { main: `http://main.${provider}.localhost:4100` },
    siteDataDomains: [`${provider}.localhost`],
  });
  const fixtures = {
    browserFixtures: async (): Promise<BrowserFixtures> => {
      started += 1;
      return {
        executablePath: '/fixtures/chromium',
        extraArgs: ['--use-mock-keychain'],
        origins: loopback,
        close: async () => undefined,
      };
    },
  } as unknown as DevFixtures;
  return { fixtures, started: () => started };
}

describe('browserLaunchPlan', () => {
  it('names the source switches that select fixture pages, and none of the sources that have no switch', () => {
    expect([...BROWSER_FIXTURE_SWITCHES].sort()).toEqual([
      'BRIEF_APPLE_MAIL_FIXTURE',
      'BRIEF_APPLE_NOTES_FIXTURE',
      'BRIEF_CONTACTS_FIXTURE',
      'BRIEF_GMAIL_FIXTURE',
      'BRIEF_OUTLOOK_MAIL_FIXTURE',
      'BRIEF_SLACK_FIXTURE',
      'BRIEF_WHATSAPP_FIXTURE',
    ]);
  });

  it.each([
    'BRIEF_GMAIL_FIXTURE',
    'BRIEF_OUTLOOK_MAIL_FIXTURE',
    'BRIEF_SLACK_FIXTURE',
    'BRIEF_WHATSAPP_FIXTURE',
    'BRIEF_APPLE_MAIL_FIXTURE',
    'BRIEF_APPLE_NOTES_FIXTURE',
    'BRIEF_CONTACTS_FIXTURE',
  ])('with %s on, uses the fixture executable and the loopback origins', async (name) => {
    const { fixtures } = fakeDevFixtures();
    let looked = 0;
    const plan = await browserLaunchPlan({ [name]: '1' }, fixtures, () => {
      looked += 1;
      return found();
    });
    if (plan.kind !== 'launch') throw new Error('no launch plan');
    expect(plan.executablePath).toBe('/fixtures/chromium');
    expect(plan.extraArgs).toEqual(['--use-mock-keychain']);
    for (const provider of BROWSER_PROVIDERS)
      for (const origin of [plan.origins(provider).signIn, ...Object.values(plan.origins(provider).app)])
        expect(new URL(origin).hostname.endsWith('.localhost')).toBe(true);
    expect(looked).toBe(0);
  });

  it('with no switch, uses the installed Chrome and the provider origins', async () => {
    const { fixtures, started } = fakeDevFixtures();
    const plan = await browserLaunchPlan({}, fixtures, found);
    if (plan.kind !== 'launch') throw new Error('no launch plan');
    expect(plan.executablePath).toBe(CHROME);
    expect(plan.extraArgs).toEqual([]);
    for (const provider of BROWSER_PROVIDERS) expect(plan.origins(provider)).toBe(PROVIDER_ORIGINS[provider]);
    expect(started()).toBe(0);
  });

  it('treats an empty or 0 switch as off', async () => {
    const { fixtures } = fakeDevFixtures();
    const plan = await browserLaunchPlan({ BRIEF_GMAIL_FIXTURE: '0', BRIEF_SLACK_FIXTURE: '' }, fixtures, found);
    expect(plan.kind === 'launch' && plan.executablePath).toBe(CHROME);
  });

  it('never uses fixtures in a process without them, as a packaged app is', async () => {
    const plan = await browserLaunchPlan({ BRIEF_GMAIL_FIXTURE: '1' }, null, found);
    expect(plan.kind === 'launch' && plan.executablePath).toBe(CHROME);
  });

  it('gives the reason when Chrome is not available', async () => {
    const plan = await browserLaunchPlan({}, null, () => ({ kind: 'unavailable', reason: 'not-installed' }));
    expect(plan).toEqual({ kind: 'unavailable', reason: 'not-installed' });
  });
});

describe('the dev fixtures of the browser session', () => {
  it('give the test Chromium with its flags and loopback origins, from one page server for each process', async () => {
    const fixtures = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1' });
    const first = await fixtures.browserFixtures();
    try {
      expect(await fixtures.browserFixtures()).toBe(first);
      expect(first.executablePath).toBe(testChromiumPath());
      expect(first.extraArgs).toEqual(TEST_CHROMIUM_ARGS);
      const google = first.origins('google');
      expect(Object.keys(google.app).sort()).toEqual(Object.keys(PROVIDER_ORIGINS.google.app).sort());
      expect(new URL(google.app.mail!).hostname).toBe('mail.google.localhost');
    } finally {
      await first.close();
    }
  });
});

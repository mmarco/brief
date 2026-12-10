/**
 * Fixture mode of the browser session (add-browser-session-sources D10). While a source's existing BRIEF_*_FIXTURE
 * switch is on and the process has its dev fixtures (a dev build), the browser session uses the test Chromium and
 * the loopback origins of the fixture page server. Otherwise it uses the installed Chrome and the provider origins.
 * No new environment switch selects the browser. A packaged app has no dev fixtures, so a stray switch there never
 * changes the browser.
 */
import type { BrowserProvider } from '../../shared/web/browserSession';
import { PROVIDER_ORIGINS, type ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import type { DevFixtures } from '../devFixturePort';
import { findChrome, systemChromeDiscoveryEnv, type ChromeDiscovery } from './chromeDiscovery';

/** The existing switches of the sources that move to the browser session and keep a fixture (D10). */
export const BROWSER_FIXTURE_SWITCHES = [
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_OUTLOOK_MAIL_FIXTURE',
  'BRIEF_SLACK_FIXTURE',
  'BRIEF_WHATSAPP_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  'BRIEF_APPLE_NOTES_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
] as const;

export interface BrowserLaunchPlan {
  kind: 'launch';
  executablePath: string;
  /** More Chrome flags. The test Chromium needs `--use-mock-keychain`. */
  extraArgs: readonly string[];
  origins(provider: BrowserProvider): ProviderOriginSet;
}

export type BrowserLaunchResult = BrowserLaunchPlan | Extract<ChromeDiscovery, { kind: 'unavailable' }>;

const isOn = (value: string | undefined): boolean => value !== undefined && value !== '' && value !== '0';

/** True while a source switch that selects fixture pages is on. */
export function browserFixtureModeOn(env: NodeJS.ProcessEnv): boolean {
  return BROWSER_FIXTURE_SWITCHES.some((name) => isOn(env[name]));
}

export async function browserLaunchPlan(
  env: NodeJS.ProcessEnv,
  devFixtures: DevFixtures | null,
  discover: () => ChromeDiscovery = () => findChrome(systemChromeDiscoveryEnv()),
): Promise<BrowserLaunchResult> {
  if (devFixtures && browserFixtureModeOn(env)) {
    const fixtures = await devFixtures.browserFixtures();
    return {
      kind: 'launch',
      executablePath: fixtures.executablePath,
      extraArgs: fixtures.extraArgs,
      origins: (provider) => fixtures.origins(provider),
    };
  }
  const chrome = discover();
  if (chrome.kind !== 'found') return chrome;
  return {
    kind: 'launch',
    executablePath: chrome.path,
    extraArgs: [],
    origins: (provider) => PROVIDER_ORIGINS[provider],
  };
}

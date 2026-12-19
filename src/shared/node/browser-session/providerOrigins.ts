/**
 * The provider origins of the browser session (add-browser-session-sources D10, D11, D16). Collectors never
 * hard-code a provider host: they take the origins from the run spec. These are the defaults. Fixture mode
 * replaces them with the loopback origins of the fixture page server, with the same app names.
 */
import type { BrowserProvider } from '../../web/browserSession';

/** The origins of one provider: its sign-in page, its web apps by name, and the domains of its site data. */
export interface ProviderOriginSet {
  signIn: string;
  app: Readonly<Record<string, string>>;
  /**
   * Other origins of an app, by app name: origins that the app's address can redirect through and that serve the same
   * app. The app's own origin in `app` is the one that a collector opens.
   */
  appAliases?: Readonly<Record<string, readonly string[]>>;
  /** The registrable domains whose cookies and site storage Disconnect removes (D11). */
  siteDataDomains: readonly string[];
}

function originSet(set: ProviderOriginSet): ProviderOriginSet {
  return Object.freeze({
    signIn: set.signIn,
    app: Object.freeze({ ...set.app }),
    ...(set.appAliases
      ? {
          appAliases: Object.freeze(
            Object.fromEntries(Object.entries(set.appAliases).map(([name, list]) => [name, Object.freeze([...list])])),
          ),
        }
      : {}),
    siteDataDomains: Object.freeze([...set.siteDataDomains]),
  });
}

/** The origins of `app`: its own origin first, then its aliases. Empty when the set has no such app. */
export function appOrigins(set: ProviderOriginSet, app: string): string[] {
  const own = set.app[app];
  return own ? [own, ...(set.appAliases?.[app] ?? [])] : [];
}

export const PROVIDER_ORIGINS: Readonly<Record<BrowserProvider, ProviderOriginSet>> = Object.freeze({
  google: originSet({
    signIn: 'https://accounts.google.com',
    app: {
      mail: 'https://mail.google.com',
      calendar: 'https://calendar.google.com',
      contacts: 'https://contacts.google.com',
      drive: 'https://drive.google.com',
      // The APIs that the web apps call with a session header that the page computes (seen 2026-12-06). A collector
      // calls them only with the headers of a request that its app made (`observe.ts`).
      api: 'https://clients6.google.com',
      // The Calendar app's own service. The Calendar client observes 1 call of the app to it.
      calendarApi: 'https://calendar-pa.clients6.google.com',
      // The Drive app's own service. The Drive client observes 1 call of the app to it.
      driveApi: 'https://drivefrontend-pa.clients6.google.com',
      // The hosts of Drive's browser downloads (seen 2026-12-06): the Docs export addresses and the file download
      // address. The Drive client reads their attachments by navigation (`navigationBody.ts`).
      docs: 'https://docs.google.com',
      driveDownload: 'https://drive.usercontent.google.com',
    },
    siteDataDomains: ['google.com'],
  }),
  microsoft: originSet({
    signIn: 'https://login.microsoftonline.com',
    // Outlook on the web moved to `outlook.cloud.microsoft` (seen 2026-12-06): `outlook.office.com/mail/` redirects
    // there, so the old host stays an alias of the app.
    app: {
      mail: 'https://outlook.cloud.microsoft',
      personalMail: 'https://outlook.live.com',
      teams: 'https://teams.cloud.microsoft',
    },
    appAliases: { mail: ['https://outlook.office.com'] },
    siteDataDomains: [
      'microsoftonline.com',
      'live.com',
      'office.com',
      'microsoft.com',
      'outlook.com',
      'cloud.microsoft',
    ],
  }),
  slack: originSet({
    signIn: 'https://slack.com',
    // The web client, the file host of its downloads, and the custom emoji image host (no session goes there).
    app: { client: 'https://app.slack.com', files: 'https://files.slack.com', emoji: 'https://emoji.slack-edge.com' },
    siteDataDomains: ['slack.com', 'slack-edge.com'],
  }),
  whatsapp: originSet({
    signIn: 'https://web.whatsapp.com',
    app: { web: 'https://web.whatsapp.com' },
    siteDataDomains: ['whatsapp.com'],
  }),
  apple: originSet({
    signIn: 'https://www.icloud.com',
    // The iCloud app, and the host of its session check (`POST /setup/ws/1/validate`, seen 2026-12-06), whose answer
    // names the Apple Account and lists the service hosts (`pNN-*.icloud.com`) of the account.
    app: { icloud: 'https://www.icloud.com', setup: 'https://setup.icloud.com' },
    siteDataDomains: ['icloud.com', 'apple.com'],
  }),
});

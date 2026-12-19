/**
 * Fixture sign-in for tests of Connect, Reconnect and Repair sign-ins (add-browser-session-sources D3, D10, D17).
 * The test plays the user: `complete` signs a provider in as one identity, and the pages go on to the app page by
 * themselves, as a provider's pages do after a real sign-in. Until then the app host sends a visitor to the sign-in
 * page (or, for WhatsApp and Apple, whose sign-in is on the app's own origin, shows it there). The sign-in pages
 * record every value typed into a field, so a test can assert that Brief typed nothing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserProvider } from '../../../web/browserSession';
import type { FixtureReply, FixtureRoute } from './fixturePageServer';
import { outlookAccountCacheScript } from './outlookAccountCache';

/** The values a provider's signed-in page shows. */
export interface FixtureIdentity {
  email?: string;
  tenant?: string;
  team?: string;
  user?: string;
  name?: string;
  /** Digits only, without the plus sign. */
  number?: string;
}

const PAGES = join(__dirname, 'pages', 'sign-in');
/** The app host label of each provider's identity page, as `PROVIDER_ORIGINS` names it in lower case. */
const APP_LABEL: Readonly<Record<BrowserProvider, string>> = {
  google: 'mail',
  microsoft: 'mail',
  slack: 'client',
  whatsapp: 'web',
  apple: 'icloud',
};
/** Providers that keep several signed-in accounts in one profile: Slack keeps several workspaces (D2). */
const MULTI_ACCOUNT: ReadonlySet<BrowserProvider> = new Set(['google', 'microsoft', 'slack']);
/** Providers whose sign-in is on the app's own origin. */
const SAME_ORIGIN: ReadonlySet<BrowserProvider> = new Set(['whatsapp', 'apple']);

const html = (body: string): FixtureReply => ({ type: 'text/html; charset=utf-8', body });
const escape = (value: string): string => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The signed-in app page of a provider, with the signals that `readSignedInIdentity` reads. */
export function signedInPage(provider: BrowserProvider, who: FixtureIdentity): string {
  const email = escape(who.email ?? '');
  switch (provider) {
    case 'google':
      return `<!doctype html><title>Gmail</title><a aria-label="Google Account: ${escape(who.name ?? 'User')}&#10;(${email})">A</a>`;
    case 'microsoft':
      return `<!doctype html><title>Outlook</title><div id="app">Mail</div>
<script>${outlookAccountCacheScript({ email: who.email ?? '', ...(who.name ? { name: who.name } : {}), tenant: who.tenant ?? null })}</script>`;
    case 'slack': {
      const team = who.team ?? 'T0001';
      const config = {
        lastActiveTeamId: team,
        teams: { [team]: { id: team, user_id: who.user ?? 'U0001', name: who.name ?? 'Team', token: 'xoxc-fixture' } },
      };
      return `<!doctype html><title>Slack</title><script>localStorage.setItem('localConfig_v2', ${JSON.stringify(JSON.stringify(config))});</script>`;
    }
    case 'whatsapp':
      return `<!doctype html><title>WhatsApp</title><script>localStorage.setItem('last-wid-md', ${JSON.stringify(JSON.stringify(`${who.number ?? '15550000000'}:1@c.us`))});</script><div id="pane-side">Chats</div>`;
    case 'apple':
      // The real iCloud page names no account. It makes its session check on load, as the real app does; the identity
      // read takes the account from that check (`appleValidateAnswer`).
      return `<!doctype html><title>iCloud</title><div id="root">iCloud</div><script>fetch(location.origin.replace('//icloud.', '//setup.') + '/setup/ws/1/validate?clientId=fixture', { method: 'POST', credentials: 'include' }).catch(() => undefined);</script>`;
  }
}

/**
 * The iCloud session check (`POST /setup/ws/1/validate`): the form of a real answer (2026-12-06) with the identity of
 * the signed-in account, or 421 for no session. The app's page calls it from another origin, with its cookies.
 */
export function appleValidateAnswer(
  who: FixtureIdentity | undefined,
  origin: string | string[] | undefined,
): FixtureReply {
  const headers = { 'access-control-allow-origin': String(origin ?? ''), 'access-control-allow-credentials': 'true' };
  if (!who) return { status: 421, type: 'application/json', headers, body: JSON.stringify({ success: false }) };
  const address = who.email ?? '';
  return {
    type: 'application/json',
    headers,
    body: JSON.stringify({
      dsInfo: {
        dsid: '1000000001',
        appleId: address,
        appleIdAliases: [],
        appleIdEntries: [{ isPrimary: true, type: 'EMAIL', value: address }],
        iCDPEnabled: false,
      },
      // The services of the account's partition. In fixture mode the app's own origin serves them (icloudFixture.ts).
      webservices: appleFixtureServices(typeof origin === 'string' ? origin : undefined),
    }),
  };
}

/** The `webservices` of the fixture session check: every service at the app's origin, as the real answer lists them. */
export function appleFixtureServices(
  appOrigin: string | undefined,
): Record<string, { url: string; pcsRequired: boolean }> {
  const url =
    appOrigin && /^http:\/\/[^/]+\.localhost(:\d+)?$/.test(appOrigin) ? appOrigin : 'https://p00-mailws.icloud.com:443';
  return {
    mail: { url, pcsRequired: false },
    mccgateway: { url, pcsRequired: false },
    contacts: { url, pcsRequired: false },
    calendar: { url, pcsRequired: false },
    ckdatabasews: { url, pcsRequired: true },
  };
}

export interface SignInFixture {
  route: FixtureRoute;
  /**
   * The user completes the sign-in of `provider` as `who`. Google keeps several signed-in accounts in its own order
   * (multi-account sign-in, tasks 6.7 and 6.8), and Microsoft keeps several through its account switching (task 7.7);
   * every other provider holds 1 identity, which a sign-in replaces.
   *
   * Which open sign-in page goes on: an add-account page goes on to the identity that signed in last. A Google page
   * for one account (`ServiceLogin?Email=`) goes on when that account signs in; without `tab` every such page goes on,
   * so another identity reaches the wrong-account rule. With `tab`, only the page of the account with that address
   * goes on, as when the user signs in in that tab of a repair.
   */
  complete(provider: BrowserProvider, who: FixtureIdentity, o?: { tab?: string }): void;
  /** The provider ends the session of the account with `email` (a Slack workspace's team), or of every account. */
  signOut(provider: BrowserProvider, email?: string): void;
  /** The identity that signed in last to `provider`, or undefined. */
  identity(provider: BrowserProvider): FixtureIdentity | undefined;
  /** Every signed-in identity of `provider`, in the provider's order (Google: the `/u/<n>/` number). */
  identities(provider: BrowserProvider): readonly FixtureIdentity[];
  /** How many times a value was typed into a sign-in field. */
  typed(): number;
  /** How many sign-in pages were served for `provider`. */
  signInPagesServed(provider: BrowserProvider): number;
  /** How many requests for an app page the fixture served for `provider`. */
  appPagesServed(provider: BrowserProvider): number;
}

/**
 * `pagesDir` is the folder of the sign-in pages. A bundled main has no source folder beside its code, so fixture mode
 * passes the checkout's folder.
 */
export function createSignInFixture(o: { pagesDir?: string } = {}): SignInFixture {
  const pages = o.pagesDir ?? PAGES;
  /** The signed-in identities of each provider, in the provider's order. */
  const signedIn = new Map<BrowserProvider, FixtureIdentity[]>();
  /** The identity that signed in last, for each provider. */
  const latest = new Map<BrowserProvider, FixtureIdentity>();
  /** Signed-in identities that completed without a tab: every Google page for one account goes on for them. */
  const anyTab = new Set<FixtureIdentity>();
  const served = new Map<BrowserProvider, number>();
  const appPages = new Map<BrowserProvider, number>();
  let typed = 0;
  const sameEmail = (who: FixtureIdentity, email: string | undefined): boolean =>
    (who.email ?? '').toLowerCase() === (email ?? '').toLowerCase();
  /** One signed-in account of a provider: a Slack workspace by its team, any other by its address. */
  const sameAccount = (provider: BrowserProvider, who: FixtureIdentity, id: string | undefined): boolean =>
    provider === 'slack' ? (who.team ?? 'T0001') === (id ?? 'T0001') : sameEmail(who, id);
  const current = (provider: BrowserProvider): FixtureIdentity | undefined => {
    const last = latest.get(provider);
    const all = signedIn.get(provider) ?? [];
    return last && all.includes(last) ? last : all.at(-1);
  };
  const signInPage = (provider: BrowserProvider): FixtureReply => {
    served.set(provider, (served.get(provider) ?? 0) + 1);
    return html(readFileSync(join(pages, provider, 'index.html'), 'utf8'));
  };

  const route: FixtureRoute = ({ provider, app, path, headers }) => {
    if (!provider || !app) return undefined;
    const url = new URL(path, 'http://fixture.invalid');
    const pathname = url.pathname;
    const host = String(headers.host ?? '');
    const appUrl = `http://${host.replace(/^[^.]+\./, `${APP_LABEL[provider]}.`)}/`;
    if (pathname === '/__fixture/sign-in.js')
      return { type: 'text/javascript; charset=utf-8', body: readFileSync(join(pages, 'sign-in.js')) };
    if (pathname === '/__fixture/typed') {
      typed += 1;
      return { status: 204, body: '' };
    }
    if (pathname === '/__fixture/state') {
      const all = signedIn.get(provider) ?? [];
      const email = provider === 'google' ? (url.searchParams.get('Email') ?? undefined) : undefined;
      let next: string | null = null;
      if (email !== undefined) {
        // A Google page for one account: its own account opens that account's app page; a sign-in without a tab
        // opens the app page of the account that signed in last (another identity, for the wrong-account rule).
        if (all.some((who) => sameEmail(who, email))) next = `${appUrl}?authuser=${encodeURIComponent(email)}`;
        else if (all.some((who) => anyTab.has(who))) next = appUrl;
      } else if (all.length > 0) next = appUrl;
      return { type: 'application/json', body: JSON.stringify({ next }) };
    }
    if (app === 'signin') return signInPage(provider);
    if (provider === 'apple' && app === 'setup') return appleValidateAnswer(current(provider), headers.origin);
    if (pathname !== '/favicon.ico') appPages.set(provider, (appPages.get(provider) ?? 0) + 1);
    // Gmail's page for the n-th signed-in account (`/mail/u/<n>/`), in Google's own order.
    const nth = provider === 'google' ? /^\/mail\/u\/(\d+)\//.exec(pathname) : null;
    const who = nth ? (signedIn.get(provider) ?? [])[Number(nth[1])] : current(provider);
    if (who) return html(signedInPage(provider, who));
    if (SAME_ORIGIN.has(provider)) return signInPage(provider);
    // The provider sends a signed-out visitor to its sign-in page.
    const signIn = `http://${host.replace(/^[^.]+\./, 'signin.')}/signin`;
    return html(`<!doctype html><title>Redirect</title><script>location.replace(${JSON.stringify(signIn)});</script>`);
  };

  return {
    route,
    complete(provider, who, o = {}) {
      const all = MULTI_ACCOUNT.has(provider) ? [...(signedIn.get(provider) ?? [])] : [];
      const at = all.findIndex((held) => sameAccount(provider, held, provider === 'slack' ? who.team : who.email));
      if (at >= 0) all[at] = who;
      else all.push(who);
      signedIn.set(provider, all);
      latest.set(provider, who);
      if (o.tab === undefined) anyTab.add(who);
    },
    signOut(provider, email) {
      if (email === undefined) signedIn.delete(provider);
      else
        signedIn.set(
          provider,
          (signedIn.get(provider) ?? []).filter((who) => !sameAccount(provider, who, email)),
        );
    },
    identity: current,
    identities: (provider) => [...(signedIn.get(provider) ?? [])],
    typed: () => typed,
    signInPagesServed: (provider) => served.get(provider) ?? 0,
    appPagesServed: (provider) => appPages.get(provider) ?? 0,
  };
}

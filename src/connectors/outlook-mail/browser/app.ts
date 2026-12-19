/**
 * The Outlook web app in the account's page (add-browser-session-sources D5, D7, D8): loading the app for the account,
 * the observed service call, and calls of the app's `service.svc` actions from inside the page. The Outlook browser
 * client (reads), writer (compose) and star writer (flags) share it. Each caller checks every request against its
 * own call list before the request starts.
 *
 * A service call reuses the observed call with its bearer token, which stays in the page. Brief sets only the action
 * (the `action` query and header) and the request, which travels URL-encoded in the `x-owa-urlpostdata` header, as
 * the web app sends it (spike). The request carries no token: the page's own headers carry it.
 *
 * Confirmed on a real account (2026-12-06): the app page is `/mail/` on `outlook.cloud.microsoft`, and the page names
 * the signed-in address only in its MSAL cache (`outlookAddressInPage`). `/mail/?login_hint=<address>` selects another
 * signed-in account, but each load of it starts a silent authorize at the sign-in host (with the constant `claims`
 * value `xms_cc: CP1`, not a claims challenge), so the session opens it only after the plain page showed another
 * account.
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { InPageResponse } from '../../../shared/node/browser-session/observe';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { createWebAppSession, type WebAppSession } from '../../../shared/node/browser-session/webApp';
import { OutlookGraphError } from '../types';

/**
 * Runs inside the page: the signed-in address from the cache of Outlook's sign-in library (MSAL). The real app page
 * (`outlook.cloud.microsoft`, seen 2026-12-06) shows the address nowhere else. `msal.3.account.keys` lists the account
 * entries and each entry names the address (`username`). With 2 or more entries, the active-account filter names the
 * page's own. It must not use a name from outside its body.
 */
export function outlookAddressInPage(): string | null {
  const g = globalThis as unknown as {
    localStorage: { length: number; key(index: number): string | null; getItem(key: string): string | null };
  };
  const json = (key: string): unknown => {
    try {
      return JSON.parse(g.localStorage.getItem(key) ?? 'null') as unknown;
    } catch {
      return null;
    }
  };
  type Entry = { homeAccountId?: unknown; localAccountId?: unknown; username?: unknown };
  const keys = json('msal.3.account.keys');
  if (!Array.isArray(keys)) return null;
  const accounts = keys.flatMap((key): Entry[] => {
    const entry = typeof key === 'string' ? (json(key) as Entry | null) : null;
    return entry && typeof entry === 'object' && typeof entry.username === 'string' ? [entry] : [];
  });
  if (accounts.length === 1) return accounts[0]!.username as string;
  for (let i = 0; i < g.localStorage.length; i++) {
    const key = g.localStorage.key(i) ?? '';
    if (!/^msal\.[^|]+\.active-account-filters$/.test(key)) continue;
    const filter = json(key) as { homeAccountId?: unknown; localAccountId?: unknown } | null;
    const matches = accounts.filter(
      (a) =>
        a.homeAccountId === filter?.homeAccountId &&
        (typeof filter?.localAccountId !== 'string' || a.localAccountId === filter.localAccountId),
    );
    if (matches.length === 1) return matches[0]!.username as string;
  }
  return null;
}
/** The service endpoint of the Outlook web app. */
export const OWA_SERVICE_PATH = '/owa/service.svc';

export interface OwaAppOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's address. The app opens that account's mailbox. */
  account: string;
  /** How long to wait for the web app's first service call. Default 30 s. */
  observeTimeoutMs?: number;
  /** Called before each request starts. It throws to stop before the request. */
  beforeRequest?: () => void;
  /** Throws for a request that is not on the caller's call list. Called before each request. */
  assertCall(method: string, pathWithQuery: string): void;
  /** Attempts of one call after a throttle or a server failure. Default 4. */
  maxAttempts?: number;
}

export interface OwaAppSession {
  /** Loads the app for the account. Throws `BrowserSignInNeededError` when the page shows another account. */
  open(): Promise<void>;
  /** The address that the loaded app page shows, lower case. */
  address(): string;
  /** One call of a service action. Returns the parsed JSON answer of any status that is not a session failure. */
  service(action: string, request: unknown): Promise<InPageResponse>;
  webApp: WebAppSession;
}

/** The common header of an Outlook web app service request. */
export const OWA_REQUEST_HEADER = {
  __type: 'JsonRequestHeaders:#Exchange',
  RequestServerVersion: 'V2018_01_08',
} as const;

export function createOwaAppSession(page: Page, o: OwaAppOptions): OwaAppSession {
  const address = o.account.trim().toLowerCase();
  const webApp = createWebAppSession(page, {
    origin: o.origins.app.mail,
    signInOrigin: o.origins.signIn,
    // The plain app page first: the real app (2026-12-06) starts a silent authorize (a hidden `prompt=none` frame) on
    // each load of the `login_hint` page, and a run of such loads ended the session once. The plain page only
    // refreshes its token. The `login_hint` page opens only when the plain page shows another account.
    entry: '/mail/',
    switchEntry: `/mail/?login_hint=${encodeURIComponent(address)}`,
    observe: { method: 'POST', urlIncludes: `${OWA_SERVICE_PATH}?action=` },
    account: { address, read: (p) => p.evaluate(outlookAddressInPage) },
    pacer: o.pacer,
    signal: o.signal,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    ...(o.maxAttempts ? { maxAttempts: o.maxAttempts } : {}),
    assertCall: o.assertCall,
    where: 'outlook.app',
  });
  const errors = {
    throttled: (status: number) => new OutlookGraphError('outlook-mail-rate-limited', status, null),
    unavailable: (status: number | null) => new OutlookGraphError('outlook-mail-unavailable', status, null),
  };
  return {
    webApp,
    open: async () => {
      await webApp.open();
    },
    address: () => address,
    async service(action, request) {
      if (!/^[A-Za-z]{1,64}$/.test(action)) throw new BrowserNeedsUpdateError('outlook.action');
      return webApp.call(
        {
          download: action === 'GetAttachment',
          path: OWA_SERVICE_PATH,
          method: 'POST',
          query: { action, app: 'Mail' },
          headers: { action, 'x-owa-urlpostdata': encodeURIComponent(JSON.stringify(request)) },
          dropBody: true,
        },
        errors,
      );
    },
  };
}

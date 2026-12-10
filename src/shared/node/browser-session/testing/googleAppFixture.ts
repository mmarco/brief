/**
 * The shared frame of the fixture Google web apps other than Gmail (add-browser-session-sources D10, tasks 6.1 to 6.5).
 * Google Calendar, Google Contacts and Google Drive each serve their recorded data calls through it, on the fixture
 * page server's `<app>.google.localhost` host. The frame is the fixture design of this change; tasks 15.x confirm the
 * real web apps' addresses and answers:
 *
 * - `GET <base>/u/?authuser=<address>` sends the visitor to the app page of that signed-in account, as Google's
 *   multi-account sign-in does. Without `authuser` it sends the visitor to the first account. An address that is not
 *   signed in, or no signed-in account at all, sends the visitor to the sign-in host.
 * - `GET <base>/u/<n>/<landing>` is the app page of the n-th signed-in account. It shows the account chip and its
 *   script makes the app's first data call, with a session header that only the page knows.
 * - `POST <base>/u/<n>/i/<kind>` is a data call. It answers 401 without the page's session header or for an account
 *   that is not signed in.
 * - Other `GET <base>/u/<n>/<path>` requests go to the app's `get` handler (exports and downloads).
 *
 * The fixture records each request as `METHOD path` without the query, and counts the requests by account.
 *
 * With `session`, the app reads as the real Calendar and Drive apps do (seen 2026-12-06): the app page calls its own
 * service on another host (`session.observedApp`, such as Calendar's `calendar-pa.clients6.google.com`) with a session
 * header that only the page computes, and the APIs host (`api`, `clients6.google.com`) answers a GET under
 * `session.apiPrefix` only with that header. `x-goog-authuser` names the account, as the `/u/<n>/` number.
 */
import { randomBytes } from 'node:crypto';
import type { FixtureReply, FixtureRoute } from './fixturePageServer';

export interface GoogleFixtureAccount {
  email: string;
  name?: string;
}

export interface GoogleAppFixtureOptions {
  /** The fixture host's app name, as `PROVIDER_ORIGINS` names it. */
  app: 'calendar' | 'contacts' | 'drive';
  title: string;
  /** The path before `/u/<n>/`: `/calendar`, `` or `/drive`. */
  base: string;
  /** The app page after `/u/<n>/`. */
  landing: string;
  /** The signed-in accounts in Google's order: the index is the `/u/<n>/` number. */
  accounts(): readonly GoogleFixtureAccount[];
  /** The data call that the app page makes when it loads. */
  first: { kind: string; body: unknown };
  /** Answers a data call of `kind` for the account. */
  data(account: GoogleFixtureAccount, kind: string, body: unknown): FixtureReply | Promise<FixtureReply>;
  /** Answers another GET of the account's app, or undefined for 404. */
  get?(account: GoogleFixtureAccount, path: string, query: URLSearchParams): FixtureReply | undefined;
  /** Other paths of the account entry, such as Calendar's `/calendar/r`. */
  entryPaths?: readonly string[];
  /** The app reads through the APIs host with the page's session header, as the real app does. */
  session?: GoogleAppSession;
  /**
   * The app page's own content after the account chip, for an app whose page carries its data and makes its own
   * first call (Contacts' `batchexecute`). `token` is the page's session token: only the page knows it.
   */
  appHtml?(index: number, account: GoogleFixtureAccount, token: string): string;
  /** Answers another POST of the account's app, such as `_/ContactsUi/data/batchexecute`, or undefined for 404. */
  post?(
    account: GoogleFixtureAccount,
    path: string,
    query: URLSearchParams,
    body: string,
    token: string,
  ): FixtureReply | undefined | Promise<FixtureReply | undefined>;
}

export interface GoogleAppSession {
  /** The app name of the service that the page calls when it loads, such as `calendarApi`. */
  observedApp: string;
  /** The path of that call. */
  observedPath: string;
  /** The paths on the APIs host (`api`) that this app answers, such as `/calendar/v3/`. */
  apiPrefix: string;
  /** Answers a GET on the APIs host for the account. `context` names the account's `/u/<n>/` number and the host. */
  api(
    account: GoogleFixtureAccount,
    path: string,
    query: URLSearchParams,
    context: { index: number; host: string },
  ): FixtureReply | Promise<FixtureReply>;
}

/** The app name of the APIs host in `PROVIDER_ORIGINS.google`. */
export const GOOGLE_API_APP = 'api';

export interface GoogleAppFixture {
  route: FixtureRoute;
  /** The requests the app answered, as `METHOD path` without the query. */
  calls(): readonly string[];
  /** Every later data call and GET answers this status until it is set to null. */
  setFailure(status: number | null): void;
  /** Serves an app page without the account chip and without the first data call. */
  setChangedPage(changed: boolean): void;
}

export const fixtureJson = (value: unknown, status = 200): FixtureReply => ({
  status,
  type: 'application/json',
  body: JSON.stringify(value),
});

const html = (body: string): FixtureReply => ({ type: 'text/html; charset=utf-8', body });
const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createGoogleAppFixture(o: GoogleAppFixtureOptions): GoogleAppFixture {
  const xsrf = `xsrf-${randomBytes(12).toString('hex')}`;
  const calls: string[] = [];
  let failure: number | null = null;
  let changed = false;
  const prefix = `${o.base}/u/`;

  /** The page's session header: only the page knows it. */
  const sessionHeader = `SAPISIDHASH fixture-${xsrf}`;
  const cors = (origin: string | undefined): Record<string, string> => ({
    'access-control-allow-origin': origin ?? '*',
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization, content-type, x-goog-api-key, x-goog-authuser, x-user-agent',
    'access-control-allow-methods': 'GET, POST',
  });

  const sessionPage = (
    index: number,
    account: GoogleFixtureAccount,
    host: string,
    session: GoogleAppSession,
  ): string => {
    const observed = `http://${host.replace(/^[^.]+\./, `${session.observedApp.toLowerCase()}.`)}${session.observedPath}`;
    return `<!doctype html><title>${escapeHtml(o.title)}</title><link rel="icon" href="data:,">
<a aria-label="Google Account: ${escapeHtml(account.name ?? 'Fixture User')}&#10;(${escapeHtml(account.email)})" href="/SignOutOptions">A</a>
<div role="main" id="items"></div>
<script>
// The web app's own service call, with the session header that the page computes.
fetch(${JSON.stringify(observed)}, {
  method: 'POST',
  credentials: 'include',
  headers: {
    authorization: ${JSON.stringify(sessionHeader)},
    'x-goog-authuser': ${JSON.stringify(String(index))},
    'x-goog-api-key': 'fixture-key',
    'x-user-agent': 'fixture',
    'content-type': 'application/json+protobuf',
  },
  body: '[]',
}).then((r) => r.text()).then((answer) => {
  document.getElementById('items').textContent = answer.length + ' bytes';
}).catch(() => undefined);
</script>`;
  };

  const appPage = (index: number, account: GoogleFixtureAccount, host: string): string => {
    if (changed) return `<!doctype html><title>${escapeHtml(o.title)}</title><div>Changed</div>`;
    if (o.session) return sessionPage(index, account, host, o.session);
    if (o.appHtml)
      return `<!doctype html><title>${escapeHtml(o.title)}</title><link rel="icon" href="data:,">
<a aria-label="Google Account: ${escapeHtml(account.name ?? 'Fixture User')}&#10;(${escapeHtml(account.email)})" href="/SignOutOptions">A</a>
${o.appHtml(index, account, xsrf)}`;
    const call = `${o.base}/u/${index}/i/${o.first.kind}`;
    return `<!doctype html><title>${escapeHtml(o.title)}</title><link rel="icon" href="data:,">
<a aria-label="Google Account: ${escapeHtml(account.name ?? 'Fixture User')}&#10;(${escapeHtml(account.email)})" href="/SignOutOptions">A</a>
<div role="main" id="items"></div>
<script>
// The web app's own session header. It exists only in this page.
const XSRF = ${JSON.stringify(xsrf)};
fetch(${JSON.stringify(call)}, {
  method: 'POST',
  headers: { 'x-framework-xsrf-token': XSRF, 'content-type': 'application/json' },
  body: ${JSON.stringify(JSON.stringify(o.first.body))},
}).then((r) => r.json()).then((answer) => {
  document.getElementById('items').textContent = JSON.stringify(answer).length + ' bytes';
}).catch(() => undefined);
</script>`;
  };

  /** The page's own service call and the API reads of `session`. */
  async function sessionRoute(
    session: GoogleAppSession,
    app: string | null,
    method: string,
    url: URL,
    headers: Record<string, string | string[] | undefined>,
  ): Promise<FixtureReply | undefined> {
    const origin = typeof headers.origin === 'string' ? headers.origin : undefined;
    const isObserved = app === session.observedApp;
    if (!isObserved && !(app === GOOGLE_API_APP && url.pathname.startsWith(session.apiPrefix))) return undefined;
    calls.push(`${method} ${url.pathname}`);
    if (method === 'OPTIONS') return { status: 204, headers: cors(origin), body: '' };
    const index = Number(headers['x-goog-authuser'] ?? -1);
    const account = o.accounts()[index];
    const reply = async (): Promise<FixtureReply> => {
      if (!account || headers.authorization !== sessionHeader) return fixtureJson({ error: { code: 401 } }, 401);
      if (isObserved) return method === 'POST' ? fixtureJson([]) : { status: 404, body: '' };
      if (method !== 'GET') return fixtureJson({ error: { code: 405 } }, 405);
      if (failure !== null) return fixtureJson({ error: { code: failure } }, failure);
      return session.api(account, url.pathname, url.searchParams, { index, host: String(headers.host ?? '') });
    };
    const answer = await reply();
    return { ...answer, headers: { ...answer.headers, ...cors(origin) } };
  }

  const route: FixtureRoute = async ({ provider, app, method, path, headers, body }) => {
    if (provider !== 'google') return undefined;
    if (app !== o.app) {
      if (!o.session) return undefined;
      return sessionRoute(o.session, app, method, new URL(path, 'http://fixture.invalid'), headers);
    }
    const url = new URL(path, 'http://fixture.invalid');
    calls.push(`${method} ${url.pathname}`);
    const host = String(headers.host ?? '');
    const toSignIn: FixtureReply = {
      status: 302,
      headers: { location: `http://${host.replace(/^[^.]+\./, 'signin.')}/signin` },
      body: '',
    };
    const accounts = o.accounts();
    // The entry: `<base>/u/?authuser=<address>`, `<base>/` or `/`.
    const entry =
      url.pathname === prefix ||
      url.pathname === `${o.base}/` ||
      url.pathname === '/' ||
      (o.entryPaths ?? []).includes(url.pathname);
    if (method === 'GET' && entry) {
      const wanted = url.searchParams.get('authuser')?.trim().toLowerCase();
      const index = wanted === undefined ? 0 : accounts.findIndex((a) => a.email.toLowerCase() === wanted);
      if (index < 0 || !accounts[index]) return toSignIn;
      return { status: 302, headers: { location: `${prefix}${index}/${o.landing}` }, body: '' };
    }
    const match = new RegExp(`^${o.base.replace(/[/.]/g, '\\$&')}/u/(\\d{1,2})/(.*)$`).exec(url.pathname);
    if (!match) return { status: 404, body: 'not found' };
    const account = accounts[Number(match[1])];
    const rest = match[2]!;
    if (method === 'GET' && rest === o.landing)
      return account ? html(appPage(Number(match[1]), account, host)) : toSignIn;
    if (method === 'POST' && rest.startsWith('i/')) {
      if (!account || headers['x-framework-xsrf-token'] !== xsrf) return fixtureJson({ error: 'unauthorized' }, 401);
      if (failure !== null) return fixtureJson({ error: 'failure' }, failure);
      let request: unknown;
      try {
        request = JSON.parse(body);
      } catch {
        return fixtureJson({ error: 'bad request' }, 400);
      }
      return o.data(account, rest.slice(2), request);
    }
    if (method === 'POST' && o.post) {
      if (!account) return fixtureJson({ error: 'unauthorized' }, 401);
      if (failure !== null) return fixtureJson({ error: 'failure' }, failure);
      return (await o.post(account, rest, url.searchParams, body, xsrf)) ?? { status: 404, body: 'not found' };
    }
    if (method === 'GET') {
      if (!account) return { status: 401, body: '' };
      if (failure !== null) return { status: failure, body: '' };
      return o.get?.(account, rest, url.searchParams) ?? { status: 404, body: 'not found' };
    }
    return { status: 404, body: 'not found' };
  };

  return {
    route,
    calls: () => [...calls],
    setFailure: (status) => void (failure = status),
    setChangedPage: (value) => void (changed = value),
  };
}

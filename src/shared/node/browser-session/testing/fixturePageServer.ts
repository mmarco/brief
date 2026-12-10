/**
 * The fixture page server (add-browser-session-sources D10). Collectors and write adapters run against local pages
 * that serve recorded response shapes, through the same runtime, with the test Chromium. The server listens on a
 * loopback address only and never forwards a request.
 *
 * Each provider gets its own hosts under `.localhost`, which Chrome always resolves to the loopback address:
 * `<app>.<provider>.localhost:<port>` for each app of `PROVIDER_ORIGINS`, with the same app names, and
 * `signin.<provider>.localhost:<port>` for the sign-in page (or the app host, when the real sign-in origin is that
 * app's origin). Cookies are kept by host, so each provider's site data stays apart as with the real providers.
 * The page of `<app>.<provider>.localhost/<path>` is the file `<root>/<provider>/<app>/<path>` (or `<path>` in the
 * folder that a root resolver gives), and `/` is `index.html`. A `route` answers before the files, for calls whose answer depends on the request.
 */
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { BROWSER_PROVIDERS, type BrowserProvider } from '../../../web/browserSession';
import { PROVIDER_ORIGINS, type ProviderOriginSet } from '../providerOrigins';

/** One request the server received. It records no header and no body. */
export interface FixtureRequest {
  provider: BrowserProvider | null;
  /** The app name of `PROVIDER_ORIGINS`, or `signin`. Null for an unknown host. */
  app: string | null;
  method: string;
  /** The path and the query, as sent. */
  path: string;
}

export interface FixtureReply {
  status?: number;
  type?: string;
  headers?: Readonly<Record<string, string>>;
  body: string | Buffer;
}

export type FixtureRoute = (
  request: FixtureRequest & {
    headers: IncomingHttpHeaders;
    body: string;
    /** The body's exact bytes. */ bytes?: Buffer;
    /** Aborts when the client closes the request before the reply ends: the page gave up its call. */
    closed?: AbortSignal;
  },
) => FixtureReply | undefined | Promise<FixtureReply | undefined>;

export interface FixturePageServer {
  origins(provider: BrowserProvider): ProviderOriginSet;
  requests(): readonly FixtureRequest[];
  address(): { address: string; port: number };
  close(): Promise<void>;
}

const SIGN_IN = 'signin';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.ics': 'text/calendar; charset=utf-8',
  '.eml': 'message/rfc822',
};

function isLoopback(host: string): boolean {
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) || host === '::1';
}

/** The host label of an app name: hosts are lower case. */
const label = (name: string): string => name.toLowerCase();

/** The app of each host label of a provider, with `signin` for the sign-in page. */
function hostApps(provider: BrowserProvider): Map<string, string> {
  const real = PROVIDER_ORIGINS[provider];
  const apps = new Map<string, string>();
  for (const name of Object.keys(real.app)) apps.set(label(name), name);
  if (!Object.values(real.app).includes(real.signIn)) apps.set(SIGN_IN, SIGN_IN);
  return apps;
}

/** The fixture host label of the sign-in page: the app whose real origin is the sign-in origin, or `signin`. */
function signInLabel(provider: BrowserProvider): string {
  const real = PROVIDER_ORIGINS[provider];
  const same = Object.entries(real.app).find(([, origin]) => origin === real.signIn);
  return same ? label(same[0]) : SIGN_IN;
}

function fixtureOrigins(provider: BrowserProvider, port: number): ProviderOriginSet {
  const host = (name: string): string => `http://${name}.${provider}.localhost:${port}`;
  const app: Record<string, string> = {};
  for (const name of Object.keys(PROVIDER_ORIGINS[provider].app)) app[name] = host(label(name));
  return Object.freeze({
    signIn: host(signInLabel(provider)),
    app: Object.freeze(app),
    siteDataDomains: Object.freeze([`${provider}.localhost`]),
  });
}

/** The provider and app of a Host header, or nulls for a host the server does not know. */
function parseHost(hostHeader: string | undefined): { provider: BrowserProvider | null; app: string | null } {
  const hostname = (hostHeader ?? '').replace(/:\d+$/, '').toLowerCase();
  const [appLabel, providerLabel, tld, ...rest] = hostname.split('.');
  const provider = BROWSER_PROVIDERS.find((p) => p === providerLabel) ?? null;
  if (!provider || tld !== 'localhost' || rest.length > 0 || appLabel === undefined)
    return { provider: null, app: null };
  return { provider, app: hostApps(provider).get(appLabel) ?? null };
}

/** The file for `path` inside `dir`, or null when the path leaves `dir` or names no file. */
async function fileFor(dir: string, path: string): Promise<string | null> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(path, 'http://fixture.invalid').pathname);
  } catch {
    return null;
  }
  let file = resolve(dir, `.${pathname}`);
  if (file !== dir && !file.startsWith(dir + sep)) return null;
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    return (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** The folder of an app's pages: `<root>/<provider>/<app>` for a root folder, or what a resolver gives. */
export type FixtureRoot = string | ((provider: BrowserProvider, app: string) => string);

export async function startFixturePageServer(
  root: FixtureRoot,
  o: { host?: string; route?: FixtureRoute } = {},
): Promise<FixturePageServer> {
  const host = o.host ?? '127.0.0.1';
  if (!isLoopback(host)) throw new Error(`the fixture page server listens on a loopback address only, not ${host}`);
  const folderOf = (provider: BrowserProvider, app: string): string =>
    resolve(typeof root === 'string' ? join(root, provider, app) : root(provider, app));
  const recorded: FixtureRequest[] = [];

  const server = createServer((req, res) => {
    const closed = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) closed.abort();
    });
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      void (async () => {
        const { provider, app } = parseHost(req.headers.host);
        const request: FixtureRequest = { provider, app, method: req.method ?? 'GET', path: req.url ?? '/' };
        recorded.push(request);
        const reply =
          (await o.route?.({
            ...request,
            headers: req.headers,
            body: Buffer.concat(chunks).toString('utf8'),
            bytes: Buffer.concat(chunks),
            closed: closed.signal,
          })) ?? (provider && app ? await staticReply(folderOf(provider, app), request.path) : undefined);
        // The client gave up the request: nothing is written to the closed connection.
        if (closed.signal.aborted) return;
        if (!reply) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
        res.writeHead(reply.status ?? 200, {
          ...(reply.type ? { 'content-type': reply.type } : {}),
          ...reply.headers,
        });
        res.end(reply.body);
      })().catch(() => {
        res.writeHead(500);
        res.end();
      });
    });
  });

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('the fixture page server has no port');
  const { port } = address;

  return {
    origins: (provider) => fixtureOrigins(provider, port),
    requests: () => [...recorded],
    address: () => ({ address: address.address, port }),
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections();
        server.close(() => resolveClose());
      }),
  };
}

async function staticReply(dir: string, path: string): Promise<FixtureReply | undefined> {
  const file = await fileFor(dir, path);
  if (!file) return undefined;
  return { type: CONTENT_TYPES[extname(file)] ?? 'application/octet-stream', body: await readFile(file) };
}

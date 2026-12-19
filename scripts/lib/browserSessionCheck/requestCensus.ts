/**
 * The request census of the Teams history diagnosis (step `request-census`, import-full-teams-history). It sends no
 * request of its own. It watches the requests that the browser makes while the Teams web client loads in a fresh
 * document and opens the self-chat, the same trigger as the `observe-history-request` step (for `cold-census-no-chat`,
 * only the member page loads: no identity check, no click, no self-chat), and records shapes only:
 * the kind of context that sent each request, its method, a masked host and path, the query parameter NAMES, the
 * resource type and the status, grouped and counted. For a conversation messages request only, it also keeps the value
 * forms of `pageSize`, `startTime`, `view` and `syncState` (`queryValueForms`): an integer's digit count, a plain
 * `view` literally, and only the length and character classes of anything else. Never the value of a `syncState`.
 *
 * Where it looks. Every source is read-only and belongs to the leased page; nothing changes on the session owner.
 * - Playwright's network events of the page: the main frame, its subframes and its dedicated workers. Playwright
 *   reports a dedicated worker's request on the frame that owns the worker (`crPage.ts`, playwright-core 1.59).
 * - A CDP session on the page target with the Network domain on: the requests of the page target itself. A main-frame
 *   request that Playwright reports and this session does not is a dedicated worker's request.
 * - Playwright's context events: the requests that a service worker sends itself (`request.serviceWorker()`).
 * - A browser CDP session that discovers targets: it counts the shared and service workers of the Teams origin and
 *   attaches to each shared worker (a non-flat session) for its Network events. Playwright does not attach to shared
 *   workers at all.
 *
 * What it keeps. Each event is reduced to the fields above when it arrives. A header value, a cookie, a body or a full
 * address is never kept. A main-frame request is matched to the page target by a SHA-256 digest of its method and
 * address, in memory only. The Playwright request objects are keys of a WeakMap, so the census holds no reference to
 * them. The report goes through `redactionViolations` group by group, and again as a whole before it is written.
 */
import { createHash } from 'node:crypto';
import { idForm, isSafeName, queryValueForms, redactionViolations, type ValueForms } from './teamsHistoryDiagnose';

/** The context that sent a request. `page-or-dedicated-worker`: the page target could not be watched. */
export type ContextKind =
  'page' | 'subframe' | 'dedicated-worker' | 'page-or-dedicated-worker' | 'shared-worker' | 'service-worker' | 'other';

export interface CensusEntry {
  kind: ContextKind;
  method: string;
  host: string;
  path: string;
  queryNames: string[];
  /** For a conversation messages request only: the value forms of `pageSize`, `startTime`, `view` and `syncState`. */
  valueForms?: ValueForms;
  type: string;
  /** The HTTP status; 0 for a failed request; null when no answer came in the window. */
  status: number | null;
}

export interface CensusGroup {
  kind: ContextKind;
  method: string;
  host: string;
  path: string;
  queryNames: string[];
  valueForms?: ValueForms;
  type: string;
  count: number;
  statuses: Array<number | null>;
}

export interface CensusMessages {
  kind: ContextKind;
  method: string;
  host: string;
  path: string;
  /** The value forms of the history query parameters of this group (`queryValueForms`). */
  valueForms?: ValueForms;
  count: number;
  /** True when `callInPage` runs in the context that sent it (the main frame of the page); null when unknown. */
  callInPage: boolean | null;
}

/**
 * The page's `GET …/users/ME/properties` requests in the census window: how many the page sent, how many dedicated
 * workers sent, how many another context sent, and the seconds from the Teams document request to the first one that
 * the page sent (null when the page sent none or no Teams document request was seen). Counts and a time only.
 */
export interface CensusProperties {
  page: number;
  dedicatedWorker: number;
  other: number;
  /** `document`: the main-frame document request of the Teams origin in the window; `none`: no such request. */
  loadMark: 'document' | 'none';
  firstPageSecondsAfterLoad: number | null;
}

export interface RequestCensus {
  step: 'request-census';
  /**
   * The trigger. `reload-and-open-self-chat`: a fresh Teams document, the member identity, then the self-chat opened
   * through the people search. `reload-no-self-chat`: a fresh Teams document only, with no identity check, no click
   * and no self-chat (`cold-census-no-chat`).
   */
  trigger: 'reload-and-open-self-chat' | 'reload-no-self-chat';
  /** The last stage of the trigger that started; `done` when it finished. */
  triggerStage: string;
  /** The class name of the error that ended the trigger, if one did. The window was still watched to its end. */
  triggerError?: string;
  /** How long the census kept watching after the trigger ended. */
  settleMs: number;
  observation: {
    pageTarget: 'cdp' | 'unavailable';
    serviceWorkers: 'playwright';
    sharedWorkers: 'cdp' | 'none-found' | 'unavailable';
  };
  requests: number;
  /** At most `GROUP_LIMIT` groups, by count. */
  groups: CensusGroup[];
  /** Groups past the limit. */
  moreGroups: number;
  /** Groups left out because they failed the redaction check. */
  unsafeGroups: number;
  /** The groups whose path is a conversation messages path, in any context. Empty: none was seen. */
  messages: CensusMessages[];
  workers: { dedicatedAtEnd: number; dedicatedStarted: number; shared: number | null; service: number | null };
  /** The properties requests of the window (`cold-census-no-chat` measures them). */
  properties: CensusProperties;
  /** The page `fetch`/XHR observer of `observe.ts` in the final document. Null when the page could not be read. */
  pagePatch: {
    armedBeforeTrigger: boolean;
    observerInDocument: boolean;
    fetchPatched: boolean;
    xhrPatched: boolean;
    /** The page `fetch`/XHR calls that the observer recorded in this document. */
    pageCalls: number | null;
  } | null;
}

export const GROUP_LIMIT = 200;
/** How long the census watches after the trigger ends. */
export const CENSUS_SETTLE_MS = 20_000;
const PATH_LIMIT = 150;
const PROPERTIES_PATH = /^\/api\/chatsvc\/[a-z0-9-]+\/v1\/users\/me\/properties$/i;

/** True for a GET of the user properties path of the chat service on `origin`. The address is not kept. */
function isPropertiesRequest(method: string, url: string, origin: string): boolean {
  try {
    const parsed = new URL(url);
    return method.toUpperCase() === 'GET' && parsed.origin === origin && PROPERTIES_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}
const MESSAGES_PATH = /\/conversations\/[^/]+\/messages(\/|$)/i;

// ---------------------------------------------------------------------------------------------------------------------
// Masking

const GUID_ONLY = /^\{?[0-9a-f]{8}[-_]?[0-9a-f]{4}[-_]?[0-9a-f]{4}[-_]?[0-9a-f]{4}[-_]?[0-9a-f]{12}\}?$/i;
const ROUTE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const opaque = (length: number): string => `<opaque:${Math.min(length, 9999)}>`;

/** 1 path segment: a route word stays; an id becomes its form, a GUID `<guid>`, anything else `<opaque:N>`. */
export function censusSegment(raw: string): string {
  if (raw === '') return '';
  let segment: string;
  try {
    segment = decodeURIComponent(raw);
  } catch {
    return opaque(raw.length);
  }
  if (GUID_ONLY.test(segment)) return '<guid>';
  if (/^\d+$/.test(segment)) return segment.length <= 3 ? segment : `#${Math.min(segment.length, 9999)}`;
  // A conversation id, an MRI, an address or a dotted name: its form (`19:…@thread.v2`, `8:orgid:…`, `<address>`).
  if (/[:@;=,.|/]/.test(segment)) return segment.length > 512 ? opaque(segment.length) : idForm(segment);
  const encodedId = segment.length > 20 && /[A-Z]/.test(segment) && /[a-z]/.test(segment);
  if (ROUTE.test(segment) && isSafeName(segment) && !encodedId) return segment;
  return opaque(segment.length);
}

/** A URL path with every segment masked, cut to `PATH_LIMIT` characters with a `<more>*N` tail. */
export function censusPath(pathname: string): string {
  const segments = pathname.split('/').map(censusSegment);
  const full = segments.join('/');
  if (full.length <= PATH_LIMIT) return full;
  let kept = 0;
  let length = 0;
  for (const segment of segments) {
    if (length + segment.length + 1 > PATH_LIMIT - 12) break;
    length += segment.length + 1;
    kept += 1;
  }
  return `${segments.slice(0, kept).join('/')}/<more>*${segments.length - kept}`;
}

/** Hosts whose subdomains name a service or a region, never a tenant. */
const SERVICE_SUFFIXES = [
  'teams.cloud.microsoft',
  'teams.microsoft.com',
  'teams.live.com',
  'microsoft.com',
  'microsoftonline.com',
  'live.com',
  'skype.com',
  'static.microsoft',
  'office.net',
  'msauth.net',
  'msftauth.net',
];
const SERVICE_HOSTS: ReadonlySet<string> = new Set([
  'substrate.office.com',
  'outlook.office.com',
  'outlook.office365.com',
  'www.office.com',
  'loki.delve.office.com',
  'outlook.cloud.microsoft',
  'm365.cloud.microsoft',
]);
/** Provider domains whose subdomain can name a tenant: the subdomain becomes `<sub>`. */
const TENANT_DOMAINS: ReadonlySet<string> = new Set([
  'sharepoint.com',
  'office.com',
  'office365.com',
  'cloud.microsoft',
  'onmicrosoft.com',
  'windows.net',
  'azure.com',
  'azureedge.net',
  'azurefd.net',
  'trafficmanager.net',
  'akamaized.net',
  'msecnd.net',
  'outlook.com',
  'svc.ms',
]);
const HOST_LABEL = /^[a-z][a-z0-9-]{0,39}$/;

/** The host of a request: a provider service host as it is, a tenant-named one as `<sub>.<domain>`, else `<host>`. */
export function censusHost(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return '<host>';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const scheme = parsed.protocol.slice(0, -1).toLowerCase();
    return /^[a-z][a-z-]{0,15}$/.test(scheme) ? scheme : '<host>';
  }
  const host = parsed.hostname.toLowerCase();
  if (SERVICE_HOSTS.has(host) || SERVICE_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`)))
    return host
      .split('.')
      .map((label) => (HOST_LABEL.test(label) && isSafeName(label) ? label : '<sub>'))
      .join('.');
  const domain = host.split('.').slice(-2).join('.');
  if (TENANT_DOMAINS.has(domain)) return host === domain ? domain : `<sub>.${domain}`;
  return '<host>';
}

/** The query parameter names of a URL, sorted; a name that is not safe becomes `<key>`. Never a value. */
export function censusQueryNames(url: URL): string[] {
  return [...new Set([...url.searchParams.keys()].map((name) => (isSafeName(name) ? name : '<key>')))].sort();
}

/** 1 request reduced to its census fields. The address itself is not kept. */
export function censusEntry(r: {
  kind: ContextKind;
  method: string;
  url: string;
  type: string;
  status: number | null;
}): CensusEntry {
  let path = '<path>';
  let queryNames: string[] = [];
  let valueForms: ValueForms | undefined;
  try {
    const url = new URL(r.url);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      path = censusPath(url.pathname);
      queryNames = censusQueryNames(url);
      // A conversation messages request: the value forms of its history query parameters, no other value.
      if (MESSAGES_PATH.test(url.pathname)) valueForms = queryValueForms(url);
    }
  } catch {
    // An address that does not parse keeps `<path>`.
  }
  const method = r.method.toUpperCase();
  const type = r.type.toLowerCase();
  return {
    kind: r.kind,
    method: /^[A-Z]{1,10}$/.test(method) ? method : 'OTHER',
    host: censusHost(r.url),
    path,
    queryNames,
    ...(valueForms ? { valueForms } : {}),
    type: /^[a-z]{1,20}$/.test(type) ? type : 'other',
    status: r.status !== null && Number.isInteger(r.status) ? r.status : null,
  };
}

const callInPage = (kind: ContextKind): boolean | null =>
  kind === 'page' ? true : kind === 'page-or-dedicated-worker' ? null : false;

const byStatus = (a: number | null, b: number | null): number =>
  a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b;

/**
 * The entries grouped by kind, method, host, path, query names and type, counted and sorted by count. A group that
 * fails the redaction check is left out and counted. At most `limit` groups are kept; the messages groups are taken
 * from all groups.
 */
export function groupCensus(
  entries: readonly CensusEntry[],
  limit = GROUP_LIMIT,
): Pick<RequestCensus, 'requests' | 'groups' | 'moreGroups' | 'unsafeGroups' | 'messages'> {
  const groups = new Map<string, CensusGroup>();
  for (const e of entries) {
    const key = JSON.stringify([e.kind, e.method, e.host, e.path, e.queryNames, e.valueForms ?? null, e.type]);
    const group = groups.get(key) ?? {
      kind: e.kind,
      method: e.method,
      host: e.host,
      path: e.path,
      queryNames: [...e.queryNames],
      ...(e.valueForms ? { valueForms: e.valueForms } : {}),
      type: e.type,
      count: 0,
      statuses: [],
    };
    group.count += 1;
    if (!group.statuses.includes(e.status)) group.statuses.push(e.status);
    groups.set(key, group);
  }
  const keyed = [...groups].map(([key, group]) => ({
    key,
    group: { ...group, statuses: group.statuses.sort(byStatus) },
  }));
  const safe = keyed.filter(({ group }) => redactionViolations(group).length === 0);
  safe.sort((a, b) => b.group.count - a.group.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    requests: entries.length,
    groups: safe.slice(0, limit).map(({ group }) => group),
    moreGroups: Math.max(0, safe.length - limit),
    unsafeGroups: keyed.length - safe.length,
    messages: safe
      .filter(({ group }) => MESSAGES_PATH.test(group.path))
      .map(({ group: g }) => ({
        kind: g.kind,
        method: g.method,
        host: g.host,
        path: g.path,
        ...(g.valueForms ? { valueForms: g.valueForms } : {}),
        count: g.count,
        callInPage: callInPage(g.kind),
      })),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The tap

/** What the census uses of a Playwright request. It never reads a header, a body or a post field. */
export interface CensusRequest {
  method(): string;
  url(): string;
  resourceType(): string;
  /** Throws for a service worker's request. */
  frame(): unknown;
  serviceWorker(): unknown;
}

export interface CensusResponse {
  status(): number;
  request(): CensusRequest;
}

export interface CdpSession {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(event: string, listener: (params: never) => void): unknown;
  detach(): Promise<void>;
}

type AnyListener = (arg: never) => void;

/** What the census uses of the leased Playwright page. The real page is passed with a cast at the call site. */
export interface CensusPage {
  on(event: string, listener: AnyListener): unknown;
  off(event: string, listener: AnyListener): unknown;
  mainFrame(): unknown;
  workers(): readonly unknown[];
  evaluate<R>(fn: () => R): Promise<R>;
  context(): {
    on(event: string, listener: AnyListener): unknown;
    off(event: string, listener: AnyListener): unknown;
    serviceWorkers(): ReadonlyArray<{ url(): string }>;
    newCDPSession(page: never): Promise<CdpSession>;
    browser(): { newBrowserCDPSession(): Promise<CdpSession> } | null;
  };
}

interface CdpRequestEvent {
  requestId?: unknown;
  request?: { method?: unknown; url?: unknown; urlFragment?: unknown };
  type?: unknown;
  redirectResponse?: { status?: unknown };
  response?: { status?: unknown };
}

interface TargetInfo {
  targetId?: unknown;
  type?: unknown;
  url?: unknown;
}

interface Held {
  entry: CensusEntry;
  /** `main`: a main-frame request whose kind (page or dedicated worker) is decided when the tap stops. */
  frame: 'main' | 'sub' | 'none';
  digest: string | null;
  /** When the request started, by the tap's clock. */
  at: number;
  /** A GET of the user properties path of the chat service. */
  properties: boolean;
  /** The main-frame document request of the Teams origin. */
  document: boolean;
}

export interface CensusTapResult {
  entries: CensusEntry[];
  pageTarget: RequestCensus['observation']['pageTarget'];
  sharedWorkers: RequestCensus['observation']['sharedWorkers'];
  workers: RequestCensus['workers'];
  properties: CensusProperties;
}

/** The context that sent a request, as the tap knows it when the request starts. */
export type TapSource = 'page-or-dedicated-worker' | 'subframe' | 'shared-worker' | 'service-worker' | 'other';

/** 1 request as it starts: its method, its full address and the context that sent it. The tap keeps none of it. */
export interface TapRequest {
  method: string;
  url: string;
  source: TapSource;
}

export interface CensusTapOptions {
  /**
   * Called for each request when it starts, with its full address: the read-marker watch of the diagnosis. The tap
   * keeps nothing of what it passes; the listener must not keep the address either.
   */
  onRequest?(request: TapRequest): void;
  /** The tap's clock, in milliseconds. Default: `Date.now`. */
  now?(): number;
}

export interface CensusTap {
  stop(): Promise<CensusTapResult>;
  /** Everything the tap holds, for the test that no header value, cookie or body is kept. */
  retained(): unknown;
}

const digestOf = (method: string, url: string): string =>
  createHash('sha256').update(`${method.toUpperCase()} ${url}`).digest('hex');

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * Starts watching the requests of `page`. Nothing is sent; `stop` removes every listener and CDP session. `o.onRequest`
 * hears each request as it starts.
 */
export async function startCensusTap(
  page: CensusPage,
  teamsOrigin: string,
  o: CensusTapOptions = {},
): Promise<CensusTap> {
  const held: Held[] = [];
  const byRequest = new WeakMap<object, Held>();
  const now = o.now ?? (() => Date.now());
  const marks = (method: string, url: string) => ({
    at: now(),
    properties: isPropertiesRequest(method, url, teamsOrigin),
  });
  let dedicatedStarted = 0;
  const context = page.context();

  const tell = (method: string, url: string, source: TapSource): void => {
    try {
      o.onRequest?.({ method, url, source });
    } catch {
      // A listener's error never stops the tap.
    }
  };
  const hold = (h: Held, request: object): void => {
    held.push(h);
    byRequest.set(request, h);
  };
  const frameOf = (request: CensusRequest): Held['frame'] => {
    try {
      return request.frame() === page.mainFrame() ? 'main' : 'sub';
    } catch {
      return 'none';
    }
  };
  const onPageRequest = (request: CensusRequest): void => {
    const frame = frameOf(request);
    const method = request.method();
    const url = request.url();
    const kind: ContextKind = frame === 'sub' ? 'subframe' : 'other';
    const type = request.resourceType();
    const entry = censusEntry({ kind, method, url, type, status: null });
    const document = frame === 'main' && type === 'document' && originOf(url) === teamsOrigin;
    hold(
      { entry, frame, digest: frame === 'main' ? digestOf(method, url) : null, ...marks(method, url), document },
      request,
    );
    tell(method, url, frame === 'main' ? 'page-or-dedicated-worker' : frame === 'sub' ? 'subframe' : 'other');
  };
  const onContextRequest = (request: CensusRequest): void => {
    if (!request.serviceWorker()) return;
    const method = request.method();
    const url = request.url();
    const entry = censusEntry({ kind: 'service-worker', method, url, type: request.resourceType(), status: null });
    hold({ entry, frame: 'none', digest: null, ...marks(method, url), document: false }, request);
    tell(method, url, 'service-worker');
  };
  const onResponse = (response: CensusResponse): void => {
    const h = byRequest.get(response.request());
    if (h) h.entry.status = response.status();
  };
  const onFailed = (request: CensusRequest): void => {
    const h = byRequest.get(request);
    if (h) h.entry.status = 0;
  };
  const onWorker = (): void => void (dedicatedStarted += 1);
  page.on('request', onPageRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  page.on('worker', onWorker);
  context.on('request', onContextRequest);
  context.on('response', onResponse);
  context.on('requestfailed', onFailed);

  // The page target: which main-frame requests the page itself sent.
  const pageDigests = new Map<string, number>();
  let pageCdp: CdpSession | null = null;
  try {
    const cdp = await context.newCDPSession(page as never);
    cdp.on('Network.requestWillBeSent', (e: CdpRequestEvent) => {
      if (!e.request) return;
      const key = digestOf(text(e.request.method), `${text(e.request.url)}${text(e.request.urlFragment)}`);
      pageDigests.set(key, (pageDigests.get(key) ?? 0) + 1);
    });
    try {
      await cdp.send('Network.enable', {});
      pageCdp = cdp;
    } catch {
      await cdp.detach().catch(() => undefined);
    }
  } catch {
    pageCdp = null;
  }

  // Shared and service workers of the Teams origin, and the Network events of each shared worker.
  let browserCdp: CdpSession | null = null;
  let shared: number | null = null;
  let service: number | null = null;
  let sharedFailed = false;
  const seenTargets = new Set<string>();
  const sharedSessions = new Set<string>();
  const sharedHeld = new Map<string, Held>();
  const attaching: Array<Promise<void>> = [];
  const consider = (info: TargetInfo | undefined): void => {
    const cdp = browserCdp;
    if (!cdp || !info || typeof info.targetId !== 'string' || seenTargets.has(info.targetId)) return;
    if (originOf(text(info.url)) !== teamsOrigin) return;
    const targetId = info.targetId;
    if (info.type === 'service_worker') {
      seenTargets.add(targetId);
      service = (service ?? 0) + 1;
      return;
    }
    if (info.type !== 'shared_worker') return;
    seenTargets.add(targetId);
    shared = (shared ?? 0) + 1;
    attaching.push(
      (async () => {
        try {
          const answer = (await cdp.send('Target.attachToTarget', { targetId, flatten: false })) as {
            sessionId?: unknown;
          } | null;
          if (typeof answer?.sessionId !== 'string') throw new Error('no session');
          sharedSessions.add(answer.sessionId);
          await cdp.send('Target.sendMessageToTarget', {
            sessionId: answer.sessionId,
            message: JSON.stringify({ id: 1, method: 'Network.enable', params: {} }),
          });
        } catch {
          sharedFailed = true;
        }
      })(),
    );
  };
  const onTargetMessage = (e: { sessionId?: unknown; message?: unknown }): void => {
    if (typeof e.sessionId !== 'string' || !sharedSessions.has(e.sessionId) || typeof e.message !== 'string') return;
    let message: { id?: unknown; error?: unknown; method?: unknown; params?: CdpRequestEvent };
    try {
      message = JSON.parse(e.message) as typeof message;
    } catch {
      return;
    }
    if (message.id === 1 && message.error) {
      sharedFailed = true;
      return;
    }
    const p = message.params;
    if (!p || typeof p.requestId !== 'string') return;
    const key = `${e.sessionId} ${p.requestId}`;
    if (message.method === 'Network.requestWillBeSent' && p.request) {
      const before = sharedHeld.get(key);
      if (before && typeof p.redirectResponse?.status === 'number') before.entry.status = p.redirectResponse.status;
      const method = text(p.request.method);
      const url = text(p.request.url);
      const entry = censusEntry({ kind: 'shared-worker', method, url, type: text(p.type) || 'other', status: null });
      const h: Held = { entry, frame: 'none', digest: null, ...marks(method, url), document: false };
      held.push(h);
      sharedHeld.set(key, h);
      tell(method, url, 'shared-worker');
    } else if (message.method === 'Network.responseReceived') {
      const h = sharedHeld.get(key);
      if (h && typeof p.response?.status === 'number') h.entry.status = p.response.status;
    } else if (message.method === 'Network.loadingFailed') {
      const h = sharedHeld.get(key);
      if (h) h.entry.status = 0;
    }
  };
  try {
    const browser = context.browser();
    if (!browser) throw new Error('no browser');
    const cdp = await browser.newBrowserCDPSession();
    browserCdp = cdp;
    shared = 0;
    service = 0;
    cdp.on('Target.targetCreated', (e: { targetInfo?: TargetInfo }) => consider(e.targetInfo));
    cdp.on('Target.targetInfoChanged', (e: { targetInfo?: TargetInfo }) => consider(e.targetInfo));
    cdp.on('Target.receivedMessageFromTarget', onTargetMessage);
    try {
      await cdp.send('Target.setDiscoverTargets', { discover: true });
      await new Promise((resolve) => setImmediate(resolve));
      await Promise.allSettled(attaching);
    } catch {
      browserCdp = null;
      await cdp.detach().catch(() => undefined);
    }
  } catch {
    browserCdp = null;
  }
  if (!browserCdp) {
    shared = null;
    service = null;
  }

  return {
    retained: () => ({
      held: held.map((h) => ({ ...h.entry, frame: h.frame, digest: h.digest })),
      pageDigests: pageDigests.size,
      sharedSessions: sharedSessions.size,
    }),
    async stop() {
      page.off('request', onPageRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onFailed);
      page.off('worker', onWorker);
      context.off('request', onContextRequest);
      context.off('response', onResponse);
      context.off('requestfailed', onFailed);
      await Promise.allSettled(attaching);
      const cdp = browserCdp;
      if (cdp) {
        for (const sessionId of sharedSessions)
          await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => undefined);
        await cdp.send('Target.setDiscoverTargets', { discover: false }).catch(() => undefined);
        await cdp.detach().catch(() => undefined);
      }
      if (pageCdp) await pageCdp.detach().catch(() => undefined);
      const remaining = new Map(pageDigests);
      const entries = held.map((h): CensusEntry => {
        if (h.frame !== 'main' || h.digest === null) return { ...h.entry };
        if (!pageCdp) return { ...h.entry, kind: 'page-or-dedicated-worker' };
        const left = remaining.get(h.digest) ?? 0;
        if (left > 0) {
          remaining.set(h.digest, left - 1);
          return { ...h.entry, kind: 'page' };
        }
        return { ...h.entry, kind: 'dedicated-worker' };
      });
      const loadAt = held.find((h) => h.document)?.at ?? null;
      const propertiesOf = (kind: ContextKind) =>
        held.filter((h, index) => h.properties && entries[index]!.kind === kind).map((h) => h.at);
      const pageProperties = propertiesOf('page');
      const workerProperties = propertiesOf('dedicated-worker');
      const firstPage = pageProperties.length ? Math.min(...pageProperties) : null;
      const properties: CensusProperties = {
        page: pageProperties.length,
        dedicatedWorker: workerProperties.length,
        other: held.filter((h) => h.properties).length - pageProperties.length - workerProperties.length,
        loadMark: loadAt === null ? 'none' : 'document',
        firstPageSecondsAfterLoad:
          loadAt === null || firstPage === null ? null : Math.round((firstPage - loadAt) / 100) / 10,
      };
      const services =
        service ?? context.serviceWorkers().filter((worker) => originOf(worker.url()) === teamsOrigin).length;
      return {
        entries,
        pageTarget: pageCdp ? 'cdp' : 'unavailable',
        sharedWorkers: !cdp || sharedFailed ? 'unavailable' : shared ? 'cdp' : 'none-found',
        workers: { dedicatedAtEnd: page.workers().length, dedicatedStarted, shared, service: services },
        properties,
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

/**
 * Runs in the page: whether the `observe.ts` observer is in this document, whether `fetch` and `XMLHttpRequest.send`
 * are its wrappers, and how many calls it recorded. It reads only; it must not use a name from outside its body.
 */
export function pagePatchInPage(): {
  observer: boolean;
  fetchPatched: boolean;
  xhrPatched: boolean;
  calls: number | null;
} {
  const g = globalThis as unknown as {
    fetch?: unknown;
    XMLHttpRequest?: { prototype?: { send?: unknown } };
    __briefObserve?: { mark(): { seq: number } };
  };
  const native = (f: unknown): boolean =>
    typeof f === 'function' && /\[native code\]/.test(Function.prototype.toString.call(f));
  const store = g.__briefObserve;
  const send = g.XMLHttpRequest?.prototype?.send;
  return {
    observer: !!store,
    fetchPatched: typeof g.fetch === 'function' && !native(g.fetch),
    xhrPatched: typeof send === 'function' && !native(send),
    calls: store ? store.mark().seq : null,
  };
}

export interface CensusRun {
  page: CensusPage;
  teamsOrigin: string;
  /** Installs the page observer of `observe.ts` before the trigger, as `observeRequest` does. */
  arm(): Promise<void>;
  /** Loads a fresh Teams document and opens the self-chat. It names each stage in `stage.name` as it starts. */
  trigger(stage: { name: string }): Promise<void>;
  signal: AbortSignal;
  settleMs?: number;
  pause?(ms: number, signal: AbortSignal): Promise<void>;
  /** The trigger that `trigger` runs, as the report names it. Default: `reload-and-open-self-chat`. */
  triggerKind?: RequestCensus['trigger'];
  /** The tap's clock. Default: `Date.now`. */
  now?(): number;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

const className = (error: unknown): string => (error instanceof Error && isSafeName(error.name) ? error.name : 'Error');

/**
 * The `request-census` step. It sends nothing: it arms the listeners, runs the trigger (an error of the trigger is
 * recorded by class name and the window continues), waits `settleMs`, reads the page observer's state and stops.
 */
export async function runRequestCensus(o: CensusRun): Promise<RequestCensus> {
  o.signal.throwIfAborted();
  const settleMs = o.settleMs ?? CENSUS_SETTLE_MS;
  const tap = await startCensusTap(o.page, o.teamsOrigin, o.now ? { now: o.now } : {});
  let stopped = false;
  try {
    const armed = await o.arm().then(
      () => true,
      () => false,
    );
    const stage = { name: 'not-started' };
    let triggerError: string | undefined;
    try {
      await o.trigger(stage);
    } catch (error) {
      triggerError = className(error);
    }
    await (o.pause ?? pause)(settleMs, o.signal);
    const patch = await o.page.evaluate(pagePatchInPage).catch(() => null);
    stopped = true;
    const tapped = await tap.stop();
    return {
      step: 'request-census',
      trigger: o.triggerKind ?? 'reload-and-open-self-chat',
      triggerStage: isSafeName(stage.name) ? stage.name : 'unknown',
      ...(triggerError === undefined ? {} : { triggerError }),
      settleMs,
      observation: { pageTarget: tapped.pageTarget, serviceWorkers: 'playwright', sharedWorkers: tapped.sharedWorkers },
      ...groupCensus(tapped.entries),
      workers: tapped.workers,
      properties: tapped.properties,
      pagePatch: patch && {
        armedBeforeTrigger: armed,
        observerInDocument: patch.observer,
        fetchPatched: patch.fetchPatched,
        xhrPatched: patch.xhrPatched,
        pageCalls: patch.calls,
      },
    };
  } finally {
    if (!stopped) await tap.stop().catch(() => undefined);
  }
}

/**
 * What the real-account check runner sees of a page's requests (add-browser-session-sources task 12.3). The runner
 * listens to the page's own network events and never changes a request. It keeps the exchanges in memory and turns
 * them into structure summaries (`structure.ts`) only when `--diagnose` or `--observe` asks: a method, a masked host and
 * path, a status, header names and the structure of each body. No value leaves.
 */
import type { Page, Response, WebSocket } from 'playwright-core';
import {
  describeBody,
  describeRequestBody,
  describeValue,
  headerNames,
  maskHost,
  maskPath,
  type Structure,
} from './structure';

/** The request kinds that carry data. Images, scripts, styles, fonts and media are left out. */
const DATA_TYPES: ReadonlySet<string> = new Set(['document', 'xhr', 'fetch', 'other', 'eventsource']);
const RECORD_LIMIT = 200;
const DISTINCT_LIMIT = 3;

export interface ExchangeSummary {
  method: string;
  host: string;
  path: string;
  status: number;
  type: string;
  requestHeaders: string[];
  request: Structure;
  response: Structure;
}

const pathOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return '/';
  }
};

/**
 * The structure of a request's body. The Outlook web app sends a service call's request in the `x-owa-urlpostdata`
 * header, URL-encoded JSON, with no body: its structure is read from there.
 */
function requestStructure(postData: string | null, headers: Readonly<Record<string, string>>): Structure {
  const inHeader = headers['x-owa-urlpostdata'];
  if ((postData === null || postData === '') && inHeader) {
    let decoded: string | null;
    try {
      decoded = decodeURIComponent(inHeader);
    } catch {
      decoded = null;
    }
    return { 'x-owa-urlpostdata': describeBody(decoded, 'application/json') };
  }
  return describeRequestBody(postData, headers['content-type']);
}

/** How long the runner waits for 1 answer body. A long poll (Gmail's channel, chat) never ends its body. */
const BODY_WAIT_MS = 3_000;

/** `promise`, or `fallback` after `ms`. */
async function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.catch(() => fallback),
      new Promise<T>((resolve) => (timer = setTimeout(() => resolve(fallback), ms))),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function summarize(response: Response, domains: readonly string[]): Promise<ExchangeSummary> {
  const request = response.request();
  const requestHeaders = request.headers();
  const bytes = await within(response.body() as Promise<Buffer | null>, BODY_WAIT_MS, null);
  // An answer whose body did not end in time (a long poll) is `unfinished`, never a wait without end.
  const body = bytes === null ? null : bytes.toString('utf8');
  const headers = await within(response.allHeaders(), BODY_WAIT_MS, {} as Record<string, string>);
  return {
    method: request.method(),
    host: maskHost(request.url(), domains),
    path: maskPath(pathOf(request.url())),
    status: response.status(),
    type: request.resourceType(),
    requestHeaders: headerNames(requestHeaders),
    request: requestStructure(request.postData(), requestHeaders),
    response: bytes === null ? 'unfinished' : describeBody(body, headers['content-type']),
  };
}

export interface ExchangeRecorder {
  /** A mark for `since`: the count of exchanges seen so far. */
  mark(): number;
  /** The summaries of the last `limit` data exchanges after `mark`. */
  since(mark: number, limit: number): Promise<ExchangeSummary[]>;
  stop(): void;
}

/** Records the data exchanges of `page` in memory, newest last, until `stop`. */
export function recordExchanges(page: Page, domains: readonly string[]): ExchangeRecorder {
  const seen: Array<{ index: number; response: Response }> = [];
  let count = 0;
  const onResponse = (response: Response): void => {
    if (!DATA_TYPES.has(response.request().resourceType())) return;
    seen.push({ index: count, response });
    count += 1;
    if (seen.length > RECORD_LIMIT) seen.shift();
  };
  page.on('response', onResponse);
  return {
    mark: () => count,
    async since(mark, limit) {
      const after = seen.filter((entry) => entry.index >= mark).slice(-limit);
      return Promise.all(after.map((entry) => summarize(entry.response, domains)));
    },
    stop: () => void page.off('response', onResponse),
  };
}

/** One distinct request of an observation: the requests with the same method, host and masked path. */
export interface ObservedRequest {
  method: string;
  host: string;
  path: string;
  type: string;
  count: number;
  statuses: number[];
  requestHeaders: string[];
  requests: Structure[];
  responses: Structure[];
}

/** One web socket of an observation: its masked address, frame counts and up to 3 distinct JSON frame structures. */
export interface ObservedSocket {
  host: string;
  path: string;
  framesSent: number;
  framesReceived: number;
  sent: Structure[];
  received: Structure[];
}

export interface Observation {
  requests: ObservedRequest[];
  sockets: ObservedSocket[];
}

const pushDistinct = (list: Structure[], item: Structure): void => {
  if (list.length >= DISTINCT_LIMIT || item === 'none') return;
  const key = JSON.stringify(item);
  if (!list.some((known) => JSON.stringify(known) === key)) list.push(item);
};

function frameStructure(payload: string | Buffer): Structure {
  if (typeof payload !== 'string') return `binary(${payload.length})`;
  try {
    return describeValue(JSON.parse(payload) as unknown);
  } catch {
    return `text(${payload.length})`;
  }
}

/**
 * Loads `url` in `page` and lists, after `seconds`, the distinct requests that the web app itself made, with their
 * statuses and the structure of their bodies, and its web sockets with frame counts. The runner sends no request of
 * its own.
 */
export async function observePage(
  page: Page,
  o: { url: string; seconds: number; domains: readonly string[]; signal: AbortSignal },
): Promise<Observation> {
  const responses: Response[] = [];
  const failed: Array<{ method: string; url: string; type: string; postData: string | null; contentType?: string }> =
    [];
  const sockets: Array<ObservedSocket & { url: string }> = [];
  const onResponse = (response: Response): void => {
    if (DATA_TYPES.has(response.request().resourceType())) responses.push(response);
  };
  const onFailed = (request: ReturnType<Response['request']>): void => {
    if (!DATA_TYPES.has(request.resourceType())) return;
    const contentType = request.headers()['content-type'];
    failed.push({
      method: request.method(),
      url: request.url(),
      type: request.resourceType(),
      postData: request.postData(),
      ...(contentType ? { contentType } : {}),
    });
  };
  const onSocket = (socket: WebSocket): void => {
    const entry = {
      url: socket.url(),
      host: maskHost(socket.url(), o.domains),
      path: maskPath(pathOf(socket.url())),
      framesSent: 0,
      framesReceived: 0,
      sent: [] as Structure[],
      received: [] as Structure[],
    };
    sockets.push(entry);
    socket.on('framesent', ({ payload }) => {
      entry.framesSent += 1;
      pushDistinct(entry.sent, frameStructure(payload));
    });
    socket.on('framereceived', ({ payload }) => {
      entry.framesReceived += 1;
      pushDistinct(entry.received, frameStructure(payload));
    });
  };
  page.on('response', onResponse);
  page.on('requestfailed', onFailed);
  page.on('websocket', onSocket);
  try {
    await page.goto(o.url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, o.seconds * 1000);
      o.signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
    });
  } finally {
    page.off('response', onResponse);
    page.off('requestfailed', onFailed);
    page.off('websocket', onSocket);
  }

  const grouped = new Map<string, ObservedRequest>();
  const add = (summary: ExchangeSummary): void => {
    const key = `${summary.method} ${summary.host}${summary.path}`;
    const found = grouped.get(key) ?? {
      method: summary.method,
      host: summary.host,
      path: summary.path,
      type: summary.type,
      count: 0,
      statuses: [],
      requestHeaders: [],
      requests: [],
      responses: [],
    };
    found.count += 1;
    if (!found.statuses.includes(summary.status)) found.statuses.push(summary.status);
    found.requestHeaders = [...new Set([...found.requestHeaders, ...summary.requestHeaders])].sort();
    pushDistinct(found.requests, summary.request);
    pushDistinct(found.responses, summary.response);
    grouped.set(key, found);
  };
  for (const response of responses) add(await summarize(response, o.domains));
  for (const request of failed)
    add({
      method: request.method,
      host: maskHost(request.url, o.domains),
      path: maskPath(pathOf(request.url)),
      status: 0,
      type: request.type,
      requestHeaders: [],
      request: describeRequestBody(request.postData, request.contentType),
      response: 'none',
    });
  for (const entry of grouped.values()) entry.statuses.sort((a, b) => a - b);
  return {
    requests: [...grouped.values()].sort((a, b) => a.host.localeCompare(b.host) || a.path.localeCompare(b.path)),
    sockets: sockets.map(({ url: _url, ...socket }) => socket),
  };
}

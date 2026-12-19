/**
 * Observe-then-reuse in a dedicated worker (browser-session contract, "Observe then reuse", 2026-12-14). Some web
 * clients send their requests from a dedicated worker that the page starts, never from the page: the Teams client
 * sends its history requests this way. `observeRequest` and `callInPage` (`observe.ts`) see only the page. These are
 * their worker counterparts.
 *
 * Arming. `armWorkerObserver` must run before the client starts its workers, so that the observer is in each worker
 * before the worker's own script runs (a client can keep its own reference to `fetch`):
 *
 * 1. A page script wraps the page's `Worker` constructor. A worker URL of the provider's origin gets the marker query
 *    parameter `WORKER_MARKER` at its end.
 * 2. A browser-context route answers the marked URL with Brief's own bootstrap: it installs the observer, then loads the
 *    original URL unchanged (`importScripts` for a classic worker, `import()` for a module worker). Brief does not read
 *    or change the provider's script, and the route reads no header or cookie. A context route also answers when a
 *    service worker passes the request on to the network.
 * 3. If the route does not answer, the provider serves its own script for the marked URL, and the worker starts without
 *    the observer. If the browser refuses the marked URL (Trusted Types), the wrapper starts the worker unmarked.
 * 4. Each dedicated worker that Playwright reports also gets the observer then. That is after its script ran
 *    (`Worker.evaluate` waits for the script), so a request that uses a kept reference to `fetch` is not seen.
 * 5. `observeWorkerRequest` compares the browser's network events with the observers. A matching request that the
 *    browser sent and no observer recorded ends the observation with `WorkerRequestNotObservableError`.
 * 6. The observer also wraps the worker's own `Worker` constructor (bootstrap and late install), so that a worker that a
 *    worker starts (a nested worker) gets the marker and the bootstrap too.
 *
 * Arming report. `workerArming` counts, for each started worker, why it was not armed at start (the reasons of
 * `NotArmedAtStartReason`) and which context started it (each wrapper keeps the starts that it saw in its own realm).
 * For the workers armed at start and those armed late it compares each observer's records with the fetch and XHR
 * requests in that worker's own resource timeline: a late observer that misses requests shows that the client sends
 * through a reference to `fetch` that it kept before the observer came. While armed, Brief reads these counts every
 * second, so that a short-lived worker still counts. Addresses stay in Node memory; the report holds counts only.
 *
 * Secrets. The observer keeps the worker's own requests, with their header values, in a closure of the worker. Its store
 * is a frozen property of the worker's global that gives the address, the method and the header NAMES only; the page
 * has no reference to it. Node gets the address, the method and the header names of an observed request and the status
 * and body of an answer. No error message that this module throws holds a header value.
 *
 * Limits. Dedicated workers of the provider's origin only: no shared or service worker. A repeat is a GET on the
 * observed origin, which must be the armed origin, with a changed path or query only. The repeat runs in the worker
 * that sent the observed request; if that worker ended, `callInWorker` throws `WorkerGoneError` and never falls back to
 * the page. A route on the browser context makes Playwright intercept each request of that context, which turns off
 * the HTTP cache while the observer is armed.
 */
import { randomUUID } from 'node:crypto';
import type { Page, Route, Worker } from 'playwright-core';
import {
  ensureObserver,
  IN_PAGE_CALL_TIMEOUT_MS,
  InPageCallTimeoutError,
  ObservedRequestGoneError,
  retryAfterOf,
  type InPageCallOptions,
  type InPageResponse,
  type ObservedRequest,
  type RequestChange,
  type RequestMatch,
} from './observe';

/** The query parameter that marks a worker URL for the bootstrap route. */
export const WORKER_MARKER = '__brief_worker';
/** The worker global's property that holds the observer's store. */
const STORE_KEY = '__briefWorkerObserve';
/** The page global's property of the `Worker` wrapper's switch. */
const WRAP_KEY = '__briefWorkerWrap';
/** How long the browser's matching request may go unrecorded before the observation stops as not observable. */
export const NOT_OBSERVABLE_GRACE_MS = 2_000;
/** How many times `callInWorkerWithRetry` observes again after the worker ended. */
export const WORKER_RETRIES = 2;
const POLL_MS = 50;
const DEFAULT_TIMEOUT_MS = 30_000;
/** The bound of 1 read of a worker's store: a worker that is still loading does not hold up the others. */
const STORE_READ_MS = 1_000;
/** How often the arming reads the observers' counts and the wrapper records while it is armed. */
const ARMING_POLL_MS = 1_000;

// ---------------------------------------------------------------------------------------------------------------------
// Errors. Each has a fixed message and a code; none holds a header value or an address.

/** The browser sent a matching request, and no observer recorded it: the client's worker is not observable. */
export class WorkerRequestNotObservableError extends Error {
  readonly code = 'worker-request-not-observable';
  constructor() {
    super('the browser sent the expected request, and no observer in its worker recorded it');
    this.name = 'WorkerRequestNotObservableError';
  }
}

/** No matching request came in time, and the browser sent none either. */
export class WorkerObserveTimeoutError extends Error {
  readonly code = 'worker-observe-timeout';
  constructor() {
    super('the expected request was not observed in time');
    this.name = 'WorkerObserveTimeoutError';
  }
}

/** The worker that sent the observed request has ended. Observe again; never send it from the page. */
export class WorkerGoneError extends Error {
  readonly code = 'worker-gone';
  constructor() {
    super('the worker of the observed request has ended; observe it again');
    this.name = 'WorkerGoneError';
  }
}

/** The page has no worker observer: call `armWorkerObserver` before the client starts its workers. */
export class WorkerObserverNotArmedError extends Error {
  readonly code = 'worker-observer-not-armed';
  constructor() {
    super('the worker observer is not armed on this page');
    this.name = 'WorkerObserverNotArmedError';
  }
}

export type WorkerCallRefusal = 'change' | 'method' | 'origin';

/** A worker call that the read path does not allow. Nothing was sent. */
export class WorkerCallRefusedError extends Error {
  readonly code = 'worker-call-refused';
  constructor(readonly reason: WorkerCallRefusal) {
    super(`the worker call is not allowed: ${reason}`);
    this.name = 'WorkerCallRefusedError';
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Types

/** The worker that sent an observed request. */
export interface ObservedWorker {
  /** Names the worker's store. Valid while the worker lives. */
  id: string;
  /** The worker's script URL, without the marker. */
  url: string;
  /** True when the bootstrap installed the observer before the worker's own script ran. */
  armedAtStart: boolean;
  /** The fetch and XHR requests that the worker sent before the observer was installed. */
  requestsBeforeArm: number;
}

export interface ObservedWorkerRequest extends ObservedRequest {
  context: 'dedicated-worker';
  worker: ObservedWorker;
}

export interface ObservedPageRequest extends ObservedRequest {
  context: 'page';
}

export type ObservedClientRequest = ObservedWorkerRequest | ObservedPageRequest;

export interface WorkerArmOptions {
  /** The verified page's origin: only its workers are observed, and only its requests repeated. */
  origin: string;
  /** Install the observer through the bootstrap route. Default true; false leaves only the late install. */
  bootstrap?: boolean;
}

/** The dedicated workers since the arming, by how the observer reached them. */
export interface WorkerStats {
  started: number;
  armedAtStart: number;
  armedLate: number;
  /** Workers of another origin, and workers whose install failed or did not answer. */
  notArmed: number;
  /** Dedicated workers of the page now. */
  alive: number;
}

/**
 * Why a started worker was not armed at start (`workerArming`):
 * - `trusted-types-refused`: the browser refused the marked address with a `TypeError` (Trusted Types), and the wrapper
 *   started the worker unmarked.
 * - `marker-refused`: the browser refused the marked address with another error.
 * - `route-not-answered`: the address was marked and the route was not called for it (for example a service worker
 *   answered the request first).
 * - `bootstrap-did-not-install`: the route answered the marked address, and the worker has no observer from the start.
 * - `blob`: a `blob:` worker. The route cannot answer it.
 * - `cross-origin`: the worker is not of the armed origin.
 * - `unrecorded`: no `Worker` wrapper saw the worker start. Its creator had no wrapper: a worker that is armed late or
 *   not at all (a nested worker), or a document without the wrapper.
 * - `pending`: the install had not answered when the arming was read.
 */
export type NotArmedAtStartReason =
  | 'trusted-types-refused'
  | 'marker-refused'
  | 'route-not-answered'
  | 'bootstrap-did-not-install'
  | 'blob'
  | 'cross-origin'
  | 'unrecorded'
  | 'pending';

/** What the observers of 1 arming kind saw, against the requests in each worker's own resource timeline. */
export interface ObserverReach {
  workers: number;
  /** Workers whose observer and timeline Brief read at least once. */
  read: number;
  /** Workers whose observer recorded at least 1 request. */
  withRecords: number;
  /** The fetch and XHR requests that the observers recorded. */
  recorded: number;
  /**
   * At least this many fetch and XHR requests are in the workers' timelines after the observer came and were not
   * recorded: the worker sent them through a reference to `fetch` or XHR that it kept before the observer. Brief's own
   * repeats are not counted. A request still in flight is not in the timeline yet, so this is a lower bound.
   */
  unrecorded: number;
  /** Workers whose resource timeline was full (250 entries): later requests are not in it. */
  timelineFull: number;
}

/** How the observer reached the dedicated workers since the arming (`workerArming`). Counts only. */
export interface WorkerArming {
  /** Each started worker that was not armed at start, by reason. */
  notArmedAtStart: Partial<Record<NotArmedAtStartReason, number>>;
  /** Each started worker by the context that started it, as a `Worker` wrapper saw it. */
  createdBy: { page: number; subframe: number; worker: number; unrecorded: number };
  /** Workers armed at start and workers armed late. */
  observers: { atStart: ObserverReach; late: ObserverReach };
}

/** A worker start that a `Worker` wrapper saw, in the realm (document or worker) of that wrapper. */
interface WrapRecord {
  n: number;
  /** The address the client asked for: the absolute URL without the marker, or the `blob:` URL. */
  href: string;
  outcome: 'marked' | 'refused-tt' | 'refused' | 'blob' | 'cross-origin' | 'other';
  context: 'page' | 'subframe' | 'worker';
}

interface WorkerCounts {
  recorded: number;
  timeline: number;
  own: number;
  full: boolean;
}

interface WorkerEntry {
  worker: Worker;
  url: string;
  arm: 'pending' | 'start' | 'late' | 'none';
  requestsBeforeArm: number;
  counts?: WorkerCounts;
}

interface ArmState {
  origin: string;
  stats: Omit<WorkerStats, 'alive'>;
  ids: WeakMap<Worker, string>;
  closed: WeakSet<Worker>;
  /** Each started worker in start order, for `workerArming`. Node memory only. */
  entries: WorkerEntry[];
  /** The marked addresses that the bootstrap route answered. Node memory only. */
  answered: Set<string>;
  /** The worker starts that the wrappers saw, by `<realm>:<n>`. Node memory only. */
  records: Map<string, WrapRecord>;
  dispose(): Promise<void>;
}

const armedPages = new WeakMap<Page, ArmState>();

// ---------------------------------------------------------------------------------------------------------------------
// Scripts that run in the browser. Each uses no name from this module.

interface InstallOptions {
  origin: string;
  armedAtStart: boolean;
  key: string;
  /** The marker of a nested worker URL, and the worker global's property of the nested `Worker` wrapper. */
  marker: string;
  wrapKey: string;
}

interface InstallResult {
  id: string;
  armedAtStart: boolean;
  requestsBeforeArm: number;
}

interface StoreView {
  request: { id: string; url: string; method: string; headerNames: string[] };
  worker: { id: string; url: string; armedAtStart: boolean; requestsBeforeArm: number };
}

type WorkerCallResult =
  | { kind: 'gone' }
  | { kind: 'failed' }
  | { kind: 'refused'; reason: WorkerCallRefusal }
  | { kind: 'ok'; status: number; body: string; retryAfter: string | null };

/**
 * The worker script. It runs in a dedicated worker of `o.origin`, from the bootstrap or late, and installs the store
 * once. Null in any other worker. It keeps the last 200 requests of the worker.
 */
function installWorkerObserver(o: InstallOptions): InstallResult | null {
  // The Node program has no worker types: name only what this script uses.
  interface WorkerXhr {
    open(method: string, url: string | URL, ...rest: unknown[]): void;
    setRequestHeader(name: string, value: string): void;
    send(body?: unknown): void;
  }
  interface WorkerGlobals {
    fetch: typeof fetch;
    location: { href: string; origin: string };
    XMLHttpRequest?: { prototype: WorkerXhr };
    performance?: { getEntriesByType(type: string): Array<{ initiatorType?: string }> };
    DedicatedWorkerGlobalScope?: abstract new () => unknown;
    Worker?: new (url: string | URL, options?: { type?: string }) => unknown;
  }
  const g = globalThis as unknown as WorkerGlobals & Record<string, unknown>;
  const existing = g[o.key] as InstallResult | undefined;
  if (existing)
    return { id: existing.id, armedAtStart: existing.armedAtStart, requestsBeforeArm: existing.requestsBeforeArm };
  if (typeof g.DedicatedWorkerGlobalScope !== 'function' || !(g instanceof g.DedicatedWorkerGlobalScope)) return null;
  if (g.location.origin !== o.origin) return null;
  // The fetch and XHR requests in the worker's own resource timeline, and whether the timeline is full (250 entries).
  const timeline = (): { requests: number; full: boolean } => {
    try {
      const entries = g.performance?.getEntriesByType('resource') ?? [];
      return {
        requests: entries.filter((e) => e.initiatorType === 'fetch' || e.initiatorType === 'xmlhttprequest').length,
        full: entries.length >= 250,
      };
    } catch {
      // No timeline: count none.
      return { requests: 0, full: false };
    }
  };
  const requestsBeforeArm = timeline().requests;
  // A nested worker: the same wrapper as the page's, so that a worker that this worker starts gets the bootstrap too.
  const wrapState: { on: boolean; id: string; n: number; records: unknown[] } = {
    on: true,
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`,
    n: 0,
    records: [],
  };
  if (typeof g.Worker === 'function' && !g[o.wrapKey]) {
    Object.defineProperty(g, o.wrapKey, { value: wrapState, enumerable: false, configurable: false, writable: false });
    const OriginalWorker = g.Worker;
    g.Worker = new Proxy(OriginalWorker, {
      construct(target, args: unknown[], newTarget) {
        let href = '';
        let outcome = 'other';
        try {
          const options = args[1] as { type?: string } | undefined;
          const url = new URL(String(args[0]), g.location.href);
          if (url.protocol === 'blob:') {
            href = url.href;
            outcome = 'blob';
          } else if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin === o.origin) {
            const marked = new URL(url.href);
            href = url.href;
            const kind = options?.type === 'module' ? 'module' : 'classic';
            marked.search = `${marked.search ? `${marked.search}&` : '?'}${o.marker}=${kind}`;
            try {
              const made = Reflect.construct(target, [marked.href, ...args.slice(1)], newTarget) as object;
              outcome = 'marked';
              return made;
            } catch (error) {
              outcome = error instanceof TypeError ? 'refused-tt' : 'refused';
            }
          } else {
            href = url.href;
            outcome = 'cross-origin';
          }
        } catch {
          // An address that does not parse: start the worker as the client asked.
        } finally {
          if (href && wrapState.records.length < 200)
            wrapState.records.push({ n: ++wrapState.n, href, outcome, context: 'worker' });
        }
        return Reflect.construct(target, args, newTarget) as object;
      },
    });
  }
  let ownCalls = 0;
  interface Recorded {
    seq: number;
    url: string;
    method: string;
    headers: Array<[string, string]>;
  }
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const records: Recorded[] = [];
  let seq = 0;
  const keep = (record: Omit<Recorded, 'seq'>): void => {
    records.push({ ...record, seq: ++seq });
    if (records.length > 200) records.shift();
  };
  // A blob worker's base address is the blob: an address that does not resolve against it stays as it is.
  const absolute = (url: unknown): string => {
    try {
      return new URL(String(url), g.location.href).href;
    } catch {
      return String(url);
    }
  };
  const originalFetch = g.fetch.bind(globalThis);
  g.fetch = function (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    try {
      const request = input instanceof Request ? input : null;
      const headers = new Headers(request ? request.headers : undefined);
      if (init?.headers) new Headers(init.headers).forEach((value, name) => headers.set(name, value));
      keep({
        url: absolute(request ? request.url : input),
        method: (init?.method ?? request?.method ?? 'GET').toUpperCase(),
        headers: [...headers.entries()],
      });
    } catch {
      // Recording never breaks the client's own call.
    }
    return originalFetch(input, init);
  };
  const xhr = g.XMLHttpRequest?.prototype;
  if (xhr) {
    const pending = new WeakMap<WorkerXhr, { method: string; url: string; headers: Array<[string, string]> }>();
    const open = xhr.open;
    const setRequestHeader = xhr.setRequestHeader;
    const send = xhr.send;
    xhr.open = function (this: WorkerXhr, method: string, url: string | URL, ...rest: unknown[]) {
      try {
        pending.set(this, { method: String(method).toUpperCase(), url: absolute(url), headers: [] });
      } catch {
        // as above
      }
      return open.call(this, method, url, ...rest);
    };
    xhr.setRequestHeader = function (this: WorkerXhr, name: string, value: string) {
      pending.get(this)?.headers.push([name.toLowerCase(), value]);
      return setRequestHeader.call(this, name, value);
    };
    xhr.send = function (this: WorkerXhr, body?: unknown) {
      const call = pending.get(this);
      if (call) keep(call);
      return send.call(this, body);
    };
  }
  const aborts = new Map<string, AbortController>();
  const view = (record: Recorded) => ({
    request: {
      id: `${id}:${record.seq}`,
      url: record.url,
      method: record.method,
      headerNames: [...new Set(record.headers.map(([name]) => name.toLowerCase()))].sort(),
    },
    worker: { id, url: g.location.href, armedAtStart: o.armedAtStart, requestsBeforeArm },
  });
  const store = Object.freeze({
    id,
    armedAtStart: o.armedAtStart,
    requestsBeforeArm,
    mark: () => seq,
    /** Counts only: the requests recorded, the timeline's requests, Brief's own repeats and a full timeline. */
    counts() {
      const now = timeline();
      return { recorded: seq, timeline: now.requests, own: ownCalls, full: now.full };
    },
    take(
      match: { method?: string; path?: string; urlIncludes?: string; pathPattern?: string; withHeader?: string },
      marks: Record<string, number>,
    ) {
      const since = marks[id] ?? 0;
      for (const record of records) {
        if (record.seq <= since) continue;
        if (match.method && record.method !== match.method.toUpperCase()) continue;
        if (match.path) {
          try {
            if (new URL(record.url).pathname !== match.path) continue;
          } catch {
            continue;
          }
        }
        if (match.urlIncludes && !record.url.includes(match.urlIncludes)) continue;
        if (match.pathPattern) {
          try {
            if (!new RegExp(match.pathPattern, 'i').test(new URL(record.url).pathname)) continue;
          } catch {
            continue;
          }
        }
        if (match.withHeader && !record.headers.some(([name]) => name.toLowerCase() === match.withHeader)) continue;
        return view(record);
      }
      return null;
    },
    abort(key: string): void {
      aborts.get(key)?.abort();
    },
    async call(
      requestId: string,
      change: { path?: string; query?: Record<string, string | null> },
      control: { key: string; timeoutMs: number },
    ): Promise<
      | { kind: 'gone' }
      | { kind: 'failed' }
      | { kind: 'refused'; reason: 'change' | 'method' | 'origin' }
      | { kind: 'ok'; status: number; body: string; retryAfter: string | null }
    > {
      const controller = new AbortController();
      aborts.set(control.key, controller);
      const timer = setTimeout(() => controller.abort(), control.timeoutMs);
      try {
        const record = records.find((r) => `${id}:${r.seq}` === requestId);
        if (!record) return { kind: 'gone' };
        // The same guards as in Node: a GET on the armed origin, with a changed path or query only.
        if (record.method !== 'GET') return { kind: 'refused', reason: 'method' };
        let url: URL;
        try {
          url = new URL(record.url);
        } catch {
          return { kind: 'refused', reason: 'origin' };
        }
        if (url.origin !== o.origin) return { kind: 'refused', reason: 'origin' };
        if (change.path !== undefined) {
          if (!change.path.startsWith('/') || change.path.startsWith('//'))
            return { kind: 'refused', reason: 'change' };
          url.pathname = change.path;
        }
        for (const [name, value] of Object.entries(change.query ?? {}))
          if (value === null) url.searchParams.delete(name);
          else url.searchParams.set(name, value);
        if (url.origin !== o.origin) return { kind: 'refused', reason: 'origin' };
        const headers = new Headers(record.headers);
        headers.delete('content-length');
        try {
          ownCalls += 1;
          const response = await originalFetch(url.href, {
            method: 'GET',
            headers,
            credentials: 'include',
            signal: controller.signal,
          });
          return {
            kind: 'ok',
            status: response.status,
            body: await response.text(),
            retryAfter: response.headers.get('retry-after'),
          };
        } catch {
          return { kind: 'failed' };
        }
      } finally {
        clearTimeout(timer);
        aborts.delete(control.key);
      }
    },
  });
  Object.defineProperty(g, o.key, { value: store, enumerable: false, configurable: false, writable: false });
  return { id, armedAtStart: o.armedAtStart, requestsBeforeArm };
}

/**
 * The page script. It wraps the page's `Worker` constructor in a document of `a.origin`: a worker URL of that origin
 * gets the marker at the end of its query, so the bootstrap route answers it. Anything else, and a marked URL that the
 * browser refuses (Trusted Types), starts the worker as the client asked.
 */
function wrapWorkerConstructor(a: { origin: string; marker: string; key: string }): void {
  const g = globalThis as unknown as Record<string, unknown> & {
    Worker?: new (url: string | URL, options?: { type?: string }) => unknown;
    location?: { href: string; origin: string };
    top?: unknown;
  };
  if (!g.Worker || !g.location || g.location.origin !== a.origin || g[a.key]) return;
  // `records`: the worker starts that this wrapper saw (the address the client asked for, the outcome, the context).
  const state: { on: boolean; id: string; n: number; records: unknown[] } = {
    on: true,
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`,
    n: 0,
    records: [],
  };
  Object.defineProperty(g, a.key, { value: state, enumerable: false, configurable: false, writable: false });
  const context = g.top === g ? 'page' : 'subframe';
  const Original = g.Worker;
  g.Worker = new Proxy(Original, {
    construct(target, args: unknown[], newTarget) {
      if (state.on) {
        let href = '';
        let outcome = 'other';
        try {
          const options = args[1] as { type?: string } | undefined;
          const url = new URL(String(args[0]), g.location!.href);
          if (url.protocol === 'blob:') {
            href = url.href;
            outcome = 'blob';
          } else if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin === a.origin) {
            href = url.href;
            const kind = options?.type === 'module' ? 'module' : 'classic';
            url.search = `${url.search ? `${url.search}&` : '?'}${a.marker}=${kind}`;
            try {
              const made = Reflect.construct(target, [url.href, ...args.slice(1)], newTarget) as object;
              outcome = 'marked';
              return made;
            } catch (error) {
              // A refused marked URL (Trusted Types refuse a plain string): start the worker as the client asked.
              outcome = error instanceof TypeError ? 'refused-tt' : 'refused';
            }
          } else {
            href = url.href;
            outcome = 'cross-origin';
          }
        } catch {
          // An address that does not parse: start the worker as the client asked.
        } finally {
          if (href && state.records.length < 200) state.records.push({ n: ++state.n, href, outcome, context });
        }
      }
      return Reflect.construct(target, args, newTarget) as object;
    },
  });
}

/** The page script that turns the wrapper off when the observer is disarmed. */
function unwrapWorkerConstructor(key: string): void {
  const state = (globalThis as unknown as Record<string, { on: boolean } | undefined>)[key];
  if (state) state.on = false;
}

/** The worker starts that the `Worker` wrapper of this realm (document or worker) saw, or null without a wrapper. */
function wrapRecordsIn(key: string): { realm: string; records: unknown[] } | null {
  const state = (globalThis as unknown as Record<string, { id: string; records: unknown[] } | undefined>)[key];
  return state ? { realm: state.id, records: state.records.slice() } : null;
}

function countsInWorker(key: string): WorkerCounts | null {
  const store = (globalThis as unknown as Record<string, { counts(): WorkerCounts } | undefined>)[key];
  return store ? store.counts() : null;
}

function markInWorker(key: string): { id: string; seq: number } | null {
  const store = (globalThis as unknown as Record<string, { id: string; mark(): number } | undefined>)[key];
  return store ? { id: store.id, seq: store.mark() } : null;
}

function takeInWorker(a: { key: string; match: unknown; marks: Record<string, number> }): StoreView | null {
  const store = (
    globalThis as unknown as Record<
      string,
      { take(m: unknown, s: Record<string, number>): StoreView | null } | undefined
    >
  )[a.key];
  return store ? store.take(a.match, a.marks) : null;
}

function idInWorker(key: string): string | null {
  return (globalThis as unknown as Record<string, { id: string } | undefined>)[key]?.id ?? null;
}

function callInWorkerScope(a: {
  key: string;
  id: string;
  change: { path?: string; query?: Record<string, string | null> };
  control: { key: string; timeoutMs: number };
}): Promise<WorkerCallResult> {
  const store = (
    globalThis as unknown as Record<
      string,
      { call(i: string, c: unknown, k: unknown): Promise<WorkerCallResult> } | undefined
    >
  )[a.key];
  return store ? store.call(a.id, a.change, a.control) : Promise.resolve({ kind: 'gone' as const });
}

function abortInWorker(a: { key: string; call: string }): void {
  (globalThis as unknown as Record<string, { abort(k: string): void } | undefined>)[a.key]?.abort(a.call);
}

// ---------------------------------------------------------------------------------------------------------------------
// Node helpers

const MARKED = new RegExp(`[?&]${WORKER_MARKER}=(classic|module)$`);

/** A worker URL without the marker. */
function unmarked(url: string): string {
  try {
    const parsed = new URL(url);
    const m = MARKED.exec(parsed.search);
    if (m) parsed.search = parsed.search.slice(0, m.index);
    return parsed.href;
  } catch {
    return url;
  }
}

/** The bootstrap of a marked worker URL: install the observer, then load the original script unchanged. */
function bootstrapSource(original: string, kind: 'classic' | 'module', origin: string): string {
  const options: InstallOptions = {
    origin,
    armedAtStart: true,
    key: STORE_KEY,
    marker: WORKER_MARKER,
    wrapKey: WRAP_KEY,
  };
  const install = `(${installWorkerObserver.toString()})(${JSON.stringify(options)});`;
  const load =
    kind === 'module' ? `await import(${JSON.stringify(original)});` : `importScripts(${JSON.stringify(original)});`;
  return `${install}\n${load}\n`;
}

function bounded<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The observation was aborted', 'AbortError');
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

/** Whether a network request matches `match`. A header cannot be checked here: its value is not read. */
function networkMatches(match: RequestMatch, method: string, url: string): boolean {
  if (match.method && method.toUpperCase() !== match.method.toUpperCase()) return false;
  if (match.urlIncludes && !url.includes(match.urlIncludes)) return false;
  if (match.path || match.pathPattern) {
    try {
      const pathname = new URL(url).pathname;
      if (match.path && pathname !== match.path) return false;
      if (match.pathPattern && !new RegExp(match.pathPattern, 'i').test(pathname)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// Arming

/**
 * Arms the worker observer on `page` for `o.origin`: the `Worker` wrapper from the start of every later document and in
 * the current one, the bootstrap route on the page's browser context, and the late install in each dedicated worker
 * that Playwright reports. Call it before the trigger that loads the client. Arming twice for the same origin does
 * nothing; another origin throws.
 */
export async function armWorkerObserver(page: Page, o: WorkerArmOptions): Promise<void> {
  const origin = new URL(o.origin).origin;
  const held = armedPages.get(page);
  if (held) {
    if (held.origin !== origin) throw new Error('the worker observer is armed for another origin');
    return;
  }
  const state: ArmState = {
    origin,
    stats: { started: 0, armedAtStart: 0, armedLate: 0, notArmed: 0 },
    ids: new WeakMap(),
    closed: new WeakSet(),
    entries: [],
    answered: new Set(),
    records: new Map(),
    dispose: async () => undefined,
  };
  armedPages.set(page, state);

  const onWorker = (worker: Worker): void => {
    state.stats.started += 1;
    const entry: WorkerEntry = { worker, url: worker.url(), arm: 'pending', requestsBeforeArm: 0 };
    state.entries.push(entry);
    worker.once('close', () => state.closed.add(worker));
    const options: InstallOptions = {
      origin,
      armedAtStart: false,
      key: STORE_KEY,
      marker: WORKER_MARKER,
      wrapKey: WRAP_KEY,
    };
    void bounded(worker.evaluate(installWorkerObserver, options), 10_000).then((result) => {
      if (!result) {
        state.stats.notArmed += 1;
        entry.arm = 'none';
        return;
      }
      state.ids.set(worker, result.id);
      entry.arm = result.armedAtStart ? 'start' : 'late';
      entry.requestsBeforeArm = result.requestsBeforeArm;
      if (result.armedAtStart) state.stats.armedAtStart += 1;
      else state.stats.armedLate += 1;
    });
  };
  page.on('worker', onWorker);

  // Every second while armed: the counts of each live observer and the wrapper records of each realm, so that a
  // worker or a document that ends before the arming is read still counts.
  let polling = false;
  const timer = setInterval(() => {
    if (polling) return;
    polling = true;
    void readArming(page, state).finally(() => (polling = false));
  }, ARMING_POLL_MS);
  timer.unref?.();
  page.once('close', () => clearInterval(timer));

  const disposers: Array<() => Promise<void>> = [
    async () => {
      clearInterval(timer);
      page.off('worker', onWorker);
    },
  ];
  if (o.bootstrap !== false) {
    const predicate = (url: URL): boolean => url.origin === origin && MARKED.test(url.search);
    const handler = async (route: Route): Promise<void> => {
      const url = new URL(route.request().url());
      const m = MARKED.exec(url.search);
      if (url.origin !== origin || !m) return route.fallback();
      state.answered.add(url.href);
      url.search = url.search.slice(0, m.index);
      await route.fulfill({
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        body: bootstrapSource(url.href, m[1] === 'module' ? 'module' : 'classic', origin),
      });
    };
    const context = page.context();
    await context.route(predicate, handler);
    disposers.push(() => context.unroute(predicate, handler).catch(() => undefined));
    const wrap = { origin, marker: WORKER_MARKER, key: WRAP_KEY };
    const script = await page.addInitScript(wrapWorkerConstructor, wrap);
    disposers.push(async () => {
      await script.dispose().catch(() => undefined);
      await page.evaluate(unwrapWorkerConstructor, WRAP_KEY).catch(() => undefined);
    });
    await page.evaluate(wrapWorkerConstructor, wrap).catch(() => undefined);
  }
  state.dispose = async () => {
    for (const dispose of disposers.reverse()) await dispose();
  };
  for (const worker of page.workers()) onWorker(worker);
}

/** Removes the route, the late install and the wrapper of `page`. Workers keep their observer until they end. */
export async function disarmWorkerObserver(page: Page): Promise<void> {
  const state = armedPages.get(page);
  if (!state) return;
  armedPages.delete(page);
  await state.dispose();
}

/** The worker counts since the arming of `page`, or null when it is not armed. */
export function workerStats(page: Page): WorkerStats | null {
  const state = armedPages.get(page);
  return state ? { ...state.stats, alive: page.workers().length } : null;
}

/** Reads the counts of each live observer and the wrapper records of each frame and live worker into `state`. */
async function readArming(page: Page, state: ArmState): Promise<void> {
  const keep = (found: { realm: string; records: unknown[] } | null): void => {
    if (!found || typeof found.realm !== 'string') return;
    for (const raw of found.records) {
      const r = raw as Partial<WrapRecord> | null;
      if (!r || typeof r.n !== 'number' || typeof r.href !== 'string') continue;
      const outcome = r.outcome ?? 'other';
      const context = r.context === 'subframe' || r.context === 'worker' ? r.context : 'page';
      state.records.set(`${found.realm}:${r.n}`, { n: r.n, href: r.href, outcome, context });
    }
  };
  const frames = page
    .frames()
    .map((frame) => bounded(frame.evaluate(wrapRecordsIn, WRAP_KEY), STORE_READ_MS).then(keep));
  const workers = state.entries
    .filter((entry) => (entry.arm === 'start' || entry.arm === 'late') && !state.closed.has(entry.worker))
    .map(async (entry) => {
      const [counts, records] = await Promise.all([
        bounded(entry.worker.evaluate(countsInWorker, STORE_KEY), STORE_READ_MS),
        bounded(entry.worker.evaluate(wrapRecordsIn, WRAP_KEY), STORE_READ_MS),
      ]);
      if (counts) entry.counts = counts;
      keep(records);
    });
  await Promise.all([...frames, ...workers]);
}

/** The address of a worker without the marker, as its wrapper record names it. */
function recordHref(url: string): string {
  if (url.startsWith('blob:')) return url;
  return unmarked(url);
}

function reasonOf(state: ArmState, entry: WorkerEntry, record: WrapRecord | undefined): NotArmedAtStartReason {
  if (entry.arm === 'pending') return 'pending';
  if (entry.url.startsWith('blob:')) return 'blob';
  let url: URL;
  try {
    url = new URL(entry.url);
  } catch {
    return 'cross-origin';
  }
  if (url.origin !== state.origin) return 'cross-origin';
  if (MARKED.test(url.search)) return state.answered.has(url.href) ? 'bootstrap-did-not-install' : 'route-not-answered';
  if (record?.outcome === 'refused-tt') return 'trusted-types-refused';
  if (record?.outcome === 'refused') return 'marker-refused';
  return 'unrecorded';
}

function reach(entries: readonly WorkerEntry[]): ObserverReach {
  const out: ObserverReach = { workers: 0, read: 0, withRecords: 0, recorded: 0, unrecorded: 0, timelineFull: 0 };
  for (const entry of entries) {
    out.workers += 1;
    const c = entry.counts;
    if (!c) continue;
    out.read += 1;
    if (c.recorded > 0) out.withRecords += 1;
    out.recorded += c.recorded;
    out.unrecorded += Math.max(0, c.timeline - entry.requestsBeforeArm - c.own - c.recorded);
    if (c.full) out.timelineFull += 1;
  }
  return out;
}

/**
 * How the observer reached the dedicated workers since the arming of `page`, or null when it is not armed: why each
 * worker that was not armed at start was not, which context started each worker, and for the workers armed at start
 * and those armed late, how many requests of each worker's own resource timeline the observer did not record. Counts
 * only; no address leaves this function.
 */
export async function workerArming(page: Page): Promise<WorkerArming | null> {
  const state = armedPages.get(page);
  if (!state) return null;
  await readArming(page, state);
  // Each wrapper record names 1 worker start; a record is used for 1 worker, in start order.
  const byHref = new Map<string, WrapRecord[]>();
  for (const record of [...state.records.values()].sort((a, b) => a.n - b.n)) {
    const list = byHref.get(record.href) ?? [];
    list.push(record);
    byHref.set(record.href, list);
  }
  const arming: WorkerArming = {
    notArmedAtStart: {},
    createdBy: { page: 0, subframe: 0, worker: 0, unrecorded: 0 },
    observers: { atStart: reach([]), late: reach([]) },
  };
  for (const entry of state.entries) {
    const record = byHref.get(recordHref(entry.url))?.shift();
    arming.createdBy[record ? record.context : 'unrecorded'] += 1;
    if (entry.arm === 'start') continue;
    const reason = reasonOf(state, entry, record);
    arming.notArmedAtStart[reason] = (arming.notArmedAtStart[reason] ?? 0) + 1;
  }
  arming.observers = {
    atStart: reach(state.entries.filter((entry) => entry.arm === 'start')),
    late: reach(state.entries.filter((entry) => entry.arm === 'late')),
  };
  return arming;
}

// ---------------------------------------------------------------------------------------------------------------------
// Observe

/**
 * Runs `trigger`, which makes the client send the request, and returns the first matching request that a dedicated
 * worker of the page sent after the trigger, with the worker that sent it. With `o.page`, a request that the page
 * itself sent counts too (`context: 'page'`; repeat it with `callInPage`).
 *
 * Errors: `WorkerObserverNotArmedError` before arming; `WorkerRequestNotObservableError` when the browser sent a
 * matching request and no observer recorded it within `NOT_OBSERVABLE_GRACE_MS`; `WorkerObserveTimeoutError` when no
 * matching request came within `match.timeoutMs` (default 30 s).
 */
export async function observeWorkerRequest(
  page: Page,
  match: RequestMatch,
  trigger: () => Promise<void>,
  signal: AbortSignal,
  o: { page?: boolean } = {},
): Promise<ObservedClientRequest> {
  if (signal.aborted) throw abortError(signal);
  const state = armedPages.get(page);
  if (!state) throw new WorkerObserverNotArmedError();
  const storeMatch = {
    ...(match.method ? { method: match.method } : {}),
    ...(match.path ? { path: match.path } : {}),
    ...(match.urlIncludes ? { urlIncludes: match.urlIncludes } : {}),
    ...(match.pathPattern ? { pathPattern: match.pathPattern } : {}),
    ...(match.withHeader ? { withHeader: match.withHeader.toLowerCase() } : {}),
  };
  const marks: Record<string, number> = {};
  for (const mark of await Promise.all(
    page.workers().map((worker) => bounded(worker.evaluate(markInWorker, STORE_KEY), STORE_READ_MS)),
  ))
    if (mark) marks[mark.id] = mark.seq;
  let pageSince: unknown = null;
  if (o.page) {
    await ensureObserver(page);
    pageSince = await page.evaluate(() =>
      (globalThis as unknown as { __briefObserve: { mark(): { epoch: string; seq: number } } }).__briefObserve.mark(),
    );
  }

  let sentAt: number | null = null;
  const onRequest = (request: { method(): string; url(): string }): void => {
    try {
      if (sentAt === null && networkMatches(match, request.method(), request.url())) sentAt = Date.now();
    } catch {
      // A request that cannot be read is not counted.
    }
  };
  page.on('request', onRequest);
  try {
    await trigger();
    const deadline = Date.now() + (match.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    for (;;) {
      if (signal.aborted) throw abortError(signal);
      const workers = page.workers();
      const views = await Promise.all(
        workers.map((worker) =>
          bounded(worker.evaluate(takeInWorker, { key: STORE_KEY, match: storeMatch, marks }), STORE_READ_MS),
        ),
      );
      for (const [index, view] of views.entries()) {
        if (!view) continue;
        state.ids.set(workers[index]!, view.worker.id);
        return {
          context: 'dedicated-worker',
          ...view.request,
          worker: {
            id: view.worker.id,
            url: unmarked(view.worker.url),
            armedAtStart: view.worker.armedAtStart,
            requestsBeforeArm: view.worker.requestsBeforeArm,
          },
        };
      }
      if (o.page) {
        const found = await page
          .evaluate(
            ({ match: m, since: s }) =>
              (
                globalThis as unknown as {
                  __briefObserve?: { take(m: unknown, s: unknown): ObservedRequest | null };
                }
              ).__briefObserve?.take(m, s) ?? null,
            { match: storeMatch, since: pageSince },
          )
          .catch(() => null);
        if (found) return { context: 'page', ...found };
      }
      const now = Date.now();
      if (sentAt !== null && now - sentAt >= NOT_OBSERVABLE_GRACE_MS) throw new WorkerRequestNotObservableError();
      if (now >= deadline)
        throw sentAt !== null ? new WorkerRequestNotObservableError() : new WorkerObserveTimeoutError();
      await pause(POLL_MS, signal);
    }
  } finally {
    page.off('request', onRequest);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Repeat

const ALLOWED_CHANGE: ReadonlySet<string> = new Set(['path', 'query']);

/**
 * Throws `WorkerCallRefusedError` unless the call is a GET of the armed origin that changes only the path (an absolute
 * path) and the query of the observed request.
 */
export function guardWorkerCall(origin: string, observed: ObservedRequest, change: RequestChange): void {
  for (const [key, value] of Object.entries(change))
    if (value !== undefined && !ALLOWED_CHANGE.has(key)) throw new WorkerCallRefusedError('change');
  if (observed.method.toUpperCase() !== 'GET') throw new WorkerCallRefusedError('method');
  if (change.path !== undefined && (!change.path.startsWith('/') || change.path.startsWith('//')))
    throw new WorkerCallRefusedError('change');
  let url: URL;
  try {
    url = new URL(observed.url);
  } catch {
    throw new WorkerCallRefusedError('origin');
  }
  if (url.origin !== origin) throw new WorkerCallRefusedError('origin');
  if (change.path !== undefined) url.pathname = change.path;
  for (const [name, value] of Object.entries(change.query ?? {}))
    if (value === null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  if (url.origin !== origin) throw new WorkerCallRefusedError('origin');
}

/** The live worker of the page whose store is `id`, or null. */
async function findWorker(page: Page, state: ArmState, id: string): Promise<Worker | null> {
  const workers = page.workers().filter((worker) => !state.closed.has(worker));
  const known = workers.find((worker) => state.ids.get(worker) === id);
  if (known) return known;
  for (const worker of workers) {
    if (state.ids.has(worker)) continue;
    const found = await bounded(worker.evaluate(idInWorker, STORE_KEY), STORE_READ_MS);
    if (found) state.ids.set(worker, found);
    if (found === id) return worker;
  }
  return null;
}

/** Waits for `work` in `worker` until its time limit or an abort of `o.signal`; then the worker aborts the call. */
function settleInWorker<T>(worker: Worker, key: string, work: Promise<T>, o: InPageCallOptions): Promise<T> {
  const signal = o.signal;
  return new Promise<T>((resolve, reject) => {
    const stop = (error: Error): void => {
      done();
      void worker.evaluate(abortInWorker, { key: STORE_KEY, call: key }).catch(() => undefined);
      reject(error);
    };
    const onAbort = (): void => stop(abortError(signal!));
    const timer = setTimeout(() => stop(new InPageCallTimeoutError()), o.timeoutMs ?? IN_PAGE_CALL_TIMEOUT_MS);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        done();
        resolve(value);
      },
      (error: unknown) => {
        done();
        reject(error);
      },
    );
  });
}

/**
 * Sends an observed worker request again, with `change` applied, in the worker that sent it. Only a GET of the armed
 * origin with a changed path or query passes (`guardWorkerCall`; the worker checks the same again). The call ends at
 * its time limit with `InPageCallTimeoutError`, or at an abort of `o.signal` with the signal's reason, and the worker
 * aborts its fetch. A worker that ended gives `WorkerGoneError`; nothing is sent from the page.
 */
export async function callInWorker(
  page: Page,
  observed: ObservedWorkerRequest,
  change: RequestChange,
  o: InPageCallOptions = {},
): Promise<InPageResponse> {
  if (o.signal?.aborted) throw abortError(o.signal);
  const state = armedPages.get(page);
  if (!state) throw new WorkerObserverNotArmedError();
  guardWorkerCall(state.origin, observed, change);
  const worker = await findWorker(page, state, observed.worker.id);
  if (!worker) throw new WorkerGoneError();
  const control = { key: randomUUID(), timeoutMs: o.timeoutMs ?? IN_PAGE_CALL_TIMEOUT_MS };
  const ended = (): boolean => state.closed.has(worker) || !page.workers().includes(worker);
  let result: WorkerCallResult;
  try {
    const work = worker.evaluate(callInWorkerScope, {
      key: STORE_KEY,
      id: observed.id,
      change: {
        ...(change.path !== undefined ? { path: change.path } : {}),
        ...(change.query ? { query: { ...change.query } } : {}),
      },
      control,
    });
    result = await settleInWorker(worker, control.key, work, o);
  } catch (error) {
    if (error instanceof InPageCallTimeoutError || o.signal?.aborted) throw error;
    if (ended()) throw new WorkerGoneError();
    // Playwright's own error names the worker, not the call; keep the message fixed.
    throw new Error('the worker call did not complete');
  }
  if (result.kind === 'gone') throw new ObservedRequestGoneError();
  if (result.kind === 'refused') throw new WorkerCallRefusedError(result.reason);
  if (result.kind === 'failed') {
    if (ended()) throw new WorkerGoneError();
    throw new Error('the worker call failed before a response');
  }
  const retryAfterMs = retryAfterOf(result.retryAfter);
  const extra = retryAfterMs === undefined ? {} : { retryAfterMs };
  try {
    return { status: result.status, json: JSON.parse(result.body) as unknown, text: null, ...extra };
  } catch {
    return { status: result.status, json: null, text: result.body, ...extra };
  }
}

/**
 * `callInWorker`, observing again when the worker has ended: at most `o.retries` (default `WORKER_RETRIES`) more
 * observations through `o.reobserve`, each repeat in the worker of its own observation. `change` can depend on the
 * observation. After the last observation a `WorkerGoneError` is thrown; the page never sends the request.
 */
export async function callInWorkerWithRetry(
  page: Page,
  observed: ObservedWorkerRequest,
  change: RequestChange | ((observed: ObservedWorkerRequest) => RequestChange),
  o: InPageCallOptions & { reobserve(): Promise<ObservedWorkerRequest>; retries?: number },
): Promise<{ response: InPageResponse; observed: ObservedWorkerRequest; retries: number }> {
  const limit = o.retries ?? WORKER_RETRIES;
  let current = observed;
  let retries = 0;
  for (;;) {
    try {
      const response = await callInWorker(page, current, typeof change === 'function' ? change(current) : change, o);
      return { response, observed: current, retries };
    } catch (error) {
      if (!(error instanceof WorkerGoneError) || retries >= limit) throw error;
      retries += 1;
      current = await o.reobserve();
    }
  }
}

/**
 * Observe-then-reuse requests (add-browser-session-sources D5). A collector loads the web app, observes 1 real
 * request of the kind it needs, and calls that request again from inside the page with a changed query, path or
 * body. It never rebuilds a provider token or header itself.
 *
 * Session secrets stay in the browser (spec "Session secrets stay in the browser"). A small script in the page
 * records the web app's own `fetch` and `XMLHttpRequest` calls, with their headers and bodies, in a store that only
 * that script can reach. Node gets the address, the method and the header NAMES of an observed request, and the
 * status and body of a response. Header values and request bodies never return to Node, and no error message
 * that this module throws holds one.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright-core';
import type { providerStartup } from './providerStartup';

/** Which request to observe. Every given field must match. */
export interface RequestMatch {
  method?: string;
  /** The exact path of the address, without the query. */
  path?: string;
  /** A text that the full address contains. */
  urlIncludes?: string;
  /** A regular expression (its source, without flags) that the path of the address matches, case-insensitive. */
  pathPattern?: string;
  /** A header that the request carries, in lower case, for example `authorization`. Its value never leaves the page. */
  withHeader?: string;
  /** How long to wait for the request after the trigger. Default 30 s. */
  timeoutMs?: number;
}

export interface ObservedRequest {
  /** Names the request in the page's store. Valid until the page navigates. */
  id: string;
  url: string;
  method: string;
  /** Header names in lower case. Never the values. */
  headerNames: readonly string[];
}

/** What to change in an observed request before the page calls it again. */
export interface RequestChange {
  /** Query parameters to set; null removes one. */
  query?: Readonly<Record<string, string | null>>;
  /** A new path on the same origin, or on `origin` when it is given. */
  path?: string;
  /**
   * Another origin for the call, for a service that takes the same session header as the observed request (Google's
   * `clients6.google.com` APIs). The caller checks the origin against its call list.
   */
  origin?: string;
  method?: string;
  /** Form fields to set in a form body (URL-encoded or multipart); null removes one. */
  form?: Readonly<Record<string, string | null>>;
  /** A new JSON body. */
  json?: unknown;
  /**
   * Values to set in the observed JSON body, each at an index path (Gmail's array bodies). The page edits its own copy
   * of the body, so the body still never returns to Node. A body that is not JSON, or a path that does not reach into
   * an array, fails the call before it is sent.
   */
  jsonSet?: ReadonlyArray<{ path: readonly number[]; value: unknown }>;
  /**
   * Values to set in a JSON form field of the observed form body, each at an index path, such as the `f.req` field of
   * Google's `batchexecute` calls. A step of a path that reaches a string reads that string as JSON and writes it back,
   * for JSON that a JSON string holds. The page edits its own copy, so the body never returns to Node. A field that is
   * not JSON, or a path that does not reach into an array, fails the call before it is sent.
   */
  formJsonSet?: { field: string; set: ReadonlyArray<{ path: readonly number[]; value: unknown }> };
  /**
   * Request headers to set; null removes one. They carry values that Node already knows, such as a request payload
   * that a web app sends in a header (Outlook's `x-owa-urlpostdata`). The page's own header values are kept and never
   * read.
   */
  headers?: Readonly<Record<string, string | null>>;
  /** Send no body, for a request whose payload travels in `headers`. */
  dropBody?: boolean;
}

export interface InPageResponse {
  status: number;
  /** The parsed body when it is JSON, otherwise null. */
  json: unknown;
  /** The body when it is not JSON, otherwise null. */
  text: string | null;
  /** The retry time that a throttle answer gives in its `Retry-After` header, in milliseconds. */
  retryAfterMs?: number;
}

/** The observed request is gone: the page navigated since, or its store dropped it. Observe again. */
export class ObservedRequestGoneError extends Error {
  constructor() {
    super('the observed request is no longer in the page; observe it again');
    this.name = 'ObservedRequestGoneError';
  }
}

/** No request that matches came within the observe time after the trigger. Nothing was sent. */
export class RequestNotObservedError extends Error {
  constructor() {
    super('the expected request was not observed in time');
    this.name = 'RequestNotObservedError';
  }
}

/** The observed request's body is not JSON of the expected form, so `jsonSet` cannot change it. Nothing was sent. */
export class ObservedBodyUnchangeableError extends Error {
  constructor() {
    super('the observed request body cannot take the change');
    this.name = 'ObservedBodyUnchangeableError';
  }
}

/**
 * The time limit of 1 in-page call or byte read: the same 60 s as a download read (`navigationBody.ts`). A call that
 * has no answer by then ends with `InPageCallTimeoutError`, and the page aborts its own fetch.
 */
export const IN_PAGE_CALL_TIMEOUT_MS = 60_000;

/** The time limit and the abort signal of 1 in-page call. */
export interface InPageCallOptions {
  /** The run's signal: an abort ends the call at once with the signal's reason. */
  signal?: AbortSignal;
  /** Default `IN_PAGE_CALL_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/**
 * An in-page call had no answer within its time limit. The page aborted its fetch. For a read this is a passing
 * failure. For a write the request can have reached the provider: the outcome is uncertain.
 */
export class InPageCallTimeoutError extends Error {
  constructor() {
    super('the in-page call did not answer in time');
    this.name = 'InPageCallTimeoutError';
  }
}

const POLL_MS = 50;
const DEFAULT_TIMEOUT_MS = 30_000;
const installedPages = new WeakSet<Page>();
/** The retention (`ensureObserver`'s `retain`) whose script each page has, as JSON. */
const retainedPages = new WeakMap<Page, string>();
/** The page's registry of in-flight calls, by key, that Node can abort. It holds AbortControllers only. */
export const ABORTS_KEY = '__briefInPageAborts';

/** The calls of a document that match a retention, or that a `take` returned: at most this many are held. */
export const HELD_LIMIT = 32;

/**
 * Runs in the page: sets the retention match of the document (`__briefObserveRetain`), once. The page script reads it
 * when it records a call. It uses no name from this module.
 */
function installRetain(match: { method?: string; pathPattern?: string }): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (g.__briefObserveRetain) return;
  Object.defineProperty(g, '__briefObserveRetain', {
    enumerable: false,
    configurable: false,
    writable: false,
    value: Object.freeze({ ...match }),
  });
}

/**
 * The page script. It runs in the page, so it uses no name from this module. It keeps the last 200 calls of the
 * document, and holds up to 32 more that a `take` returned or that match the retention of the document
 * (`ensureObserver`'s `retain`), so that later calls cannot push them out. It exposes 4 functions under a property
 * that is not enumerable.
 */
function installObserver(): void {
  // The Node program has no DOM types: name only what this script uses.
  interface PageXhr {
    open(method: string, url: string | URL, ...rest: unknown[]): void;
    setRequestHeader(name: string, value: string): void;
    send(body?: unknown): void;
    addEventListener(type: string, listener: () => void): void;
    readonly status: number;
  }
  interface PageGlobals {
    fetch: typeof fetch;
    location: { href: string };
    XMLHttpRequest: { prototype: PageXhr };
  }
  const KEY = '__briefObserve';
  // The same names as ABORTS_KEY, `installRetain` and HELD_LIMIT: this script uses no name from its module.
  const ABORTS = '__briefInPageAborts';
  const RETAIN = '__briefObserveRetain';
  const HELD = 32;
  const page = globalThis as unknown as PageGlobals & Record<string, unknown>;
  if (page[KEY]) return;
  interface Recorded {
    seq: number;
    url: string;
    method: string;
    headers: Array<[string, string]>;
    body: unknown;
    /** The status of the answer the page got; 0 for a failed call; null while none came. */
    status: number | null;
    held: boolean;
  }
  const epoch = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const records: Recorded[] = [];
  /** The held records, oldest first. Past `HELD`, the oldest is released and can be pushed out again. */
  const held: Recorded[] = [];
  let seq = 0;
  const hold = (record: Recorded): void => {
    if (record.held) return;
    record.held = true;
    held.push(record);
    const released = held.length > HELD ? held.shift() : undefined;
    if (released) released.held = false;
  };
  const retained = (record: Recorded): boolean => {
    const match = page[RETAIN] as { method?: string; pathPattern?: string } | undefined;
    if (!match) return false;
    if (match.method && record.method !== match.method.toUpperCase()) return false;
    return !match.pathPattern || new RegExp(match.pathPattern, 'i').test(new URL(record.url).pathname);
  };
  const keep = (record: Omit<Recorded, 'seq' | 'status' | 'held'>): Recorded => {
    const kept: Recorded = { ...record, seq: ++seq, status: null, held: false };
    records.push(kept);
    try {
      if (retained(kept)) hold(kept);
    } catch {
      // A retention that cannot be read holds nothing.
    }
    // The 200 bound counts only the records that are not held.
    let loose = records.reduce((n, r) => n + (r.held ? 0 : 1), 0);
    while (loose > 200) {
      records.splice(
        records.findIndex((r) => !r.held),
        1,
      );
      loose--;
    }
    return kept;
  };
  const absolute = (url: unknown): string => new URL(String(url), page.location.href).href;
  const originalFetch = page.fetch.bind(globalThis);

  page.fetch = function (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> {
    let kept: Recorded | null = null;
    try {
      const request = input instanceof Request ? input : null;
      const headers = new Headers(request ? request.headers : undefined);
      if (init?.headers) new Headers(init.headers).forEach((value, name) => headers.set(name, value));
      kept = keep({
        url: absolute(request ? request.url : input),
        method: (init?.method ?? request?.method ?? 'GET').toUpperCase(),
        headers: [...headers.entries()],
        // A call with a Request object carries its body in the request (Google's Contacts app): keep a copy to read.
        body: init?.body ?? (request && request.method !== 'GET' && request.method !== 'HEAD' ? request.clone() : null),
      });
    } catch {
      // Recording never breaks the web app's own call.
    }
    const answer = originalFetch(input, init);
    const record = kept;
    if (record)
      answer.then(
        (response) => void (record.status = response.status),
        () => void (record.status = 0),
      );
    return answer;
  };

  const xhr = page.XMLHttpRequest.prototype;
  const pending = new WeakMap<PageXhr, { method: string; url: string; headers: Array<[string, string]> }>();
  const open = xhr.open;
  const setRequestHeader = xhr.setRequestHeader;
  const send = xhr.send;
  xhr.open = function (this: PageXhr, method: string, url: string | URL, ...rest: unknown[]) {
    try {
      pending.set(this, { method: String(method).toUpperCase(), url: absolute(url), headers: [] });
    } catch {
      // as above
    }
    return open.call(this, method, url, ...rest);
  };
  xhr.setRequestHeader = function (this: PageXhr, name: string, value: string) {
    pending.get(this)?.headers.push([name.toLowerCase(), value]);
    return setRequestHeader.call(this, name, value);
  };
  xhr.send = function (this: PageXhr, body?: unknown) {
    const call = pending.get(this);
    try {
      if (call) {
        const record = keep({ ...call, body: body ?? null });
        this.addEventListener('loadend', () => void (record.status = this.status));
      }
    } catch {
      // as above
    }
    return send.call(this, body);
  };

  const view = (record: Recorded) => ({
    id: `${epoch}:${record.seq}`,
    url: record.url,
    method: record.method,
    headerNames: [...new Set(record.headers.map(([name]) => name.toLowerCase()))].sort(),
  });

  Object.defineProperty(page, KEY, {
    enumerable: false,
    configurable: false,
    writable: false,
    value: Object.freeze({
      mark: () => ({ epoch, seq }),
      take(
        match: { method?: string; path?: string; urlIncludes?: string; pathPattern?: string; withHeader?: string },
        since: { epoch: string; seq: number },
      ): ReturnType<typeof view> | null {
        for (const record of records) {
          if (since.epoch === epoch && record.seq <= since.seq) continue;
          if (match.method && record.method !== match.method.toUpperCase()) continue;
          if (match.path && new URL(record.url).pathname !== match.path) continue;
          if (match.urlIncludes && !record.url.includes(match.urlIncludes)) continue;
          if (match.pathPattern && !new RegExp(match.pathPattern, 'i').test(new URL(record.url).pathname)) continue;
          if (match.withHeader && !record.headers.some(([name]) => name.toLowerCase() === match.withHeader)) continue;
          // Held, so that later calls cannot push it out before its repeats.
          hold(record);
          return view(record);
        }
        return null;
      },
      status(id: string): number | null {
        return records.find((r) => `${epoch}:${r.seq}` === id)?.status ?? null;
      },
      async call(
        id: string,
        change: {
          query?: Record<string, string | null>;
          path?: string;
          origin?: string;
          method?: string;
          form?: Record<string, string | null>;
          json?: unknown;
          hasJson: boolean;
          jsonSet?: Array<{ path: number[]; value: unknown }>;
          formJsonSet?: { field: string; set: Array<{ path: number[]; value: unknown }> };
          headers?: Record<string, string | null>;
          dropBody?: boolean;
        },
        control: { key: string; timeoutMs: number },
      ): Promise<
        | { kind: 'gone' }
        | { kind: 'failed' }
        | { kind: 'unchangeable' }
        | { kind: 'ok'; status: number; body: string; retryAfter: string | null }
      > {
        // The call aborts its own fetch at its time limit, or when Node gives it up (`abortInPage`): a late answer
        // cannot act after Node stopped waiting. Registered before any wait, so an abort from Node always finds it.
        let aborts = page[ABORTS] as Map<string, AbortController> | undefined;
        if (!aborts) {
          aborts = new Map();
          Object.defineProperty(page, ABORTS, { value: aborts });
        }
        const controller = new AbortController();
        aborts.set(control.key, controller);
        const timer = setTimeout(() => controller.abort(), control.timeoutMs);
        try {
          const record = records.find((r) => `${epoch}:${r.seq}` === id);
          if (!record) return { kind: 'gone' };
          let url = new URL(record.url);
          if (change.origin) {
            const other = new URL(change.origin);
            url = new URL(`${other.origin}${url.pathname}${url.search}`);
          }
          if (change.path) url.pathname = change.path;
          for (const [name, value] of Object.entries(change.query ?? {}))
            if (value === null) url.searchParams.delete(name);
            else url.searchParams.set(name, value);
          const method = (change.method ?? record.method).toUpperCase();
          const headers = new Headers(record.headers);
          headers.delete('content-length');
          for (const [name, value] of Object.entries(change.headers ?? {}))
            if (value === null) headers.delete(name);
            else headers.set(name, value);
          let body: unknown = change.dropBody ? null : record.body;
          if (body instanceof Request) body = await body.clone().text();
          if (change.hasJson) {
            body = JSON.stringify(change.json);
            headers.set('content-type', 'application/json');
          } else if (change.jsonSet) {
            let copy: unknown;
            try {
              copy = JSON.parse(typeof body === 'string' ? body : '');
            } catch {
              return { kind: 'unchangeable' };
            }
            for (const { path, value } of change.jsonSet) {
              let at: unknown = copy;
              for (const index of path.slice(0, -1)) at = Array.isArray(at) ? at[index] : undefined;
              const last = path[path.length - 1];
              if (!Array.isArray(at) || last === undefined || last < 0) return { kind: 'unchangeable' };
              while (at.length < last) at.push(null);
              at[last] = value;
            }
            body = JSON.stringify(copy);
          } else if (change.formJsonSet) {
            // The app can send its form as text, as URLSearchParams or as bytes.
            let text: string | null = null;
            if (typeof body === 'string') text = body;
            else if (body instanceof URLSearchParams) text = body.toString();
            else if (body instanceof Blob) text = await body.text();
            else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body))
              text = new TextDecoder().decode(body as ArrayBuffer);
            if (text === null) return { kind: 'unchangeable' };
            const fields = new URLSearchParams(text);
            // Sets `value` at `path` in `node`; a string on the way is JSON and is written back as a string.
            const setIn = (node: unknown, path: number[], value: unknown): unknown => {
              if (typeof node === 'string') return JSON.stringify(setIn(JSON.parse(node), path, value));
              const [head, ...rest] = path;
              if (!Array.isArray(node) || head === undefined || head < 0) throw new Error('unchangeable');
              while (node.length < head) node.push(null);
              node[head] = rest.length ? setIn(node[head], rest, value) : value;
              return node;
            };
            try {
              let field: unknown = JSON.parse(fields.get(change.formJsonSet.field) ?? '');
              for (const { path, value } of change.formJsonSet.set) field = setIn(field, path, value);
              fields.set(change.formJsonSet.field, JSON.stringify(field));
            } catch {
              return { kind: 'unchangeable' };
            }
            body = fields;
          } else if (change.form) {
            if (body instanceof FormData) {
              const next = new FormData();
              body.forEach((value, name) => next.append(name, value));
              body = next;
            } else body = new URLSearchParams(body instanceof URLSearchParams ? body : String(body ?? ''));
            const fields = body as FormData | URLSearchParams;
            for (const [name, value] of Object.entries(change.form))
              if (value === null) fields.delete(name);
              else fields.set(name, value);
          }
          // A multipart body sets its own boundary.
          if (body instanceof FormData) headers.delete('content-type');
          try {
            const response = await originalFetch(url.href, {
              method,
              headers,
              credentials: 'include',
              signal: controller.signal,
              ...(method === 'GET' || method === 'HEAD' || body === null
                ? {}
                : { body: body as NonNullable<RequestInit['body']> }),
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
    }),
  });
}

/** Runs in the page: aborts the in-flight call or byte read under `key`, if it is still running. */
function abortInPage(a: { key: string; name: string }): void {
  const aborts = (globalThis as unknown as Record<string, unknown>)[a.name] as Map<string, AbortController> | undefined;
  aborts?.get(a.key)?.abort();
}

/**
 * Runs in the page: the bytes of `url`, read with the page's cookies, base64, or null when the fetch failed. The read
 * aborts its own fetch at `timeoutMs`, or when Node gives it up (`abortInPage`).
 */
async function bytesInPage(a: {
  url: string;
  key: string;
  timeoutMs: number;
  name: string;
}): Promise<{ status: number; url: string; type: string; body: string } | null> {
  const global = globalThis as unknown as Record<string, unknown>;
  let aborts = global[a.name] as Map<string, AbortController> | undefined;
  if (!aborts) {
    aborts = new Map();
    Object.defineProperty(global, a.name, { value: aborts });
  }
  const controller = new AbortController();
  aborts.set(a.key, controller);
  const timer = setTimeout(() => controller.abort(), a.timeoutMs);
  try {
    const response = await fetch(a.url, { credentials: 'include', signal: controller.signal });
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return {
      status: response.status,
      url: response.url,
      type: response.headers.get('content-type') ?? '',
      body: btoa(binary),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    aborts.delete(a.key);
  }
}

/**
 * Waits for `work`, an in-page call under `key`, until its time limit or an abort of `o.signal`. Then the page aborts
 * the call, and the wait ends with `InPageCallTimeoutError` or the signal's reason.
 */
export function settleInPage<T>(page: Page, key: string, work: Promise<T>, o: InPageCallOptions): Promise<T> {
  const signal = o.signal;
  return new Promise<T>((resolve, reject) => {
    const stop = (error: Error): void => {
      done();
      // Best effort: the page can be gone. Its own timer aborts the fetch too.
      void page.evaluate(abortInPage, { key, name: ABORTS_KEY }).catch(() => undefined);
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

/** The bytes of a GET in the page. */
export interface InPageBytes {
  status: number;
  /** The final address, after redirects. */
  url: string;
  type: string;
  bytes: Buffer;
}

/**
 * A GET of `url` from inside the page, with the page's cookies, as a browser read gets it: a Slack file or a Drive
 * thumbnail. Null when the fetch failed in the page. It ends at its time limit with `InPageCallTimeoutError`, or at an
 * abort of `o.signal` with the signal's reason, and the page aborts its fetch.
 */
export async function fetchBytesInPage(page: Page, url: string, o: InPageCallOptions): Promise<InPageBytes | null> {
  if (o.signal?.aborted) throw abortError(o.signal);
  const key = randomUUID();
  const timeoutMs = o.timeoutMs ?? IN_PAGE_CALL_TIMEOUT_MS;
  const work = page.evaluate(bytesInPage, { url, key, timeoutMs, name: ABORTS_KEY }).catch(() => null);
  const result = await settleInPage(page, key, work, o);
  return (
    result && { status: result.status, url: result.url, type: result.type, bytes: Buffer.from(result.body, 'base64') }
  );
}

/** Which calls the page store holds past its 200 bound (`ensureObserver`). */
export type RetainMatch = Pick<RequestMatch, 'method' | 'pathPattern'>;

/**
 * Installs the page script on `page`: now in the current document, and from the start of every later document. The
 * request census of the Teams history diagnosis arms it this way before its trigger, as `observeRequest` does.
 *
 * With `o.retain`, the store of each document holds the calls that match it (method, path pattern), up to
 * `HELD_LIMIT`, so that later calls cannot push out a call that the web app sent early in its load. The retention
 * stays on `page` for its later documents.
 */
export async function ensureObserver(page: Page, o: { retain?: RetainMatch } = {}): Promise<void> {
  if (o.retain) {
    const retain = {
      ...(o.retain.method ? { method: o.retain.method } : {}),
      ...(o.retain.pathPattern ? { pathPattern: o.retain.pathPattern } : {}),
    };
    // A long-lived account page is armed again on each use: it gets the retention script once. The page script keeps
    // the first retention of each document, so a different one could not take effect.
    const key = JSON.stringify(retain);
    const installed = retainedPages.get(page);
    if (installed !== undefined && installed !== key) throw new Error('observe-retain-conflict');
    if (installed === undefined) {
      retainedPages.set(page, key);
      await page.addInitScript(installRetain, retain);
    }
    await page.evaluate(installRetain, retain);
  }
  if (!installedPages.has(page)) {
    installedPages.add(page);
    await page.addInitScript(installObserver);
  }
  await page.evaluate(installObserver);
}

/**
 * The status of the answer that the page got for an observed request: 0 for a call that failed, null while no answer
 * came or when the request is no longer in the page's store. Only the number returns to Node.
 */
export async function observedStatus(page: Page, observed: ObservedRequest): Promise<number | null> {
  const status = await page
    .evaluate(
      (id) =>
        (globalThis as unknown as { __briefObserve?: { status(i: string): number | null } }).__briefObserve?.status(
          id,
        ) ?? null,
      observed.id,
    )
    .catch(() => null);
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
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

/**
 * Runs `trigger`, which makes the web app send the request, and returns the first request after the trigger that
 * matches. A request of a document that `trigger` loaded counts too.
 */
export async function observeRequest(
  page: Page,
  match: RequestMatch,
  trigger: () => Promise<void>,
  signal: AbortSignal,
  startup?: ReturnType<typeof providerStartup>,
): Promise<ObservedRequest> {
  if (signal.aborted) throw abortError(signal);
  await ensureObserver(page);
  const since = await page.evaluate(() =>
    (globalThis as unknown as { __briefObserve: { mark(): { epoch: string; seq: number } } }).__briefObserve.mark(),
  );
  await trigger();
  const query = {
    match: {
      ...(match.method ? { method: match.method } : {}),
      ...(match.path ? { path: match.path } : {}),
      ...(match.urlIncludes ? { urlIncludes: match.urlIncludes } : {}),
      ...(match.pathPattern ? { pathPattern: match.pathPattern } : {}),
      ...(match.withHeader ? { withHeader: match.withHeader.toLowerCase() } : {}),
    },
    since,
  };
  const deadline = startup?.until(match.timeoutMs) ?? Date.now() + (match.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  for (;;) {
    if (signal.aborted) throw abortError(signal);
    const found = await page
      .evaluate(
        ({ match: m, since: s }) =>
          (
            globalThis as unknown as {
              __briefObserve?: { take(m: unknown, s: unknown): ObservedRequest | null };
            }
          ).__briefObserve?.take(m, s) ?? null,
        query,
      )
      // A navigation can replace the document between two reads. The next read sees the new one.
      .catch(() => null);
    if (found) return found;
    if (Date.now() >= deadline) throw new RequestNotObservedError();
    await pause(POLL_MS, signal);
  }
}

/**
 * Calls an observed request again from inside the page, with `change` applied. The call ends at its time limit with
 * `InPageCallTimeoutError`, or at an abort of `o.signal` with the signal's reason, and the page then aborts its fetch.
 */
export async function callInPage(
  page: Page,
  observed: ObservedRequest,
  change: RequestChange,
  o: InPageCallOptions = {},
): Promise<InPageResponse> {
  if (o.signal?.aborted) throw abortError(o.signal);
  const { json, jsonSet, formJsonSet, ...rest } = change;
  const control = { key: randomUUID(), timeoutMs: o.timeoutMs ?? IN_PAGE_CALL_TIMEOUT_MS };
  let result: Awaited<ReturnType<typeof callStore>>;
  try {
    const work = callStore(
      page,
      observed.id,
      {
        ...rest,
        ...(json !== undefined ? { json } : {}),
        ...(jsonSet ? { jsonSet: jsonSet.map(({ path, value }) => ({ path: [...path], value })) } : {}),
        ...(formJsonSet
          ? {
              formJsonSet: {
                field: formJsonSet.field,
                set: formJsonSet.set.map(({ path, value }) => ({ path: [...path], value })),
              },
            }
          : {}),
        hasJson: json !== undefined,
      },
      control,
    );
    result = await settleInPage(page, control.key, work, o);
  } catch (error) {
    if (error instanceof InPageCallTimeoutError || o.signal?.aborted) throw error;
    // Playwright's own error names the page frame, not the call; keep the message fixed.
    throw new Error('the in-page call did not complete');
  }
  if (result.kind === 'gone') throw new ObservedRequestGoneError();
  if (result.kind === 'failed') throw new Error('the in-page call failed before a response');
  if (result.kind === 'unchangeable') throw new ObservedBodyUnchangeableError();
  const retryAfterMs = retryAfterOf(result.retryAfter);
  const extra = retryAfterMs === undefined ? {} : { retryAfterMs };
  try {
    return { status: result.status, json: JSON.parse(result.body) as unknown, text: null, ...extra };
  } catch {
    return { status: result.status, json: null, text: result.body, ...extra };
  }
}

/** A `Retry-After` value in seconds or as an HTTP date, in milliseconds; undefined for none or a bad value. */
export function retryAfterOf(value: string | null): number | undefined {
  if (value === null) return undefined;
  if (/^\d{1,6}$/.test(value.trim())) return Number(value.trim()) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

type StoreResult =
  | { kind: 'gone' }
  | { kind: 'failed' }
  | { kind: 'unchangeable' }
  | { kind: 'ok'; status: number; body: string; retryAfter: string | null };

function callStore(
  page: Page,
  id: string,
  change: Omit<RequestChange, 'json' | 'jsonSet' | 'formJsonSet'> & {
    json?: unknown;
    jsonSet?: Array<{ path: number[]; value: unknown }>;
    formJsonSet?: { field: string; set: Array<{ path: number[]; value: unknown }> };
    hasJson: boolean;
  },
  control: { key: string; timeoutMs: number },
): Promise<StoreResult> {
  return page.evaluate(
    ({ id: requestId, change: c, control: k }) => {
      const store = (
        globalThis as unknown as {
          __briefObserve?: { call(i: string, c: unknown, k: unknown): Promise<StoreResult> };
        }
      ).__briefObserve;
      return store ? store.call(requestId, c, k) : Promise.resolve({ kind: 'gone' as const });
    },
    { id, change, control },
  );
}

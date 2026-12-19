/**
 * The iCloud web session of the Apple sources (add-browser-session-sources D5, D7, D8, groups 10 and 11). Mail,
 * Contacts, Calendar and Notes share it.
 *
 * Seen on the real iCloud web app on 2026-12-06:
 *
 * - On each load the app makes its session check, `POST <setup>/setup/ws/1/validate`. Its answer names the account
 *   (`dsInfo`) and lists the service hosts of the account's partition (`webservices`, such as
 *   `https://p131-contactsws.icloud.com:443`). The partition differs between accounts, so no service host is fixed in
 *   code: the session takes them from that answer, and accepts only a host under the provider's own domains.
 * - Every service call carries the query `clientBuildNumber`, `clientMasteringNumber`, `clientId` and `dsid`, and the
 *   session cookies. No call carries a token of its own. The session reuses the query of the app's own session check
 *   and makes each call from inside the app's page, so cookies never leave the page.
 * - CloudKit assets (Notes media) download from a signed address on `*.icloud-content.com` without cookies.
 *
 * A session check that answers 401 or 421 is a lost session (`BrowserSignInNeededError`), and so is a check for
 * another account. A check or a service answer of another form is a changed web app (`BrowserNeedsUpdateError`).
 */
import { randomUUID } from 'node:crypto';
import { noteAuthenticatedRead } from '../authenticatedRead.js';
import type { Page } from 'playwright-core';
import { providerStartup } from './providerStartup';
import { z } from 'zod';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from './errors';
import { ABORTS_KEY, IN_PAGE_CALL_TIMEOUT_MS, InPageCallTimeoutError, settleInPage } from './observe';
import { pacedRequest, type Pacer } from './pacing';
import type { ProviderOriginSet } from './providerOrigins';
import { parseShape } from './shape';

/** The iCloud services that the Apple sources call, by their name in the session check's `webservices`. */
export type IcloudService = 'mccgateway' | 'mcc' | 'contacts' | 'calendar' | 'ckdatabasews';

export const ICLOUD_SERVICES: readonly IcloudService[] = ['mccgateway', 'mcc', 'contacts', 'calendar', 'ckdatabasews'];

export const ICLOUD_VALIDATE_PATH = '/setup/ws/1/validate';
/** The query names of the app's own session check that every service call carries. */
const CLIENT_PARAMS = ['clientBuildNumber', 'clientMasteringNumber', 'clientId'] as const;
/** The session check's statuses for a lost session. */
const SIGNED_OUT = [401, 421];

export interface IcloudContext {
  /** The Apple Account's address, lower case. */
  address: string;
  /** The account's directory id: the `dsid` query of every service call. Never leaves Brief. */
  dsid: string;
  /** The origin of each service, from the session check. Null when the check lists no usable host. */
  services: Readonly<Record<IcloudService, string | null>>;
  /** Advanced Data Protection is on (`dsInfo.iCDPEnabled`). */
  dataProtection: boolean;
  /** The services whose data needs the protection keys on the web (`webservices.<name>.pcsRequired`). */
  keysRequired: ReadonlySet<IcloudService>;
}

export interface IcloudRequest {
  method: 'GET' | 'POST';
  /** A path on the service's origin, with no query. */
  path: string;
  query?: Readonly<Record<string, string>>;
  json?: unknown;
  /** A binary body instead of `json`: the bytes of a file that iCloud Mail takes as an attachment part. */
  bytes?: Buffer;
  /**
   * The body's content type. Default `text/plain`, as Contacts and CloudKit send; Mail sends `application/json`, and a
   * file part its own media type.
   */
  contentType?: string;
}

export interface IcloudResponse {
  status: number;
  json: unknown;
  text: string | null;
}

export interface IcloudSessionOptions {
  origins: ProviderOriginSet;
  /** The Apple Account's address. */
  account: string;
  pacer: Pacer;
  signal: AbortSignal;
  /** Throws for a call that is not on the caller's call list, before the call starts. */
  assertCall(method: string, service: IcloudService, path: string): void;
  /** The code label of a changed web app, for example `icloud.mail`. */
  where: string;
  /** Called before each request starts. It throws to stop before the request. */
  beforeRequest?: () => void;
  /** Attempts of 1 call after a throttle, a server failure or a lost answer. Default 4. A write passes 1. */
  maxAttempts?: number;
  /** Optional shorter wait for the session check within the page startup window. */
  validateTimeoutMs?: number;
  /**
   * The time limit of 1 call in the page. Default `IN_PAGE_CALL_TIMEOUT_MS` (60 s). A call past it ends with
   * `IcloudUnavailableError` (`timedOut`) and is not repeated; the page aborts its fetch.
   */
  callTimeoutMs?: number;
}

export interface IcloudSession {
  /** Loads the iCloud app page and reads its session check. Once, and again after `reset`. */
  open(): Promise<IcloudContext>;
  reset(): void;
  /** 1 service call from inside the app's page. Returns every answer that is not a lost session or a failure. */
  call(service: IcloudService, request: IcloudRequest): Promise<IcloudResponse>;
  /** The bytes of a signed CloudKit asset address, fetched from the page without cookies. */
  asset(url: string): Promise<Buffer>;
  /** The bytes of 1 GET of a service, with the page's cookies. Null for a 404. */
  bytes(service: IcloudService, path: string, query: Readonly<Record<string, string>>): Promise<Buffer | null>;
}

/**
 * The service call failed after its attempts, or the provider asked to slow down for too long. `timedOut`: the call had
 * no answer within its time limit; for a write the request can have reached iCloud, so its outcome is uncertain.
 */
export class IcloudUnavailableError extends Error {
  readonly code = 'icloud-unavailable';
  constructor(
    readonly status: number | null,
    readonly timedOut = false,
  ) {
    super(`the iCloud service did not answer (${status ?? 'no response'})`);
    this.name = 'IcloudUnavailableError';
  }
}

/**
 * The account's iCloud data is not available on the web: Advanced Data Protection is on and the web keys are not
 * there. The source stops with this state and stores nothing; held records stay.
 */
export class IcloudDataProtectedError extends Error {
  readonly code = 'icloud-data-protected';
  constructor(readonly service: IcloudService) {
    super(`the iCloud ${service} data is protected and not available on the web`);
    this.name = 'IcloudDataProtectedError';
  }
}

const entry = z.object({
  isPrimary: z.boolean().optional(),
  type: z.string().optional(),
  value: z.string().optional(),
});
const validateShape = z.object({
  dsInfo: z.object({
    dsid: z.union([z.string().regex(/^\d{1,30}$/), z.number().int().nonnegative()]),
    appleId: z.string().min(3).max(320),
    appleIdEntries: z.array(entry.nullable()).max(50).optional(),
    iCDPEnabled: z.boolean().optional(),
  }),
  webservices: z.record(
    z.string(),
    z.object({ url: z.string().max(300).optional(), pcsRequired: z.boolean().optional() }).passthrough(),
  ),
});

/** What the in-page session check returns: the status, the query of the app's own check and the parsed body. */
type ValidateRead = { status: number; query: string; body: unknown } | null;

const lower = (value: string): string => value.trim().toLowerCase();
const isAbort = (error: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');
const retryable = (status: number): boolean => status === 0 || status === 408 || status >= 500;

/** The origin of a service address when its host is under one of `domains`, over https (or a loopback fixture). */
export function serviceOrigin(url: string | undefined, domains: readonly string[]): string | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const own = domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
  const fixture = host.endsWith('.localhost') && parsed.protocol === 'http:';
  if (!own || (parsed.protocol !== 'https:' && !fixture)) return null;
  // The real answer names the default port (`:443`); the origin drops it.
  return parsed.origin;
}

/** Whether a CloudKit asset address is on the provider's asset host or under its own domains. */
export function assetAllowed(url: string, domains: readonly string[]): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:' && (host === 'icloud-content.com' || host.endsWith('.icloud-content.com')))
      return true;
    return serviceOrigin(url, domains) !== null;
  } catch {
    return false;
  }
}

/** The session check's context, or the error that the answer means. */
export function icloudContextOf(read: ValidateRead, account: string, domains: readonly string[]): IcloudContext {
  if (read === null) throw new IcloudUnavailableError(null, true);
  if (SIGNED_OUT.includes(read.status)) throw new BrowserSignInNeededError();
  if (read.status !== 200) throw new IcloudUnavailableError(read.status, false);
  const body = parseShape(validateShape, read.body, 'icloud.validate', 'account');
  const info = body.dsInfo;
  const primary = info.appleIdEntries?.find((e) => e?.isPrimary === true && e.value?.includes('@'))?.value;
  const address = lower(primary ?? info.appleId);
  const known = new Set(
    [info.appleId, ...(info.appleIdEntries ?? []).map((e) => e?.value ?? '')].filter((v) => v.includes('@')).map(lower),
  );
  // Another Apple Account is signed in: this account's session is gone.
  if (!known.has(lower(account))) throw new BrowserSignInNeededError();
  const services = {} as Record<IcloudService, string | null>;
  const keysRequired = new Set<IcloudService>();
  for (const name of ICLOUD_SERVICES) {
    const service = body.webservices[name];
    services[name] = serviceOrigin(service?.url, domains);
    if (service?.pcsRequired === true) keysRequired.add(name);
  }
  // The mail preferences service (`pNN-mcc`) is the gateway's sibling host when the check does not list it.
  services.mcc ??= services.mccgateway
    ? serviceOrigin(services.mccgateway.replace('-mccgateway.', '-mcc.'), domains)
    : null;
  return {
    address,
    dsid: String(info.dsid),
    services,
    dataProtection: info.iCDPEnabled === true,
    keysRequired,
  };
}

/**
 * Runs inside the page: the app's own session check, at the address that the app used (its query included), else at
 * `<setup>/setup/ws/1/validate`. It must not use a name from outside its body.
 */
async function validateInPage(args: { url: string }): Promise<ValidateRead> {
  const g = globalThis as unknown as {
    fetch(url: string, init: object): Promise<{ status: number; text(): Promise<string> }>;
    performance: { getEntriesByType(type: string): Array<{ name: string }> };
  };
  let url = args.url;
  try {
    const seen = g.performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((name) => name.startsWith(args.url));
    if (seen.length > 0) url = seen[seen.length - 1]!;
  } catch {
    // No resource list: the plain address.
  }
  try {
    const response = await g.fetch(url, { method: 'POST', credentials: 'include' });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
    return { status: response.status, query, body };
  } catch {
    return null;
  }
}

/** What 1 in-page service call returns: the answer, `aborted` when its fetch was aborted, or null for no answer. */
type InPageAnswer = { status: number; text: string; type: string; base64: string | null } | 'aborted' | null;

/**
 * Runs inside the page: 1 service call with the page's cookies. It must not use a name from outside its body. The call
 * aborts its own fetch at `timeoutMs`, or when Node gives it up (`abortInPage` of `observe.ts`, by `key`).
 */
async function callInIcloudPage(args: {
  url: string;
  method: string;
  body: string | null;
  /** A binary body, base64: it is decoded in the page. */
  bodyBase64?: string | null;
  contentType: string;
  credentials: 'include' | 'omit';
  binary: boolean;
  key: string;
  timeoutMs: number;
  /** The page's registry of in-flight calls (`ABORTS_KEY`). */
  abortsKey: string;
}): Promise<InPageAnswer> {
  const global = globalThis as unknown as Record<string, unknown>;
  let aborts = global[args.abortsKey] as Map<string, AbortController> | undefined;
  if (!aborts) {
    aborts = new Map();
    Object.defineProperty(global, args.abortsKey, { value: aborts });
  }
  const controller = new AbortController();
  aborts.set(args.key, controller);
  const timer = setTimeout(() => controller.abort(), args.timeoutMs);
  const g = globalThis as unknown as {
    fetch(
      url: string,
      init: object,
    ): Promise<{
      status: number;
      headers: { get(name: string): string | null };
      text(): Promise<string>;
      arrayBuffer(): Promise<ArrayBuffer>;
    }>;
    btoa(s: string): string;
    atob(s: string): string;
  };
  try {
    let body: string | Uint8Array | null = args.body;
    if (args.bodyBase64) {
      const text = g.atob(args.bodyBase64);
      const bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
      body = bytes;
    }
    const response = await g.fetch(args.url, {
      method: args.method,
      credentials: args.credentials,
      signal: controller.signal,
      ...(body === null ? {} : { body, headers: { 'Content-Type': args.contentType } }),
    });
    const type = response.headers.get('content-type') ?? '';
    if (!args.binary) return { status: response.status, text: await response.text(), type, base64: null };
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { status: response.status, text: '', type, base64: g.btoa(binary) };
  } catch {
    return controller.signal.aborted ? 'aborted' : null;
  } finally {
    clearTimeout(timer);
    aborts.delete(args.key);
  }
}

export function createIcloudSession(page: Page, o: IcloudSessionOptions): IcloudSession {
  const maxAttempts = o.maxAttempts ?? 4;
  const callTimeoutMs = o.callTimeoutMs ?? IN_PAGE_CALL_TIMEOUT_MS;
  let opened: Promise<{ context: IcloudContext; params: URLSearchParams }> | null = null;

  /**
   * 1 call in the page, under the call's time limit and the run's abort. Null when the page gave no answer. A call past
   * its time limit throws `IcloudUnavailableError` (`timedOut`), an abort throws the signal's reason, and in both cases
   * the page aborts its fetch, so a late answer cannot act.
   */
  async function inPage(
    args: Omit<Parameters<typeof callInIcloudPage>[0], 'key' | 'timeoutMs' | 'abortsKey'>,
  ): Promise<Exclude<InPageAnswer, 'aborted'>> {
    const key = randomUUID();
    const work = page
      .evaluate(callInIcloudPage, { ...args, key, timeoutMs: callTimeoutMs, abortsKey: ABORTS_KEY })
      .catch(() => null);
    let answer: InPageAnswer;
    try {
      answer = await settleInPage(page, key, work, { signal: o.signal, timeoutMs: callTimeoutMs });
    } catch (error) {
      if (error instanceof InPageCallTimeoutError) throw new IcloudUnavailableError(null, true);
      throw error;
    }
    if (answer !== 'aborted') return answer;
    // The page's own timer ended the fetch just before Node's.
    o.signal.throwIfAborted();
    throw new IcloudUnavailableError(null, true);
  }

  async function load(): Promise<{ context: IcloudContext; params: URLSearchParams }> {
    const app = o.origins.app.icloud;
    const setup = o.origins.app.setup;
    if (!app || !setup) throw new BrowserNeedsUpdateError(o.where);
    o.beforeRequest?.();
    using _request = await pacedRequest(o.pacer, o.signal);
    const startup = providerStartup(o.signal);
    try {
      await startup.navigate(page, `${app}/`);
    } catch (error) {
      if (isAbort(error, o.signal)) throw error;
      if (error instanceof Error && error.name === 'TimeoutError') throw new IcloudUnavailableError(null);
      throw new BrowserNeedsUpdateError(o.where);
    }
    const validateUrl = `${setup}${ICLOUD_VALIDATE_PATH}`;
    // The app makes its own session check soon after the page loads; reuse its query.
    const deadline = startup.until(o.validateTimeoutMs);
    for (;;) {
      o.signal.throwIfAborted();
      const seen = await page
        .evaluate(
          (prefix: string) =>
            (
              globalThis as unknown as { performance: { getEntriesByType(t: string): Array<{ name: string }> } }
            ).performance
              .getEntriesByType('resource')
              .some((e) => e.name.startsWith(prefix)),
          validateUrl,
        )
        .catch(() => false);
      if (seen || Date.now() >= deadline) break;
      await page.waitForTimeout(250).catch(() => undefined);
    }
    const read = await page.evaluate(validateInPage, { url: validateUrl }).catch(() => null);
    const context = icloudContextOf(read, o.account, o.origins.siteDataDomains);
    noteAuthenticatedRead();
    const seenQuery = new URLSearchParams(read?.query ?? '');
    const params = new URLSearchParams();
    for (const name of CLIENT_PARAMS) {
      const value = seenQuery.get(name);
      if (value !== null) params.set(name, value);
    }
    params.set('dsid', context.dsid);
    o.pacer.succeeded();
    return { context, params };
  }

  function open(): Promise<{ context: IcloudContext; params: URLSearchParams }> {
    opened ??= load().catch((error: unknown) => {
      opened = null;
      throw error;
    });
    return opened;
  }

  async function call(service: IcloudService, request: IcloudRequest): Promise<IcloudResponse> {
    for (let attempt = 1; ; attempt++) {
      o.signal.throwIfAborted();
      const { context, params } = await open();
      const origin = context.services[service];
      if (!origin) throw new BrowserNeedsUpdateError(o.where);
      o.assertCall(request.method, service, request.path);
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      const query = new URLSearchParams(request.query ?? {});
      for (const [name, value] of params) query.set(name, value);
      const result = await inPage({
        url: `${origin}${request.path}?${query.toString()}`,
        method: request.method,
        body: request.json === undefined ? null : JSON.stringify(request.json),
        bodyBase64: request.bytes ? request.bytes.toString('base64') : null,
        contentType: request.contentType ?? 'text/plain',
        credentials: 'include',
        binary: false,
      });
      if (result === null) {
        // No answer: the page navigated, or the network failed. A write never repeats (maxAttempts 1).
        opened = null;
        if (attempt < Math.min(2, maxAttempts)) continue;
        throw new IcloudUnavailableError(null);
      }
      if (SIGNED_OUT.includes(result.status)) {
        // The page can renew its session cookies on a fresh load: load it again once.
        opened = null;
        if (attempt < Math.min(2, maxAttempts)) continue;
        throw new BrowserSignInNeededError();
      }
      if (result.status === 429 || result.status === 503) {
        o.pacer.throttled();
        if (attempt < maxAttempts) continue;
        throw new IcloudUnavailableError(result.status);
      }
      if (retryable(result.status)) {
        if (attempt < maxAttempts) continue;
        throw new IcloudUnavailableError(result.status);
      }
      o.pacer.succeeded();
      let json: unknown = null;
      try {
        json = JSON.parse(result.text);
      } catch {
        json = null;
      }
      return { status: result.status, json, text: json === null ? result.text : null };
    }
  }

  async function asset(url: string): Promise<Buffer> {
    if (!assetAllowed(url, o.origins.siteDataDomains)) throw new BrowserNeedsUpdateError(o.where);
    for (let attempt = 1; ; attempt++) {
      o.signal.throwIfAborted();
      await open();
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      const result = await inPage({
        url,
        method: 'GET',
        body: null,
        contentType: 'text/plain',
        credentials: 'omit',
        binary: true,
      });
      if (result === null || retryable(result.status)) {
        if (attempt < maxAttempts) continue;
        throw new IcloudUnavailableError(result?.status ?? null);
      }
      if (result.status !== 200 || result.base64 === null) throw new BrowserNeedsUpdateError(o.where);
      o.pacer.succeeded();
      return Buffer.from(result.base64, 'base64');
    }
  }

  async function bytes(
    service: IcloudService,
    path: string,
    query: Readonly<Record<string, string>>,
  ): Promise<Buffer | null> {
    for (let attempt = 1; ; attempt++) {
      o.signal.throwIfAborted();
      const { context, params } = await open();
      const origin = context.services[service];
      if (!origin) throw new BrowserNeedsUpdateError(o.where);
      o.assertCall('GET', service, path);
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      const search = new URLSearchParams(query);
      for (const [name, value] of params) search.set(name, value);
      const result = await inPage({
        url: `${origin}${path}?${search.toString()}`,
        method: 'GET',
        body: null,
        contentType: 'text/plain',
        credentials: 'include',
        binary: true,
      });
      if (result !== null && SIGNED_OUT.includes(result.status)) throw new BrowserSignInNeededError();
      if (result === null || retryable(result.status) || result.status === 429) {
        if (attempt < maxAttempts) continue;
        throw new IcloudUnavailableError(result?.status ?? null);
      }
      if (result.status === 404) return null;
      if (result.status !== 200 || result.base64 === null) throw new BrowserNeedsUpdateError(o.where);
      o.pacer.succeeded();
      return Buffer.from(result.base64, 'base64');
    }
  }

  return {
    bytes,
    open: async () => (await open()).context,
    reset: () => void (opened = null),
    call,
    asset,
  };
}

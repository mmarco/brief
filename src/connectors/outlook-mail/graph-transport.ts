/**
 * Sole Graph SDK importer. Brief supplies both route guards and never installs the SDK's
 * authentication, retry or redirect middleware. Mutations have a single network attempt.
 */
import { noteRunActivity } from '../../shared/node/runActivity';
import {
  Client,
  ResponseType,
  type Context,
  type Middleware,
  type MiddlewareOptions,
} from '@microsoft/microsoft-graph-client';

export const GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';

export class OutlookTokenExpiredError extends Error {
  readonly code = 'outlook-mail-token-expired';
  constructor() {
    super('outlook-mail-token-expired');
    this.name = 'OutlookTokenExpiredError';
  }
}

export class OutlookGraphError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null,
    readonly retryAfterMs: number | null,
  ) {
    super(code);
    this.name = 'OutlookGraphError';
  }
}

export interface GraphTransportOptions {
  accessToken: string;
  expiresAtMs: number;
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  maxInFlight?: number;
}

export interface GraphTransport {
  request(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    target: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<Response>;
}

const MAX_ATTEMPTS = 4;
const MAX_WAIT_MS = 60_000;
const EXPIRY_MARGIN_MS = 120_000;
const IMMUTABLE_IDS = 'IdType="ImmutableId"';
const NULL_BODY = new Set([101, 204, 205, 304]);
const urlOf = (request: Context['request']): string => (typeof request === 'string' ? request : request.url);
const isAbsolute = (target: string): boolean => /^[a-z][a-z0-9+.-]*:/i.test(target);

class BriefRequest implements MiddlewareOptions {
  failure: unknown = undefined;
  constructor(readonly url: string) {}
}

abstract class Link implements Middleware {
  protected next: Middleware | undefined;
  setNext(next: Middleware): void {
    this.next = next;
  }
  protected forward(context: Context): Promise<void> {
    return this.next!.execute(context);
  }
  abstract execute(context: Context): Promise<void>;
}

class Exact extends Link {
  async execute(c: Context): Promise<void> {
    const own = c.middlewareControl?.getMiddlewareOptions(BriefRequest) as BriefRequest | undefined;
    if (!own) throw new OutlookGraphError('outlook-mail-request-refused', null, null);
    c.request = own.url;
    try {
      await this.forward(c);
    } catch (error) {
      own.failure = error;
      throw error;
    }
  }
}

class Guard extends Link {
  constructor(private readonly allowed: (method: string | undefined, url: string) => boolean) {
    super();
  }
  async execute(c: Context): Promise<void> {
    if (!this.allowed(c.options?.method, urlOf(c.request)))
      throw new OutlookGraphError('outlook-mail-request-refused', null, null);
    await this.forward(c);
  }
}

class Auth extends Link {
  constructor(
    private readonly token: string,
    private readonly expiresAtMs: number,
    private readonly now: () => number,
  ) {
    super();
  }
  async execute(c: Context): Promise<void> {
    const headers = new Headers(c.options?.headers);
    headers.set('Authorization', `Bearer ${this.token}`);
    const prefer = headers.get('Prefer');
    if (!prefer) headers.set('Prefer', IMMUTABLE_IDS);
    else if (!prefer.includes(IMMUTABLE_IDS)) headers.set('Prefer', `${prefer}, ${IMMUTABLE_IDS}`);
    c.options = { ...c.options, headers };
    await this.forward(c);
    if (c.response?.status === 401) {
      await c.response.body?.cancel();
      if (this.now() >= this.expiresAtMs - EXPIRY_MARGIN_MS) throw new OutlookTokenExpiredError();
      throw new OutlookGraphError('outlook-mail-token-rejected', 401, null);
    }
  }
}

function holdUntilRead(res: Response, release: () => void): Response {
  let released = false;
  const finish = (): void => {
    if (!released) {
      released = true;
      release();
    }
  };
  if (!res.body || NULL_BODY.has(res.status)) {
    void res.body?.cancel();
    finish();
    return res;
  }
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (chunk.done) {
          finish();
          controller.close();
        } else controller.enqueue(chunk.value);
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason);
    },
  });
  try {
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  } catch (error) {
    void reader.cancel();
    finish();
    throw error;
  }
}

/** Read-only acquisition keeps its existing bounded retry and account pacing. */
class Throttle extends Link {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private resumeAt = 0;
  constructor(
    private readonly max: number,
    private readonly now: () => number,
    private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
    private readonly signal: AbortSignal | undefined,
  ) {
    super();
  }
  private async acquire(): Promise<void> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active++;
  }
  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }
  private async paced(): Promise<void> {
    for (;;) {
      const target = this.resumeAt;
      const wait = target - this.now();
      if (wait <= 0) return;
      if (wait > MAX_WAIT_MS) throw new OutlookGraphError('outlook-mail-rate-limited', null, wait);
      // Settings says why an import is quiet; the next committed page clears it (show-import-progress D5).
      noteRunActivity({ slowReason: 'provider-pacing' });
      await this.sleep(wait, this.signal);
      if (this.resumeAt === target) return;
    }
  }
  async execute(c: Context): Promise<void> {
    await this.acquire();
    let held = true;
    try {
      for (let attempt = 1; ; attempt++) {
        await this.paced();
        await this.forward(c);
        const response = c.response!;
        if (response.status !== 429 && response.status !== 503) {
          held = false;
          c.response = holdUntilRead(response, () => this.release());
          return;
        }
        await response.body?.cancel();
        const header = Number(response.headers.get('retry-after'));
        const wait = Number.isFinite(header) && header > 0 ? header * 1000 : 2 ** attempt * 1000;
        this.resumeAt = Math.max(this.resumeAt, this.now() + wait);
        if (attempt >= MAX_ATTEMPTS || wait > MAX_WAIT_MS)
          throw new OutlookGraphError('outlook-mail-rate-limited', response.status, wait);
      }
    } finally {
      if (held) this.release();
    }
  }
}

export function networkFailure(error: unknown, ...signals: Array<AbortSignal | undefined>): unknown {
  if (signals.some((s) => s?.aborted) || (error as { name?: unknown } | null)?.name === 'AbortError') return error;
  if (error instanceof TypeError) return new OutlookGraphError('outlook-mail-unavailable', null, null);
  return error;
}

class Terminal implements Middleware {
  constructor(
    private readonly fetchImpl: typeof fetch,
    private readonly expiresAtMs: number,
    private readonly now: () => number,
    private readonly signal: AbortSignal | undefined,
    private readonly readOnly: boolean,
  ) {}
  async execute(c: Context): Promise<void> {
    if (this.now() >= this.expiresAtMs - EXPIRY_MARGIN_MS) throw new OutlookTokenExpiredError();
    try {
      c.response = await this.fetchImpl(urlOf(c.request), {
        ...c.options,
        method: this.readOnly ? 'GET' : (c.options?.method ?? 'GET'),
        redirect: 'manual',
        ...(this.signal ? { signal: this.signal } : {}),
      });
    } catch (error) {
      throw networkFailure(error, this.signal);
    }
  }
}

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(t);
      reject(signal!.reason as Error);
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

function createTransport(
  opts: GraphTransportOptions,
  allowed: (method: string | undefined, url: string) => boolean,
  readOnly: boolean,
): GraphTransport {
  const now = opts.now ?? Date.now;
  const chain: Link[] = [new Exact(), new Guard(allowed), new Auth(opts.accessToken, opts.expiresAtMs, now)];
  if (readOnly) chain.push(new Throttle(opts.maxInFlight ?? 4, now, opts.sleep ?? defaultSleep, opts.signal));
  const terminal = new Terminal(opts.fetchImpl, opts.expiresAtMs, now, opts.signal, readOnly);
  chain.forEach((link, i) => link.setNext(chain[i + 1] ?? terminal));
  const client = Client.initWithMiddleware({ middleware: chain[0]!, defaultVersion: 'v1.0' });
  return {
    async request(method, target, body, headers = {}) {
      const own = new BriefRequest(isAbsolute(target) ? target : `${GRAPH_ROOT}${target}`);
      if (!allowed(method, own.url)) throw new OutlookGraphError('outlook-mail-request-refused', null, null);
      let request = client.api(own.url).responseType(ResponseType.RAW).middlewareOptions([own]);
      for (const [key, value] of Object.entries(headers)) request = request.header(key, value);
      try {
        switch (method) {
          case 'GET':
            return (await request.get()) as Response;
          case 'POST':
            return (await request.post(body)) as Response;
          case 'PATCH':
            return (await request.patch(body)) as Response;
          case 'DELETE':
            return (await request.delete()) as Response;
        }
      } catch (error) {
        throw own.failure ?? error;
      }
    },
  };
}

export const createGraphReadTransport = (
  opts: GraphTransportOptions,
  guard: (method: string | undefined, url: string) => boolean,
): GraphTransport => createTransport(opts, guard, true);
export const createGraphWriteTransport = (
  opts: GraphTransportOptions,
  guard: (method: string | undefined, url: string) => boolean,
): GraphTransport => createTransport(opts, guard, false);

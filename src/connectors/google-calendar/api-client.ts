/**
 * Google Calendar API v3 over plain `fetch` (design decision 2). Four read
 * operations, each a fixed path template with fixed query keys; nothing else
 * can be sent, and only GET. gog is not used: v0.40.0's calendar commands can
 * ask for neither deleted events nor changes since a time, and the same
 * command group holds mutating commands.
 *
 * The access token lives in this object's memory only: never in argv, the
 * environment, a log line or a file. A refresh goes through auth.ts and is
 * reported through `onTokens` for main to store behind its fence.
 */
import {
  GmailAuthRevokedError,
  refreshIfNeeded,
  type FetchImpl,
  type GmailCredentials,
  type GmailTokens,
} from '../gmail/auth';
import { parseRetryAfter } from '../gmail/gog-client';
import { GoogleCalendarError, invalidResponse, type GoogleCalendarErrorCode } from './errors';
import {
  validateCalendarListEntry,
  validateEvent,
  validateSeries,
  type GcalCalendarEntry,
  type GcalEvent,
} from './source-mapper';

export const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
/** A request that has not answered in this long is abandoned and retried. */
export const REQUEST_TIMEOUT_MS = 60_000;
export const MAX_ATTEMPTS = 4;
export const MAX_RETRY_WAIT_MS = 30_000;
export const EVENTS_PAGE_SIZE = 500;
export const CALENDARS_PAGE_SIZE = 250;

/** The whole request surface: operation → path template and the query keys it may carry. */
const OPERATIONS = {
  listCalendars: { path: '/users/me/calendarList', query: ['minAccessRole', 'showHidden', 'maxResults', 'pageToken'] },
  primaryCalendar: { path: '/calendars/primary', query: [] },
  listEvents: {
    path: '/calendars/{calendarId}/events',
    query: ['singleEvents', 'showDeleted', 'timeMin', 'timeMax', 'updatedMin', 'maxResults', 'pageToken'],
  },
  getSeries: { path: '/calendars/{calendarId}/events/{eventId}', query: [] },
} as const;
export type GoogleCalendarOperation = keyof typeof OPERATIONS;

export interface Page<T> {
  items: T[];
  nextPageToken: string | null;
  serverTime: number | null;
}

export interface GoogleCalendarClientOptions {
  credentials: GmailCredentials;
  tokens: GmailTokens;
  fetchImpl: FetchImpl;
  signal?: AbortSignal;
  onTokens?: (tokens: GmailTokens) => void;
  now?: () => number;
  /** Test seam: waits between retries. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  baseUrl?: string;
  tokenUrl?: string;
  timeoutMs?: number;
  log?: (line: string) => void;
}

interface GoogleErrorBody {
  error?: {
    code?: number;
    status?: string;
    message?: string;
    errors?: Array<{ reason?: string }>;
    details?: Array<{ reason?: string }>;
  };
}
function reasons(body: GoogleErrorBody): Set<string> {
  const out = new Set<string>();
  for (const e of body.error?.errors ?? []) if (typeof e.reason === 'string') out.add(e.reason);
  for (const d of body.error?.details ?? []) if (typeof d.reason === 'string') out.add(d.reason);
  if (typeof body.error?.status === 'string') out.add(body.error.status);
  return out;
}
const RETRYABLE_403 = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED']);
const API_DISABLED = new Set(['accessNotConfigured', 'SERVICE_DISABLED']);
const INSUFFICIENT = new Set(['insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT']);

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export class GoogleCalendarClient {
  private tokens: GmailTokens;
  private refreshing: Promise<void> | undefined;
  constructor(private readonly opts: GoogleCalendarClientOptions) {
    this.tokens = opts.tokens;
  }
  get currentTokens(): GmailTokens {
    return this.tokens;
  }

  async listCalendars(pageToken?: string): Promise<Page<GcalCalendarEntry>> {
    const { body, serverTime } = await this.request(
      'listCalendars',
      {},
      {
        minAccessRole: 'reader',
        showHidden: 'false',
        maxResults: String(CALENDARS_PAGE_SIZE),
        ...(pageToken ? { pageToken } : {}),
      },
    );
    return this.page(body, serverTime, validateCalendarListEntry);
  }
  /** The account's primary calendar; its id is the account address. */
  async primaryCalendar(): Promise<{ id: string }> {
    const { body } = await this.request('primaryCalendar', {}, {});
    invalidResponse(body !== null && typeof body === 'object' && typeof (body as { id?: unknown }).id === 'string');
    return { id: (body as { id: string }).id };
  }
  async listEvents(
    calendarId: string,
    q: { timeMin: number; timeMax: number; updatedMin?: number; pageToken?: string },
  ): Promise<Page<GcalEvent>> {
    const { body, serverTime } = await this.request(
      'listEvents',
      { calendarId },
      {
        singleEvents: 'true',
        showDeleted: 'true',
        timeMin: new Date(q.timeMin).toISOString(),
        timeMax: new Date(q.timeMax).toISOString(),
        ...(q.updatedMin !== undefined ? { updatedMin: new Date(q.updatedMin).toISOString() } : {}),
        maxResults: String(EVENTS_PAGE_SIZE),
        ...(q.pageToken ? { pageToken: q.pageToken } : {}),
      },
    );
    return this.page(body, serverTime, validateEvent);
  }
  async getSeries(calendarId: string, seriesId: string): Promise<{ recurrence: string[]; updatedAt: number | null }> {
    const { body } = await this.request('getSeries', { calendarId, eventId: seriesId }, {});
    return validateSeries(body, seriesId);
  }

  private page<T>(body: unknown, serverTime: number | null, validate: (v: unknown) => T): Page<T> {
    invalidResponse(body !== null && typeof body === 'object' && !Array.isArray(body));
    const o = body as { items?: unknown; nextPageToken?: unknown };
    invalidResponse(o.items === undefined || Array.isArray(o.items));
    invalidResponse(
      o.nextPageToken === undefined || (typeof o.nextPageToken === 'string' && o.nextPageToken.length > 0),
    );
    return {
      items: ((o.items as unknown[] | undefined) ?? []).map(validate),
      nextPageToken: (o.nextPageToken as string | undefined) ?? null,
      serverTime,
    };
  }

  /** Build the URL from the fixed template; a query key outside the operation's list is refused. */
  static url(
    operation: GoogleCalendarOperation,
    params: Record<string, string>,
    query: Record<string, string>,
    base = GOOGLE_CALENDAR_API,
  ): string {
    const op = OPERATIONS[operation];
    const allowed: readonly string[] = op.query;
    for (const key of Object.keys(query))
      if (!allowed.includes(key)) throw new Error(`google-calendar: query key not allowed for ${operation}`);
    const path = op.path.replace(/\{(\w+)\}/g, (_m, name: string) => {
      const value = params[name];
      if (!value) throw new Error(`google-calendar: missing ${name}`);
      return encodeURIComponent(value);
    });
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    return url.toString();
  }

  private async ensureFresh(force: boolean): Promise<void> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      const before = this.tokens;
      const next = await refreshIfNeeded(
        force ? { ...before, expiresAtMs: 0 } : before,
        this.opts.credentials,
        this.opts.fetchImpl,
        (this.opts.now ?? Date.now)(),
        ...(this.opts.tokenUrl ? [this.opts.tokenUrl] : []),
      );
      if (next !== before) {
        this.tokens = next;
        this.opts.onTokens?.(next);
      }
    })();
    try {
      await this.refreshing;
    } finally {
      this.refreshing = undefined;
    }
  }

  private async request(
    operation: GoogleCalendarOperation,
    params: Record<string, string>,
    query: Record<string, string>,
  ): Promise<{ body: unknown; serverTime: number | null }> {
    const url = GoogleCalendarClient.url(operation, params, query, this.opts.baseUrl);
    const perCalendar = operation === 'listEvents' || operation === 'getSeries';
    const log = this.opts.log ?? (() => undefined);
    const sleep = this.opts.sleep ?? defaultSleep;
    let refreshed = false;
    let lastCode: GoogleCalendarErrorCode = 'google-calendar-unavailable';
    let lastStatus: number | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      this.opts.signal?.throwIfAborted();
      await this.ensureFresh(false);
      let res: Response;
      try {
        const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
        res = await this.opts.fetchImpl(url, {
          method: 'GET',
          headers: { authorization: `Bearer ${this.tokens.accessToken}`, accept: 'application/json' },
          signal: this.opts.signal ? AbortSignal.any([this.opts.signal, timeout]) : timeout,
        });
      } catch (err) {
        this.opts.signal?.throwIfAborted();
        if (err instanceof GmailAuthRevokedError) throw err;
        log(`[google-calendar] ${operation} network failure, attempt ${attempt}`);
        lastCode = 'google-calendar-unavailable';
        lastStatus = null;
        if (attempt < MAX_ATTEMPTS)
          await sleep(Math.min(1000 * 2 ** (attempt - 1), MAX_RETRY_WAIT_MS), this.opts.signal);
        continue;
      }
      const serverDate = Date.parse(res.headers.get('date') ?? '');
      const serverTime = Number.isFinite(serverDate) ? serverDate : null;
      const text = await res.text();
      let body: unknown = null;
      try {
        body = text.length > 0 ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      if (res.ok) {
        invalidResponse(body !== null);
        return { body, serverTime };
      }
      const why = reasons((body ?? {}) as GoogleErrorBody);
      log(`[google-calendar] ${operation} HTTP ${res.status}, attempt ${attempt}`);
      if (res.status === 401) {
        if (refreshed) throw new GmailAuthRevokedError('Calendar access rejected after refresh');
        refreshed = true;
        await this.ensureFresh(true);
        attempt--; // A refresh is not a retry of a failed request.
        continue;
      }
      if (res.status === 410) throw new GoogleCalendarError('google-calendar-sync-expired', 410);
      if (res.status === 403 && [...why].some((r) => API_DISABLED.has(r)))
        throw new GoogleCalendarError('google-calendar-api-disabled', 403);
      if (res.status === 403 && [...why].some((r) => INSUFFICIENT.has(r)))
        throw new GoogleCalendarError('google-calendar-permission-denied', 403);
      const rateLimited = res.status === 429 || (res.status === 403 && [...why].some((r) => RETRYABLE_403.has(r)));
      if (rateLimited || res.status >= 500) {
        lastCode = rateLimited ? 'google-calendar-rate-limited' : 'google-calendar-unavailable';
        lastStatus = res.status;
        if (attempt < MAX_ATTEMPTS) {
          const hinted = Math.min(
            parseRetryAfter(res.headers.get('retry-after'), (this.opts.now ?? Date.now)()),
            MAX_RETRY_WAIT_MS,
          );
          await sleep(hinted > 0 ? hinted : Math.min(1000 * 2 ** (attempt - 1), MAX_RETRY_WAIT_MS), this.opts.signal);
        }
        continue;
      }
      if (perCalendar && (res.status === 404 || res.status === 403))
        throw new GoogleCalendarError('google-calendar-calendar-unavailable', res.status);
      if (res.status === 400 && query.pageToken !== undefined)
        throw new GoogleCalendarError('google-calendar-bad-page-token', 400);
      if (res.status === 403) throw new GoogleCalendarError('google-calendar-permission-denied', 403);
      throw new GoogleCalendarError('google-calendar-invalid-response', res.status);
    }
    throw new GoogleCalendarError(lastCode, lastStatus);
  }
}

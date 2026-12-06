/** Read-only People API operations for held contacts and their native groups. */
import {
  GmailAuthRevokedError,
  refreshIfNeeded,
  type FetchImpl,
  type GmailCredentials,
  type GmailTokens,
} from '../gmail/auth';
import { parseRetryAfter } from '../gmail/gog-client';
import { GOOGLE_CONTACT_FIELDS } from '../../source/contract';
import { GoogleContactsError } from './errors';
import {
  contactGroupsUrl,
  parseContactGroupsPage,
  type GoogleContactGroupsPage,
  type GoogleContactGroupsRequest,
} from './groups-client';

export const PEOPLE_CONNECTIONS_URL = 'https://people.googleapis.com/v1/people/me/connections';
export const PEOPLE_FIELDS = GOOGLE_CONTACT_FIELDS.join(',');
export const PEOPLE_PAGE_SIZE = 100;
export const PEOPLE_RESPONSE_LIMIT = 8 * 1024 * 1024;
export const PEOPLE_PREPARED_LIMIT = 32 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MAX_ATTEMPTS = 4;
const MAX_WAIT_MS = 30_000;

export interface PeoplePage {
  connections: unknown[];
  nextPageToken: string | null;
  nextSyncToken: string | null;
}
export interface PeopleRequest {
  syncToken?: string;
  pageToken?: string;
  pageSize?: number;
}
export interface PeopleClientOptions {
  credentials: GmailCredentials;
  tokens: GmailTokens;
  fetchImpl: FetchImpl;
  signal?: AbortSignal;
  onTokens?: (tokens: GmailTokens) => void;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  tokenUrl?: string;
  timeoutMs?: number;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', abort, { once: true });
  });
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function reasons(body: unknown): Set<string> {
  const error = record(body) && record(body.error) ? body.error : {};
  const found = new Set<string>();
  for (const item of [
    ...(Array.isArray(error.errors) ? error.errors : []),
    ...(Array.isArray(error.details) ? error.details : []),
  ])
    if (record(item) && typeof item.reason === 'string') found.add(item.reason);
  if (typeof error.status === 'string') found.add(error.status);
  if (typeof error.message === 'string' && error.message.includes('EXPIRED_SYNC_TOKEN'))
    found.add('EXPIRED_SYNC_TOKEN');
  return found;
}
async function boundedBody(response: Response, signal?: AbortSignal): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (!response.body) throw new GoogleContactsError('google-contacts-invalid-response');
  const reader = response.body.getReader();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > PEOPLE_RESPONSE_LIMIT) throw new GoogleContactsError('google-contacts-page-too-large');
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, length).toString('utf8')) as unknown;
  } catch {
    throw new GoogleContactsError('google-contacts-invalid-response');
  }
}

export class GoogleContactsClient {
  private tokens: GmailTokens;
  private refreshing: Promise<void> | undefined;
  constructor(private readonly opts: PeopleClientOptions) {
    this.tokens = opts.tokens;
  }
  get currentTokens(): GmailTokens {
    return this.tokens;
  }

  static url(request: PeopleRequest): string {
    const url = new URL(PEOPLE_CONNECTIONS_URL);
    if (
      request.pageSize !== undefined &&
      (!Number.isInteger(request.pageSize) || request.pageSize < 1 || request.pageSize > PEOPLE_PAGE_SIZE)
    )
      throw new Error('invalid-people-page-size');
    url.searchParams.set('personFields', PEOPLE_FIELDS);
    url.searchParams.set('sources', 'READ_SOURCE_TYPE_CONTACT');
    url.searchParams.set('pageSize', String(request.pageSize ?? PEOPLE_PAGE_SIZE));
    url.searchParams.set('requestSyncToken', 'true');
    if (request.syncToken) url.searchParams.set('syncToken', request.syncToken);
    if (request.pageToken) url.searchParams.set('pageToken', request.pageToken);
    return url.toString();
  }

  private async fresh(force: boolean): Promise<void> {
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

  async listConnections(request: PeopleRequest = {}): Promise<PeoplePage> {
    const url = GoogleContactsClient.url(request);
    const body = await this.getJson(url, request.pageToken);
    if (
      !record(body) ||
      (body.connections !== undefined && !Array.isArray(body.connections)) ||
      (body.nextPageToken !== undefined && (typeof body.nextPageToken !== 'string' || !body.nextPageToken)) ||
      (body.nextSyncToken !== undefined && (typeof body.nextSyncToken !== 'string' || !body.nextSyncToken))
    )
      throw new GoogleContactsError('google-contacts-invalid-response');
    return {
      connections: (body.connections as unknown[] | undefined) ?? [],
      nextPageToken: (body.nextPageToken as string | undefined) ?? null,
      nextSyncToken: (body.nextSyncToken as string | undefined) ?? null,
    };
  }

  async readContactGroupsPage(request: GoogleContactGroupsRequest = {}): Promise<GoogleContactGroupsPage> {
    const body = await this.getJson(contactGroupsUrl(request), request.pageToken, request.signal);
    return parseContactGroupsPage(body);
  }

  private async getJson(url: string, pageToken?: string, requestSignal?: AbortSignal): Promise<unknown> {
    const signal =
      this.opts.signal && requestSignal
        ? AbortSignal.any([this.opts.signal, requestSignal])
        : (this.opts.signal ?? requestSignal);
    let refreshed = false;
    let last = new GoogleContactsError('google-contacts-unavailable');
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      signal?.throwIfAborted();
      await this.fresh(false);
      let response: Response;
      try {
        const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? TIMEOUT_MS);
        response = await this.opts.fetchImpl(url, {
          method: 'GET',
          redirect: 'error',
          headers: { authorization: `Bearer ${this.tokens.accessToken}`, accept: 'application/json' },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof GmailAuthRevokedError) throw error;
        if (attempt < MAX_ATTEMPTS)
          await (this.opts.sleep ?? delay)(Math.min(1000 * 2 ** (attempt - 1), MAX_WAIT_MS), signal);
        continue;
      }
      // A fake fetch may ignore redirect:error; never send another authenticated request to its target.
      if (response.redirected || new URL(response.url || url).origin !== new URL(url).origin)
        throw new GoogleContactsError('google-contacts-invalid-response');
      const body = await boundedBody(response, signal);
      if (response.ok) return body;
      const why = reasons(body);
      if (response.status === 401) {
        if (refreshed) throw new GmailAuthRevokedError('People access rejected after refresh');
        refreshed = true;
        await this.fresh(true);
        attempt--;
        continue;
      }
      if (response.status === 410 || why.has('EXPIRED_SYNC_TOKEN'))
        throw new GoogleContactsError('google-contacts-sync-expired', response.status);
      if (response.status === 403 && (why.has('SERVICE_DISABLED') || why.has('accessNotConfigured')))
        throw new GoogleContactsError('google-contacts-api-disabled', 403);
      if (response.status === 403 && (why.has('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || why.has('insufficientPermissions')))
        throw new GoogleContactsError('google-contacts-permission-denied', 403);
      const quota =
        response.status === 429 ||
        (response.status === 403 && (why.has('rateLimitExceeded') || why.has('userRateLimitExceeded')));
      if (quota || response.status >= 500) {
        last = new GoogleContactsError(
          quota ? 'google-contacts-rate-limited' : 'google-contacts-unavailable',
          response.status,
        );
        if (attempt < MAX_ATTEMPTS) {
          const wait = Math.min(
            parseRetryAfter(response.headers.get('retry-after'), (this.opts.now ?? Date.now)()),
            MAX_WAIT_MS,
          );
          await (this.opts.sleep ?? delay)(wait || Math.min(1000 * 2 ** (attempt - 1), MAX_WAIT_MS), signal);
        }
        continue;
      }
      if (response.status === 400 && pageToken) throw new GoogleContactsError('google-contacts-bad-page-token', 400);
      if (response.status === 403) throw new GoogleContactsError('google-contacts-permission-denied', 403);
      throw new GoogleContactsError('google-contacts-invalid-response', response.status);
    }
    throw last;
  }
}

import { describe, expect, it, vi } from 'vitest';
import { GOOGLE_SCOPES, type GmailTokens } from '../gmail/auth';
import { GoogleContactsClient, PEOPLE_CONNECTIONS_URL, PEOPLE_FIELDS, PEOPLE_RESPONSE_LIMIT } from './api-client';

const tokens: GmailTokens = {
  accessToken: 'secret',
  refreshToken: 'refresh',
  expiresAtMs: Date.now() + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: GOOGLE_SCOPES.contacts,
};
function client(fetchImpl: typeof fetch, extra: Partial<ConstructorParameters<typeof GoogleContactsClient>[0]> = {}) {
  return new GoogleContactsClient({
    credentials: { clientId: 'id', clientSecret: 'secret' },
    tokens,
    fetchImpl,
    sleep: async () => undefined,
    ...extra,
  });
}
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('read-only People API', () => {
  it('uses only the fixed GET path and exact query with no redirected bearer credentials', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const parsed = new URL(String(url));
      expect(parsed.origin + parsed.pathname).toBe(PEOPLE_CONNECTIONS_URL);
      expect(Object.fromEntries(parsed.searchParams)).toEqual({
        personFields: PEOPLE_FIELDS,
        sources: 'READ_SOURCE_TYPE_CONTACT',
        pageSize: '7',
        requestSyncToken: 'true',
        syncToken: 'checkpoint',
        pageToken: 'next',
      });
      expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { authorization: 'Bearer secret' } });
      return response({ connections: [{ resourceName: 'people/1' }], nextSyncToken: 'new' });
    }) as unknown as typeof fetch;
    expect(
      await client(fetchImpl).listConnections({ syncToken: 'checkpoint', pageToken: 'next', pageSize: 7 }),
    ).toEqual({ connections: [{ resourceName: 'people/1' }], nextPageToken: null, nextSyncToken: 'new' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(() => GoogleContactsClient.url({ pageSize: 101 })).toThrow('invalid-people-page-size');
  });

  it.each([
    [403, 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'google-contacts-permission-denied'],
    [403, 'SERVICE_DISABLED', 'google-contacts-api-disabled'],
    [410, 'EXPIRED_SYNC_TOKEN', 'google-contacts-sync-expired'],
    [400, 'badRequest', 'google-contacts-bad-page-token'],
  ])('classifies HTTP %i %s', async (status, reason, code) => {
    const fetchImpl = vi.fn(async () => response({ error: { status: reason } }, status)) as unknown as typeof fetch;
    await expect(client(fetchImpl).listConnections({ pageToken: 'p' })).rejects.toThrow(code);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('bounds decoded pages before parsing, including a streaming response without Content-Length', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(PEOPLE_RESPONSE_LIMIT));
              controller.enqueue(new Uint8Array(1));
              controller.close();
            },
          }),
        ),
    ) as unknown as typeof fetch;
    await expect(client(fetchImpl).listConnections()).rejects.toThrow('google-contacts-page-too-large');
  });

  it('retries quota and service errors with capped Retry-After; refuses malformed bodies', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '999' } }))
      .mockResolvedValueOnce(response({ nextSyncToken: 'done' }));
    const sleep = vi.fn(async () => undefined);
    expect((await client(fetchImpl, { sleep }).listConnections()).nextSyncToken).toBe('done');
    expect(sleep).toHaveBeenCalledWith(30_000, undefined);
    await expect(
      client(vi.fn(async () => response({ connections: {} })) as unknown as typeof fetch).listConnections(),
    ).rejects.toThrow('google-contacts-invalid-response');
  });
  it('refuses a redirected authenticated request and never follows its target', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('{}', { status: 302, headers: { location: 'https://example.org/collect' } }),
    ) as unknown as typeof fetch;
    await expect(client(fetchImpl).listConnections()).rejects.toThrow('google-contacts-invalid-response');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('bounds transient 5xx attempts and honors cancellation before retry', async () => {
    const fetchImpl = vi.fn(async () => response({ error: { status: 'UNAVAILABLE' } }, 503)) as unknown as typeof fetch;
    await expect(client(fetchImpl).listConnections()).rejects.toThrow('google-contacts-unavailable');
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    const abort = new AbortController();
    const cancelling = client(fetchImpl, {
      signal: abort.signal,
      sleep: async () => {
        abort.abort();
      },
    });
    await expect(cancelling.listConnections()).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });
});

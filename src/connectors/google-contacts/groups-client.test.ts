import { describe, expect, it, vi } from 'vitest';
import { GOOGLE_SCOPES, type GmailTokens } from '../gmail/auth';
import { GoogleContactsClient } from './api-client';

const tokens: GmailTokens = {
  accessToken: 'test-access',
  refreshToken: 'test-refresh',
  expiresAtMs: Date.now() + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: GOOGLE_SCOPES.contacts,
};

function client(fetchImpl: typeof fetch): GoogleContactsClient {
  return new GoogleContactsClient({
    credentials: { clientId: 'test-id', clientSecret: 'test-secret' },
    tokens,
    fetchImpl,
    sleep: async () => undefined,
  });
}

const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('Google contact groups acquisition', () => {
  it('reads a bounded native page with readonly credentials and preserves group identity across names', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const parsed = new URL(String(url));
      expect(parsed.origin + parsed.pathname).toBe('https://people.googleapis.com/v1/contactGroups');
      expect(Object.fromEntries(parsed.searchParams)).toEqual({
        pageSize: '500',
        groupFields: 'groupType,name,metadata,memberCount',
        pageToken: 'next',
      });
      expect(init).toMatchObject({
        method: 'GET',
        redirect: 'error',
        headers: { authorization: 'Bearer test-access', accept: 'application/json' },
      });
      return response({
        contactGroups: [
          {
            resourceName: 'contactGroups/work-a',
            name: 'Clients',
            groupType: 'USER_CONTACT_GROUP',
            memberCount: 4,
            metadata: { updateTime: '2026-10-01T00:00:00Z' },
          },
          {
            resourceName: 'contactGroups/work-b',
            name: 'Clients',
            groupType: 'USER_CONTACT_GROUP',
            memberCount: 0,
            metadata: { updateTime: '2026-10-02T00:00:00Z' },
          },
          {
            resourceName: 'contactGroups/starred',
            name: 'Starred',
            groupType: 'SYSTEM_CONTACT_GROUP',
          },
          { resourceName: 'contactGroups/removed', metadata: { deleted: true } },
        ],
        nextPageToken: 'more',
      });
    }) as unknown as typeof fetch;

    await expect(client(fetchImpl).readContactGroupsPage({ pageToken: 'next' })).resolves.toEqual({
      contactGroups: [
        {
          resourceName: 'contactGroups/work-a',
          name: 'Clients',
          groupType: 'USER_CONTACT_GROUP',
          memberCount: 4,
          metadata: { deleted: false, updateTime: '2026-10-01T00:00:00Z' },
        },
        {
          resourceName: 'contactGroups/work-b',
          name: 'Clients',
          groupType: 'USER_CONTACT_GROUP',
          memberCount: 0,
          metadata: { deleted: false, updateTime: '2026-10-02T00:00:00Z' },
        },
        {
          resourceName: 'contactGroups/starred',
          name: 'Starred',
          groupType: 'SYSTEM_CONTACT_GROUP',
          memberCount: null,
          metadata: { deleted: false, updateTime: null },
        },
        {
          resourceName: 'contactGroups/removed',
          name: null,
          groupType: null,
          memberCount: null,
          metadata: { deleted: true, updateTime: null },
        },
      ],
      nextPageToken: 'more',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns an explicitly empty complete page without inventing memberships', async () => {
    const fetchImpl = vi.fn(async () => response({})) as unknown as typeof fetch;
    await expect(client(fetchImpl).readContactGroupsPage({})).resolves.toEqual({
      contactGroups: [],
      nextPageToken: null,
    });
  });

  it('rejects a successful HTTP response with an error or unrecognized body', async () => {
    for (const body of [{ error: { message: 'upstream failure' } }, { unexpected: 'value' }]) {
      const fetchImpl = vi.fn(async () => response(body)) as unknown as typeof fetch;
      await expect(client(fetchImpl).readContactGroupsPage({})).rejects.toThrow('google-contacts-invalid-response');
    }
  });

  it('rejects invalid native member counts rather than publishing a false provider total', async () => {
    for (const memberCount of [-1, 1.5, '3', null]) {
      const fetchImpl = vi.fn(async () =>
        response({
          contactGroups: [
            {
              resourceName: 'contactGroups/work',
              name: 'Work',
              groupType: 'USER_CONTACT_GROUP',
              memberCount,
            },
          ],
        }),
      ) as unknown as typeof fetch;
      await expect(client(fetchImpl).readContactGroupsPage({})).rejects.toThrow('google-contacts-invalid-response');
    }
  });

  it('rejects malformed native pages so the caller cannot publish a partial snapshot', async () => {
    const malformed = [
      { contactGroups: {} },
      { contactGroups: [{ resourceName: 'people/wrong', name: 'Clients' }] },
      { contactGroups: [{ resourceName: 'contactGroups/one', name: 'Clients', metadata: { deleted: 'yes' } }] },
      { contactGroups: [{ resourceName: 'contactGroups/one', name: 'Clients' }], nextPageToken: '' },
      { contactGroups: Array.from({ length: 501 }, (_, i) => ({ resourceName: `contactGroups/${i}`, name: 'A' })) },
    ];
    for (const body of malformed) {
      const fetchImpl = vi.fn(async () => response(body)) as unknown as typeof fetch;
      await expect(client(fetchImpl).readContactGroupsPage({})).rejects.toThrow('google-contacts-invalid-response');
    }
  });

  it('rejects a live group whose requested native type is missing', async () => {
    const fetchImpl = vi.fn(async () =>
      response({ contactGroups: [{ resourceName: 'contactGroups/work', name: 'Work' }] }),
    ) as unknown as typeof fetch;
    await expect(client(fetchImpl).readContactGroupsPage({})).rejects.toThrow('google-contacts-invalid-response');
  });

  it('propagates permission failure and cancellation through the existing Google transport', async () => {
    const denied = vi.fn(async () => response({ error: { status: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' } }, 403));
    await expect(client(denied as unknown as typeof fetch).readContactGroupsPage({})).rejects.toThrow(
      'google-contacts-permission-denied',
    );
    const cancelled = new AbortController();
    cancelled.abort();
    const fetchImpl = vi.fn(async () => response({}));
    await expect(
      client(fetchImpl as unknown as typeof fetch).readContactGroupsPage({ signal: cancelled.signal }),
    ).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

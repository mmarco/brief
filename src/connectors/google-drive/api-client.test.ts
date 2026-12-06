import { describe, it, expect, vi } from 'vitest';
import { GoogleDriveClient, GoogleDriveError } from './api-client';
import type { FetchImpl } from '../gmail/auth';

const tokens = {
  accessToken: 'private-token',
  refreshToken: 'private-refresh',
  expiresAtMs: 9e15,
  refreshTokenExpiresAtMs: null,
  scope: 'https://www.googleapis.com/auth/drive.readonly',
};
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const make = (fetchImpl: FetchImpl) =>
  new GoogleDriveClient({ credentials: { clientId: 'id', clientSecret: 'secret' }, tokens, fetchImpl });

describe('Drive API read surface', () => {
  // Value: protects=automatic online Drive search can abort while refreshing an expired credential; fails_when=the token POST hangs before any abortable Drive request starts; why_new=existing timeout test covers only the Drive response body; seam=none
  it('bounds an expired-token refresh before requesting file metadata', async () => {
    const fetchImpl = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        }),
    ) as unknown as FetchImpl;
    const client = new GoogleDriveClient({
      credentials: { clientId: 'id', clientSecret: 'secret' },
      tokens: { ...tokens, expiresAtMs: 0 },
      fetchImpl,
      timeoutMs: 20,
    });
    await expect(client.listFiles({ corpus: 'user' })).rejects.toThrow();
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledOnce();
    expect(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.method).toBe('POST');
    expect(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
  // Value: protects=Drive quota and server failures retry with the provider delay before returning metadata; fails_when=429 or 503 is treated as a permanent failure or Retry-After is ignored; why_new=existing API tests exercise successful reads and response bounds only; seam=none
  it('retries quota and server failures using Retry-After before returning metadata', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: {} }), { status: 429, headers: { 'retry-after': '3' } }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: {} }), { status: 503 }))
      .mockResolvedValueOnce(
        json({ files: [{ id: 'a', name: 'Recovered', mimeType: 'application/pdf' }] }),
      ) as FetchImpl;
    const sleep = vi.fn(async (_ms: number) => undefined);
    const client = new GoogleDriveClient({
      credentials: { clientId: 'id', clientSecret: 'secret' },
      tokens,
      fetchImpl,
      sleep,
    });
    expect((await client.listFiles({ corpus: 'user' })).files[0]?.name).toBe('Recovered');
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([3000, 2000]);
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledTimes(3);
  });
  // Value: protects=malformed Drive file and change metadata cannot enter source storage; fails_when=required fields or owner lists are silently accepted; why_new=existing API tests use well formed provider metadata only; seam=none
  it('rejects malformed file metadata in both scan and change pages', async () => {
    const responses = [
      json({ files: [{ id: 'a', name: 'Plan' }] }),
      json({
        changes: [
          { fileId: 'a', removed: false, file: { id: 'a', name: 'Plan', mimeType: 'application/pdf', owners: 'bad' } },
        ],
      }),
    ];
    const fetchImpl = vi.fn(async () => responses.shift()!) as unknown as FetchImpl;
    const client = make(fetchImpl);
    await expect(client.listFiles({ corpus: 'user' })).rejects.toMatchObject({
      code: 'invalid-response',
    } satisfies Partial<GoogleDriveError>);
    await expect(client.listChanges('token')).rejects.toMatchObject({
      code: 'invalid-response',
    } satisfies Partial<GoogleDriveError>);
  });
  // Value: protects=a shared drive's own change (no fileId) cannot stop every later Drive check; fails_when=a drive-level change is parsed as a file change; why_new=existing change tests hold file changes only; seam=none
  it('skips a drive-level change, which has no file, and keeps the file changes of the page', async () => {
    const fetchImpl = vi.fn(async () =>
      json({
        changes: [
          { changeType: 'drive', removed: false },
          { changeType: 'file', fileId: 'a', removed: true },
        ],
        newStartPageToken: 'next',
      }),
    ) as unknown as FetchImpl;
    const page = await make(fetchImpl).listChanges('token', 'drive-1');
    expect(page.changes).toEqual([{ fileId: 'a', removed: true }]);
    expect(page.newStartPageToken).toBe('next');
    const url = new URL(String(vi.mocked(fetchImpl).mock.calls[0]?.[0]));
    expect(url.searchParams.get('fields')).toContain('changes(changeType,fileId,');
  });
  it('still rejects a file change that has no fileId', async () => {
    const fetchImpl = vi.fn(async () =>
      json({ changes: [{ changeType: 'file', removed: false }] }),
    ) as unknown as FetchImpl;
    await expect(make(fetchImpl).listChanges('token')).rejects.toMatchObject({ code: 'invalid-response' });
  });
  it('lists a shared drive with explicit fields and no file-content download', async () => {
    const fetchImpl = vi.fn(async () =>
      json({ files: [{ id: 'a', name: 'Plan', mimeType: 'application/vnd.google-apps.document' }] }),
    ) as unknown as FetchImpl;
    const page = await make(fetchImpl).listFiles({
      corpus: 'drive',
      driveId: 'team',
      q: "fullText contains 'plan' and trashed = false",
    });
    expect(page.files[0]?.name).toBe('Plan');
    const url = new URL(String(vi.mocked(fetchImpl).mock.calls[0]?.[0]));
    expect(url.searchParams.get('corpora')).toBe('drive');
    expect(url.searchParams.get('driveId')).toBe('team');
    expect(url.searchParams.get('fields')).toContain('incompleteSearch');
    expect(url.searchParams.get('alt')).toBeNull();
  });
  it('rejects a thumbnail URL outside Google before sending any credential', async () => {
    const fetchImpl = vi.fn(async () =>
      json({ id: 'a', name: 'Plan', mimeType: 'application/pdf', thumbnailLink: 'https://example.com/steal' }),
    ) as unknown as FetchImpl;
    expect(await make(fetchImpl).thumbnail('a')).toBeNull();
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledOnce();
  });
  it('bounds a first-tab preview to twelve rows and eight columns', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('/values/')
        ? json({ values: Array.from({ length: 20 }, () => Array.from({ length: 15 }, () => 'cell')) })
        : json({ sheets: [{ properties: { title: 'First', index: 0 } }] }),
    ) as unknown as FetchImpl;
    const preview = await make(fetchImpl).firstSheetCells('sheet');
    expect(preview?.rows).toHaveLength(12);
    expect(preview?.rows[0]).toHaveLength(8);
    expect(String(vi.mocked(fetchImpl).mock.calls[1]?.[0])).toContain('A1%3AH12');
  });
  it('rejects oversized thumbnail bytes', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).includes('/files/')
        ? json({
            id: 'a',
            name: 'Plan',
            mimeType: 'application/pdf',
            thumbnailLink: 'https://drive.google.com/thumbnail?id=a',
          })
        : new Response(new Uint8Array(2 * 1024 * 1024 + 1), { headers: { 'content-type': 'image/png' } }),
    ) as unknown as FetchImpl;
    await expect(make(fetchImpl).thumbnail('a')).rejects.toMatchObject({
      code: 'too-large',
    } satisfies Partial<GoogleDriveError>);
  });
  it('stops reading a stalled metadata response body at the request timeout', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const fetchImpl = vi.fn(
      async () => new Response(stream, { headers: { 'content-type': 'application/json' } }),
    ) as unknown as FetchImpl;
    const client = new GoogleDriveClient({
      credentials: { clientId: 'id', clientSecret: 'secret' },
      tokens,
      fetchImpl,
      timeoutMs: 20,
    });
    await expect(client.listFiles({ corpus: 'user' })).rejects.toThrow();
    expect(cancel).toHaveBeenCalledOnce();
  });
});

// complete-uat-ws05-search-drive D4/D6: ownership reaches the connector, and an explicit read fetches bounded text.
describe('Drive text reads and ownership', () => {
  const text = (body: string, status = 200) =>
    new Response(body, { status, headers: { 'content-type': 'text/plain' } });

  it('parses ownedByMe from file metadata', async () => {
    const fetchImpl = vi.fn(async () =>
      json({ id: 'f', name: 'F', mimeType: 'text/plain', ownedByMe: false }),
    ) as FetchImpl;
    expect((await make(fetchImpl).getFile('f')).ownedByMe).toBe(false);
    expect(String(vi.mocked(fetchImpl).mock.calls[0]?.[0])).toContain('ownedByMe');
  });

  it('exports a Google document as plain text, GET only', async () => {
    const fetchImpl = vi.fn(async () => text('The budget review is on Friday.')) as FetchImpl;
    expect(await make(fetchImpl).exportText('doc id', 'text/plain', 1024)).toEqual({
      text: 'The budget review is on Friday.',
      truncated: false,
    });
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0]!;
    expect(String(url)).toMatch(/\/files\/doc%20id\/export\?mimeType=text%2Fplain$/);
    expect(init?.method).toBe('GET');
  });

  it('download stops at maxBytes and reports truncated', async () => {
    const fetchImpl = vi.fn(async () => text('a'.repeat(5000))) as FetchImpl;
    const out = await make(fetchImpl).downloadText('notes', 1000);
    expect(out).toEqual({ text: 'a'.repeat(1000), truncated: true });
    expect(String(vi.mocked(fetchImpl).mock.calls[0]?.[0])).toContain('alt=media');
  });

  it('invalid UTF-8 replaced, never thrown', async () => {
    const fetchImpl = vi.fn(async () => new Response(new Uint8Array([0x68, 0x69, 0xff, 0x21]))) as FetchImpl;
    expect((await make(fetchImpl).downloadText('bin', 1024)).text).toBe('hi�!');
  });

  it('export maps exportSizeLimitExceeded to too-large', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { errors: [{ reason: 'exportSizeLimitExceeded' }] } }), { status: 403 }),
    ) as FetchImpl;
    await expect(make(fetchImpl).exportText('big', 'text/plain', 1024)).rejects.toMatchObject({ code: 'too-large' });
  });
});

// Review finding 5: a rate-limit 403 that also says PERMISSION_DENIED is retried, never read as lost permission.
it('retries a quota 403 before reading it as a permission problem', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { status: 'PERMISSION_DENIED', errors: [{ reason: 'userRateLimitExceeded' }] } }),
        { status: 403 },
      ),
    )
    .mockResolvedValueOnce(json({ id: 'f', name: 'F', mimeType: 'text/plain' })) as FetchImpl;
  const client = new GoogleDriveClient({
    credentials: { clientId: 'id', clientSecret: 'secret' },
    tokens,
    fetchImpl,
    sleep: async () => undefined,
  });
  expect((await client.getFile('f')).name).toBe('F');
});

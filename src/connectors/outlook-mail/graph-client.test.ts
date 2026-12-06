import { hasPrivateFileAccess } from '../../../tests/helpers/fileAccess';
import { withRunActivity } from '../../shared/node/runActivity';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutlookGraph, isAllowedGraphRequest, isAllowedGraphUrl, OutlookTokenExpiredError } from './graph-client';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function graph(handler: Handler, over: Partial<Parameters<typeof createOutlookGraph>[0]> = {}) {
  const seen: Array<{
    url: string;
    method: string;
    auth: string | null;
    prefer: string | null;
    redirect: string | null;
  }> = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init.headers);
    seen.push({
      url,
      method: init.method ?? 'GET',
      auth: headers.get('authorization'),
      prefer: headers.get('prefer'),
      redirect: init.redirect ?? null,
    });
    return handler(url, init);
  }) as typeof fetch;
  return {
    g: createOutlookGraph({
      accessToken: 'tok',
      expiresAtMs: 10_000_000,
      fetchImpl,
      now: () => 0,
      sleep: async () => {},
      ...over,
    }),
    seen,
  };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('isAllowedGraphUrl', () => {
  it.each([
    ['https://graph.microsoft.com/v1.0/me', true],
    ['https://graph.microsoft.com/v1.0/me/mailFolders/AAA/messages/delta?$deltatoken=x', true],
    ['https://graph.microsoft.com/v1.0/me/messages/AAA/attachments/BBB/$value', true],
    ['https://graph.microsoft.com/v1.0/me/sendMail', false],
    ['https://graph.microsoft.com/v1.0/users/x/messages', false],
    ['https://graph.microsoft.com/beta/me', false],
    ['http://graph.microsoft.com/v1.0/me', false],
    ['https://evil.example/v1.0/me', false],
    ['https://graph.microsoft.com:444/v1.0/me', false],
    ['https://graph.microsoft.com/v1.0/me/mailFolders/archive?$select=id', true],
    ['https://graph.microsoft.com/v1.0/me/mailFolders/recoverableitemsdeletions', false],
  ])('%s → %s', (url, ok) => expect(isAllowedGraphUrl(url)).toBe(ok));

  // Microsoft's documented link forms (message delta and childFolders paging): OData key syntax, lowercase
  // collection names, ids percent-encoded or quoted.
  it.each([
    "https://graph.microsoft.com/v1.0/me/mailfolders('AQMkADNkNAAAgEMAAAA')/messages/delta?$skiptoken=GwcBoTmPuoTQWfcsAbkYM",
    "https://graph.microsoft.com/v1.0/me/mailfolders('AQMkADNkNAAAgEMAAAA')/messages/delta?$deltatoken=GwcBoTmPuoGNlgXgF1nyUNMXY",
    "https://graph.microsoft.com/v1.0/me/mailFolders('AQMkADNkNAAAgEMAAAA')/messages/delta?$deltatoken=x",
    'https://graph.microsoft.com/v1.0/me/mailfolders(%27AAMkAGI2T%3D%3D%27)/messages/delta?$skiptoken=x',
    'https://graph.microsoft.com/v1.0/me/mailfolders(AAMkAGI2T)/messages/delta?$skiptoken=x',
    'https://graph.microsoft.com/v1.0/me/mailfolders/AAMkAGI2T%3D%3D/messages/delta?$skiptoken=x',
    "https://graph.microsoft.com/v1.0/me/mailFolders('AQMk')/childFolders?$top=100&$skip=100",
    "https://graph.microsoft.com/v1.0/me/mailfolders('AQMk')/childfolders?$skip=100",
    'https://graph.microsoft.com/v1.0/me/mailfolders?$top=100&$skip=100',
  ])('accepts the documented link %s', (url) => expect(isAllowedGraphUrl(url)).toBe(true));

  it.each([
    ["https://evil.example/v1.0/me/mailfolders('A')/messages/delta?$skiptoken=x", 'another host'],
    ["https://graph.microsoft.com.evil.example/v1.0/me/mailfolders('A')/messages/delta", 'a lookalike host'],
    ["https://graph.microsoft.com/beta/me/mailfolders('A')/messages/delta?$skiptoken=x", 'another version'],
    ["https://graph.microsoft.com/v2.0/me/mailfolders('A')/messages/delta", 'another version'],
    ["http://graph.microsoft.com/v1.0/me/mailfolders('A')/messages/delta", 'plain http'],
    ["https://graph.microsoft.com/v1.0/me/mailfolders('A')/messages", 'another operation'],
    ["https://graph.microsoft.com/v1.0/me/mailfolders('A')/messages/delta/x", 'another operation'],
    ["https://graph.microsoft.com/v1.0/me/mailfolders('A')/move", 'another operation'],
    ["https://graph.microsoft.com/v1.0/me/mailfolders('A')", 'a folder read by key'],
    ["https://graph.microsoft.com/v1.0/me/mailfolders('A/B')/messages/delta", 'a key with a slash'],
    ["https://graph.microsoft.com/v1.0/me/mailfolders('A')('B')/messages/delta", 'two keys'],
    ["https://graph.microsoft.com/v1.0/users('x')/mailfolders('A')/messages/delta", 'another user'],
    ['https://graph.microsoft.com/v1.0/$batch', '$batch'],
    ['https://graph.microsoft.com/v1.0/me/sendmail', 'a write'],
  ])('refuses %s (%s)', (url) => expect(isAllowedGraphUrl(url)).toBe(false));

  it('a documented link is fetched exactly as written; any method but GET is refused', async () => {
    const link = "https://graph.microsoft.com/v1.0/me/mailfolders('AQMk')/messages/delta?$skiptoken=s";
    const { g, seen } = graph(() => json({ value: [] }));
    await g.messageDelta('AQMk', link, 0);
    expect(seen).toEqual([expect.objectContaining({ url: link, method: 'GET' })]);
    expect(isAllowedGraphRequest('GET', link)).toBe(true);
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) expect(isAllowedGraphRequest(method, link)).toBe(false);
    expect(isAllowedGraphRequest('POST', 'https://graph.microsoft.com/v1.0/$batch')).toBe(false);
  });
});

describe('createOutlookGraph', () => {
  it('sends GET with the bearer token and an immutable-id preference', async () => {
    const { g, seen } = graph(() =>
      json({ id: 'u', userPrincipalName: 'me@contoso.com', mail: 'me@contoso.com', proxyAddresses: [] }),
    );
    await expect(g.me()).resolves.toMatchObject({ userPrincipalName: 'me@contoso.com' });
    expect(seen[0]).toMatchObject({ method: 'GET', auth: 'Bearer tok' });
    expect(seen[0]!.prefer).toContain('IdType="ImmutableId"');
  });
  it('refuses a next link that leaves graph.microsoft.com before any request', async () => {
    const { g, seen } = graph(() =>
      seen.length === 1
        ? json({ value: [], '@odata.nextLink': 'https://evil.example/v1.0/me/mailFolders/A/messages/delta?x=1' })
        : json({ value: [] }),
    );
    const first = await g.messageDelta('A', null, 0);
    expect(first.nextLink).toBe('https://evil.example/v1.0/me/mailFolders/A/messages/delta?x=1');
    await expect(g.messageDelta('A', first.nextLink, 0)).rejects.toMatchObject({
      code: 'outlook-mail-request-refused',
    });
    expect(seen).toHaveLength(1);
  });
  it('fetches an absolute Microsoft link exactly as Microsoft wrote it', async () => {
    // The SDK alone would send `?$top=5&$deltatoken=d` (OData keys first, duplicates merged).
    const link = 'https://graph.microsoft.com/v1.0/me/mailFolders/f/messages/delta?$deltatoken=c&$top=5&$deltatoken=d';
    const { g, seen } = graph(() => json({ value: [] }));
    await g.messageDelta('f', link, 0);
    expect(seen[0]!.url).toBe(link);
  });
  it('never follows a redirect, so the token never leaves the guarded URL', async () => {
    const { g, seen } = graph(
      () => new Response(null, { status: 302, headers: { location: 'https://evil.example/steal' } }),
    );
    await expect(g.me()).rejects.toMatchObject({ code: 'outlook-mail-invalid-response' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.redirect).toBe('manual');
  });
  it('waits as long as Microsoft asks on 429, then succeeds', async () => {
    const sleep = vi.fn(async () => {});
    let n = 0;
    const { g } = graph(
      () =>
        n++ === 0
          ? json({}, 429, { 'retry-after': '30' })
          : json({ id: 'u', userPrincipalName: 'a@b.c', mail: null, proxyAddresses: [] }),
      { sleep },
    );
    await g.me();
    expect(sleep).toHaveBeenCalledWith(30_000, undefined);
  });
  // Value: protects=Settings names Microsoft's pacing while an Outlook import waits on a 429 (show-import-progress D5); fails_when=the pause stops noting its reason; why_new=pauses noted nothing; seam=none (withRunActivity)
  it('notes provider pacing while it waits on a 429', async () => {
    let n = 0;
    const { g } = graph(
      () =>
        n++ === 0
          ? json({}, 429, { 'retry-after': '30' })
          : json({ id: 'u', userPrincipalName: 'a@b.c', mail: null, proxyAddresses: [] }),
      { sleep: async () => {} },
    );
    const notes: unknown[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => g.me(),
    );
    expect(notes).toEqual([{ slowReason: 'provider-pacing' }]);
  });
  it('gives up with a rate-limit error when asked to wait more than a minute', async () => {
    const { g } = graph(() => json({}, 429, { 'retry-after': '600' }));
    await expect(g.me()).rejects.toMatchObject({ code: 'outlook-mail-rate-limited', retryAfterMs: 600_000 });
  });
  it('throws token-expired near expiry and on 401, never sending a stale token', async () => {
    const near = graph(() => json({}), { now: () => 9_950_000 });
    await expect(near.g.me()).rejects.toBeInstanceOf(OutlookTokenExpiredError);
    expect(near.seen).toHaveLength(0);
    // A 401 once the request has run into the expiry margin is expiry: the run yields and main renews.
    let t = 0;
    const lapsed = graph(() => ((t = 9_950_000), json({}, 401)), { now: () => t });
    await expect(lapsed.g.me()).rejects.toBeInstanceOf(OutlookTokenExpiredError);
  });
  it('a 401 on a token far from expiry is token-rejected, never a yield for expiry (R1-I1)', async () => {
    const refused = graph(() => json({ error: { code: 'InvalidAuthenticationToken' } }, 401));
    const error = await refused.g.me().catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(OutlookTokenExpiredError);
    expect(error).toMatchObject({ code: 'outlook-mail-token-rejected', status: 401 });
    expect(refused.seen).toHaveLength(1);
  });
  it('keeps at most four requests in flight', async () => {
    let active = 0,
      peak = 0;
    const { g } = graph(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return json({ id: 'm', parentFolderId: 'f' });
    });
    await Promise.all(Array.from({ length: 10 }, (_, i) => g.messageFolder(`m${i}`)));
    expect(peak).toBe(4);
  });
  it('reads delta pages, removals and the final delta link; 410 is an expired change point', async () => {
    const { g, seen } = graph((url) =>
      url.includes('deltatoken=old')
        ? json({ error: { code: 'syncStateNotFound' } }, 410)
        : json({
            value: [
              { id: 'a', parentFolderId: 'f' },
              { id: 'b', '@removed': { reason: 'deleted' } },
            ],
            '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/me/mailFolders/f/messages/delta?$deltatoken=new',
          }),
    );
    const page = await g.messageDelta('f', null, Date.UTC(2026, 0, 1));
    expect(page).toEqual({
      items: [
        { id: 'a', removed: false },
        { id: 'b', removed: true },
      ],
      nextLink: null,
      deltaLink: 'https://graph.microsoft.com/v1.0/me/mailFolders/f/messages/delta?$deltatoken=new',
    });
    expect(decodeURIComponent(seen[0]!.url)).toContain('receivedDateTime ge 2026-01-01T00:00:00.000Z');
    await expect(
      g.messageDelta('f', 'https://graph.microsoft.com/v1.0/me/mailFolders/f/messages/delta?$deltatoken=old', 0),
    ).rejects.toMatchObject({ code: 'outlook-mail-delta-expired' });
  });
  it('returns null for a message Microsoft no longer has', async () => {
    const { g } = graph(() => json({ error: { code: 'ErrorItemNotFound' } }, 404));
    await expect(g.message('gone')).resolves.toBeNull();
    await expect(g.messageFolder('gone')).resolves.toBeNull();
  });
  it('any other 404 on a message is not proof it is gone (D137)', async () => {
    for (const reply of [
      () => json({ error: { code: 'ErrorInvalidIdMalformed' } }, 404),
      () => json({}, 404),
      () => new Response('not json', { status: 404 }),
    ]) {
      const { g } = graph(reply);
      await expect(g.message('m')).rejects.toMatchObject({ code: 'outlook-mail-invalid-response', status: 404 });
      await expect(g.messageFolder('m')).rejects.toMatchObject({ code: 'outlook-mail-invalid-response', status: 404 });
    }
    const { g } = graph(() => json({ id: 'm' }));
    await expect(g.messageFolder('m')).rejects.toMatchObject({ code: 'outlook-mail-invalid-response' });
  });
  it('maps other failures to coded errors', async () => {
    await expect(graph(() => json({}, 503, { 'retry-after': '120' })).g.me()).rejects.toMatchObject({
      code: 'outlook-mail-rate-limited',
    });
    await expect(graph(() => json({}, 500)).g.me()).rejects.toMatchObject({ code: 'outlook-mail-unavailable' });
    await expect(graph(() => json({}, 403)).g.me()).rejects.toMatchObject({
      code: 'outlook-mail-credential-rejected',
    });
    await expect(graph(() => new Response('not json')).g.me()).rejects.toMatchObject({
      code: 'outlook-mail-invalid-response',
    });
  });
});

/** A clock the test moves; `sleep` advances it at once by the time asked. */
function fakeClock(start = 0) {
  let t = start;
  const sleeps: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('account-wide pacing and expiry', () => {
  it('pauses the whole account on a 429: neither the retry nor another request is sent before Retry-After', async () => {
    let t = 0;
    const pending: Array<{ ms: number; resolve: () => void }> = [];
    const sleep = (ms: number) => new Promise<void>((resolve) => pending.push({ ms, resolve }));
    const sentAt: Array<{ url: string; at: number }> = [];
    let firstA = true;
    const { g } = graph(
      (url) => {
        sentAt.push({ url, at: t });
        if (url.includes('/messages/a?') && firstA) {
          firstA = false;
          return json({}, 429, { 'retry-after': '30' });
        }
        return json({ id: 'x', parentFolderId: 'f' });
      },
      { now: () => t, sleep },
    );
    const a = g.messageFolder('a');
    const b = g.messageFolder('b');
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    await b;
    const b2 = g.messageFolder('b2');
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    await tick();
    expect(sentAt.map((s) => s.url.match(/messages\/(\w+)/)![1])).toEqual(['a', 'b']);
    expect(pending.map((p) => p.ms)).toEqual([30_000, 30_000]);
    t = 30_000;
    pending.forEach((p) => p.resolve());
    await Promise.all([a, b2]);
    const late = sentAt.slice(2);
    expect(late).toHaveLength(2);
    for (const s of late) expect(s.at).toBeGreaterThanOrEqual(30_000);
  });
  it('re-checks the token before every send: a pause that crosses expiry sends nothing more', async () => {
    const clock = fakeClock(9_850_000);
    const { g, seen } = graph(() => json({}, 429, { 'retry-after': '60' }), clock);
    await expect(g.me()).rejects.toBeInstanceOf(OutlookTokenExpiredError);
    expect(seen).toHaveLength(1);
  });
  it('gives up on the fourth throttled try without Retry-After, backing off 2, 4 and 8 seconds', async () => {
    const clock = fakeClock();
    const { g, seen } = graph(() => json({}, 429), clock);
    await expect(g.me()).rejects.toMatchObject({ code: 'outlook-mail-rate-limited', status: 429 });
    expect(seen).toHaveLength(4);
    expect(clock.sleeps).toEqual([2_000, 4_000, 8_000]);
  });
  it('retries a 503 and succeeds', async () => {
    const clock = fakeClock();
    let n = 0;
    const { g, seen } = graph(
      () =>
        n++ === 0
          ? json({}, 503, { 'retry-after': '1' })
          : json({ id: 'u', userPrincipalName: 'a@b.c', mail: null, proxyAddresses: [] }),
      clock,
    );
    await expect(g.me()).resolves.toMatchObject({ id: 'u' });
    expect(seen).toHaveLength(2);
    expect(clock.sleeps).toEqual([1_000]);
  });
  it('merges the immutable-id preference with the page-size preference', async () => {
    const { g, seen } = graph(() => json({ value: [] }));
    await g.messageDelta('f', null, 0);
    expect(seen[0]!.prefer).toBe('odata.maxpagesize=50, IdType="ImmutableId"');
  });
});

describe('network and body failures', () => {
  it('a failed fetch is outlook-mail-unavailable', async () => {
    const { g } = graph(() => {
      throw new TypeError('fetch failed');
    });
    await expect(g.me()).rejects.toMatchObject({ code: 'outlook-mail-unavailable' });
  });
  it('a body cut off mid-read is outlook-mail-unavailable', async () => {
    const { g } = graph(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"id":'));
              c.error(new TypeError('terminated'));
            },
          }),
        ),
    );
    await expect(g.me()).rejects.toMatchObject({ code: 'outlook-mail-unavailable' });
  });
  it('an abort during the body stays an AbortError', async () => {
    const ac = new AbortController();
    const { g } = graph(
      () => {
        setTimeout(() => ac.abort(), 0);
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode('{"id":'));
              ac.signal.addEventListener('abort', () => c.error(ac.signal.reason));
            },
          }),
        );
      },
      { signal: ac.signal },
    );
    const error = await g.me().catch((e: unknown) => e);
    expect(error).toMatchObject({ name: 'AbortError' });
  });
  it('unparseable JSON is outlook-mail-invalid-response', async () => {
    const { g } = graph(() => new Response('{not json', { status: 200 }));
    await expect(g.message('m')).rejects.toMatchObject({ code: 'outlook-mail-invalid-response' });
  });
});

describe('reads', () => {
  it('wellKnownFolderIds skips a role the mailbox lacks', async () => {
    const { g } = graph((url) => {
      const role = /mailFolders\/(\w+)\?/.exec(url)![1]!;
      return role === 'archive' ? json({ error: { code: 'ErrorFolderNotFound' } }, 404) : json({ id: `id-${role}` });
    });
    const ids = await g.wellKnownFolderIds();
    expect(ids).not.toHaveProperty('archive');
    expect(ids).toMatchObject({ inbox: 'id-inbox', sentitems: 'id-sentitems', syncissues: 'id-syncissues' });
    expect(Object.keys(ids)).toHaveLength(7);
  });
  it('folders walks child folders and follows an absolute next link', async () => {
    const { g, seen } = graph((url) => {
      if (url.includes('/childFolders'))
        return json({ value: [{ id: 'A1', parentFolderId: 'A', displayName: 'Sub', childFolderCount: 0 }] });
      if (url.includes('skiptoken=p2')) return json({ value: [{ id: 'B', displayName: 'Other' }] });
      return json({
        value: [{ id: 'A', parentFolderId: 'root', displayName: 'Inbox', childFolderCount: 1 }],
        '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/mailFolders?$skiptoken=p2',
      });
    });
    await expect(g.folders()).resolves.toEqual([
      { id: 'A', parentFolderId: 'root', displayName: 'Inbox' },
      { id: 'A1', parentFolderId: 'A', displayName: 'Sub' },
      { id: 'B', parentFolderId: null, displayName: 'Other' },
    ]);
    expect(seen[2]!.url).toBe('https://graph.microsoft.com/v1.0/me/mailFolders?$skiptoken=p2');
  });
  it('folders stops at 2000', async () => {
    let page = 0;
    const { g, seen } = graph(() => {
      page++;
      return json({
        value: Array.from({ length: 100 }, (_, i) => ({ id: `f${page}-${i}`, displayName: 'x' })),
        '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/mailFolders?$skiptoken=${page}`,
      });
    });
    await expect(g.folders()).resolves.toHaveLength(2000);
    expect(seen).toHaveLength(20);
  });
  it("attachments merges what a reference attachment's own read returns", async () => {
    const ref = '#microsoft.graph.referenceAttachment';
    const { g, seen } = graph((url) => {
      if (url.includes('/attachments/R1'))
        return json({ id: 'R1', '@odata.type': ref, sourceUrl: 'https://contoso.sharepoint.com/doc' });
      if (url.includes('/attachments/R2')) return json({ id: 'R2', '@odata.type': ref });
      return json({
        value: [
          {
            id: 'F',
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: 'a.pdf',
            contentType: 'application/pdf',
            size: 3,
            isInline: false,
          },
          { id: 'R1', '@odata.type': ref, name: 'doc', contentType: null, size: 0, isInline: false },
          { id: 'R2', '@odata.type': ref, name: 'doc2', contentType: null, size: 0, isInline: false },
        ],
      });
    });
    const out = await g.attachments('m');
    expect(out[0]).toMatchObject({ id: 'F', name: 'a.pdf' });
    expect(out[1]).toMatchObject({ id: 'R1', name: 'doc', sourceUrl: 'https://contoso.sharepoint.com/doc' });
    expect(out[2]).toMatchObject({ id: 'R2', name: 'doc2' });
    expect(out[2]!.sourceUrl).toBeUndefined();
    expect(seen.some((s) => s.url.includes('/attachments/F'))).toBe(false);
  });
});

describe('downloadAttachment', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'outlook-graph-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('stops a response that reaches the automatic size limit before writing that chunk', async () => {
    const { g } = graph(() => new Response(new Uint8Array([1, 2, 3, 4, 5])));
    const path = join(dir, 'overrun.bin');
    await expect(g.downloadAttachment('m', 'a', 'file', path, new AbortController().signal, 5)).rejects.toMatchObject({
      code: 'attachment-auto-size-limit',
    });
    expect(!existsSync(path) || readFileSync(path).length < 5).toBe(true);
  });
  it('writes a new owner-only file and returns the byte count', async () => {
    const { g } = graph(() => new Response(new Uint8Array([1, 2, 3, 4, 5])));
    const path = join(dir, 'a.bin');
    await expect(g.downloadAttachment('m', 'a', 'file', path, new AbortController().signal)).resolves.toBe(5);
    expect([...readFileSync(path)]).toEqual([1, 2, 3, 4, 5]);
    expect(await hasPrivateFileAccess(path)).toBe(true);
  });
  it('refuses to overwrite an existing file, and releases the refused body', async () => {
    const path = join(dir, 'a.bin');
    writeFileSync(path, 'keep');
    const { g } = graph(
      (url) =>
        url.endsWith('/$value') ? new Response(new Uint8Array([1, 2, 3])) : json({ id: 'x', parentFolderId: 'f' }),
      { maxInFlight: 1 },
    );
    await expect(g.downloadAttachment('m', 'a', 'file', path, new AbortController().signal)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(readFileSync(path, 'utf8')).toBe('keep');
    // With one slot, the next request goes out only if the refused body gave its slot back.
    await expect(g.messageFolder('x')).resolves.toBe('f');
  });
  it('counts a streaming body against the in-flight budget until it finishes', async () => {
    const streams: Array<ReadableStreamDefaultController<Uint8Array>> = [];
    const { g, seen } = graph((url) =>
      url.endsWith('/$value')
        ? new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                streams.push(c);
                c.enqueue(new Uint8Array([1]));
              },
            }),
          )
        : json({ id: 'm', parentFolderId: 'f' }),
    );
    const signal = new AbortController().signal;
    const downloads = [0, 1, 2, 3].map((i) => g.downloadAttachment('m', `a${i}`, 'file', join(dir, `${i}`), signal));
    await vi.waitFor(() => expect(streams).toHaveLength(4));
    const fifth = g.messageFolder('m');
    await tick();
    expect(seen).toHaveLength(4);
    streams[0]!.close();
    await expect(fifth).resolves.toBe('f');
    expect(seen).toHaveLength(5);
    streams.slice(1).forEach((c) => c.close());
    await expect(Promise.all(downloads)).resolves.toEqual([1, 1, 1, 1]);
    expect(existsSync(join(dir, '3'))).toBe(true);
  });
});

/**
 * The body of a browser download, read in memory (`navigationBody.ts`): on the test Chromium, against a loopback
 * server that answers attachments, redirects and a body that never ends.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from './attach';
import { readNavigationBody } from './navigationBody';
import { startTestChromium, type TestChromium } from './testing/chromium';

let server: Server;
let base: string;
let other: string;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let page: Page;
let open: ServerResponse[];
let closed: number;

const BIG = Buffer.alloc(700 * 1024, 7);

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x.invalid');
    const attachment = { 'content-disposition': 'attachment; filename="f"' };
    if (url.pathname === '/app') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>App</title><p>app</p>');
    } else if (url.pathname === '/text') {
      res.writeHead(200, { ...attachment, 'content-type': 'text/plain; charset=utf-8' }).end('hello ✓');
    } else if (url.pathname === '/big') {
      res.writeHead(200, { ...attachment, 'content-type': 'application/octet-stream' }).end(BIG);
    } else if (url.pathname === '/hop') {
      res.writeHead(302, { location: '/text' }).end();
    } else if (url.pathname === '/away') {
      res.writeHead(302, { location: `${other}/text` }).end();
    } else if (url.pathname === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Warning</title>');
    } else if (url.pathname === '/slow') {
      res.writeHead(200, { ...attachment, 'content-type': 'application/octet-stream' });
      res.write(Buffer.alloc(1024, 1));
      open.push(res);
      res.on('close', () => void (closed += 1));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };
  base = `http://files.test.localhost:${port}`;
  other = `http://other.test.localhost:${port}`;
  profileDir = mkdtempSync(join(tmpdir(), 'brief-navigation-body-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  open = [];
  closed = 0;
  page = (await browser.newPage()).page;
  await page.goto(`${base}/app`);
  return async () => {
    for (const res of open) res.destroy();
    await page.close().catch(() => undefined);
  };
});

const read = (path: string, o: { maxBytes?: number; signal?: AbortSignal; timeoutMs?: number } = {}) =>
  readNavigationBody(page, `${base}${path}`, {
    maxBytes: o.maxBytes ?? 1024 * 1024,
    signal: o.signal ?? new AbortController().signal,
    allowRedirect: (url) => url.origin === base,
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  });

/** The page keeps its document and its script runs. */
async function pageKept(): Promise<void> {
  expect(page.url()).toBe(`${base}/app`);
  expect(await page.evaluate('document.title')).toBe('App');
}

describe('readNavigationBody', () => {
  it('reads an attachment in memory, follows an allowed redirect, and keeps the page', async () => {
    const answer = await read('/hop');
    expect(answer).toMatchObject({ kind: 'body', status: 200, type: 'text/plain', attachment: true, truncated: false });
    expect(answer.kind === 'body' && answer.bytes.toString('utf8')).toBe('hello ✓');
    expect(answer.hops).toBe(2);
    await pageKept();
    // Chrome wrote no download into the profile.
    expect(readdirSync(profileDir).filter((name) => /download/i.test(name))).toEqual([]);
  });

  it('stops at the bound with truncated', async () => {
    const answer = await read('/big', { maxBytes: 300 * 1024 });
    expect(answer).toMatchObject({ kind: 'body', truncated: true });
    expect(answer.kind === 'body' && answer.bytes.length).toBe(300 * 1024);
    const whole = await read('/big', { maxBytes: BIG.length });
    expect(whole).toMatchObject({ kind: 'body', truncated: false });
    expect(whole.kind === 'body' && whole.bytes.equals(BIG)).toBe(true);
    await pageKept();
  });

  it('stops at a redirect that the caller does not allow, before Chrome follows it', async () => {
    const answer = await read('/away');
    expect(answer).toMatchObject({ kind: 'redirect', status: 302 });
    expect(answer.kind === 'redirect' && answer.to.origin).toBe(other);
    await pageKept();
  });

  it('gives a page that is not an attachment as an answer without attachment, and keeps the page', async () => {
    const answer = await read('/page');
    expect(answer).toMatchObject({ kind: 'body', status: 200, type: 'text/html', attachment: false });
    await pageKept();
  });

  it('stops at the signal while the body arrives, and cancels the transfer', async () => {
    const controller = new AbortController();
    const reading = read('/slow', { signal: controller.signal });
    await expect.poll(() => open.length).toBe(1);
    controller.abort();
    await expect(reading).rejects.toThrow();
    await expect.poll(() => closed).toBe(1);
    await pageKept();
    await expect(read('/text', { signal: controller.signal })).rejects.toThrow();
  });

  it('stops at the time limit', async () => {
    await expect(read('/slow', { timeoutMs: 1_000 })).rejects.toMatchObject({ name: 'NavigationBodyTimeoutError' });
    await pageKept();
  });
});

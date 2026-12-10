import { request } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BROWSER_PROVIDERS } from '../../../../shared/web/browserSession';
import { attachBrowser } from '../attach';
import { PROVIDER_ORIGINS } from '../providerOrigins';
import { startTestChromium } from './chromium';
import { startFixturePageServer, type FixturePageServer } from './fixturePageServer';

/** One plain HTTP request to the server with the Host header of `origin`, as a browser sends it. */
function get(
  server: FixturePageServer,
  origin: string,
  path: string,
  method = 'GET',
): Promise<{ status: number; body: string; type: string | undefined }> {
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: server.address().address, port: Number(url.port), path, method, headers: { host: url.host } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, type: res.headers['content-type'] }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-fixture-pages-'));
  mkdirSync(join(root, 'google', 'mail'), { recursive: true });
  mkdirSync(join(root, 'google', 'signin'), { recursive: true });
  writeFileSync(join(root, 'google', 'mail', 'index.html'), '<title>mail</title><p>google mail</p>');
  writeFileSync(join(root, 'google', 'signin', 'index.html'), '<title>signin</title>');
  writeFileSync(join(root, 'secret.txt'), 'outside');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('startFixturePageServer', () => {
  let server: FixturePageServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('gives each provider loopback origins with its own host', async () => {
    server = await startFixturePageServer(root);
    for (const provider of BROWSER_PROVIDERS) {
      const origins = server.origins(provider);
      for (const origin of [origins.signIn, ...Object.values(origins.app)]) {
        const url = new URL(origin);
        expect(url.protocol).toBe('http:');
        expect(url.hostname.endsWith('.localhost')).toBe(true);
        expect(origins.siteDataDomains.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`))).toBe(true);
      }
    }
    // The same app names as the real origins, so a collector reads `origins.app.<name>` in both modes.
    for (const provider of BROWSER_PROVIDERS)
      expect(Object.keys(server.origins(provider).app).sort()).toEqual(
        Object.keys(PROVIDER_ORIGINS[provider].app).sort(),
      );
    expect(server.origins('google').siteDataDomains).not.toEqual(server.origins('slack').siteDataDomains);
  });

  it('serves the page of the host and records each request path and method', async () => {
    server = await startFixturePageServer(root);
    const mail = server.origins('google').app.mail!;
    const page = await get(server, mail, '/');
    expect(page.status).toBe(200);
    expect(page.body).toContain('google mail');
    expect(page.type).toMatch(/^text\/html/);
    expect((await get(server, server.origins('google').signIn, '/', 'POST')).status).toBe(200);
    expect((await get(server, mail, '/missing.html')).status).toBe(404);
    expect(server.requests()).toEqual([
      { provider: 'google', app: 'mail', method: 'GET', path: '/' },
      { provider: 'google', app: 'signin', method: 'POST', path: '/' },
      { provider: 'google', app: 'mail', method: 'GET', path: '/missing.html' },
    ]);
  });

  it('serves nothing outside the folder of the host', async () => {
    server = await startFixturePageServer(root);
    const mail = server.origins('google').app.mail!;
    expect((await get(server, mail, '/../../secret.txt')).status).toBe(404);
    expect((await get(server, mail, '/%2e%2e/%2e%2e/secret.txt')).status).toBe(404);
  });

  it('answers a route before the static files', async () => {
    server = await startFixturePageServer(root, {
      route: (req) =>
        req.path === '/api/list' ? { status: 200, type: 'application/json', body: '{"items":[]}' } : undefined,
    });
    const reply = await get(server, server.origins('google').app.mail!, '/api/list');
    expect(reply).toEqual({ status: 200, body: '{"items":[]}', type: 'application/json' });
  });

  it('refuses a host that is not a loopback address', async () => {
    await expect(startFixturePageServer(root, { host: '0.0.0.0' })).rejects.toThrow(/loopback/);
    await expect(startFixturePageServer(root, { host: '192.168.1.10' })).rejects.toThrow(/loopback/);
    await expect(startFixturePageServer(root, { host: '::' })).rejects.toThrow(/loopback/);
  });

  it('listens on 127.0.0.1 only', async () => {
    server = await startFixturePageServer(root);
    expect(server.address()).toEqual({ address: '127.0.0.1', port: expect.any(Number) });
  });
});

describe.skipIf(process.platform === 'win32')('the fixture origins in the test Chromium', () => {
  it('loads a provider page from its .localhost origin', async () => {
    const server = await startFixturePageServer(root);
    const profileDir = mkdtempSync(join(tmpdir(), 'brief-fixture-chromium-'));
    const chromium = await startTestChromium({ profileDir });
    try {
      const browser = await attachBrowser(chromium.endpoint);
      const { page } = await browser.newPage();
      await page.goto(`${server.origins('google').app.mail!}/`);
      expect(await page.textContent('p')).toBe('google mail');
      await browser.close();
    } finally {
      await chromium.stop();
      await server.close();
      rmSync(profileDir, { recursive: true, force: true });
    }
  }, 60_000);
});

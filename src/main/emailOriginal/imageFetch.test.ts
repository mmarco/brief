/** One remote email image download (native-email-rendering D3) against a local server. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  EMAIL_IMAGE_MAX_BYTES,
  EMAIL_IMAGE_USER_AGENT,
  fetchEmailImage,
  isPrivateAddress,
  sniffImageType,
} from './imageFetch';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
let server: Server;
let origin: string;
const seen: Array<{
  url: string;
  cookie: string | undefined;
  referer: string | undefined;
  agent?: string | undefined;
}> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({
      url: req.url ?? '',
      cookie: req.headers.cookie,
      referer: req.headers.referer,
      agent: req.headers['user-agent'],
    });
    switch (req.url) {
      case '/logo.png':
        res.writeHead(200, { 'content-type': 'text/plain' }).end(PNG);
        return;
      case '/huge.png':
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(Buffer.concat([PNG, Buffer.alloc(EMAIL_IMAGE_MAX_BYTES)]));
        return;
      case '/page.html':
        res.writeHead(200, { 'content-type': 'image/png' }).end('<html><body>not an image</body></html>');
        return;
      case '/forbidden.png':
        res.writeHead(403).end();
        return;
      case '/hop1':
        res.writeHead(302, { location: '/logo.png' }).end();
        return;
      case '/loop':
        res.writeHead(302, { location: '/loop' }).end();
        return;
      case '/to-loopback':
        res.writeHead(302, { location: 'http://127.0.0.1:1/secret' }).end();
        return;
      case '/to-file':
        res.writeHead(302, { location: 'file:///etc/passwd' }).end();
        return;
      case '/slow.png':
        setTimeout(() => res.writeHead(200).end(PNG), 5_000);
        return;
      default:
        res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const get = (path: string, signal = new AbortController().signal) =>
  fetchEmailImage(fetch, origin + path, signal, { allowOrigin: origin });

it('stores a PNG by its bytes, whatever the server says, with no cookie or referrer', async () => {
  expect(await get('/logo.png')).toEqual({ bytes: PNG, contentType: 'image/png' });
  const request = seen.find((s) => s.url === '/logo.png')!;
  expect(request.cookie).toBeUndefined();
  expect(request.referer).toBeUndefined();
  expect(request.agent).toBe(EMAIL_IMAGE_USER_AGENT);
  expect(request.agent).not.toMatch(/Electron|Brief/i);
});

it('refuses loopback, private, link-local and local names, directly and through a redirect', async () => {
  const signal = new AbortController().signal;
  for (const url of [
    'http://127.0.0.1:11434/api/tags',
    'http://localhost:8080/x.png',
    'http://192.168.1.1/logo.png',
    'http://10.0.0.5/a.png',
    'http://172.20.1.1/a.png',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/a.png',
    'http://[::1]/a.png',
    'http://[fd00::1]/a.png',
    'http://[fe80::1]/a.png',
    'http://[::ffff:192.168.0.1]/a.png',
    'http://printer.local/a.png',
    'http://0.0.0.0/a.png',
  ]) {
    expect(isPrivateAddress(url)).toBe(true);
    expect(await fetchEmailImage(fetch, url, signal)).toBeNull();
  }
  expect(isPrivateAddress('https://info.example.org/logo.png')).toBe(false);
  expect(isPrivateAddress('https://8.8.8.8/x.png')).toBe(false);
  expect(await get('/to-loopback')).toBeNull();
  expect(seen.some((s) => s.url === '/secret')).toBe(false);
});

it('follows a redirect and refuses a loop or a non-http target', async () => {
  expect(await get('/hop1')).toMatchObject({ contentType: 'image/png' });
  expect(await get('/loop')).toBeNull();
  expect(seen.filter((s) => s.url === '/loop')).toHaveLength(4);
  expect(await get('/to-file')).toBeNull();
});

it('returns null for over 5 MB, HTML bytes and a 403', async () => {
  expect(await get('/huge.png')).toBeNull();
  expect(await get('/page.html')).toBeNull();
  expect(await get('/forbidden.png')).toBeNull();
});

it('stops when its signal aborts', async () => {
  const controller = new AbortController();
  const pending = get('/slow.png', controller.signal);
  controller.abort();
  expect(await pending).toBeNull();
});

it('recognizes the image types the frame can decode', () => {
  expect(sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
  expect(sniffImageType(Buffer.from('GIF89a....'))).toBe('image/gif');
  expect(sniffImageType(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
  expect(sniffImageType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(
    'image/svg+xml',
  );
  expect(sniffImageType(Buffer.from('<html><svg></svg></html>'))).toBeNull();
});

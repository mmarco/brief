/**
 * Link trimming never makes a network request (CLAUDE.md "Tracking links are
 * trimmed on the way out": unwrapping is string parsing; a destination is never
 * opened or resolved). Every network entry point is replaced before linkTrim
 * loads, and the full rule set runs over each wrapper shape it knows.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const calls: string[] = [];
const record =
  (name: string) =>
  (...args: unknown[]): never => {
    calls.push(`${name}(${String(args[0])})`);
    throw new Error(`network call ${name}`);
  };
vi.mock('node:net', () => ({
  connect: record('net.connect'),
  createConnection: record('net.createConnection'),
  Socket: record('net.Socket'),
}));
vi.mock('node:dns', () => ({
  lookup: record('dns.lookup'),
  resolve: record('dns.resolve'),
  promises: { lookup: record('dns.promises.lookup') },
}));
vi.mock('node:https', () => ({ request: record('https.request'), get: record('https.get') }));
vi.mock('node:http', () => ({ request: record('http.request'), get: record('http.get') }));

const WRAPPED = [
  'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fapp.example.com%2Fchat&data=05%7C02%7Cx%40example.test&reserved=0',
  'https://protect-us.mimecast.com/s/abc?u=https%3A%2F%2Fexample.com%2Fdoc',
  'https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fa&sa=D&usg=xyz',
  'https://urldefense.com/v3/__https://example.com/report__;!!ABC$',
  `https://e.e.mail.example.com/c2/1946:${'a'.repeat(700)}`,
  // Three nested wrappers, the hop limit.
  'https://www.google.com/url?q=' +
    encodeURIComponent('https://protect-us.mimecast.com/s/x?u=' + encodeURIComponent('https://example.com/deep')),
];

describe('link trimming is offline', () => {
  const realFetch = globalThis.fetch;
  beforeAll(() => {
    globalThis.fetch = record('fetch') as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it('runs every rule over every wrapper shape without a network call', async () => {
    const { trimLinks, unwrapUrl } = await import('./linkTrim');
    for (const url of WRAPPED) {
      unwrapUrl(url);
      trimLinks(`See [the doc](${url}) and ${url} here.`);
    }
    expect(calls).toEqual([]);
  });

  it('imports no network module', () => {
    const source = readFileSync(fileURLToPath(new URL('./linkTrim.ts', import.meta.url)), 'utf8');
    const imports = [...source.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const spec of imports) expect(spec).not.toMatch(/^(node:)?(net|dns|http|https|tls|undici)$/);
    expect(source).not.toMatch(/\bfetch\s*\(/);
  });
});

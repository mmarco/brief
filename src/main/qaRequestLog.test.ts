import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countingFetch } from './qaRequestLog';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('countingFetch', () => {
  it('records only time, source, host, method and status, never the path or query', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-req-'));
    dirs.push(dir);
    const log = join(dir, 'requests.log');
    const base = vi.fn(async () => new Response('{}'));
    const f = countingFetch('google-calendar', base as unknown as typeof fetch, {
      BRIEF_DEV_PROJECT_DIR: '/x',
      BRIEF_QA_REQUEST_LOG: log,
    });
    await f('https://www.googleapis.com/calendar/v3/calendars/someone%40example.com/events?syncToken=abc');
    const text = readFileSync(log, 'utf8');
    expect(text).toMatch(/^\d+ google-calendar www\.googleapis\.com GET 200\n$/);
    expect(text).not.toContain('example');
    expect(text).not.toContain('syncToken');
    expect(base).toHaveBeenCalledOnce();
  });

  it('is the plain fetch outside a dev launch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-req-'));
    dirs.push(dir);
    const base = vi.fn() as unknown as typeof fetch;
    expect(countingFetch('google-contacts', base, { BRIEF_QA_REQUEST_LOG: join(dir, 'r.log') })).toBe(base);
    expect(countingFetch('google-contacts', base, { BRIEF_DEV_PROJECT_DIR: '/x' })).toBe(base);
    expect(existsSync(join(dir, 'r.log'))).toBe(false);
  });

  it('logs a Request object by host and method and an unparsable URL as unknown, and still sends both', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-req-'));
    dirs.push(dir);
    const log = join(dir, 'requests.log');
    const base = vi.fn(async () => new Response('{}'));
    const f = countingFetch('google-contacts', base as unknown as typeof fetch, {
      BRIEF_DEV_PROJECT_DIR: '/x',
      BRIEF_QA_REQUEST_LOG: log,
    });
    await f(new Request('https://people.googleapis.com/v1/people/me/connections?pageToken=secret'));
    await f('not a url');
    const lines = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ').slice(1).join(' '));
    expect(lines).toEqual(['google-contacts people.googleapis.com GET 200', 'google-contacts unknown GET 200']);
    expect(base).toHaveBeenCalledTimes(2);
  });

  // Value: protects=a real-account check can count non-GET requests and 429 replies without logging a URL
  // (add-microsoft-outlook-mail 12.3); fails_when=the method or status is missing, a method other than a plain token
  // is written verbatim, or a failed request goes unlogged or stops failing; why_new=method and status counts; seam=base
  it('logs the method from init or Request, a 429 status, and a failed request as failed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-req-'));
    dirs.push(dir);
    const log = join(dir, 'requests.log');
    const replies = [new Response('', { status: 429 }), new Response('{}'), new Response('', { status: 405 })];
    const base = vi.fn(async (input: string | URL | Request) => {
      if (String(input instanceof Request ? input.url : input).includes('/down')) throw new TypeError('fetch failed');
      return replies.shift()!;
    });
    const f = countingFetch('outlook-mail', base as unknown as typeof fetch, {
      BRIEF_DEV_PROJECT_DIR: '/x',
      BRIEF_QA_REQUEST_LOG: log,
    });
    await f("https://graph.microsoft.com/v1.0/me/messages?$filter=from/emailAddress/address eq 'a@b.c'");
    await f(new Request('https://graph.microsoft.com/v1.0/me/sendMail', { method: 'POST', body: '{}' }));
    await f('https://graph.microsoft.com/v1.0/me', { method: 'delete me' });
    await expect(f('https://graph.microsoft.com/down')).rejects.toThrow('fetch failed');
    const text = readFileSync(log, 'utf8');
    expect(
      text
        .trim()
        .split('\n')
        .map((line) => line.split(' ').slice(1).join(' ')),
    ).toEqual([
      'outlook-mail graph.microsoft.com GET 429',
      'outlook-mail graph.microsoft.com POST 200',
      'outlook-mail graph.microsoft.com OTHER 405',
      'outlook-mail graph.microsoft.com GET failed',
    ]);
    expect(text).not.toContain('a@b.c');
    expect(text).not.toContain('sendMail');
  });

  it('never fails a request when the log cannot be written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-req-'));
    dirs.push(dir);
    const base = vi.fn(async () => new Response('ok'));
    const f = countingFetch('gmail', base as unknown as typeof fetch, {
      BRIEF_DEV_PROJECT_DIR: '/x',
      BRIEF_QA_REQUEST_LOG: join(dir, 'missing', 'r.log'),
    });
    await expect(f('https://gmail.googleapis.com/')).resolves.toBeInstanceOf(Response);
  });
});

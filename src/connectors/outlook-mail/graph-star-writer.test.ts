/**
 * Outlook's exact-message star writer (complete-uat-ws03-chat-threads-stars D7, task 5.1): one flag PATCH behind its
 * own guard, success only on a confirming response, fixed failure codes.
 */
import { describe, expect, it } from 'vitest';
import { GraphStarWriter, isAllowedGraphStarWrite } from './graph-star-writer';
import { createOutlookFixture } from './test-fixtures';

const ROOT = 'https://graph.microsoft.com/v1.0';
const FLAGGED = '{"flag":{"flagStatus":"flagged"}}';
const NOT_FLAGGED = '{"flag":{"flagStatus":"notFlagged"}}';
const target = (nativeMessageId: string) => ({ nativeMessageId });
const signal = () => new AbortController().signal;

interface Seen {
  method: string;
  url: string;
  body: unknown;
  auth: string | null;
  prefer: string | null;
  contentType: string | null;
}
function recording(answer: (seen: Seen, n: number) => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const one: Seen = {
      method: init?.method ?? 'GET',
      url: String(input),
      body: init?.body,
      auth: headers.get('authorization'),
      prefer: headers.get('prefer'),
      contentType: headers.get('content-type'),
    };
    seen.push(one);
    return answer(one, seen.length);
  };
  return { seen, fetchImpl };
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const flagged = (status: 'flagged' | 'notFlagged' | 'complete', id = 'AAMkAGI2=') =>
  json(200, { id, flag: { flagStatus: status } });

describe('isAllowedGraphStarWrite', () => {
  it('allows only PATCH /v1.0/me/messages/{id} with body {flag:{flagStatus}}', () => {
    expect(isAllowedGraphStarWrite('PATCH', `${ROOT}/me/messages/AAMkAGI2-_+=`, FLAGGED)).toBe(true);
    expect(isAllowedGraphStarWrite('patch', `${ROOT}/me/messages/AAMkAGI2`, NOT_FLAGGED)).toBe(true);
  });

  it('refuses any other method, path, query or body key', () => {
    const url = `${ROOT}/me/messages/AAMkAGI2`;
    for (const method of ['GET', 'POST', 'PUT', 'DELETE', undefined])
      expect(isAllowedGraphStarWrite(method, url, FLAGGED)).toBe(false);
    for (const bad of [
      `${ROOT}/me/messages`,
      `${ROOT}/me/messages/AAMkAGI2/send`,
      `${ROOT}/me/messages/AAMkAGI2/attachments`,
      `${ROOT}/me/messages/AAMkAGI2?$select=flag`,
      `${ROOT}/me/messages/AAMkAGI2#x`,
      `${ROOT}/me/messages/AA%2FMk`,
      `${ROOT}/me/messages/..`,
      `${ROOT}/me/messages//AAMk`,
      `${ROOT}/me/mailFolders/inbox`,
      `${ROOT}/users/someone/messages/AAMkAGI2`,
      'https://graph.microsoft.com/beta/me/messages/AAMkAGI2',
      'https://graph.microsoft.com:8443/v1.0/me/messages/AAMkAGI2',
      'https://user:pw@graph.microsoft.com/v1.0/me/messages/AAMkAGI2',
      'http://graph.microsoft.com/v1.0/me/messages/AAMkAGI2',
      'https://graph.example.com/v1.0/me/messages/AAMkAGI2',
      'not a url',
    ])
      expect(isAllowedGraphStarWrite('PATCH', bad, FLAGGED)).toBe(false);
    for (const body of [
      '{"flag":{"flagStatus":"complete"}}',
      '{"flag":{"flagStatus":"flagged","dueDateTime":null}}',
      '{"flag":{"flagStatus":"flagged"},"subject":"x"}',
      '{"isRead":true}',
      '{"flag": {"flagStatus": "flagged"}}',
      { flag: { flagStatus: 'flagged' } },
      '',
      null,
      undefined,
    ])
      expect(isAllowedGraphStarWrite('PATCH', url, body)).toBe(false);
  });
});

describe('GraphStarWriter', () => {
  it('sends one exact PATCH with the token in the header only and Graph’s immutable ids', async () => {
    const { seen, fetchImpl } = recording(() => flagged('flagged'));
    const writer = new GraphStarWriter({ accessToken: async () => 'tok', fetchImpl });
    await expect(writer.write(target('AAMkAGI2='), true, signal())).resolves.toEqual({ ok: true });
    expect(seen).toEqual([
      {
        method: 'PATCH',
        url: `${ROOT}/me/messages/AAMkAGI2=`,
        body: FLAGGED,
        auth: 'Bearer tok',
        prefer: 'IdType="ImmutableId"',
        contentType: 'application/json',
      },
    ]);
    const { seen: unstar, fetchImpl: f2 } = recording(() => flagged('notFlagged'));
    await new GraphStarWriter({ accessToken: async () => 'tok', fetchImpl: f2 }).write(
      target('AAMkAGI2='),
      false,
      signal(),
    );
    expect(unstar[0]!.body).toBe(NOT_FLAGGED);
    expect(`${seen[0]!.url} ${String(seen[0]!.body)}`).not.toContain('tok');
  });

  it('refuses an id the guard cannot hold before any request', async () => {
    let asked = 0;
    const { seen, fetchImpl } = recording(() => flagged('flagged'));
    const writer = new GraphStarWriter({
      accessToken: async () => {
        asked++;
        return 'tok';
      },
      fetchImpl,
    });
    for (const id of ['', 'a/b', '../x', 'a?b', 'a b', 'x'.repeat(2000)])
      await expect(writer.write(target(id), true, signal())).resolves.toEqual({ ok: false, failure: 'refused' });
    expect(seen).toEqual([]);
    expect(asked).toBe(0);
  });

  it('success requires the response flagStatus to match', async () => {
    for (const [starred, answer] of [
      [true, flagged('notFlagged')],
      [true, flagged('complete')],
      [false, flagged('flagged')],
      [true, json(200, { id: 'AAMkAGI2=' })],
      [true, new Response('not json', { status: 200 })],
      [true, new Response(null, { status: 204 })],
    ] as const) {
      const { fetchImpl } = recording(() => answer.clone());
      await expect(
        new GraphStarWriter({ accessToken: async () => 'tok', fetchImpl }).write(
          target('AAMkAGI2='),
          starred,
          signal(),
        ),
      ).resolves.toEqual({ ok: false, failure: 'refused' });
    }
    // The response must name the message written.
    const { fetchImpl } = recording(() => flagged('flagged', 'AAMkOTHER'));
    await expect(
      new GraphStarWriter({ accessToken: async () => 'tok', fetchImpl }).write(target('AAMkAGI2='), true, signal()),
    ).resolves.toEqual({ ok: false, failure: 'refused' });
  });

  it('maps 404→gone, 401/403→consent, network/5xx/429→network', async () => {
    // [answer, failure, requests]: one request each, except a 401, which renews the token and tries once more.
    const cases: Array<[() => Response | Promise<Response>, string, number]> = [
      [() => json(404, { error: { code: 'ErrorItemNotFound' } }), 'gone', 1],
      [() => json(401, { error: { code: 'InvalidAuthenticationToken' } }), 'consent', 2],
      [() => json(403, { error: { code: 'ErrorAccessDenied' } }), 'consent', 1],
      [() => json(500, { error: { code: 'InternalServerError' } }), 'network', 1],
      [() => json(503, { error: { code: 'ServiceUnavailable' } }), 'network', 1],
      [() => json(429, { error: { code: 'TooManyRequests' } }), 'network', 1],
      [() => Promise.reject(new TypeError('fetch failed')), 'network', 1],
      [() => json(400, { error: { code: 'ErrorInvalidRequest' } }), 'refused', 1],
    ];
    for (const [answer, failure, requests] of cases) {
      const { seen, fetchImpl } = recording(answer);
      await expect(
        new GraphStarWriter({ accessToken: async () => 'tok', fetchImpl }).write(target('AAMkAGI2='), true, signal()),
      ).resolves.toEqual({ ok: false, failure });
      expect(seen.length).toBe(requests);
    }
  });

  it('a 401 renews the token once and sends the same flag again', async () => {
    const tokens: Array<boolean | undefined> = [];
    const { seen, fetchImpl } = recording((_s, n) =>
      n === 1 ? json(401, { error: { code: 'InvalidAuthenticationToken' } }) : flagged('flagged'),
    );
    const writer = new GraphStarWriter({
      accessToken: async (forceRefresh?: boolean) => {
        tokens.push(forceRefresh);
        return forceRefresh ? 'fresh' : 'stale';
      },
      fetchImpl,
    });
    await expect(writer.write(target('AAMkAGI2='), true, signal())).resolves.toEqual({ ok: true });
    expect(tokens).toEqual([undefined, true]);
    expect(seen.map((s) => [s.auth, s.body])).toEqual([
      ['Bearer stale', FLAGGED],
      ['Bearer fresh', FLAGGED],
    ]);
  });

  it('a token that cannot be had is the failure the host names, network by default', async () => {
    const { seen, fetchImpl } = recording(() => flagged('flagged'));
    const failing = async (): Promise<string> => {
      throw new Error('no_tokens_found');
    };
    await expect(
      new GraphStarWriter({ accessToken: failing, fetchImpl }).write(target('AAMkAGI2='), true, signal()),
    ).resolves.toEqual({ ok: false, failure: 'network' });
    await expect(
      new GraphStarWriter({ accessToken: failing, fetchImpl, tokenFailure: () => 'consent' }).write(
        target('AAMkAGI2='),
        true,
        signal(),
      ),
    ).resolves.toEqual({ ok: false, failure: 'consent' });
    expect(seen).toEqual([]);
  });

  it('an aborted write rejects, so the caller records it as removing', async () => {
    const abort = new AbortController();
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
        ),
      );
    const pending = new GraphStarWriter({ accessToken: async () => 'tok', fetchImpl }).write(
      target('AAMkAGI2='),
      true,
      abort.signal,
    );
    abort.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(
      new GraphStarWriter({ accessToken: async () => 'tok', fetchImpl }).write(target('AAMkAGI2='), true, abort.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('flags and unflags a message of the Outlook fixture, which the next read sees', async () => {
    const fixture = createOutlookFixture();
    const writer = new GraphStarWriter({
      accessToken: async () => 'fixture-at:fixture-user@outlook.com',
      fetchImpl: fixture.fetchImpl,
    });
    await expect(writer.write(target('fx-p-in-2'), true, signal())).resolves.toEqual({ ok: true });
    expect(fixture.stars.flagOf('fx-p-in-2')).toBe('flagged');
    await expect(writer.write(target('fx-p-in-2'), false, signal())).resolves.toEqual({ ok: true });
    expect(fixture.stars.flagOf('fx-p-in-2')).toBe('notFlagged');
    expect(fixture.stars.writes).toEqual(['flagged fx-p-in-2', 'notFlagged fx-p-in-2']);
    await expect(writer.write(target('fx-missing'), true, signal())).resolves.toEqual({ ok: false, failure: 'gone' });
  });
});

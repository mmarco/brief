import { describe, it, expect } from 'vitest';
import { GogGmailClient, GmailHistoryExpiredError } from './gog-client';
import { fixtureTokens } from './test-fixtures';
function client(responses: unknown[]) {
  const calls: string[][] = [];
  const c = new GogGmailClient({
    binaryPath: '/unused',
    gogHome: '/tmp/fixture',
    credentials: { clientId: 'x', clientSecret: 'y' },
    tokens: fixtureTokens(),
    spawnFn: async (args) => {
      calls.push([...args]);
      return { code: 0, stderr: '', stdout: JSON.stringify(responses.shift()) };
    },
  });
  return { c, calls };
}
describe('strict source acquisition', () => {
  it('uses bounded Discovery list pages and the returned token without curated normalization', async () => {
    const { c, calls } = client([{ messages: [{ id: 'abc' }], nextPageToken: 'next' }, { resultSizeEstimate: 0 }]);
    expect(await c.listSourceMessages('q')).toEqual({ ids: ['abc'], nextPageToken: 'next' });
    expect(await c.listSourceMessages('q', 'next')).toEqual({ ids: [] });
    expect(calls[0]!.slice(0, 5)).toEqual(['api', 'call', 'gmail', 'v1', 'users.messages.list']);
    expect(JSON.parse(calls[1]![6]!)).toEqual({ userId: 'me', q: 'q', maxResults: 25, pageToken: 'next' });
  });
  it('fails malformed list entries and mismatched resources instead of dropping or relabeling', async () => {
    const { c } = client([{ messages: [{}] }, { id: 'wrong', payload: {} }]);
    await expect(c.listSourceMessages('q')).rejects.toThrow('invalid-gmail-id');
    await expect(c.getSourceMessage('abc')).rejects.toThrow('gmail-message-id-mismatch');
  });
  it('includes relabels/deletions/additions and retains opaque large history IDs', async () => {
    const watermark = '90071992547409939999';
    const { c, calls } = client([
      {
        historyId: watermark,
        nextPageToken: 'p2',
        history: [
          {
            id: '1',
            messagesAdded: [{ message: { id: 'a' } }],
            messagesDeleted: [{ message: { id: 'b' } }],
            labelsAdded: [{ message: { id: 'c' } }],
            labelsRemoved: [{ message: { id: 'a' } }],
          },
        ],
      },
    ]);
    expect(await c.sourceHistory('123')).toEqual({ historyId: watermark, nextPageToken: 'p2', ids: ['a', 'b', 'c'] });
    expect(calls[0]!.join(' ')).not.toContain('historyTypes');
  });
  it('downloads to a chosen file without inline output or file-size flags', async () => {
    const { c, calls } = client([{ path: '/tmp/file' }]);
    await c.downloadSourceAttachment('abc', 'attachment', '/tmp/file');
    expect(calls[0]!.slice(0, 6)).toEqual(['gmail', 'attachment', 'abc', 'attachment', '--out', '/tmp/file']);
    expect(calls[0]!.join(' ')).not.toMatch(/inline|max-bytes/);
  });
  it('rejects noisy JSON and redacts provider error bodies', async () => {
    for (const response of [
      { code: 0, stdout: 'banner\n{"id":"abc"}', stderr: '' },
      { code: 6, stdout: '', stderr: 'private sender content' },
    ]) {
      const c = new GogGmailClient({
        binaryPath: '/unused',
        gogHome: '/tmp/fixture',
        credentials: { clientId: 'x', clientSecret: 'y' },
        tokens: fixtureTokens(),
        spawnFn: async () => response,
      });
      await expect(c.getSourceMessage('abc')).rejects.not.toThrow('private sender content');
    }
  });
  it('maps exact history not-found to expired history', async () => {
    const c = new GogGmailClient({
      binaryPath: '/unused',
      gogHome: '/tmp/fixture',
      credentials: { clientId: 'x', clientSecret: 'y' },
      tokens: fixtureTokens(),
      spawnFn: async () => ({ code: 5, stdout: '', stderr: 'missing' }),
    });
    await expect(c.sourceHistory('1')).rejects.toBeInstanceOf(GmailHistoryExpiredError);
  });
});
it('coalesces concurrent refreshes and aborts a quota wait promptly', async () => {
  let refreshes = 0;
  const c = new GogGmailClient({
    binaryPath: '/unused',
    gogHome: '/unused',
    credentials: { clientId: 'c', clientSecret: 's' },
    tokens: { ...fixtureTokens(), expiresAtMs: 0 },
    fetchImpl: async () => {
      refreshes++;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ access_token: 'next', expires_in: 3600 }), { status: 200 });
    },
  });
  await Promise.all(Array.from({ length: 10 }, () => c.ensureFreshToken()));
  expect(refreshes).toBe(1);
  const abort = new AbortController();
  let attempts = 0;
  const waiting = new GogGmailClient({
    binaryPath: '/unused',
    gogHome: '/unused',
    credentials: { clientId: 'c', clientSecret: 's' },
    tokens: fixtureTokens(),
    signal: abort.signal,
    spawnFn: async () => {
      attempts++;
      return { code: 7, stdout: '', stderr: '' };
    },
    baseBackoffMs: 30000,
  });
  const start = Date.now();
  const result = waiting.listSourceMessages('q');
  setTimeout(() => abort.abort(new Error('cancelled')), 20);
  await expect(result).rejects.toThrow('cancelled');
  expect(attempts).toBe(1);
  expect(Date.now() - start).toBeLessThan(1000);
});
it('does not refresh again for a late 401 from the previous token', async () => {
  let refreshes = 0,
    calls = 0;
  const original = fixtureTokens();
  const c = new GogGmailClient({
    binaryPath: '/unused',
    gogHome: '/unused',
    credentials: { clientId: 'c', clientSecret: 's' },
    tokens: original,
    fetchImpl: async () => {
      refreshes++;
      return new Response(JSON.stringify({ access_token: 'next', expires_in: 3600 }), { status: 200 });
    },
    spawnFn: async (_args, env) => {
      if (env.GOG_ACCESS_TOKEN === original.accessToken) {
        await new Promise((r) => setTimeout(r, ++calls === 1 ? 1 : 30));
        return { code: 4, stdout: JSON.stringify({ error: { code: 401 } }), stderr: '' };
      }
      return { code: 0, stdout: JSON.stringify({ resultSizeEstimate: 0 }), stderr: '' };
    },
  });
  await Promise.all([c.listSourceMessages('a'), c.listSourceMessages('b')]);
  expect(refreshes).toBe(1);
});

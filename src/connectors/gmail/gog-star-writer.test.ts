import { describe, expect, it } from 'vitest';
import type { GmailTokens } from './auth.js';
import { gogArgsNeverCarryToken, type GogRunResult, type GogSpawnFn } from './gog-process.js';
import { GOG_STAR_COMMANDS, GogStarWriter, isAllowedGogStarCommand, STAR_WRITER_FLAGS } from './gog-star-writer.js';
import { GOG_WRITER_COMMANDS } from './gog-writer.js';
import { createGmailFixture, fixtureTokens } from './test-fixtures.js';

const tokens: GmailTokens = {
  accessToken: 'ya29.star-access',
  refreshToken: '1//star-refresh',
  expiresAtMs: Date.now() + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.modify',
};
const ID = '18c0ab12cd34ef56';
const target = { recordId: 'rec-1', accountId: 'acct-1', source: 'gmail' as const, nativeMessageId: ID };
const live = (): AbortSignal => new AbortController().signal;

interface SpawnCall {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
}
const ok = (body: unknown): GogRunResult => ({ stdout: JSON.stringify(body), stderr: '', code: 0 });
const labelled = (labelIds: string[], id = ID): GogRunResult => ok({ id, threadId: 't1', labelIds });

function recordingWriter(
  answer: (args: readonly string[]) => GogRunResult | Promise<GogRunResult> = (args) =>
    labelled(args.includes('--add') ? ['INBOX', 'STARRED'] : ['INBOX']),
  fetchImpl: typeof fetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify({ access_token: 'ya29.refreshed', expires_in: 3600, token_type: 'Bearer' }), {
        status: 200,
      }),
    )) as typeof fetch,
): { writer: GogStarWriter; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  const spawnFn: GogSpawnFn = async (args, env) => {
    calls.push({ args, env });
    return answer(args);
  };
  const writer = new GogStarWriter({
    credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
    tokens,
    binaryPath: '/nonexistent/gog',
    gogHome: '/nonexistent/gog-home',
    spawnFn,
    sleep: () => Promise.resolve(),
    fetchImpl,
  });
  return { writer, calls };
}

describe('GogStarWriter', () => {
  it('spawns exactly gmail messages modify <id> --add STARRED with --enable-commands-exact gmail.messages.modify', async () => {
    expect(GOG_STAR_COMMANDS).toEqual(['gmail.messages.modify']);
    // The star path shares no command with the draft writer.
    expect(GOG_STAR_COMMANDS.some((c) => (GOG_WRITER_COMMANDS as readonly string[]).includes(c))).toBe(false);
    expect(STAR_WRITER_FLAGS).toEqual(['--json', '--no-input', '--enable-commands-exact=gmail.messages.modify']);
    const { writer, calls } = recordingWriter();
    await expect(writer.write(target, true, live())).resolves.toEqual({ ok: true });
    await expect(writer.write(target, false, live())).resolves.toEqual({ ok: true });
    expect(calls.map((c) => c.args)).toEqual([
      ['gmail', 'messages', 'modify', ID, '--add', 'STARRED', ...STAR_WRITER_FLAGS],
      ['gmail', 'messages', 'modify', ID, '--remove', 'STARRED', ...STAR_WRITER_FLAGS],
    ]);
  });

  it('refuses any other label or command before spawning', async () => {
    for (const nativeMessageId of ['', '--add', '-x', 'a b', 'a,b', '../x', 'id\nSTARRED', 'x'.repeat(200)]) {
      const { writer, calls } = recordingWriter();
      await expect(writer.write({ ...target, nativeMessageId }, true, live())).resolves.toEqual({
        ok: false,
        failure: 'refused',
      });
      expect(calls).toHaveLength(0);
    }
    const allowed = (args: string[]): boolean => isAllowedGogStarCommand(args);
    expect(allowed(['gmail', 'messages', 'modify', ID, '--add', 'STARRED'])).toBe(true);
    expect(allowed(['gmail', 'messages', 'modify', ID, '--remove', 'STARRED'])).toBe(true);
    expect(allowed(['gmail', 'messages', 'modify', ID, '--add', 'IMPORTANT'])).toBe(false);
    expect(allowed(['gmail', 'messages', 'modify', ID, '--add', 'STARRED,INBOX'])).toBe(false);
    expect(allowed(['gmail', 'messages', 'modify', ID, '--remove', 'INBOX'])).toBe(false);
    expect(allowed(['gmail', 'messages', 'modify', ID, '--add', 'STARRED', '--remove', 'STARRED'])).toBe(false);
    expect(allowed(['gmail', 'messages', 'modify', ID, '--add=STARRED'])).toBe(false);
    expect(allowed(['gmail', 'messages', 'trash', ID])).toBe(false);
    expect(allowed(['gmail', 'drafts', 'send', ID])).toBe(false);
    expect(allowed(['gmail', 'messages', 'modify', '--add', 'STARRED', ID])).toBe(false);
  });

  it('token only in GOG_ACCESS_TOKEN', async () => {
    const { writer, calls } = recordingWriter();
    await writer.write(target, true, live());
    expect(calls[0]!.env.GOG_ACCESS_TOKEN).toBe(tokens.accessToken);
    expect(gogArgsNeverCarryToken(calls[0]!.args, tokens.accessToken)).toBe(true);
    // Nothing of Brief's own environment beyond the runner's minimal set.
    expect(Object.keys(calls[0]!.env).sort()).toEqual(
      [
        'GOG_ACCESS_TOKEN',
        'GOG_HOME',
        'HOME',
        'LANG',
        'NO_COLOR',
        'PATH',
        ...(process.env.TMPDIR ? ['TMPDIR'] : []),
      ].sort(),
    );
  });

  it('maps exits 4/6→consent, 5→gone, 8/network→network, mismatched labelIds→refused', async () => {
    const failure = async (answer: () => GogRunResult, fetchImpl?: typeof fetch) => {
      const { writer, calls } = recordingWriter(answer, fetchImpl);
      return { result: await writer.write(target, true, live()), spawns: calls.length };
    };
    const exit =
      (code: number, stdout = ''): (() => GogRunResult) =>
      () => ({ stdout, stderr: 'gog: failed', code });
    // auth_required: one refresh and one more try (the label write is idempotent), then consent.
    expect(await failure(exit(4))).toEqual({ result: { ok: false, failure: 'consent' }, spawns: 2 });
    expect(await failure(exit(6))).toEqual({ result: { ok: false, failure: 'consent' }, spawns: 1 });
    expect(await failure(exit(5))).toEqual({ result: { ok: false, failure: 'gone' }, spawns: 1 });
    // retryable and rate limits are never retried here: one write per choice.
    expect(await failure(exit(8))).toEqual({ result: { ok: false, failure: 'network' }, spawns: 1 });
    expect(await failure(exit(7))).toEqual({ result: { ok: false, failure: 'network' }, spawns: 1 });
    expect(
      await failure(
        exit(
          1,
          JSON.stringify({
            error: { code: 403, status: 'PERMISSION_DENIED', errors: [{ reason: 'userRateLimitExceeded' }] },
          }),
        ),
      ),
    ).toEqual({ result: { ok: false, failure: 'network' }, spawns: 1 });
    expect(
      await failure(exit(1, JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'no' } }))),
    ).toEqual({ result: { ok: false, failure: 'consent' }, spawns: 1 });
    expect(await failure(exit(1))).toEqual({ result: { ok: false, failure: 'refused' }, spawns: 1 });
    expect(await failure(() => labelled(['INBOX']))).toEqual({ result: { ok: false, failure: 'refused' }, spawns: 1 });
    expect(await failure(() => labelled(['INBOX', 'STARRED'], 'another'))).toEqual({
      result: { ok: false, failure: 'refused' },
      spawns: 1,
    });
    expect(await failure(() => ok({ id: ID }))).toEqual({ result: { ok: false, failure: 'refused' }, spawns: 1 });
    expect(await failure(() => ({ stdout: 'not json', stderr: '', code: 0 }))).toEqual({
      result: { ok: false, failure: 'refused' },
      spawns: 1,
    });
    expect(
      await failure(() => ({
        stdout: '',
        stderr: '',
        code: null,
        spawnError: Object.assign(new Error('x'), { code: 'ENOENT' }),
      })),
    ).toEqual({ result: { ok: false, failure: 'refused' }, spawns: 1 });
    // The token endpoint unreachable while refreshing an expired token: network, nothing spawned.
    let spawned = 0;
    const stale = new GogStarWriter({
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens: { ...tokens, expiresAtMs: 0 },
      binaryPath: '/nonexistent/gog',
      gogHome: '/nonexistent/gog-home',
      spawnFn: async () => {
        spawned += 1;
        return labelled(['STARRED']);
      },
      fetchImpl: (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch,
    });
    await expect(stale.write(target, true, live())).resolves.toEqual({ ok: false, failure: 'network' });
    expect(spawned).toBe(0);
    // A revoked grant (invalid_grant on refresh): consent.
    const revoked = new GogStarWriter({
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens: { ...tokens, expiresAtMs: 0 },
      binaryPath: '/nonexistent/gog',
      gogHome: '/nonexistent/gog-home',
      spawnFn: async () => labelled(['STARRED']),
      fetchImpl: (() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }))) as typeof fetch,
    });
    await expect(revoked.write(target, true, live())).resolves.toEqual({ ok: false, failure: 'consent' });
  });

  it('an aborted write ends as an abort, never a success', async () => {
    const abort = new AbortController();
    const { writer } = recordingWriter(async () => {
      abort.abort();
      return labelled(['INBOX', 'STARRED']);
    });
    await expect(writer.write(target, true, abort.signal)).rejects.toThrow();
  });

  it('round-trips against the in-process fixture: the next read carries STARRED', async () => {
    const fixture = createGmailFixture();
    const writer = new GogStarWriter({
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens: fixtureTokens(),
      binaryPath: '/fixture/gog',
      gogHome: '/fixture/home',
      spawnFn: fixture.spawnFn,
    });
    const fx = { ...target, nativeMessageId: 'fx000001' };
    await expect(writer.write(fx, true, live())).resolves.toEqual({ ok: true });
    expect(fixture.labelIdsOf('fx000001')).toEqual(['INBOX', 'STARRED']);
    await expect(writer.write(fx, false, live())).resolves.toEqual({ ok: true });
    expect(fixture.labelIdsOf('fx000001')).toEqual(['INBOX']);
    await expect(writer.write({ ...fx, nativeMessageId: 'fx999999' }, true, live())).resolves.toEqual({
      ok: false,
      failure: 'gone',
    });
    expect(fixture.starWrites()).toEqual(['add fx000001', 'remove fx000001', 'add fx999999']);
  });
});

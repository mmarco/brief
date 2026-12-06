import { gogFixtureSpawn } from '../../../tests/fixtures/helper-spawn';
/**
 * End-to-end against the REAL spawn path and the REAL fixture stub — no
 * injected spawnFn, no network, no OAuth, no Keychain. Mirrors
 * src/connectors/imessage/fixture-integration.test.ts, which exists for the
 * same reason: an in-process fake can drift from the process boundary it is
 * pretending to be (argv quoting, stdout/stderr split, exit codes), and that
 * drift only shows up in production.
 *
 * This is also the out-of-process half of the token-in-env rule: the stub
 * exits 64 if it ever finds the access token in its own argv.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GmailHistoryExpiredError, GogGmailClient, GogProcessError, GmailApiError } from './gog-client.js';
import {
  FIXTURE_LOSSY_DRAFT_ID,
  FIXTURE_LOSSY_MESSAGE_ID,
  FIXTURE_SELF_EMAIL,
  FIXTURE_WORK_EMAIL,
  createGmailFixture,
  type GmailFixtureComposeOutcome,
  fixtureSendCalls,
  fixtureTokens,
  fixtureWorkTokens,
} from './test-fixtures.js';
import { mapGmailSource } from './source-mapper.js';
import { type GogRunResult, type GogSpawnFn } from './gog-process.js';
import { GogGmailWriter, WRITER_FLAGS, type GmailDraftFields } from './gog-writer.js';
import { GogStarWriter } from './gog-star-writer.js';
import { headerValue } from './message.js';
import type { GmailTokens } from './auth.js';
import { importEmailHtml } from '../../shared/node/emailMarkup.js';

const STUB = resolve(process.cwd(), 'seeds', 'gog-fixture', 'gog-stub.sh');
const NOW = Date.parse('2026-09-10T12:00:00Z');
const CREDS = { clientId: 'c', clientSecret: 's' };

let stateDir: string;
beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'brief-gog-integration-'));
});
afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

/** A token endpoint that must never be reached in the happy path. */
function tokenEndpoint(): { fetchImpl: typeof fetch; calls: number } {
  const state = { calls: 0 };
  const fetchImpl = (async () => {
    state.calls += 1;
    return new Response(JSON.stringify({ access_token: 'refreshed', expires_in: 3599, scope: 's' }), { status: 200 });
  }) as typeof fetch;
  return {
    get calls() {
      return state.calls;
    },
    fetchImpl,
  };
}

function client(over: Partial<ConstructorParameters<typeof GogGmailClient>[0]> = {}): GogGmailClient {
  return new GogGmailClient({
    credentials: CREDS,
    tokens: fixtureTokens(NOW),
    binaryPath: STUB,
    spawnFn: gogFixtureSpawn,
    gogHome: stateDir,
    fetchImpl: tokenEndpoint().fetchImpl,
    nowMs: () => NOW,
    sleep: async () => {},
    ...over,
  });
}

/**
 * Stub knobs travel through $GOG_HOME/knobs.sh, not through this process's
 * environment. That is deliberate: GogGmailClient hands the child a minimal
 * env on purpose, so a test that set `process.env.GOG_STUB_*` would be
 * asserting against the very firewall it is meant to respect.
 */
function setKnobs(lines: string): void {
  writeFileSync(join(stateDir, 'knobs.sh'), lines);
}

describe('gog fixture stub, spawned for real', () => {
  it('getProfile round-trips through an actual child process', async () => {
    await expect(client().getProfile()).resolves.toMatchObject({
      emailAddress: 'fixture-user@gmail.com',
      historyId: '7442020',
    });
  });

  it('searchMessages returns FULL bodies — the regression this lane fixes', async () => {
    const page = await client().searchMessages({ q: 'after:2026/1/1 -in:spam -in:trash', max: 500 });
    expect(page.messages.map((m) => m.id)).toEqual(['fx000001', 'fx000002']);
    const html = page.messages[0]!.payload?.parts?.find((p) => p.mimeType === 'text/html');
    expect(Buffer.from(html!.body!.data!, 'base64url').toString('utf8')).toBe(
      '<div dir="ltr"><p>Can we move the Q3 launch sync to Thursday?</p>' +
        '<p>Two reasons:</p><ul><li>Design review runs long on Wednesday.</li>' +
        '<li>Priya is out until Thursday morning.</li></ul>' +
        '<p>If that does not work I can do Friday 9am instead.</p><p>\u2014 Anna</p></div>',
    );
  });

  it('the stub refuses (exit 64) if the token were ever passed in argv', async () => {
    // Drive the guard directly: the client never builds such an argv, so the
    // only way to prove the stub enforces it is to hand it one.
    const { createRequire } = await import('node:module');
    const { createFixtureSpawn } = createRequire(import.meta.url)('../../../tests/fixtures/helper-launch.cjs');
    const spawn = createFixtureSpawn({ kind: 'gog' });
    const code = await new Promise<number | null>((res) => {
      const child = spawn(STUB, ['gmail', 'raw', 'fx000001', '--access-token=tok-abc', '--json'], {
        env: { PATH: process.env.PATH ?? '', GOG_ACCESS_TOKEN: 'tok-abc', GOG_HOME: stateDir },
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      child.once('close', res);
    });
    expect(code).toBe(64);
  });

  it('401 → refresh once → retry, all the way across the process boundary', async () => {
    // An empty access token makes the child answer 401 the way Google would.
    // The refresh then supplies a real one and the retry succeeds — the
    // behavior gog cannot perform for itself, since it holds a static token.
    const ep = tokenEndpoint();
    const c = client({ tokens: { ...fixtureTokens(NOW), accessToken: '' }, fetchImpl: ep.fetchImpl });
    await expect(c.getProfile()).resolves.toMatchObject({ emailAddress: 'fixture-user@gmail.com' });
    expect(ep.calls).toBe(1);
  });

  it('history expiry crosses the process boundary as GmailHistoryExpiredError', async () => {
    await expect(client().listHistory('1')).rejects.toBeInstanceOf(GmailHistoryExpiredError);
    await expect(client().listHistory('7442010')).resolves.toMatchObject({ historyId: '7442020' });
  });

  it('a 429 from the real process is retried after a backoff and then succeeds', async () => {
    setKnobs('GOG_STUB_RATE_LIMIT_ONCE=search\n');
    const slept: number[] = [];
    const page = await client({
      sleep: async (ms) => {
        slept.push(ms);
      },
      baseBackoffMs: 1,
    }).searchMessages({
      q: 'after:2026/1/1',
      max: 500,
    });
    expect(page.messages).toHaveLength(2);
    expect(slept).toHaveLength(1);
  });

  it("a hard helper failure becomes GogProcessError carrying the child's stderr", async () => {
    setKnobs('GOG_STUB_FAIL=3\n');
    const err = await client()
      .getProfile()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GogProcessError);
    expect((err as GogProcessError).exitCode).toBe(3);
    expect((err as GogProcessError).stderr).toContain('stub failure injected');
  });

  it("non-JSON on the child's stdout is a typed error, not a crash", async () => {
    setKnobs('GOG_STUB_GARBAGE=1\n');
    const err = await client()
      .getProfile()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as Error).message).toContain('unparseable JSON');
  });

  it("does NOT forward the parent's environment to the child", async () => {
    // Proven by the knob channel: setting the knob on THIS process has no
    // effect, while the same knob in $GOG_HOME/knobs.sh does.
    const prev = process.env.GOG_STUB_FAIL;
    process.env.GOG_STUB_FAIL = '9';
    try {
      await expect(client().getProfile()).resolves.toMatchObject({ emailAddress: 'fixture-user@gmail.com' });
    } finally {
      if (prev === undefined) delete process.env.GOG_STUB_FAIL;
      else process.env.GOG_STUB_FAIL = prev;
    }
  });
});

it('source reads use actual spawned list pagination, raw MIME identities and disk output', async () => {
  const c = client();
  const first = await c.listSourceMessages('after:0');
  expect(first.ids).toEqual(['fx000001']);
  const second = await c.listSourceMessages('after:0', first.nextPageToken);
  expect(second.ids).toEqual(['fx000002']);
  expect(second.nextPageToken).toBeUndefined();
  const raw = await c.getSourceMessage(first.ids[0]!);
  expect(raw.payload.parts?.map((p) => p.partId)).toEqual(['0', '1']);
  const path = join(stateDir, 'attachment');
  await c.downloadSourceAttachment('fx000001', 'file-one', path);
  const { readFileSync } = await import('node:fs');
  expect(readFileSync(path, 'utf8')).toBe('<p>Fixture attachment body</p>');
});

it('preserves history continuation across spawned helper processes', async () => {
  setKnobs('GOG_STUB_HISTORY_PAGES=1\n');
  const c = client();
  const first = await c.sourceHistory('7442000');
  expect(first).toEqual({ ids: ['fx000001'], historyId: '7442020', nextPageToken: 'history-next' });
  expect(await c.sourceHistory('7442000', first.nextPageToken)).toEqual({ ids: ['fx000002'], historyId: '7442020' });
});

it('both fakes answer the second fixture mailbox by its token, with the same message (add-multiple-google-accounts)', async () => {
  const inProcess = createGmailFixture({ nowMs: () => NOW });
  const read = async (c: GogGmailClient) => {
    const profile = await c.getProfile();
    const list = await c.listSourceMessages('in:inbox');
    const message = mapGmailSource(await c.getSourceMessage('fw000001'), {
      selfEmail: profile.emailAddress,
      workDomains: [],
    });
    return {
      address: profile.emailAddress,
      ids: list.ids,
      subject: message.title,
      body: message.body,
      parties: message.participants.map((p) => [p.role, p.value]),
    };
  };
  const stub = await read(client({ tokens: fixtureWorkTokens(NOW) }));
  const fake = await read(client({ tokens: fixtureWorkTokens(NOW), spawnFn: inProcess.spawnFn }));
  expect(stub).toEqual(fake);
  expect(stub).toMatchObject({
    address: FIXTURE_WORK_EMAIL,
    ids: ['fw000001'],
    subject: 'Roadmap review',
    body: 'Roadmap review moved to Monday.\nBring the Q4 numbers.\n',
  });
  expect(stub.parties).toContainEqual(['cc', FIXTURE_SELF_EMAIL]);
  // The first mailbox is unchanged, and never serves the second one's message.
  await expect(client().getProfile()).resolves.toMatchObject({ emailAddress: FIXTURE_SELF_EMAIL });
  await expect(client().getSourceMessage('fw000001')).rejects.toThrow();
  await expect(client({ spawnFn: inProcess.spawnFn }).getSourceMessage('fw000001')).rejects.toThrow();
});

// ─── drafts (add-gmail-compose 3.2) ─────────────────────────────────────────
//
// The stub keeps the in-process fixture's draft model (test-fixtures.ts header;
// test-fixtures.drafts.test.ts). The second mailbox holds the same message in
// both fakes, so a sequence run there must observe the same thing from each.

describe('gog fixture stub drafts, spawned for real (add-gmail-compose)', () => {
  const ALLOW_WRITES = 'GOG_STUB_ALLOW_WRITES=1\n';
  const reply: GmailDraftFields = {
    to: ['anna@example.com'],
    cc: [],
    bcc: [],
    subject: 'Re: Q3 launch sync',
    body: 'Yes',
  };

  const stubSpawn = gogFixtureSpawn;
  const writer = (tokens: GmailTokens = fixtureTokens(NOW), spawnFn?: GogSpawnFn): GogGmailWriter =>
    new GogGmailWriter({
      credentials: CREDS,
      tokens,
      binaryPath: STUB,
      spawnFn: gogFixtureSpawn,
      gogHome: stateDir,
      fetchImpl: tokenEndpoint().fetchImpl,
      nowMs: () => NOW,
      sleep: async () => {},
      ...(spawnFn ? { spawnFn } : {}),
    });
  /** One raw gog argv through the stub, as the writer's runner would spawn it. */
  const gog = (args: string[], stdin?: string, token = fixtureTokens(NOW).accessToken): Promise<GogRunResult> =>
    stubSpawn(
      [...args, ...WRITER_FLAGS],
      { PATH: process.env.PATH ?? '', GOG_ACCESS_TOKEN: token, GOG_HOME: stateDir },
      undefined,
      stdin,
    );
  const draftOf = async (w: GogGmailWriter, id: string) => {
    const d = await w.getDraft(id);
    if (d === 'gone') throw new Error('draft missing');
    return d;
  };

  beforeEach(() => setKnobs(ALLOW_WRITES));

  it('spawned and in-process fakes preserve the same HTML and text draft parts', async () => {
    const fields: GmailDraftFields = {
      to: [],
      cc: [],
      bcc: [],
      subject: 'Rich fixture',
      body: 'Readable text',
      html: '<p><strong>Rich fixture</strong></p>',
      text: 'Readable text',
    };
    const inProcess = createGmailFixture({ nowMs: () => NOW });
    const roundTrip = async (w: GogGmailWriter) => {
      const created = await w.createDraft(fields);
      const draft = await w.getDraft(created.draftId);
      if (draft === 'gone') throw new Error('fixture draft vanished');
      return { to: draft.to, subject: draft.subject, text: draft.bodyText, html: draft.bodyHtml };
    };
    expect(await roundTrip(writer())).toEqual(await roundTrip(writer(fixtureTokens(NOW), inProcess.spawnFn)));
  });

  it('reply → update → send lands a SENT message in history and the draft is gone', async () => {
    const w = writer();
    const c = client();
    const created = await w.replyDraft('fx000001', reply);
    expect(created.draftId).toMatch(/^r\d+$/);
    expect(created.messageId).toMatch(/^fxd/);
    expect(created.threadId).toBe('fx000001');

    const updated = await w.updateDraft(created.draftId, { ...reply, body: 'Yes, Thursday' });
    expect(updated.draftId).toBe(created.draftId);
    expect(updated.messageId).not.toBe(created.messageId);
    expect(updated.threadId).toBe('fx000001');

    const draft = await draftOf(w, created.draftId);
    expect(draft.bodyText).toBe('Yes, Thursday');
    expect(draft.to).toEqual(['anna@example.com']);
    expect(draft.subject).toBe('Re: Q3 launch sync');
    expect((await c.batchGetMessages([created.messageId])).get(created.messageId)).toBe('not-found');

    const before = (await c.getProfile()).historyId;
    const sent = await w.sendDraft(created.draftId);
    expect(sent.threadId).toBe('fx000001');

    const history = await c.listHistory(before);
    const added = history.history.flatMap((h) => h.messagesAdded ?? []).map((a) => a.message.id);
    expect(added).toEqual([sent.messageId]);
    expect(Number(history.historyId)).toBeGreaterThan(Number(before));

    const got = (await c.batchGetMessages([sent.messageId])).get(sent.messageId);
    if (!got || got === 'not-found') throw new Error('sent message missing');
    expect(got.labelIds).toEqual(['SENT']);
    expect(got.threadId).toBe('fx000001');
    expect(headerValue(got, 'From')).toContain(FIXTURE_SELF_EMAIL);
    expect(headerValue(got, 'To')).toContain('anna@example.com');

    expect(await w.getDraft(created.draftId)).toBe('gone');
    expect(await w.findDraftByMessageId(updated.messageId)).toBeUndefined();
  });

  it('deleteDraft removes the draft and its message', async () => {
    const w = writer();
    const keep = await w.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Hi', body: 'One' });
    const drop = await w.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Hi', body: 'Two' });
    expect(drop.threadId).toBe(drop.messageId);
    expect(await w.findDraftByMessageId(drop.messageId)).toBe(drop.draftId);
    await w.deleteDraft(drop.draftId);
    expect(await w.getDraft(drop.draftId)).toBe('gone');
    expect(await w.findDraftByMessageId(drop.messageId)).toBeUndefined();
    expect(await w.findDraftByMessageId(keep.messageId)).toBe(keep.draftId);
    expect((await client().batchGetMessages([drop.messageId])).get(drop.messageId)).toBe('not-found');
    await expect(w.deleteDraft(drop.draftId)).rejects.toThrow(GmailApiError);
  });

  it('a draft made under a fixture-work- token belongs to the work mailbox', async () => {
    const work = writer(fixtureWorkTokens(NOW));
    const user = writer();
    const ref = await work.replyDraft('fw000001', { ...reply, to: [], subject: 'Re: Roadmap review' });
    expect((await draftOf(work, ref.draftId)).to).toEqual(['priya@example.com']);
    expect(await user.getDraft(ref.draftId)).toBe('gone');
    expect(await user.findDraftByMessageId(ref.messageId)).toBeUndefined();

    const sent = await work.sendDraft(ref.draftId);
    const got = (await client({ tokens: fixtureWorkTokens(NOW) }).batchGetMessages([sent.messageId])).get(
      sent.messageId,
    );
    if (!got || got === 'not-found') throw new Error('sent message missing');
    expect(headerValue(got, 'From')).toContain(FIXTURE_WORK_EMAIL);
    expect((await client().batchGetMessages([sent.messageId])).get(sent.messageId)).toBe('not-found');
  });

  it('reply quotes the original text; update drops the quote unless --quote, which restores it', async () => {
    const w = writer();
    const ref = await w.replyDraft('fx000001', reply);
    const quote =
      '"Anna Lopez" <anna@example.com> wrote:\n' +
      '> Can we move the Q3 launch sync to Thursday?\n' +
      '> \n' +
      '> Two reasons: design review runs long on Wednesday, and Priya is out until Thursday morning.';
    expect((await draftOf(w, ref.draftId)).bodyText).toBe(`Yes\n\n${quote}`);
    await w.updateDraft(ref.draftId, { ...reply, body: 'Yes again' });
    expect((await draftOf(w, ref.draftId)).bodyText).toBe('Yes again');
    const res = await gog(
      [
        'gmail',
        'drafts',
        'update',
        ref.draftId,
        '--to=anna@example.com',
        '--subject=Re: x',
        '--quote',
        '--body-file',
        '-',
      ],
      'Third',
    );
    expect(res.code).toBe(0);
    expect((await draftOf(w, ref.draftId)).bodyText).toBe(`Third\n\n${quote}`);
  });

  it('attach replaces the set (escaped commas kept), clear-attachments empties it, and omitting keeps it', async () => {
    const files = mkdtempSync(join(tmpdir(), 'brief-gog-stub-files-'));
    try {
      const a = join(files, 'a,b.txt');
      const b = join(files, 'c.txt');
      writeFileSync(a, 'hello');
      writeFileSync(b, 'hi');
      const w = writer();
      const base = { to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Files', body: 'See attached' };
      const ref = await w.createDraft({ ...base, attachPaths: [a, b] });
      const names = async () => (await draftOf(w, ref.draftId)).attachments.map((x) => [x.filename, x.size]);
      expect(await names()).toEqual([
        ['a,b.txt', 5],
        ['c.txt', 2],
      ]);
      await w.updateDraft(ref.draftId, base);
      expect(await names()).toHaveLength(2);
      await w.updateDraft(ref.draftId, { ...base, attachPaths: [b] });
      expect(await names()).toEqual([['c.txt', 2]]);
      await w.updateDraft(ref.draftId, { ...base, attachPaths: [] });
      expect(await names()).toEqual([]);
    } finally {
      rmSync(files, { recursive: true, force: true });
    }
  });

  it('refuses what gog refuses: blank subject or body, a body in argv, unknown flags, disabled commands', async () => {
    const created = await writer().createDraft({ to: ['b@x.com'], cc: [], bcc: [], subject: 'S', body: 'B' });
    const code = async (args: string[], stdin?: string) => (await gog(args, stdin)).code;
    expect(await code(['gmail', 'drafts', 'create', '--to=b@x.com', '--subject=S', '--body-file', '-'], '  ')).toBe(2);
    expect(await code(['gmail', 'drafts', 'create', '--to=b@x.com', '--subject= ', '--body-file', '-'], 'B')).toBe(2);
    expect(await code(['gmail', 'drafts', 'update', created.draftId, '--body-file', '-'], 'B')).toBe(2);
    expect(await code(['gmail', 'drafts', 'reply', 'fx000001', '--body-file', '-'], '')).toBe(2);
    expect(await code(['gmail', 'drafts', 'forward', 'fx000001', '--subject=S', '--note-file', '-'], '')).toBe(2);
    expect(await code(['gmail', 'drafts', 'delete', created.draftId])).toBe(2);
    const readFlags = await stubSpawn(
      ['gmail', 'drafts', 'send', created.draftId, '--json', '--no-input', '--enable-commands-exact=gmail.raw'],
      { PATH: process.env.PATH ?? '', GOG_ACCESS_TOKEN: fixtureTokens(NOW).accessToken, GOG_HOME: stateDir },
    );
    expect(readFlags.code).toBe(2);
    const list = await gog(['gmail', 'drafts', 'list', '--all']);
    expect((JSON.parse(list.stdout) as { drafts: unknown[] }).drafts).toHaveLength(1);
    await expect(
      writer().updateDraft(created.draftId, {
        to: [],
        cc: [],
        bcc: [],
        subject: 'S',
        body: 'B',
        attachPaths: ['/nonexistent/x'],
      }),
    ).rejects.toThrow(GogProcessError);
  });

  it('concurrent drafts commands against one GOG_HOME each land, with distinct ids', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        gog(['gmail', 'drafts', 'create', '--to=b@x.com', `--subject=S${i}`, '--body-file', '-'], `B${i}`),
      ),
    );
    expect(
      results.map((r) => r.code),
      results.map((r) => r.stderr).join('\n'),
    ).toEqual(Array.from({ length: 10 }, () => 0));
    const ids = results.map((r) => (JSON.parse(r.stdout) as { draftId: string }).draftId);
    expect(new Set(ids).size).toBe(10);
    const list = JSON.parse((await gog(['gmail', 'drafts', 'list', '--all'])).stdout) as {
      drafts: Array<{ id: string }>;
    };
    expect(list.drafts.map((d) => d.id).sort()).toEqual([...ids].sort());
  });

  it('get on a missing draft exits 5 with a 404 envelope, as real gog does', async () => {
    const res = await gog(['gmail', 'drafts', 'get', 'r999999']);
    expect(res.code).toBe(5);
    expect((JSON.parse(res.stdout) as { error: { code: number } }).error.code).toBe(404);
  });

  it('stub exits 64 when the body is in argv', async () => {
    expect((await gog(['gmail', 'drafts', 'create', '--subject=S', '--body', 'Yes'])).code).toBe(64);
    expect((await gog(['gmail', 'drafts', 'create', '--subject=S', '--body=Yes'])).code).toBe(64);
    expect((await gog(['gmail', 'drafts', 'forward', 'fx000001', '--note=Yes'])).code).toBe(64);
  });

  it('stub refuses drafts commands without BRIEF_GMAIL_FIXTURE in knobs', async () => {
    // GOG_STUB_ALLOW_WRITES=1 is the knob the app writes only under BRIEF_GMAIL_FIXTURE.
    setKnobs('');
    for (const args of [
      ['gmail', 'drafts', 'list', '--all'],
      ['gmail', 'drafts', 'get', 'r000001'],
      ['gmail', 'drafts', 'create', '--to=b@x.com', '--subject=S', '--body-file', '-'],
    ]) {
      const res = await gog(args, 'B');
      expect(res.code).toBe(64);
      expect(res.stderr).toContain('GOG_STUB_ALLOW_WRITES');
    }
    expect(await gog(['gmail', 'drafts', 'list', '--all'])).toMatchObject({ code: 64 });
    // Nothing was written, and the read path is unchanged.
    setKnobs(ALLOW_WRITES);
    expect(JSON.parse((await gog(['gmail', 'drafts', 'list', '--all'])).stdout)).toEqual({ drafts: [] });
    await expect(client().getProfile()).resolves.toMatchObject({ historyId: '7442020' });
  });

  it('the same draft sequence observes the same results through the stub and the in-process fixture', async () => {
    const files = mkdtempSync(join(tmpdir(), 'brief-gog-stub-parity-'));
    try {
      const path = join(files, 'notes.txt');
      writeFileSync(path, 'twelve bytes');
      const tokens = fixtureWorkTokens(NOW);
      const run = async (spawnFn: GogSpawnFn | undefined) => {
        const w = writer(tokens, spawnFn);
        const c = client({ tokens, ...(spawnFn ? { spawnFn } : {}) });
        const raw = (args: string[], stdin?: string) =>
          (spawnFn ?? stubSpawn)(
            [...args, ...WRITER_FLAGS],
            { PATH: process.env.PATH ?? '', GOG_ACCESS_TOKEN: tokens.accessToken, GOG_HOME: stateDir },
            undefined,
            stdin,
          );
        const view = async (id: string) => {
          const d = await w.getDraft(id);
          if (d === 'gone') return 'gone';
          const { to, cc, bcc, subject, bodyText, bodyHtmlOnly, attachments, messageId, threadId } = d;
          return { to, cc, bcc, subject, bodyText, bodyHtmlOnly, attachments, messageId, threadId };
        };
        const seen: unknown[] = [];
        const start = (await c.getProfile()).historyId;
        const r = await w.replyDraft('fw000001', {
          to: [],
          cc: ['anna@example.com', 'Priya@Example.com'],
          bcc: [],
          subject: 'Re: Roadmap review',
          body: 'Monday works.\n"Quoted" \\ tab\there',
        });
        seen.push(r, await view(r.draftId));
        seen.push(await w.updateDraft(r.draftId, { ...reply, to: ['priya@example.com'], body: 'Monday.' }));
        seen.push(await view(r.draftId));
        const quoted = await raw(
          ['gmail', 'drafts', 'update', r.draftId, '--subject=Re: Roadmap', '--quote', '--body-file', '-'],
          'Again',
        );
        seen.push(quoted.code, JSON.parse(quoted.stdout), await view(r.draftId));
        const f = await w.forwardDraft('fw000001', { ...reply, to: ['bob@icloud.com', 'carol@x.com'], body: '' });
        seen.push(f, await view(f.draftId));
        const n = await w.createDraft({
          to: ['bob@icloud.com'],
          cc: ['dan@x.com'],
          bcc: ['eve@x.com'],
          subject: 'Notes',
          body: 'Attached.',
          attachPaths: [path],
        });
        seen.push(n, await view(n.draftId));
        const cleared = await raw(
          ['gmail', 'drafts', 'update', n.draftId, '--cc=', '--subject=Notes 2', '--body-file', '-'],
          'Still attached.',
        );
        seen.push(cleared.code, await view(n.draftId));
        seen.push(JSON.parse((await raw(['gmail', 'drafts', 'list', '--all'])).stdout));
        const before = (await c.getProfile()).historyId;
        const sent = await w.sendDraft(r.draftId);
        const history = await c.listHistory(before);
        const got = (await c.batchGetMessages([sent.messageId])).get(sent.messageId);
        if (!got || got === 'not-found') throw new Error('sent message missing');
        seen.push(sent, before, history, got.labelIds, got.threadId, got.historyId);
        seen.push(['From', 'To', 'Cc', 'Bcc', 'Subject'].map((h) => headerValue(got, h)));
        seen.push(await view(r.draftId), await w.findDraftByMessageId(r.messageId));
        await w.deleteDraft(f.draftId);
        seen.push(await view(f.draftId), (await raw(['gmail', 'drafts', 'delete', f.draftId, '--force'])).code);
        seen.push((await c.listHistory(start)).history.flatMap((h) => h.messagesAdded ?? []).map((a) => a.message.id));
        // R69: removed revisions, sent and deleted drafts, as Gmail reports them.
        seen.push(
          (await c.listHistory(start)).history.flatMap((h) => h.messagesDeleted ?? []).map((d) => d.message.id),
        );
        seen.push((await c.getProfile()).historyId);
        return seen;
      };
      const stub = await run(undefined);
      const fake = await run(createGmailFixture({ nowMs: () => NOW }).spawnFn);
      expect(stub).toEqual(fake);
    } finally {
      rmSync(files, { recursive: true, force: true });
    }
    // About 25 real stub spawns: 1.7 s on a quiet machine, past Vitest's 5 s default under a parallel e2e run.
  }, 30_000);

  // D10: the contention the real account showed, so e2e can prove the compose hold.
  it('quota contention: both fakes refuse a draft write with 429 within a second of a read for the same mailbox', async () => {
    setKnobs(`${ALLOW_WRITES}GOG_STUB_QUOTA_CONTENTION=1\n`);
    const user = fixtureTokens(NOW).accessToken;
    const work = fixtureWorkTokens(NOW).accessToken;
    const run = async (spawnFn: GogSpawnFn, pass: (ms: number) => Promise<void>) => {
      const env = (token: string) => ({ PATH: process.env.PATH ?? '', GOG_ACCESS_TOKEN: token, GOG_HOME: stateDir });
      const create = async (token: string, subject: string) => {
        const res = await spawnFn(
          [
            'gmail',
            'drafts',
            'create',
            '--to=bob@icloud.com',
            `--subject=${subject}`,
            '--body-file',
            '-',
            ...WRITER_FLAGS,
          ],
          env(token),
          undefined,
          'Hi',
        );
        if (res.code === 0) return 0;
        return (JSON.parse(res.stdout) as { error: { code: number; errors: Array<{ reason: string }> } }).error;
      };
      const read = async (token: string) =>
        (
          await spawnFn(
            ['api', 'call', 'gmail', 'v1', 'users.getProfile', '--params', '{"userId":"me"}', '--json', '--no-input'],
            env(token),
          )
        ).code;
      const seen: unknown[] = [];
      seen.push(await create(user, 'First')); // no read yet
      seen.push(await read(user));
      seen.push(await create(user, 'Second')); // refused: a read just ran for this mailbox
      seen.push(await create(work, 'Other')); // another mailbox is not contended
      await pass(1_100);
      seen.push(await create(user, 'Third')); // the read is over a second old
      return seen;
    };
    const stub = await run(gogFixtureSpawn, (ms) => new Promise((r) => setTimeout(r, ms)));
    let now = NOW;
    const fake = await run(createGmailFixture({ nowMs: () => now, quotaContention: true }).spawnFn, async (ms) => {
      now += ms;
    });
    expect(stub).toEqual([
      0,
      0,
      expect.objectContaining({ code: 429, errors: [expect.objectContaining({ reason: 'rateLimitExceeded' })] }),
      0,
      0,
    ]);
    expect(stub).toEqual(fake);
  }, 30_000);
});

// ─── message stars (complete-uat-ws03-chat-threads-stars 4.2) ──────────────
//
// `gmail messages modify <id> --add|--remove <labels>`: both fakes change the message's labels at the mailbox's next
// history id, so the next check (history, then `gmail raw`) reads the change. The outcome knob is
// `GOG_STUB_STARS` in knobs.sh (the stub) and `starOutcome` (the in-process fake, BRIEF_GMAIL_FIXTURE_STARS in main).

describe('gog fixture stub message stars, spawned for real', () => {
  const STAR_FLAGS = ['--json', '--no-input', '--enable-commands-exact=gmail.messages.modify'];
  const env = (token = fixtureTokens(NOW).accessToken): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH ?? '',
    GOG_ACCESS_TOKEN: token,
    GOG_HOME: stateDir,
  });
  const modify = (spawnFn: GogSpawnFn, id: string, change: '--add' | '--remove', signal?: AbortSignal) =>
    spawnFn(['gmail', 'messages', 'modify', id, change, 'STARRED', ...STAR_FLAGS], env(), signal);

  beforeEach(() => setKnobs('GOG_STUB_ALLOW_WRITES=1\n'));

  it('stub modify toggles STARRED and the next fixture check reads it', async () => {
    const run = async (spawnFn: GogSpawnFn) => {
      const c = client({ spawnFn });
      const labels = async () => (await c.getSourceMessage('fx000001')).labelIds;
      const before = (await c.getProfile()).historyId;
      const added = await modify(spawnFn, 'fx000001', '--add');
      const afterAdd = (await c.getProfile()).historyId;
      const seen = await c.sourceHistory(before);
      const starred = await labels();
      const removed = await modify(spawnFn, 'fx000001', '--remove');
      const unstarred = await labels();
      const again = await c.sourceHistory(afterAdd);
      return {
        added: { code: added.code, json: JSON.parse(added.stdout) as unknown },
        removed: { code: removed.code, json: JSON.parse(removed.stdout) as unknown },
        changed: [seen.ids, again.ids],
        historyMoved: Number(afterAdd) > Number(before),
        starred,
        unstarred,
      };
    };
    const stub = await run(gogFixtureSpawn);
    const fake = await run(createGmailFixture({ nowMs: () => NOW, stateDir: join(stateDir, 'fake') }).spawnFn);
    expect(stub).toEqual({
      added: { code: 0, json: { id: 'fx000001', threadId: 'fx000001', labelIds: ['INBOX', 'STARRED'] } },
      removed: { code: 0, json: { id: 'fx000001', threadId: 'fx000001', labelIds: ['INBOX'] } },
      changed: [['fx000001'], ['fx000001']],
      historyMoved: true,
      starred: ['INBOX', 'STARRED'],
      unstarred: ['INBOX'],
    });
    expect(fake).toEqual(stub);
  });

  it('a star change persists in the state directory for the next process', async () => {
    const dir = join(stateDir, 'shared');
    const main = createGmailFixture({ nowMs: () => NOW, stateDir: dir });
    expect((await modify(main.spawnFn, 'fx000001', '--add')).code).toBe(0);
    const worker = createGmailFixture({ nowMs: () => NOW, stateDir: dir });
    expect((await client({ spawnFn: worker.spawnFn }).getSourceMessage('fx000001')).labelIds).toEqual([
      'INBOX',
      'STARRED',
    ]);
    expect(main.starWrites()).toEqual(['add fx000001']);
    // An external change (the e2e hook), seen by the next check in another process.
    expect(main.setStarred('fx000001', false)).toBe(true);
    expect(main.labelIdsOf('fx000001')).toEqual(['INBOX']);
    expect((await client({ spawnFn: worker.spawnFn }).getSourceMessage('fx000001')).labelIds).toEqual(['INBOX']);
    expect(main.setStarred('nope', true)).toBe(false);
  });

  it('both fakes answer the outcome knobs with the same exits: fail 1, offline 8, gone 5', async () => {
    const outcomes = ['fail', 'offline', 'gone'] as const;
    const codes = async (spawnFn: (outcome: (typeof outcomes)[number]) => GogSpawnFn) => {
      const out: Array<number | null> = [];
      for (const outcome of outcomes) out.push((await modify(spawnFn(outcome), 'fx000001', '--add')).code);
      return out;
    };
    const stub = await codes((outcome) => {
      setKnobs(`GOG_STUB_ALLOW_WRITES=1\nGOG_STUB_STARS=${outcome}\n`);
      return gogFixtureSpawn;
    });
    const fake = await codes((starOutcome) => createGmailFixture({ nowMs: () => NOW, starOutcome }).spawnFn);
    expect(stub).toEqual([1, 8, 5]);
    expect(fake).toEqual(stub);
    // A message the mailbox does not hold is gone too, and nothing was starred.
    setKnobs('GOG_STUB_ALLOW_WRITES=1\n');
    expect((await modify(gogFixtureSpawn, 'fx999999', '--add')).code).toBe(5);
    expect((await client().getSourceMessage('fx000001')).labelIds).toEqual(['INBOX']);
  });

  it('hang waits until the write is aborted, in both fakes', async () => {
    setKnobs('GOG_STUB_ALLOW_WRITES=1\nGOG_STUB_STARS=hang\n');
    for (const spawnFn of [gogFixtureSpawn, createGmailFixture({ nowMs: () => NOW, starOutcome: 'hang' }).spawnFn]) {
      const abort = new AbortController();
      let settled = false;
      const pending = modify(spawnFn, 'fx000001', '--add', abort.signal).finally(() => (settled = true));
      await new Promise((r) => setTimeout(r, 300));
      expect(settled).toBe(false);
      abort.abort();
      const result = await pending;
      expect(result.code).not.toBe(0);
    }
    expect((await client().getSourceMessage('fx000001')).labelIds).toEqual(['INBOX']);
  });

  it('GogStarWriter round-trips through the spawned stub, and its outcome knobs map to fixed codes', async () => {
    const write = (starred: boolean, nativeMessageId = 'fx000001') =>
      new GogStarWriter({
        spawnFn: gogFixtureSpawn,
        credentials: CREDS,
        tokens: fixtureTokens(NOW),
        binaryPath: STUB,
        gogHome: stateDir,
        fetchImpl: tokenEndpoint().fetchImpl,
        nowMs: () => NOW,
        sleep: async () => {},
      }).write({ nativeMessageId }, starred, new AbortController().signal);
    await expect(write(true)).resolves.toEqual({ ok: true });
    expect((await client().getSourceMessage('fx000001')).labelIds).toEqual(['INBOX', 'STARRED']);
    await expect(write(false)).resolves.toEqual({ ok: true });
    await expect(write(true, 'fx999999')).resolves.toEqual({ ok: false, failure: 'gone' });
    const codes: unknown[] = [];
    for (const outcome of ['fail', 'offline', 'gone']) {
      setKnobs(`GOG_STUB_ALLOW_WRITES=1\nGOG_STUB_STARS=${outcome}\n`);
      codes.push(await write(true));
    }
    expect(codes).toEqual([
      { ok: false, failure: 'refused' },
      { ok: false, failure: 'network' },
      { ok: false, failure: 'gone' },
    ]);
  });

  it('modify needs the write knob, its exact command and no token in argv', async () => {
    const stub = gogFixtureSpawn;
    setKnobs('');
    expect((await modify(stub, 'fx000001', '--add')).code).toBe(64);
    setKnobs('GOG_STUB_ALLOW_WRITES=1\n');
    const wrongCommand = await stub(
      [
        'gmail',
        'messages',
        'modify',
        'fx000001',
        '--add',
        'STARRED',
        '--json',
        '--enable-commands-exact=gmail.drafts.get',
      ],
      env(),
    );
    expect(wrongCommand.code).toBe(2);
    const token = fixtureTokens(NOW).accessToken;
    const leaked = await stub(['gmail', 'messages', 'modify', 'fx000001', '--add', token, ...STAR_FLAGS], env(token));
    expect(leaked.code).toBe(64);
    const readonly = await stub(
      ['gmail', 'messages', 'modify', 'fx000001', '--add', 'STARRED', '--readonly', ...STAR_FLAGS],
      env(),
    );
    expect(readonly.code).toBe(2);
    expect((await client().getSourceMessage('fx000001')).labelIds).toEqual(['INBOX']);
  });
});

describe('in-process fixture compose outcomes (complete-uat-ws08-compose-sending D8)', () => {
  const fields: GmailDraftFields = { to: ['anna@example.com'], cc: [], bcc: [], subject: 'Plan', body: 'See you.' };
  const withOutcomes = (...outcomes: GmailFixtureComposeOutcome[]) => {
    const fixture = createGmailFixture({ nowMs: () => NOW, stateDir, composeOutcomes: new Set(outcomes) });
    const w = new GogGmailWriter({
      credentials: CREDS,
      tokens: fixtureTokens(NOW),
      binaryPath: STUB,
      spawnFn: fixture.spawnFn,
      gogHome: stateDir,
      fetchImpl: tokenEndpoint().fetchImpl,
      nowMs: () => NOW,
      sleep: async () => {},
    });
    return { fixture, w, c: client({ spawnFn: fixture.spawnFn }) };
  };
  const sentIn = (fixture: ReturnType<typeof createGmailFixture>) =>
    fixture.messages.filter((m) => m.labelIds?.includes('SENT')).map((m) => m.subject);

  // Value: protects=a send whose reply is lost really sent (Sent evidence exists for a later check); fails_when=the fake
  // answers success, or fails without sending; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('send-lost sends, then throws, and the message is in Sent', async () => {
    const { fixture, w, c } = withOutcomes('send-lost');
    const draft = await w.createDraft(fields);
    const before = (await c.getProfile()).historyId;
    await expect(w.sendDraft(draft.draftId)).rejects.toThrow();
    expect(await w.getDraft(draft.draftId)).toBe('gone');
    expect(sentIn(fixture)).toEqual(['Plan']);
    const added = (await c.listHistory(before)).history.flatMap((h) => h.messagesAdded ?? []).map((a) => a.message.id);
    expect(added).toHaveLength(1);
    const got = (await c.batchGetMessages(added)).get(added[0]!);
    if (!got || got === 'not-found') throw new Error('sent message missing');
    expect(got.labelIds).toEqual(['SENT']);
  });

  // Value: protects=the "gone, nothing in Sent" case a check cannot prove sent; fails_when=the draft survives or a Sent
  // message appears; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('send-lost-gone throws with the draft gone and nothing in Sent', async () => {
    const { fixture, w, c } = withOutcomes('send-lost-gone');
    const draft = await w.createDraft(fields);
    const before = (await c.getProfile()).historyId;
    await expect(w.sendDraft(draft.draftId)).rejects.toThrow();
    expect(await w.getDraft(draft.draftId)).toBe('gone');
    expect(sentIn(fixture)).toEqual([]);
    expect((await c.listHistory(before)).history.flatMap((h) => h.messagesAdded ?? [])).toEqual([]);
  });

  // Value: protects=send-lost-unsent keeps the draft and sends nothing, send-hang never answers until aborted, and
  // save-fail writes nothing; fails_when=any of them writes; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('send-lost-unsent keeps the draft, send-hang waits for its abort and save-fail writes nothing', async () => {
    let { fixture, w } = withOutcomes('send-lost-unsent');
    const kept = await w.createDraft(fields);
    await expect(w.sendDraft(kept.draftId)).rejects.toThrow();
    expect(await w.getDraft(kept.draftId)).not.toBe('gone');
    expect(sentIn(fixture)).toEqual([]);

    ({ fixture, w } = withOutcomes('send-hang'));
    const abort = new AbortController();
    const env = { GOG_ACCESS_TOKEN: fixtureTokens(NOW).accessToken };
    let settled = false;
    const hanging = fixture
      .spawnFn(['gmail', 'drafts', 'send', kept.draftId, ...WRITER_FLAGS], env, abort.signal)
      .then((r) => ((settled = true), r));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    abort.abort();
    expect((await hanging).spawnError).toMatchObject({ code: 'ABORT_ERR' });
    expect(await w.getDraft(kept.draftId)).not.toBe('gone');
    expect(sentIn(fixture)).toEqual([]);

    ({ fixture, w } = withOutcomes('save-fail'));
    await expect(w.createDraft(fields)).rejects.toThrow();
    await expect(w.updateDraft(kept.draftId, { ...fields, body: 'Changed' })).rejects.toThrow();
    expect(((await w.getDraft(kept.draftId)) as { bodyText: string }).bodyText).toBe('See you.');
  });

  // Value: protects=the e2e "never resends" counter, which must move on every drafts send, including one whose draft
  // is already gone (both lost outcomes remove it); fails_when=a send of a missing draft, a lost send or a refused send
  // is not counted, or the count is not shared through the state file; why_new=Task 1.2 review (WS-08 1.2a); seam=none
  it('send calls are counted even when the draft is gone', async () => {
    expect(fixtureSendCalls(stateDir)).toBe(0);
    let { w } = withOutcomes('send-lost-gone');
    const lostGone = await w.createDraft(fields);
    await expect(w.sendDraft(lostGone.draftId)).rejects.toThrow();
    expect(fixtureSendCalls(stateDir)).toBe(1);
    // The draft is gone: a re-dispatch reaches the fake, answers 404, and still counts.
    await expect(w.sendDraft(lostGone.draftId)).rejects.toThrow();
    expect(fixtureSendCalls(stateDir)).toBe(2);
    ({ w } = withOutcomes('send-lost'));
    const lost = await w.createDraft(fields);
    await expect(w.sendDraft(lost.draftId)).rejects.toThrow();
    await expect(w.sendDraft(lost.draftId)).rejects.toThrow();
    expect(fixtureSendCalls(stateDir)).toBe(4);
    // A fixture in another process (a fresh one on the same state) sees and adds to the same count.
    ({ w } = withOutcomes());
    const plain = await w.createDraft(fields);
    await w.sendDraft(plain.draftId);
    expect(fixtureSendCalls(stateDir)).toBe(5);
  });

  // Value: protects=the lossy Gmail draft the import panel needs, reported lossy by the shared import policy;
  // fails_when=no draft is added, it is added twice, or its HTML imports without loss;
  // why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('lossy-draft adds one draft with a remote image', async () => {
    const { fixture, w } = withOutcomes('lossy-draft');
    // A second fixture on the same state (another process) does not add it again.
    withOutcomes('lossy-draft');
    const listed = await w.findDraftByMessageId(FIXTURE_LOSSY_MESSAGE_ID);
    expect(listed).toBe(FIXTURE_LOSSY_DRAFT_ID);
    const draft = await w.getDraft(FIXTURE_LOSSY_DRAFT_ID);
    if (draft === 'gone') throw new Error('lossy draft missing');
    expect(draft.bodyHtml).toMatch(/<img [^>]*src="https:\/\//);
    // The shared import policy (main's markup service imports through it) reports what it cannot keep.
    expect(importEmailHtml(draft.bodyHtml ?? '').lossyFeatures).toEqual(
      expect.arrayContaining(['remote-image', 'table', 'custom-style']),
    );
    // Exactly once: one listed draft and one DRAFT message for it, after both fixtures loaded the state.
    const list = await fixture.spawnFn(['gmail', 'drafts', 'list', '--all', ...WRITER_FLAGS], {
      GOG_ACCESS_TOKEN: fixtureTokens(NOW).accessToken,
    });
    const ids = (JSON.parse(list.stdout) as { drafts: Array<{ id: string }> }).drafts.map((d) => d.id);
    expect(ids.filter((id) => id === FIXTURE_LOSSY_DRAFT_ID)).toHaveLength(1);
    expect(fixture.messages.filter((m) => m.id === FIXTURE_LOSSY_MESSAGE_ID)).toHaveLength(1);
    const all = await new GogGmailWriter({
      credentials: CREDS,
      tokens: fixtureTokens(NOW),
      binaryPath: STUB,
      spawnFn: createGmailFixture({ nowMs: () => NOW, stateDir }).spawnFn,
      gogHome: stateDir,
      fetchImpl: tokenEndpoint().fetchImpl,
      nowMs: () => NOW,
      sleep: async () => {},
    }).findDraftByMessageId(FIXTURE_LOSSY_MESSAGE_ID);
    expect(all).toBe(FIXTURE_LOSSY_DRAFT_ID);
    // Once sent or deleted it stays gone.
    await w.deleteDraft(FIXTURE_LOSSY_DRAFT_ID);
    expect(await withOutcomes('lossy-draft').w.getDraft(FIXTURE_LOSSY_DRAFT_ID)).toBe('gone');
  });

  // Value: protects=an import that rereads the lossy draft sees a new revision; fails_when=the first read already shows
  // the change, or no change follows it; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('lossy-changed revises that draft after its first read', async () => {
    const { w } = withOutcomes('lossy-draft', 'lossy-changed');
    const first = await w.getDraft(FIXTURE_LOSSY_DRAFT_ID);
    if (first === 'gone') throw new Error('lossy draft missing');
    expect(first.messageId).toBe(FIXTURE_LOSSY_MESSAGE_ID);
    const second = await w.getDraft(FIXTURE_LOSSY_DRAFT_ID);
    if (second === 'gone') throw new Error('lossy draft missing');
    expect(second.messageId).not.toBe(FIXTURE_LOSSY_MESSAGE_ID);
    expect(second.bodyHtml).not.toBe(first.bodyHtml);
    const third = await w.getDraft(FIXTURE_LOSSY_DRAFT_ID);
    expect(third !== 'gone' && third.messageId).toBe(second.messageId);
  });
});

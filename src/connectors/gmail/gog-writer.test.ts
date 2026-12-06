import { expectPrivateFile } from '../../../tests/fixtures/private-file';
import { describe, expect, it } from 'vitest';
import type { GmailTokens } from './auth.js';
import { GOG_ENABLED_COMMANDS } from './gog-client.js';
import {
  GmailApiError,
  GmailNotFoundError,
  gogArgsNeverCarryToken,
  type GogRunResult,
  type GogSpawnFn,
} from './gog-process.js';
import {
  GmailDraftInputError,
  GOG_WRITER_COMMANDS,
  GogGmailWriter,
  SENT_READ_FLAGS,
  WRITER_FLAGS,
  type GmailDraftFields,
} from './gog-writer.js';
import { encodeBase64Url } from './mime.js';
import { createGmailFixture, fixtureTokens } from './test-fixtures';

const tokens: GmailTokens = {
  accessToken: 'ya29.writer-access',
  refreshToken: '1//writer-refresh',
  expiresAtMs: Date.now() + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose',
};

const EXPECTED_FLAGS = [
  '--json',
  '--no-input',
  '--enable-commands-exact=gmail.drafts.create,gmail.drafts.update,gmail.drafts.reply,gmail.drafts.forward,gmail.drafts.get,gmail.drafts.list,gmail.drafts.send,gmail.drafts.delete',
];

interface SpawnCall {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  stdin: string | undefined;
}

const DRAFT_JSON = JSON.stringify({ id: 'd1', message: { id: 'm9', threadId: 't9' } });

/** A fake gog that records every call and answers each with `answer(args)`. */
function recordingWriter(
  answer: (args: readonly string[], stdin?: string) => GogRunResult | Promise<GogRunResult> = () => ok(DRAFT_JSON),
): {
  writer: GogGmailWriter;
  calls: SpawnCall[];
} {
  const calls: SpawnCall[] = [];
  const spawnFn: GogSpawnFn = async (args, env, _signal, stdin) => {
    calls.push({ args, env, stdin });
    return answer(args, stdin);
  };
  const writer = new GogGmailWriter({
    credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
    tokens,
    binaryPath: '/nonexistent/gog',
    gogHome: '/nonexistent/gog-home',
    spawnFn,
    sleep: () => Promise.resolve(),
    // The token endpoint, for the refresh a 401 triggers.
    fetchImpl: (() =>
      Promise.resolve(
        new Response(JSON.stringify({ access_token: 'ya29.refreshed', expires_in: 3600, token_type: 'Bearer' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )) as typeof fetch,
  });
  return { writer, calls };
}

function ok(stdout: string): GogRunResult {
  return { stdout, stderr: '', code: 0 };
}

const fields: GmailDraftFields = { to: ['a@x.com'], cc: [], bcc: [], subject: 'S', body: 'Hello' };

const UNAUTHORIZED: GogRunResult = { stdout: '', stderr: 'auth required', code: 4 };

describe('GogGmailWriter', () => {
  it('reads exact reply headers back from the isolated Gmail fixture', async () => {
    const fixture = createGmailFixture();
    const writer = new GogGmailWriter({
      credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
      tokens: fixtureTokens(),
      binaryPath: '/fixture/gog',
      gogHome: '/fixture/home',
      spawnFn: fixture.spawnFn,
    });
    const created = await writer.replyDraft('fx000001', {
      to: ['anna@example.com'],
      cc: [],
      bcc: [],
      subject: 'Re: fixture',
      body: 'Yes',
      html: '<p>Yes</p>',
      text: 'Yes',
    });
    const actual = await writer.getDraft(created.draftId);
    expect(actual).not.toBe('gone');
    if (actual === 'gone') return;
    expect(actual.inReplyTo).toBe('<fx000001@fixture.example>');
    expect(actual.references).toContain('<fx000001@fixture.example>');
  });
  it('sends formatted HTML on stdin and plain text through a private temporary file', async () => {
    let privateText: string | undefined;
    let privatePermissionsChecked = false;
    let textPath: string | undefined;
    const { writer, calls } = recordingWriter(async (args) => {
      textPath = args.find((arg) => arg.startsWith('--body-file='))?.slice('--body-file='.length);
      if (textPath) {
        const fs = await import('node:fs/promises');
        privateText = await fs.readFile(textPath, 'utf8');
        expectPrivateFile(textPath);
        privatePermissionsChecked = true;
      }
      return ok(DRAFT_JSON);
    });
    const formatted = { ...fields, html: '<p><strong>Hello</strong></p>', text: 'Hello' };
    const result = await writer.createDraft(formatted);
    expect(result.draftId).toBe('d1');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.stdin).toBe(formatted.html);
    expect(calls[0]?.args).toContain('--body-html-file');
    expect(calls[0]?.args).toContain('-');
    expect(privateText).toBe(formatted.text);
    expect(privatePermissionsChecked).toBe(true);
    expect(calls[0]?.args.join(' ')).not.toContain(formatted.html);
    expect(calls[0]?.args.join(' ')).not.toContain(formatted.text);
    expect(textPath).toBeDefined();
    expect(
      await (await import('node:fs/promises')).access(textPath!).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  it('reads both body parts and threading headers for an exact provider snapshot', async () => {
    const { writer } = recordingWriter(() =>
      ok(
        JSON.stringify({
          draft: {
            id: 'd1',
            message: {
              id: 'm9',
              threadId: 't9',
              payload: {
                mimeType: 'multipart/alternative',
                headers: [
                  { name: 'From', value: 'me@example.com' },
                  { name: 'Subject', value: 'S' },
                  { name: 'In-Reply-To', value: '<parent@example.com>' },
                  { name: 'References', value: '<before@example.com> <parent@example.com>' },
                ],
                parts: [
                  { mimeType: 'text/plain', body: { data: encodeBase64Url('Plain') } },
                  { mimeType: 'text/html', body: { data: encodeBase64Url('<p>Rich</p>') } },
                ],
              },
            },
          },
        }),
      ),
    );
    const draft = await writer.getDraft('d1');
    expect(draft).not.toBe('gone');
    if (draft === 'gone') return;
    expect(draft.bodyText).toBe('Plain');
    expect(draft.bodyHtml).toBe('<p>Rich</p>');
    expect(draft.from).toBe('me@example.com');
    expect(draft.inReplyTo).toBe('<parent@example.com>');
    expect(draft.references).toEqual(['<before@example.com>', '<parent@example.com>']);
  });
  it('flags are exactly the writer’s', async () => {
    const { writer, calls } = recordingWriter((args) =>
      args[2] === 'list' ? ok(JSON.stringify({ drafts: [] })) : args[2] === 'delete' ? ok('{}') : ok(DRAFT_JSON),
    );
    await writer.replyDraft('m1', fields);
    await writer.forwardDraft('m1', fields);
    await writer.createDraft(fields);
    await writer.updateDraft('d1', fields);
    await writer.getDraft('d1');
    await writer.findDraftByMessageId('m9');
    await writer.sendDraft('d1');
    await writer.deleteDraft('d1');

    expect(WRITER_FLAGS).toEqual(EXPECTED_FLAGS);
    expect(calls).toHaveLength(8);
    for (const call of calls) {
      expect(call.args.slice(-EXPECTED_FLAGS.length)).toEqual(EXPECTED_FLAGS);
      expect(call.args).not.toContain('--readonly');
      expect(call.args).not.toContain('--gmail-no-send');
      expect(call.args.slice(0, 2)).toEqual(['gmail', 'drafts']);
      expect(gogArgsNeverCarryToken(call.args, tokens.accessToken)).toBe(true);
      expect(call.env.GOG_ACCESS_TOKEN).toBe(tokens.accessToken);
    }
  });

  it('read and write allowlists are disjoint', () => {
    const read = new Set<string>(GOG_ENABLED_COMMANDS);
    expect(GOG_WRITER_COMMANDS.filter((c) => read.has(c))).toEqual([]);
    // Reply all is Brief's computed recipients on `drafts reply`, not gog's own command.
    expect(GOG_WRITER_COMMANDS).not.toContain('gmail.drafts.reply-all');
    expect([...GOG_ENABLED_COMMANDS]).toEqual([
      'gmail.messages.search',
      'gmail.raw',
      'api.call',
      'api.gmail.users.getprofile',
      'api.gmail.users.history.list',
      'api.gmail.users.messages.list',
      'api.gmail.users.threads.list',
      'gmail.attachment',
    ]);
  });

  it('body travels on stdin only', async () => {
    const { writer, calls } = recordingWriter();
    const body = '--to=x\n你好 👋\r\n';
    await writer.updateDraft('d1', { to: ['a@x.com'], cc: [], bcc: [], subject: 'S', body });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.stdin).toBe(body);
    const args = call?.args ?? [];
    const at = args.indexOf('--body-file');
    expect(at).toBeGreaterThan(0);
    expect(args[at + 1]).toBe('-');
    expect(args.some((a) => a.includes('你好'))).toBe(false);
    expect(args).not.toContain('--to=x');
    expect(args.some((a) => a.includes('--to=x\n'))).toBe(false);
    expect(gogArgsNeverCarryToken(args, tokens.accessToken)).toBe(true);
  });

  it('createDraft sends every field, the body on stdin', async () => {
    const { writer, calls } = recordingWriter();
    const ref = await writer.createDraft({
      to: ['a@x.com', 'b@y.org'],
      cc: ['c@z.com'],
      bcc: [],
      subject: '-starts with a dash',
      body: 'Hi',
    });
    expect(ref).toEqual({ draftId: 'd1', messageId: 'm9', threadId: 't9' });
    expect(calls[0]?.args.slice(0, -EXPECTED_FLAGS.length)).toEqual([
      'gmail',
      'drafts',
      'create',
      '--to=a@x.com,b@y.org',
      '--cc=c@z.com',
      '--bcc=',
      '--subject=-starts with a dash',
      '--body-file',
      '-',
    ]);
    expect(calls[0]?.stdin).toBe('Hi');
  });

  it('reply quotes by default and sets Brief’s recipients and subject', async () => {
    const { writer, calls } = recordingWriter();
    const ref = await writer.replyDraft('m1', {
      to: ['a@x.com', 'b@y.org'],
      cc: ['c@z.com'],
      bcc: [],
      subject: 'Re: plans',
      body: 'Yes\n',
      attachPaths: ['/tmp/a, b.pdf'],
    });
    expect(ref.draftId).toBe('d1');
    expect(calls[0]?.args.slice(0, -EXPECTED_FLAGS.length)).toEqual([
      'gmail',
      'drafts',
      'reply',
      'm1',
      '--to=a@x.com',
      '--to=b@y.org',
      '--cc=c@z.com',
      '--subject=Re: plans',
      '--body-file',
      '-',
      // reply's --attach repeats instead of splitting on commas, so the path goes as it is.
      '--attach=/tmp/a, b.pdf',
    ]);
    expect(calls[0]?.stdin).toBe('Yes\n');
    expect(calls[0]?.args).not.toContain('--quote');
    expect(calls[0]?.args).not.toContain('--no-quote');
  });

  it('updateDraft always passes the subject and every recipient field', async () => {
    const { writer, calls } = recordingWriter();
    await writer.updateDraft('d1', { ...fields, subject: 'Re: plans' });
    expect(calls[0]?.args.slice(0, 4)).toEqual(['gmail', 'drafts', 'update', 'd1']);
    expect(calls[0]?.args).toContain('--subject=Re: plans');
    // An emptied recipient list clears the field instead of keeping the draft's.
    expect(calls[0]?.args).toContain('--cc=');
    expect(calls[0]?.args).toContain('--bcc=');
  });

  it('updateDraft passes --quote only when quote is true; no other command ever does', async () => {
    const { writer, calls } = recordingWriter();
    await writer.updateDraft('d1', { ...fields, quote: true });
    await writer.updateDraft('d1', { ...fields, quote: false });
    await writer.updateDraft('d1', fields);
    await writer.createDraft({ ...fields, quote: true });
    await writer.replyDraft('m1', { ...fields, quote: true });
    await writer.forwardDraft('m1', { ...fields, quote: true });
    expect(calls.map((c) => c.args.filter((a) => a.includes('quote')))).toEqual([['--quote'], [], [], [], [], []]);
  });

  describe('blank fields are refused before any spawn', () => {
    const blank = [
      ['an empty subject', { ...fields, subject: '' }, 'subject-required'],
      ['a whitespace subject', { ...fields, subject: ' \t' }, 'subject-required'],
      ['an empty body', { ...fields, body: '' }, 'body-required'],
      ['a whitespace body', { ...fields, body: '\n \r\n' }, 'body-required'],
    ] as const;

    it.each(blank)('create, update and reply refuse %s', async (_name, input, code) => {
      const { writer, calls } = recordingWriter();
      for (const write of [
        () => writer.createDraft(input),
        () => writer.updateDraft('d1', input),
        () => writer.replyDraft('m1', input),
      ]) {
        const err = await write().catch((e: unknown) => e);
        expect(err).toBeInstanceOf(GmailDraftInputError);
        expect((err as GmailDraftInputError).code).toBe(code);
      }
      expect(calls).toHaveLength(0);
    });

    it('forward accepts a blank note and ignores the subject', async () => {
      const { writer, calls } = recordingWriter();
      await writer.forwardDraft('m1', { ...fields, subject: '', body: '' });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.stdin).toBe('');
      expect(calls[0]?.args.some((a) => a.startsWith('--subject'))).toBe(false);
    });
  });

  it('deleteDraft passes --force', async () => {
    const { writer, calls } = recordingWriter(() => ok(''));
    await writer.deleteDraft('d1');
    expect(calls[0]?.args.slice(0, -EXPECTED_FLAGS.length)).toEqual(['gmail', 'drafts', 'delete', 'd1', '--force']);
  });

  it('forwardDraft sets the recipients and puts the note on stdin', async () => {
    const { writer, calls } = recordingWriter();
    const ref = await writer.forwardDraft('m1', { ...fields, to: ['a@x.com', 'b@y.org'], body: 'FYI 你好' });
    expect(ref.draftId).toBe('d1');
    expect(calls[0]?.args.slice(0, -EXPECTED_FLAGS.length)).toEqual([
      'gmail',
      'drafts',
      'forward',
      'm1',
      '--to=a@x.com,b@y.org',
      '--cc=',
      '--bcc=',
      '--note-file',
      '-',
    ]);
    expect(calls[0]?.stdin).toBe('FYI 你好');
    expect(calls[0]?.args.some((a) => a.includes('你好'))).toBe(false);
  });

  describe('attachments', () => {
    const attachArgs = (args: readonly string[]): string[] =>
      args.filter((a) => a.startsWith('--attach') || a === '--clear-attachments');

    it('undefined keeps the draft’s attachments', async () => {
      const { writer, calls } = recordingWriter();
      await writer.updateDraft('d1', { ...fields });
      expect(attachArgs(calls[0]?.args ?? [])).toEqual([]);
    });

    it('[] clears them', async () => {
      const { writer, calls } = recordingWriter();
      await writer.updateDraft('d1', { ...fields, attachPaths: [] });
      expect(attachArgs(calls[0]?.args ?? [])).toEqual(['--clear-attachments']);
    });

    // gog v0.40.0 has --clear-attachments on `drafts update` only; `drafts create` exits 2 on it.
    it('create with [] passes no attachment flag, since a new draft has none to clear', async () => {
      const { writer, calls } = recordingWriter();
      await writer.createDraft({ ...fields, attachPaths: [] });
      expect(attachArgs(calls[0]?.args ?? [])).toEqual([]);
    });

    it('paths replace the set, one --attach each', async () => {
      const { writer, calls } = recordingWriter();
      await writer.updateDraft('d1', { ...fields, attachPaths: ['/a', '/b'] });
      expect(attachArgs(calls[0]?.args ?? [])).toEqual(['--attach=/a', '--attach=/b']);
    });

    it('a comma in a path is escaped, since gog splits --attach on commas', async () => {
      const { writer, calls } = recordingWriter();
      await writer.updateDraft('d1', { ...fields, attachPaths: ['/tmp/Invoice, March.pdf'] });
      expect(attachArgs(calls[0]?.args ?? [])).toEqual(['--attach=/tmp/Invoice\\, March.pdf']);
    });

    it('a path gog cannot carry is refused before any spawn, without naming it', async () => {
      const { writer, calls } = recordingWriter();
      const err = await writer
        .updateDraft('d1', { ...fields, attachPaths: ['/tmp/secret\\,plan.pdf'] })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GmailDraftInputError);
      expect((err as GmailDraftInputError).code).toBe('attachments-invalid');
      expect((err as Error).message).toBe('Gmail draft refused: attachments-invalid');
      expect((err as Error).message).not.toContain('secret');
      expect(calls).toHaveLength(0);
    });

    it('forward keeps the original’s attachments, or skips them for []', async () => {
      const { writer, calls } = recordingWriter();
      await writer.forwardDraft('m1', { ...fields });
      await writer.forwardDraft('m1', { ...fields, attachPaths: [] });
      expect(attachArgs(calls[0]?.args ?? [])).toEqual([]);
      expect(calls[0]?.args).not.toContain('--skip-attachments');
      expect(calls[1]?.args).toContain('--skip-attachments');
    });

    it('forward refuses paths (gog forward has no --attach) before any spawn', async () => {
      const { writer, calls } = recordingWriter();
      const err = await writer.forwardDraft('m1', { ...fields, attachPaths: ['/a'] }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GmailDraftInputError);
      expect((err as GmailDraftInputError).code).toBe('attachments-invalid');
      expect(calls).toHaveLength(0);
    });
  });

  describe('results', () => {
    it.each([
      ['top-level id', { id: 'd1', message: { id: 'm9', threadId: 't9' } }],
      ['draft envelope', { draft: { id: 'd1', message: { id: 'm9', threadId: 't9' } } }],
      ['flat ids', { draftId: 'd1', messageId: 'm9', threadId: 't9' }],
    ])('reads the draft ref from a %s', async (_name, json) => {
      const { writer } = recordingWriter(() => ok(JSON.stringify(json)));
      expect(await writer.replyDraft('m1', fields)).toEqual({ draftId: 'd1', messageId: 'm9', threadId: 't9' });
    });

    it('a success with no readable draft id is a GmailApiError (200, unparseable draft)', async () => {
      const { writer } = recordingWriter(() => ok(JSON.stringify({ message: { id: 'm9' } })));
      const err = await writer.createDraft(fields).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GmailApiError);
      expect((err as GmailApiError).status).toBe(200);
      expect((err as GmailApiError).message).toMatch(/unparseable draft/);
    });

    it('getDraft maps 404 to gone', async () => {
      const { writer } = recordingWriter(() => ({ stdout: '', stderr: 'draft not found', code: 5 }));
      expect(await writer.getDraft('d1')).toBe('gone');
    });

    it('getDraft rethrows other failures', async () => {
      const { writer } = recordingWriter(() => ({ stdout: '', stderr: 'permission denied', code: 6 }));
      await expect(writer.getDraft('d1')).rejects.toBeInstanceOf(GmailApiError);
    });

    it('getDraft reads headers, the plain-text body and attachments', async () => {
      const draft = {
        id: 'd1',
        message: {
          id: 'm9',
          threadId: 't9',
          payload: {
            mimeType: 'multipart/mixed',
            headers: [
              { name: 'To', value: '"Ana, L" <Ana@x.com>, ben@y.org' },
              { name: 'Cc', value: 'c@z.com' },
              { name: 'Subject', value: 'Re: plans' },
              // The RFC Message-ID a lost send is matched by (BUG-016); header names are case-insensitive.
              { name: 'Message-Id', value: '<CA+draft@mail.gmail.com>' },
            ],
            parts: [
              {
                mimeType: 'multipart/alternative',
                parts: [
                  { mimeType: 'text/plain', body: { data: encodeBase64Url('Plain 你好') } },
                  { mimeType: 'text/html', body: { data: encodeBase64Url('<p>Plain 你好</p>') } },
                ],
              },
              { mimeType: 'application/pdf', filename: 'a.pdf', body: { attachmentId: 'att1', size: 1234 } },
            ],
          },
        },
      };
      const { writer, calls } = recordingWriter(() => ok(JSON.stringify({ draft })));
      expect(await writer.getDraft('d1')).toEqual({
        draftId: 'd1',
        messageId: 'm9',
        threadId: 't9',
        to: ['ana@x.com', 'ben@y.org'],
        cc: ['c@z.com'],
        bcc: [],
        subject: 'Re: plans',
        bodyText: 'Plain 你好',
        bodyHtml: '<p>Plain 你好</p>',
        bodyHtmlOnly: false,
        attachments: [{ attachmentId: 'att1', filename: 'a.pdf', mimeType: 'application/pdf', size: 1234 }],
        from: '',
        inReplyTo: null,
        references: [],
        messageIdHeader: '<CA+draft@mail.gmail.com>',
      });
      expect(calls[0]?.args.slice(0, -EXPECTED_FLAGS.length)).toEqual(['gmail', 'drafts', 'get', 'd1']);
    });

    it('does not trust an invalid attachment MIME token from gog', async () => {
      const { writer } = recordingWriter(() =>
        ok(
          JSON.stringify({
            id: 'd1',
            message: {
              id: 'm9',
              threadId: 't9',
              payload: {
                parts: [
                  {
                    mimeType: 'application/pdf\r\nX-Injected: yes',
                    filename: 'document.pdf',
                    body: { attachmentId: 'a1', size: 4 },
                  },
                ],
              },
            },
          }),
        ),
      );
      const draft = await writer.getDraft('d1');
      if (draft === 'gone') throw new Error('unexpected');
      expect(draft.attachments).toEqual([
        { attachmentId: 'a1', filename: 'document.pdf', mimeType: 'application/octet-stream', size: 4 },
      ]);
    });

    it('getDraft leaves inline parts out of the attachments (R29)', async () => {
      const part = (filename: string, headers: Array<{ name: string; value: string }>) => ({
        mimeType: 'image/png',
        filename,
        headers,
        body: { attachmentId: `id-${filename}`, size: 10 },
      });
      const draft = {
        id: 'd1',
        message: {
          id: 'm9',
          threadId: 't9',
          payload: {
            mimeType: 'multipart/mixed',
            parts: [
              { mimeType: 'text/plain', body: { data: encodeBase64Url('Hi') } },
              part('logo.png', [{ name: 'Content-ID', value: '<logo@x>' }]),
              part('sig.png', [{ name: 'Content-Disposition', value: 'INLINE; filename="sig.png"' }]),
              part('photo.png', [
                { name: 'Content-Disposition', value: 'attachment; filename="photo.png"' },
                { name: 'Content-ID', value: '<photo@x>' },
              ]),
              part('plain.png', []),
            ],
          },
        },
      };
      const { writer } = recordingWriter(() => ok(JSON.stringify({ draft })));
      const got = await writer.getDraft('d1');
      if (got === 'gone') throw new Error('unexpected');
      expect(got.attachments.map((a) => a.filename)).toEqual(['photo.png', 'plain.png']);
    });

    it('getDraft marks an HTML-only draft', async () => {
      const draft = {
        id: 'd1',
        message: {
          id: 'm9',
          threadId: 't9',
          payload: { mimeType: 'text/html', headers: [], body: { data: encodeBase64Url('<b>Hi</b>') } },
        },
      };
      const { writer } = recordingWriter(() => ok(JSON.stringify(draft)));
      const got = await writer.getDraft('d1');
      expect(got).not.toBe('gone');
      if (got === 'gone') return;
      expect(got.bodyHtmlOnly).toBe(true);
      expect(got.bodyText).toBe('');
    });

    it('findDraftByMessageId lists every draft and matches the message id', async () => {
      const list = {
        drafts: [
          { id: 'd1', message: { id: 'm1', threadId: 't1' } },
          { id: 'd2', message: { id: 'm2', threadId: 't2' } },
        ],
      };
      const { writer, calls } = recordingWriter(() => ok(JSON.stringify(list)));
      expect(await writer.findDraftByMessageId('m2')).toBe('d2');
      expect(await writer.findDraftByMessageId('m3')).toBeUndefined();
      expect(calls[0]?.args.slice(0, -EXPECTED_FLAGS.length)).toEqual(['gmail', 'drafts', 'list', '--all']);
    });

    it.each([
      ['flat', { messageId: 'm9', threadId: 't9' }],
      ['message resource', { id: 'm9', threadId: 't9', labelIds: ['SENT'] }],
      ['message envelope', { message: { id: 'm9', threadId: 't9' } }],
    ])('sendDraft reads the sent message from a %s', async (_name, json) => {
      const { writer, calls } = recordingWriter(() => ok(JSON.stringify(json)));
      expect(await writer.sendDraft('d1')).toEqual({ messageId: 'm9', threadId: 't9' });
      expect(calls[0]?.args.slice(0, -EXPECTED_FLAGS.length)).toEqual(['gmail', 'drafts', 'send', 'd1']);
    });

    it('sendDraft on exit 7 throws a 429 GmailApiError without a second spawn', async () => {
      const { writer, calls } = recordingWriter(() => ({ stdout: '', stderr: 'rate limited', code: 7 }));
      const err = await writer.sendDraft('d1').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GmailApiError);
      expect((err as GmailApiError).status).toBe(429);
      expect(calls).toHaveLength(1);
    });

    it('a save on exit 7 is not retried either', async () => {
      const { writer, calls } = recordingWriter(() => ({ stdout: '', stderr: 'rate limited', code: 7 }));
      await expect(writer.updateDraft('d1', fields)).rejects.toBeInstanceOf(GmailApiError);
      expect(calls).toHaveLength(1);
    });

    it.each([
      ['sendDraft', (w: GogGmailWriter) => w.sendDraft('d1')],
      ['createDraft', (w: GogGmailWriter) => w.createDraft(fields)],
      ['replyDraft', (w: GogGmailWriter) => w.replyDraft('m1', fields)],
      ['forwardDraft', (w: GogGmailWriter) => w.forwardDraft('m1', fields)],
    ])('%s on exit 4 throws a 401 GmailApiError after exactly one spawn', async (_name, write) => {
      const { writer, calls } = recordingWriter(() => UNAUTHORIZED);
      const err = await write(writer).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GmailApiError);
      expect((err as GmailApiError).status).toBe(401);
      expect(calls).toHaveLength(1);
    });

    it('updateDraft on exit 4 refreshes the token and succeeds on a second spawn', async () => {
      const { writer, calls } = recordingWriter((args) =>
        args[2] === 'update' && calls.length === 1 ? UNAUTHORIZED : ok(DRAFT_JSON),
      );
      expect((await writer.updateDraft('d1', fields)).draftId).toBe('d1');
      expect(calls).toHaveLength(2);
      expect(calls[1]?.env.GOG_ACCESS_TOKEN).toBe('ya29.refreshed');
    });

    it('updateDraft on a gone draft throws GmailNotFoundError', async () => {
      const { writer } = recordingWriter(() => ({ stdout: '', stderr: 'not found', code: 5 }));
      await expect(writer.updateDraft('d1', fields)).rejects.toBeInstanceOf(GmailNotFoundError);
    });
  });
});

describe('GogGmailWriter.readSentMessage (confirm-gmail-send-by-direct-read)', () => {
  const SENT_FLAGS = ['--json', '--no-input', '--readonly', '--gmail-no-send', '--enable-commands-exact=gmail.raw'];
  const SENT_JSON = JSON.stringify({
    id: 'fxs000001',
    threadId: 't9',
    labelIds: ['SENT'],
    snippet: 'never kept',
    payload: { headers: [{ name: 'message-id', value: '<bound@mail.example.test>' }] },
  });

  // Value: protects=the send check reads one message by id under a read-only helper policy; fails_when=the argv adds a flag the pinned gog refuses (2026-12-04 fixture bug) or the read can write or send; why_new=the writer had no read of a sent message; seam=GogSpawnFn argv
  it('runs exactly gmail raw <id> --format metadata under the read-only sent-read flags, once', async () => {
    const { writer, calls } = recordingWriter(() => ok(SENT_JSON));
    expect(await writer.readSentMessage('fxs000001')).toEqual({
      id: 'fxs000001',
      labelIds: ['SENT'],
      messageIdHeader: '<bound@mail.example.test>',
    });
    expect(SENT_READ_FLAGS).toEqual(SENT_FLAGS);
    expect(calls.map((call) => call.args)).toEqual([
      ['gmail', 'raw', 'fxs000001', '--format', 'metadata', ...SENT_FLAGS],
    ]);
    expect(gogArgsNeverCarryToken(calls[0]?.args ?? [], tokens.accessToken)).toBe(true);
    expect(calls[0]?.env.GOG_ACCESS_TOKEN).toBe(tokens.accessToken);
    // The draft runner's allowlist is not broadened by the sent read.
    expect(GOG_WRITER_COMMANDS).not.toContain('gmail.raw');
  });

  it('answers gone for a message Gmail does not have', async () => {
    const { writer, calls } = recordingWriter(() => ({ stdout: '', stderr: 'not found', code: 5 }));
    expect(await writer.readSentMessage('fxs000001')).toBe('gone');
    expect(calls).toHaveLength(1);
  });

  it('runs once on exit 4 and throws the 401: one check never repeats its read', async () => {
    const { writer, calls } = recordingWriter(() => UNAUTHORIZED);
    const err = await writer.readSentMessage('fxs000001').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as GmailApiError).status).toBe(401);
    expect(calls).toHaveLength(1);
  });

  it.each(['', '-x', '--format=raw', 'a b', 'id/../x'])('refuses the id %j before any spawn', async (id) => {
    const { writer, calls } = recordingWriter(() => ok(SENT_JSON));
    await expect(writer.readSentMessage(id)).rejects.toThrow('gmail-message-id-invalid');
    expect(calls).toHaveLength(0);
  });

  it('throws on a document without a message id', async () => {
    const { writer } = recordingWriter(() => ok(JSON.stringify({ labelIds: ['SENT'] })));
    await expect(writer.readSentMessage('fxs000001')).rejects.toBeInstanceOf(GmailApiError);
  });

  // Value: protects=the writer's sent read round-trips through the fixture as the pinned helper accepts it; fails_when=the fixture accepts an argv the helper refuses or loses the kept RFC Message-ID; why_new=no fixture route answered a metadata read; seam=createGmailFixture spawnFn
  it('reads a sent draft back from the fixture with SENT and the kept RFC Message-ID, and no body', async () => {
    const fixture = createGmailFixture();
    const writer = new GogGmailWriter({
      credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
      tokens: fixtureTokens(),
      binaryPath: '/fixture/gog',
      gogHome: '/fixture/home',
      spawnFn: fixture.spawnFn,
    });
    const draft = await writer.createDraft({ ...fields, html: '<p>Hello</p>', text: 'Hello' });
    const held = await writer.getDraft(draft.draftId);
    if (held === 'gone') throw new Error('draft-gone');
    const sent = await writer.sendDraft(draft.draftId);
    const read = await writer.readSentMessage(sent.messageId);
    expect(read).toEqual({ id: sent.messageId, labelIds: ['SENT'], messageIdHeader: held.messageIdHeader });
    const raw = fixture.invocations.at(-1);
    expect(raw?.args.slice(0, 5)).toEqual(['gmail', 'raw', sent.messageId, '--format', 'metadata']);
    expect(await writer.readSentMessage(draft.messageId)).toBe('gone');
  });
});

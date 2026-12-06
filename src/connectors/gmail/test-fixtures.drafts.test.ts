import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GmailTokens } from './auth.js';
import { GogGmailClient } from './gog-client.js';
import { GmailApiError, GogProcessError } from './gog-process.js';
import { GogGmailWriter, WRITER_FLAGS, type GmailDraftFields } from './gog-writer.js';
import { headerValue } from './message.js';
import {
  createGmailFixture,
  FIXTURE_SELF_EMAIL,
  FIXTURE_WORK_EMAIL,
  fixtureTokens,
  fixtureWorkTokens,
  type GmailFixture,
} from './test-fixtures.js';

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const credentials = { clientId: 'client-id', clientSecret: 'client-secret' };

function writerOver(fx: GmailFixture, tokens: GmailTokens = fixtureTokens(NOW)): GogGmailWriter {
  return new GogGmailWriter({
    credentials,
    tokens,
    binaryPath: '/nonexistent/gog',
    gogHome: '/nonexistent/gog-home',
    spawnFn: fx.spawnFn,
    fetchImpl: fx.fetchImpl,
    nowMs: () => NOW,
    sleep: () => Promise.resolve(),
  });
}

function clientOver(fx: GmailFixture, tokens: GmailTokens = fixtureTokens(NOW)): GogGmailClient {
  return new GogGmailClient({
    credentials,
    tokens,
    binaryPath: '/nonexistent/gog',
    gogHome: '/nonexistent/gog-home',
    spawnFn: fx.spawnFn,
    fetchImpl: fx.fetchImpl,
    nowMs: () => NOW,
    sleep: () => Promise.resolve(),
  });
}

const reply: GmailDraftFields = {
  to: ['anna@example.com'],
  cc: [],
  bcc: [],
  subject: 'Re: Q3 launch sync',
  body: 'Yes',
};

/** Runs one raw gog argv against the fixture, as the writer's runner would. */
function gog(fx: GmailFixture, args: string[], stdin?: string, token = fixtureTokens(NOW).accessToken) {
  return fx.spawnFn([...args, ...WRITER_FLAGS], { GOG_ACCESS_TOKEN: token }, undefined, stdin);
}

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

describe('fixture draft model', () => {
  it('downloads the exact bytes attached to a draft after the fixture is reopened', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'brief-gmail-fixture-files-'));
    const source = join(tmp, 'agenda.txt');
    const output = join(tmp, 'downloaded.txt');
    const bytes = Buffer.from('Agenda: launch sync, Thursday 10:00.\n');
    writeFileSync(source, bytes);
    const writer = writerOver(createGmailFixture({ nowMs: () => NOW, stateDir: tmp }));
    const ref = await writer.createDraft({ ...reply, attachPaths: [source] });
    const reopened = createGmailFixture({ nowMs: () => NOW, stateDir: tmp });
    const draft = await writerOver(reopened).getDraft(ref.draftId);
    if (draft === 'gone') throw new Error('draft missing');
    expect(draft.attachments).toHaveLength(1);
    await clientOver(reopened).downloadSourceAttachment(ref.messageId, draft.attachments[0]!.attachmentId, output);
    expect(readFileSync(output)).toEqual(bytes);
  });
  it('reply → update → send lands a SENT message in history and the draft is gone', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const client = clientOver(fx);

    const created = await writer.replyDraft('fx000001', reply);
    expect(created.draftId).toMatch(/^r\d+$/);
    expect(created.messageId).toMatch(/^fxd/);
    expect(created.threadId).toBe('fx000001');

    const updated = await writer.updateDraft(created.draftId, { ...reply, body: 'Yes, Thursday' });
    expect(updated.draftId).toBe(created.draftId);
    expect(updated.messageId).not.toBe(created.messageId);
    expect(updated.threadId).toBe('fx000001');

    const draft = await writer.getDraft(created.draftId);
    if (draft === 'gone') throw new Error('draft missing');
    expect(draft.bodyText).toBe('Yes, Thursday');
    expect(draft.to).toEqual(['anna@example.com']);
    expect(draft.subject).toBe('Re: Q3 launch sync');
    // The replaced revision is gone from the mailbox.
    expect((await client.batchGetMessages([created.messageId])).get(created.messageId)).toBe('not-found');

    const before = (await client.getProfile()).historyId;
    const sent = await writer.sendDraft(created.draftId);
    expect(sent.threadId).toBe('fx000001');

    const history = await client.listHistory(before);
    const added = history.history.flatMap((h) => h.messagesAdded ?? []).map((a) => a.message.id);
    expect(added).toEqual([sent.messageId]);
    expect(Number(history.historyId)).toBeGreaterThan(Number(before));

    const got = (await client.batchGetMessages([sent.messageId])).get(sent.messageId);
    if (!got || got === 'not-found') throw new Error('sent message missing');
    expect(got.labelIds).toEqual(['SENT']);
    expect(got.threadId).toBe('fx000001');
    expect(headerValue(got, 'From')).toContain(FIXTURE_SELF_EMAIL);
    expect(headerValue(got, 'To')).toContain('anna@example.com');

    expect(await writer.getDraft(created.draftId)).toBe('gone');
    expect(await writer.findDraftByMessageId(updated.messageId)).toBeUndefined();
  });

  // Value: protects=R69, the fake reports a draft revision leaving the mailbox (replaced, sent or deleted) as Gmail
  // does, so Brief's checks drop its row from Drafts; fails_when=history lists only additions and removed revisions
  // stay held forever in fixture mode; why_new=final fix wave E; seam=users.history.list messagesDeleted
  it('R69: a replaced revision, a sent draft and a deleted draft are reported as messagesDeleted', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const client = clientOver(fx);
    const start = (await client.getProfile()).historyId;
    const created = await writer.replyDraft('fx000001', reply);
    const updated = await writer.updateDraft(created.draftId, { ...reply, body: 'Yes, Thursday' });
    const dropped = await writer.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Hi', body: 'Two' });
    await writer.deleteDraft(dropped.draftId);
    const sent = await writer.sendDraft(created.draftId);
    const history = await client.listHistory(start);
    const deleted = history.history.flatMap((h) => h.messagesDeleted ?? []).map((d) => d.message.id);
    expect(deleted).toEqual([created.messageId, dropped.messageId, updated.messageId]);
    const added = history.history.flatMap((h) => h.messagesAdded ?? []).map((a) => a.message.id);
    expect(added).toEqual([sent.messageId]);
    // In history-id order, each entry one change.
    const ids = history.history.map((h) => Number(h.id));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    // A start past them reports nothing of them.
    expect((await client.listHistory(history.historyId)).history).toEqual([]);
  });

  it('deleteDraft removes the draft and its message', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const keep = await writer.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Hi', body: 'One' });
    const drop = await writer.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Hi', body: 'Two' });
    expect(drop.threadId).toBe(drop.messageId);

    expect(await writer.findDraftByMessageId(drop.messageId)).toBe(drop.draftId);
    await writer.deleteDraft(drop.draftId);
    expect(await writer.getDraft(drop.draftId)).toBe('gone');
    expect(await writer.findDraftByMessageId(drop.messageId)).toBeUndefined();
    expect(await writer.findDraftByMessageId(keep.messageId)).toBe(keep.draftId);
    expect((await clientOver(fx).batchGetMessages([drop.messageId])).get(drop.messageId)).toBe('not-found');
    await expect(writer.deleteDraft(drop.draftId)).rejects.toThrow(GmailApiError);
  });

  it('a draft made under a fixture-work- token belongs to the work mailbox', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const work = writerOver(fx, fixtureWorkTokens(NOW));
    const user = writerOver(fx);
    const ref = await work.replyDraft('fw000001', { ...reply, to: [], subject: 'Re: Roadmap review' });

    const draft = await work.getDraft(ref.draftId);
    if (draft === 'gone') throw new Error('draft missing');
    expect(draft.to).toEqual(['priya@example.com']);
    expect(await user.getDraft(ref.draftId)).toBe('gone');
    expect(await user.findDraftByMessageId(ref.messageId)).toBeUndefined();

    const sent = await work.sendDraft(ref.draftId);
    const got = (await clientOver(fx, fixtureWorkTokens(NOW)).batchGetMessages([sent.messageId])).get(sent.messageId);
    if (!got || got === 'not-found') throw new Error('sent message missing');
    expect(headerValue(got, 'From')).toContain(FIXTURE_WORK_EMAIL);
    expect((await clientOver(fx).batchGetMessages([sent.messageId])).get(sent.messageId)).toBe('not-found');
  });

  it('reply quotes the original; update drops the quote unless --quote, which restores it', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const ref = await writer.replyDraft('fx000001', reply);
    const text = async (): Promise<string> => {
      const d = await writer.getDraft(ref.draftId);
      if (d === 'gone') throw new Error('draft missing');
      return d.bodyText;
    };
    expect(await text()).toMatch(/^Yes\n\n.*wrote:\n> Can we move the Q3 launch sync to Thursday\?$/s);

    await writer.updateDraft(ref.draftId, { ...reply, body: 'Yes again' });
    expect(await text()).toBe('Yes again');

    const res = await gog(
      fx,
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
    expect(await text()).toMatch(/^Third\n\n.*wrote:\n> Can we move/s);
  });

  it('the writer’s update with quote keeps a reply’s quote, and without it drops it', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const ref = await writer.replyDraft('fx000001', reply);
    const text = async (): Promise<string> => {
      const d = await writer.getDraft(ref.draftId);
      if (d === 'gone') throw new Error('draft missing');
      return d.bodyText;
    };
    await writer.updateDraft(ref.draftId, { ...reply, body: 'Kept', quote: true });
    expect(await text()).toMatch(/^Kept\n\n.*wrote:\n> Can we move the Q3 launch sync to Thursday\?$/s);
    await writer.updateDraft(ref.draftId, { ...reply, body: 'Dropped' });
    expect(await text()).toBe('Dropped');
  });

  it('reply recipient flags add to the sender gog derives, moving an address between fields', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const ref = await writer.replyDraft('fx000005', {
      to: ['anna@example.com'],
      cc: ['carol@partner.example', 'bob@icloud.com'],
      bcc: [],
      subject: 'Re: Contract draft',
      body: 'Thanks',
    });
    const d = await writer.getDraft(ref.draftId);
    if (d === 'gone') throw new Error('draft missing');
    expect(d.to).toEqual(['anna@example.com']);
    expect(d.cc).toEqual(['carol@partner.example', 'bob@icloud.com']);
  });

  it('forward carries the original text and attachments; update drops the text and keeps the attachments', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW, attachmentFixtures: true });
    const writer = writerOver(fx);
    const ref = await writer.forwardDraft('fx000001', { ...reply, to: ['bob@icloud.com'], body: 'FYI' });
    expect(ref.threadId).toBe(ref.messageId);
    const first = await writer.getDraft(ref.draftId);
    if (first === 'gone') throw new Error('draft missing');
    expect(first.subject).toBe('Fwd: Q3 launch sync');
    expect(first.bodyText).toMatch(/^FYI\n\n---------- Forwarded message ---------\n/);
    expect(first.attachments.map((a) => a.filename)).toEqual(['report.pdf', 'report.pdf']);

    await writer.updateDraft(ref.draftId, {
      to: ['bob@icloud.com'],
      cc: [],
      bcc: [],
      subject: 'Fwd: x',
      body: 'FYI 2',
    });
    const second = await writer.getDraft(ref.draftId);
    if (second === 'gone') throw new Error('draft missing');
    expect(second.bodyText).toBe('FYI 2');
    expect(second.attachments.map((a) => a.filename)).toEqual(['report.pdf', 'report.pdf']);
    expect(second.attachments[0]?.attachmentId).not.toBe(first.attachments[0]?.attachmentId);

    const skipped = await writer.forwardDraft('fx000001', {
      ...reply,
      to: ['bob@icloud.com'],
      body: '',
      attachPaths: [],
    });
    const third = await writer.getDraft(skipped.draftId);
    if (third === 'gone') throw new Error('draft missing');
    expect(third.attachments).toEqual([]);
  });

  it('attach replaces the set (escaped commas kept), clear-attachments empties it, and omitting keeps it', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'fx-drafts-'));
    const a = join(tmp, 'a,b.txt');
    const b = join(tmp, 'c.txt');
    writeFileSync(a, 'hello');
    writeFileSync(b, 'hi');
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const base = { to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Files', body: 'See attached' };
    const ref = await writer.createDraft({ ...base, attachPaths: [a, b] });
    const names = async (): Promise<Array<[string, number]>> => {
      const d = await writer.getDraft(ref.draftId);
      if (d === 'gone') throw new Error('draft missing');
      return d.attachments.map((x) => [x.filename, x.size]);
    };
    expect(await names()).toEqual([
      ['a,b.txt', 5],
      ['c.txt', 2],
    ]);
    await writer.updateDraft(ref.draftId, base);
    expect(await names()).toHaveLength(2);
    await writer.updateDraft(ref.draftId, { ...base, attachPaths: [b] });
    expect(await names()).toEqual([['c.txt', 2]]);
    await writer.updateDraft(ref.draftId, { ...base, attachPaths: [] });
    expect(await names()).toEqual([]);
  });

  it('update keeps To when --to is omitted and clears a recipient field passed empty', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const writer = writerOver(fx);
    const ref = await writer.createDraft({
      to: ['bob@icloud.com'],
      cc: ['anna@example.com'],
      bcc: [],
      subject: 'S',
      body: 'B',
    });
    const res = await gog(
      fx,
      ['gmail', 'drafts', 'update', ref.draftId, '--cc=', '--subject=S', '--body-file', '-'],
      'B2',
    );
    expect(res.code).toBe(0);
    const d = await writer.getDraft(ref.draftId);
    if (d === 'gone') throw new Error('draft missing');
    expect(d.to).toEqual(['bob@icloud.com']);
    expect(d.cc).toEqual([]);
  });

  it('refuses what gog refuses: blank subject or body, a body in argv, unknown flags, disabled commands', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const created = await writerOver(fx).createDraft({ to: ['b@x.com'], cc: [], bcc: [], subject: 'S', body: 'B' });
    const blankBody = await gog(
      fx,
      ['gmail', 'drafts', 'create', '--to=b@x.com', '--subject=S', '--body-file', '-'],
      '  ',
    );
    expect(blankBody.code).toBe(2);
    const blankSubject = await gog(
      fx,
      ['gmail', 'drafts', 'create', '--to=b@x.com', '--subject= ', '--body-file', '-'],
      'B',
    );
    expect(blankSubject.code).toBe(2);
    const noSubject = await gog(fx, ['gmail', 'drafts', 'update', created.draftId, '--body-file', '-'], 'B');
    expect(noSubject.code).toBe(2);
    const replyBlank = await gog(fx, ['gmail', 'drafts', 'reply', 'fx000001', '--body-file', '-'], '');
    expect(replyBlank.code).toBe(2);
    const bodyInArgv = await gog(fx, ['gmail', 'drafts', 'create', '--subject=S', '--body=Yes']);
    expect(bodyInArgv.code).toBe(64);
    const forwardSubject = await gog(
      fx,
      ['gmail', 'drafts', 'forward', 'fx000001', '--subject=S', '--note-file', '-'],
      '',
    );
    expect(forwardSubject.code).toBe(2);
    const deleteNoForce = await gog(fx, ['gmail', 'drafts', 'delete', created.draftId]);
    expect(deleteNoForce.code).toBe(2);
    const readFlags = await fx.spawnFn(
      ['gmail', 'drafts', 'send', created.draftId, '--json', '--no-input', '--enable-commands-exact=gmail.raw'],
      { GOG_ACCESS_TOKEN: fixtureTokens(NOW).accessToken },
    );
    expect(readFlags.code).toBe(2);
    // Nothing above wrote a draft beyond the first.
    const list = await gog(fx, ['gmail', 'drafts', 'list', '--all']);
    expect((JSON.parse(list.stdout) as { drafts: unknown[] }).drafts).toHaveLength(1);
    await expect(
      writerOver(fx).updateDraft(created.draftId, {
        to: [],
        cc: [],
        bcc: [],
        subject: 'S',
        body: 'B',
        attachPaths: ['/nonexistent/x'],
      }),
    ).rejects.toThrow(GogProcessError);
  });

  it('get on a missing draft exits 5 with a 404 envelope, as real gog does', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const res = await gog(fx, ['gmail', 'drafts', 'get', 'r999999']);
    expect(res.code).toBe(5);
    expect((JSON.parse(res.stdout) as { error: { code: number } }).error.code).toBe(404);
  });
});

// Main writes through one fixture, the backfill worker reads through a fresh one per check (Ruling R66): with a
// shared `stateDir` both see one draft model.
describe('fixture draft model shared through stateDir', () => {
  const STATIC_IDS = ['fx000001', 'fx000002', 'fx000003', 'fx000004', 'fx000005', 'fx000006'];

  it('a sent reply, a kept draft and a discarded one reach a second fixture; the read corpus is unchanged', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'brief-fx-state-'));
    const main = createGmailFixture({ nowMs: () => NOW, stateDir: tmp });
    // Built before any write, as a worker check that starts while the user composes.
    const worker = createGmailFixture({ nowMs: () => NOW, attachmentFixtures: true, stateDir: tmp });
    const workerClient = clientOver(worker);
    const writer = writerOver(main);

    const before = (await workerClient.getProfile()).historyId;
    const replied = await writer.replyDraft('fx000001', reply);
    const sent = await writer.sendDraft(replied.draftId);
    const kept = await writer.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Hi', body: 'Kept' });
    const dropped = await writer.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Hi', body: 'Gone' });
    await writer.deleteDraft(dropped.draftId);

    const history = await workerClient.listHistory(before);
    const added = history.history.flatMap((h) => h.messagesAdded ?? []).map((a) => a.message.id);
    expect(added).toEqual([sent.messageId, kept.messageId]);
    expect(Number(history.historyId)).toBeGreaterThan(Number(before));
    const got = await workerClient.batchGetMessages([sent.messageId, kept.messageId, dropped.messageId]);
    const labels = (id: string): string[] | undefined => {
      const m = got.get(id);
      return m === undefined || m === 'not-found' ? undefined : m.labelIds;
    };
    expect(labels(sent.messageId)).toEqual(['SENT']);
    expect(labels(kept.messageId)).toEqual(['DRAFT']);
    expect(got.get(dropped.messageId)).toBe('not-found');
    expect((await workerClient.batchGetMessages([replied.messageId])).get(replied.messageId)).toBe('not-found');

    // The read corpus: the same messages as a fixture with no state at all.
    const plain = clientOver(createGmailFixture({ nowMs: () => NOW, attachmentFixtures: true }));
    expect(await workerClient.batchGetMessages(STATIC_IDS)).toEqual(await plain.batchGetMessages(STATIC_IDS));

    // A fixture built later (a relaunched main) continues the same model: the kept draft is there, the ids go on.
    const later = writerOver(createGmailFixture({ nowMs: () => NOW, stateDir: tmp }));
    const draft = await later.getDraft(kept.draftId);
    if (draft === 'gone') throw new Error('kept draft missing');
    expect(draft.bodyText).toBe('Kept');
    expect(await later.getDraft(replied.draftId)).toBe('gone');
    const next = await later.createDraft({ to: [], cc: [], bcc: [], subject: 'Next', body: 'Next' });
    expect([replied.draftId, kept.draftId, dropped.draftId]).not.toContain(next.draftId);
    expect([replied.messageId, kept.messageId, dropped.messageId]).not.toContain(next.messageId);

    // The second mailbox shares the file but none of the first one's drafts.
    const workClient = clientOver(worker, fixtureWorkTokens(NOW));
    expect((await workClient.batchGetMessages([kept.messageId])).get(kept.messageId)).toBe('not-found');

    // One state file, written whole: no temp file is left beside it.
    expect(readdirSync(tmp)).toEqual(['gmail-fixture-drafts.json']);
  });

  it('without stateDir two fixtures share nothing and nothing is written', async () => {
    const first = createGmailFixture({ nowMs: () => NOW });
    const second = createGmailFixture({ nowMs: () => NOW });
    const created = await writerOver(first).createDraft({ to: [], cc: [], bcc: [], subject: 'S', body: 'B' });
    expect(await writerOver(second).getDraft(created.draftId)).toBe('gone');
  });
});

// Value: protects=the fixture's `gmail raw` accepts exactly what pinned gog v0.40.0 accepts (`gog gmail raw --help`: `--format="full" Gmail format: full|metadata|minimal|raw`; a command missing from `--enable-commands-exact` exits 2); fails_when=a test passes on an argv the real helper refuses (2026-12-04 fixture bug); why_new=the raw route ignored the format and the exact-command list; seam=createGmailFixture spawnFn
describe('fixture gmail raw rules (confirm-gmail-send-by-direct-read)', () => {
  const token = { GOG_ACCESS_TOKEN: fixtureTokens(NOW).accessToken };
  const run = (fx: GmailFixture, args: string[]) => fx.spawnFn(args, token, undefined);

  it('refuses a format the helper does not know, and a raw read the exact-command list does not enable', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    expect((await run(fx, ['gmail', 'raw', 'fx000001', '--format', 'bogus', '--json'])).code).toBe(2);
    expect((await run(fx, ['gmail', 'raw', 'fx000001', '--format', 'metadata', ...WRITER_FLAGS])).code).toBe(2);
    const enabled = await run(fx, [
      'gmail',
      'raw',
      'fx000001',
      '--format',
      'metadata',
      '--json',
      '--no-input',
      '--readonly',
      '--gmail-no-send',
      '--enable-commands-exact=gmail.raw',
    ]);
    expect(enabled.code).toBe(0);
  });

  it('answers metadata with the labels and headers and no body parts', async () => {
    const fx = createGmailFixture({ nowMs: () => NOW });
    const full = JSON.parse((await run(fx, ['gmail', 'raw', 'fx000001', '--format', 'full', '--json'])).stdout) as {
      payload: { parts?: unknown[] };
    };
    expect(full.payload.parts?.length).toBeGreaterThan(0);
    const meta = JSON.parse((await run(fx, ['gmail', 'raw', 'fx000001', '--format', 'metadata', '--json'])).stdout) as {
      id: string;
      labelIds: string[];
      payload: { parts?: unknown[]; body?: unknown };
    };
    expect(meta.id).toBe('fx000001');
    expect(meta.labelIds.length).toBeGreaterThan(0);
    expect(headerValue(meta as never, 'Message-ID')).toBeTruthy();
    expect(meta.payload.parts).toBeUndefined();
    expect(meta.payload.body).toBeUndefined();
  });
});

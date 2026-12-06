/**
 * GmailComposeService (add-gmail-compose task 5.2) over the in-process gog
 * fixture through a real GogGmailWriter: every write the service makes is a
 * fake gog spawn recorded in `spawned`, and every timer runs on a manual clock.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { open, type Db } from '../db/index';
import { gmailAttachments } from '../db/gmail/gmail';
import { seedRecord } from '../db/rag/testing';
import type { SourcePayloads } from '../source/contract';
import type { GogRunResult, GogSpawnFn } from '../connectors/gmail/gog-process';
import { GogGmailWriter } from '../connectors/gmail/gog-writer';
import { encodeBase64Url } from '../connectors/gmail/mime';
import {
  createGmailFixture,
  FIXTURE_SELF_EMAIL,
  fixtureTokens,
  type GmailFixture,
} from '../connectors/gmail/test-fixtures';
import {
  COMPOSE_HOLD_IDLE_MS,
  COMPOSE_HOLD_LEASE_MS,
  COMPOSE_HOLD_RENEW_MS,
  UNDO_SEND_MS,
  type ComposeFields,
  type ComposeStatus,
} from '../shared/web/gmailCompose';
import { GMAIL_NOT_CONFIGURED } from './sources/google/status';
import { GmailComposeService, type GmailComposeDeps } from './gmailCompose';

const T0 = Date.UTC(2026, 9, 16, 12, 0, 0);
const credentials = { clientId: 'client-id', clientSecret: 'client-secret' };

/** Lets every queued promise and fake spawn run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 50; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

class ManualClock {
  now = T0;
  private seq = 0;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  readonly setTimer = (fn: () => void, ms: number): unknown => {
    this.seq += 1;
    this.timers.set(this.seq, { at: this.now + ms, fn });
    return this.seq;
  };
  readonly clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };
  /** Moves time forward, firing each due timer at its own instant. */
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await settle();
      const next = [...this.timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.now = next[1].at;
      next[1].fn();
    }
    this.now = end;
    await settle();
  }
}

function envelope(code: number, status: string, message: string, reason: string): GogRunResult {
  return {
    stdout: JSON.stringify({ error: { code, message, errors: [{ message, domain: 'global', reason }], status } }),
    stderr: `gog: request failed: ${message}\n`,
    code: 1,
  };
}
const rateLimited = (): GogRunResult =>
  envelope(429, 'RESOURCE_EXHAUSTED', 'Too many concurrent requests for user.', 'rateLimitExceeded');
const serverError = (): GogRunResult => envelope(500, 'INTERNAL', 'Backend Error', 'backendError');
const spawnFailure = (): GogRunResult => ({
  stdout: '',
  stderr: '',
  code: null,
  spawnError: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
});

/** A promise the test resolves by hand: a spawn held in flight. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

type Intercept = (sub: string, pass: () => Promise<GogRunResult>) => Promise<GogRunResult> | GogRunResult | undefined;

interface Harness {
  service: GmailComposeService;
  fx: GmailFixture;
  clock: ManualClock;
  statuses: ComposeStatus[];
  /** Every gog spawn: the drafts subcommand, the argv, the stdin and, once it answered, the result. */
  spawned: Array<{ sub: string; args: string[]; stdin: string | undefined; result?: GogRunResult }>;
  subs: () => string[];
  requestCheck: ReturnType<typeof vi.fn>;
  intercept: (fn: Intercept | undefined) => void;
  setGeneration: (n: number | undefined) => void;
  accountId: string;
  /** A writer outside the service, to look at or change the fixture's drafts. */
  side: GogGmailWriter;
  last: () => ComposeStatus | undefined;
}

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  // Failure paths log by design; the last describe reads what they logged.
  for (const m of ['error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

type Role = 'sender' | 'to' | 'cc';
function seedMail(key: string, subject: string, parties: Array<[Role, string]>, labels = ['INBOX']): string {
  return seedRecord(db, 'gmail', key, {
    accountKey: FIXTURE_SELF_EMAIL,
    edit: (p) => {
      const g = p as SourcePayloads['gmail'];
      g.headers = [{ name: 'Subject', value: subject }];
      g.participants = parties.map(([role, value]) => ({ role, kind: 'email', value }));
      g.labels = labels;
    },
  }).id;
}

function harness(over: Partial<GmailComposeDeps> = {}): Harness {
  const fx = createGmailFixture({ nowMs: () => T0 });
  const clock = new ManualClock();
  const statuses: ComposeStatus[] = [];
  const spawned: Harness['spawned'] = [];
  let intercept: Intercept | undefined;
  let generation: number | undefined = 1;
  const accountId = seedRecord(db, 'gmail', 'seed-account', { accountKey: FIXTURE_SELF_EMAIL }).account_id;
  const spawnFn: GogSpawnFn = async (args, env, signal, stdin) => {
    const sub = args[0] === 'gmail' && args[1] === 'drafts' ? String(args[2]) : args.slice(0, 2).join(' ');
    const entry: Harness['spawned'][number] = { sub, args: [...args], stdin };
    spawned.push(entry);
    const hit = intercept?.(sub, () => fx.spawnFn(args, env, signal, stdin));
    entry.result = await (hit ?? fx.spawnFn(args, env, signal, stdin));
    return entry.result;
  };
  const writer = (signal?: AbortSignal): GogGmailWriter =>
    new GogGmailWriter({
      credentials,
      tokens: fixtureTokens(T0),
      binaryPath: '/nonexistent/gog',
      gogHome: '/nonexistent/gog-home',
      spawnFn,
      fetchImpl: fx.fetchImpl,
      nowMs: () => clock.now,
      sleep: () => Promise.resolve(),
      ...(signal ? { signal } : {}),
    });
  const side = new GogGmailWriter({
    credentials,
    tokens: fixtureTokens(T0),
    binaryPath: '/nonexistent/gog',
    gogHome: '/nonexistent/gog-home',
    spawnFn: fx.spawnFn,
    fetchImpl: fx.fetchImpl,
    nowMs: () => T0,
  });
  const requestCheck = vi.fn();
  const service = new GmailComposeService({
    db: () => db,
    canSend: () => true,
    writerFor: (_id, signal) => writer(signal),
    accountAddress: (id) => (id === accountId ? FIXTURE_SELF_EMAIL : undefined),
    generation: (id) => (id === accountId ? generation : undefined),
    requestCheck,
    send: (_event: string, ...payload: unknown[]) => {
      statuses.push(payload[0] as ComposeStatus);
    },
    pickFiles: () => Promise.resolve([]),
    fileSize: () => 0,
    attachmentCopyPath: async () => undefined,
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    holdReads: () => undefined,
    ...over,
  });
  return {
    service,
    fx,
    clock,
    statuses,
    spawned,
    subs: () => spawned.map((s) => s.sub),
    requestCheck,
    intercept: (fn) => {
      intercept = fn;
    },
    setGeneration: (n) => {
      generation = n;
    },
    accountId,
    side,
    last: () => statuses.at(-1),
  };
}

const replyRecord = (): string =>
  seedMail('fx000001', 'Q3 launch sync', [
    ['sender', 'anna@example.com'],
    ['to', FIXTURE_SELF_EMAIL],
  ]);
const replyAllRecord = (): string =>
  seedMail('fx000005', 'Contract draft', [
    ['sender', 'carol@partner.example'],
    ['to', 'Fixture-User@gmail.com'],
    ['to', 'anna@example.com'],
    ['cc', 'bob@icloud.com'],
  ]);

const fields = (over: Partial<ComposeFields> = {}): ComposeFields => ({
  to: 'bob@icloud.com',
  cc: '',
  bcc: '',
  subject: 'Hello',
  body: 'Hi Bob',
  ...over,
});

/** Opens a New message and saves it once, so a draft exists. */
async function savedNew(h: Harness): Promise<string> {
  const session = await h.service.open({ kind: 'new', accountId: h.accountId });
  await h.service.save(session.composeId, fields());
  expect(h.subs()).toEqual(['create']);
  return session.composeId;
}

async function draftOf(h: Harness, draftId: string) {
  const d = await h.side.getDraft(draftId);
  if (d === 'gone') throw new Error('draft missing');
  return d;
}

/** The draft id the newest create, reply or forward answered with. */
function createdDraftId(h: Harness): string {
  for (const s of [...h.spawned].reverse()) {
    if ((s.sub === 'create' || s.sub === 'reply' || s.sub === 'forward') && s.result?.code === 0) {
      const json = JSON.parse(s.result.stdout) as { draftId?: string; draft?: { id?: string } };
      const id = json.draftId ?? json.draft?.id;
      if (id) return id;
    }
  }
  throw new Error('nothing created');
}

function lastDraftId(h: Harness): string {
  for (const s of [...h.spawned].reverse()) {
    if (s.sub === 'update' || s.sub === 'get' || s.sub === 'send' || s.sub === 'delete') {
      const id = s.args[3];
      if (id) return id;
    }
  }
  throw new Error('no draft id seen');
}

describe('open', () => {
  it('writes nothing and fills Reply, Reply all, Forward and New from the held message', async () => {
    const h = harness();
    const reply = replyRecord();
    const all = replyAllRecord();
    const own = seedMail('fx000002', 'RE: Q3 launch sync', [
      ['sender', FIXTURE_SELF_EMAIL],
      ['to', 'anna@example.com'],
    ]);

    const r = await h.service.open({ kind: 'reply', recordId: reply });
    expect(r).toMatchObject({
      accountId: h.accountId,
      from: FIXTURE_SELF_EMAIL,
      fields: { to: 'anna@example.com', cc: '', bcc: '', subject: 'Re: Q3 launch sync', body: '' },
      attachments: [],
      htmlOnlyDraft: false,
      reused: false,
    });
    const ra = await h.service.open({ kind: 'reply-all', recordId: all });
    expect(ra.fields).toMatchObject({
      to: 'carol@partner.example, anna@example.com',
      cc: 'bob@icloud.com',
      subject: 'Re: Contract draft',
    });
    // A reply to the account's own message goes to its recipients; an existing prefix is not doubled.
    const ro = await h.service.open({ kind: 'reply', recordId: own });
    expect(ro.fields).toMatchObject({ to: 'anna@example.com', subject: 'RE: Q3 launch sync' });
    const fw = await h.service.open({ kind: 'forward', recordId: reply });
    expect(fw.fields).toMatchObject({ to: '', cc: '', subject: 'Fwd: Q3 launch sync', body: '' });
    const nw = await h.service.open({ kind: 'new', accountId: h.accountId });
    expect(nw).toMatchObject({
      from: FIXTURE_SELF_EMAIL,
      fields: { to: '', cc: '', bcc: '', subject: '', body: '' },
    });
    expect(new Set([r, ra, ro, fw, nw].map((s) => s.composeId)).size).toBe(5);
    expect(h.spawned).toEqual([]);
  });

  it('own message to self → To is the account, for Reply and Reply all (R71)', async () => {
    const h = harness();
    const self = seedMail('fx000003', 'Note to self', [
      ['sender', FIXTURE_SELF_EMAIL],
      ['to', FIXTURE_SELF_EMAIL],
      ['cc', FIXTURE_SELF_EMAIL],
    ]);
    const r = await h.service.open({ kind: 'reply', recordId: self });
    expect(r.fields).toMatchObject({ to: FIXTURE_SELF_EMAIL, cc: '', bcc: '', subject: 'Re: Note to self' });
    await h.service.close(r.composeId, r.fields);
    const ra = await h.service.open({ kind: 'reply-all', recordId: self });
    expect(ra.fields).toMatchObject({ to: FIXTURE_SELF_EMAIL, cc: '', bcc: '' });
    expect(h.spawned).toEqual([]);
  });

  it('rejects compose-not-allowed without the grant, and maps a writer that cannot be built (R22)', async () => {
    const reply = replyRecord();
    const writerFor = vi.fn(() => null);
    const none = harness({ canSend: () => false, writerFor });
    await expect(none.service.open({ kind: 'reply', recordId: reply })).rejects.toThrow('compose-not-allowed');
    expect(writerFor).not.toHaveBeenCalled();
    const nullWriter = harness({ writerFor: () => null });
    await expect(nullWriter.service.open({ kind: 'reply', recordId: reply })).rejects.toThrow('compose-not-allowed');
    const revoked = harness({
      writerFor: () => {
        throw new Error('reconnect-needed');
      },
    });
    await expect(revoked.service.open({ kind: 'reply', recordId: reply })).rejects.toThrow('reconnect-needed');
    const unconfigured = harness({
      writerFor: () => {
        throw new Error(GMAIL_NOT_CONFIGURED);
      },
    });
    await expect(unconfigured.service.open({ kind: 'new', accountId: unconfigured.accountId })).rejects.toThrow(
      /^helper-unavailable$/,
    );
    const gone = harness();
    gone.setGeneration(undefined);
    await expect(gone.service.open({ kind: 'reply', recordId: reply })).rejects.toThrow('account-removed');
    for (const h of [none, nullWriter, revoked, unconfigured, gone]) expect(h.spawned).toEqual([]);
  });
});

describe('save', () => {
  it('a Reply is created at its first words, then updated with --quote; blank bodies write nothing', async () => {
    const h = harness();
    const s = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    await h.service.save(s.composeId, { ...s.fields, body: '   ' });
    expect(h.spawned).toEqual([]);

    await h.service.save(s.composeId, { ...s.fields, body: 'Yes' });
    // gog's draft already holds exactly these recipients: no follow-up update.
    expect(h.subs()).toEqual(['reply', 'get']);
    expect(h.spawned[0]?.args).toContain('fx000001');
    expect(h.spawned[0]?.stdin).toBe('Yes');
    expect(h.statuses.map((x) => x.state)).toEqual(['saving', 'saved']);
    expect(h.last()).toEqual({ composeId: s.composeId, state: 'saved', at: T0, attachments: [] });

    await h.service.save(s.composeId, { ...s.fields, body: 'Yes, Thursday' });
    expect(h.subs()).toEqual(['reply', 'get', 'update']);
    expect(h.spawned[2]?.args).toContain('--quote');
    const draft = await draftOf(h, lastDraftId(h));
    expect(draft.bodyText).toMatch(/^Yes, Thursday\n\n.*wrote:\n> /s);

    // Unchanged fields write nothing.
    await h.service.save(s.composeId, { ...s.fields, body: 'Yes, Thursday' });
    expect(h.subs()).toHaveLength(3);
  });

  it('a reply whose recipients differ from what gog derived gets one exact update', async () => {
    const h = harness();
    const s = await h.service.open({ kind: 'reply-all', recordId: replyAllRecord() });
    await h.service.save(s.composeId, { ...s.fields, body: 'Thanks all' });
    expect(h.subs()).toEqual(['reply', 'get']);

    // A second Reply all on the same message continues the first session (R49), so a fresh service shows the update.
    const h2 = harness();
    const t = await h2.service.open({ kind: 'reply-all', recordId: replyAllRecord() });
    await h2.service.save(t.composeId, { ...t.fields, to: 'anna@example.com', body: 'Only Anna' });
    expect(h2.subs()).toEqual(['reply', 'get', 'update']);
    const update = h2.spawned[2];
    expect(update?.args).toContain('--quote');
    const draft = await draftOf(h2, String(update?.args[3]));
    expect(draft.to).toEqual(['anna@example.com']);
    expect(draft.cc).toEqual(['bob@icloud.com']);
  });

  it('a Forward keeps the forwarded text under each later update', async () => {
    const h = harness();
    const s = await h.service.open({ kind: 'forward', recordId: replyRecord() });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    expect(h.subs()).toEqual(['forward', 'get']);
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI again' });
    expect(h.subs()).toEqual(['forward', 'get', 'update']);
    expect(h.spawned[2]?.args).not.toContain('--quote');
    const draft = await draftOf(h, lastDraftId(h));
    expect(draft.bodyText).toMatch(/^FYI again\n\n---------- Forwarded message ---------\n/);
    expect(draft.bodyText).not.toMatch(/\nFYI\n/);
    expect(draft.subject).toBe('Fwd: Q3 launch sync');
  });

  it('a New message is created with the session fields, and a blank subject writes nothing', async () => {
    const h = harness();
    const s = await h.service.open({ kind: 'new', accountId: h.accountId });
    await h.service.save(s.composeId, fields({ subject: ' ' }));
    expect(h.spawned).toEqual([]);
    expect(h.last()).toEqual({ composeId: s.composeId, state: 'save-failed', code: 'subject-required' });
    await h.service.save(s.composeId, fields({ cc: 'Anna <anna@example.com>' }));
    expect(h.subs()).toEqual(['create']);
    expect(h.spawned[0]?.args).toEqual(expect.arrayContaining(['--to=bob@icloud.com', '--cc=anna@example.com']));
    expect(h.spawned[0]?.stdin).toBe('Hi Bob');
  });

  it('an address that is not one fails the save without writing', async () => {
    const h = harness();
    const s = await h.service.open({ kind: 'new', accountId: h.accountId });
    await h.service.save(s.composeId, fields({ to: 'ana@' }));
    expect(h.spawned).toEqual([]);
    expect(h.last()).toMatchObject({ state: 'save-failed', code: 'invalid-address' });
  });

  it('queues saves per draft: three saves during one update make exactly two updates, the last with the newest fields', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : undefined));
    const one = h.service.save(id, fields({ body: 'one' }));
    await settle();
    const two = h.service.save(id, fields({ body: 'two' }));
    const three = h.service.save(id, fields({ body: 'three' }));
    await settle();
    expect(h.subs()).toEqual(['create', 'update']);
    g.open();
    await Promise.all([one, two, three]);
    expect(h.subs()).toEqual(['create', 'update', 'update']);
    expect(h.spawned.map((s) => s.stdin)).toEqual(['Hi Bob', 'one', 'three']);
  });

  it('an update answered 404 becomes draft-gone; Keep as new draft creates one and continues on it', async () => {
    const h = harness();
    const id = await savedNew(h);
    const first = createdDraftId(h);
    // While Gmail still has the draft, Keep as new draft does nothing.
    await h.service.keepAsNewDraft(id);
    expect(h.subs()).toEqual(['create']);
    await h.side.deleteDraft(first);
    await h.service.save(id, fields({ body: 'changed' }));
    expect(h.subs()).toEqual(['create', 'update']);
    expect(h.last()).toEqual({ composeId: id, state: 'draft-gone' });

    await h.service.keepAsNewDraft(id);
    expect(h.subs()).toEqual(['create', 'update', 'create']);
    expect(h.spawned[2]?.stdin).toBe('changed');
    expect(h.last()).toMatchObject({ state: 'saved' });
    await h.service.save(id, fields({ body: 'later' }));
    const update = h.spawned[3];
    expect(update?.sub).toBe('update');
    expect(update?.args[3]).not.toBe(first);
    expect((await draftOf(h, String(update?.args[3]))).bodyText).toBe('later');
  });

  it('a save answered 429 retries at 2, 4 and 8 s, then fails rate-limited', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub) => (sub === 'update' ? rateLimited() : undefined));
    const saving = h.service.save(id, fields({ body: 'busy' }));
    const updates = (): number => h.subs().filter((s) => s === 'update').length;
    await h.clock.advance(0);
    expect(updates()).toBe(1);
    await h.clock.advance(1_999);
    expect(updates()).toBe(1);
    await h.clock.advance(1);
    expect(updates()).toBe(2);
    await h.clock.advance(4_000);
    expect(updates()).toBe(3);
    await h.clock.advance(8_000);
    expect(updates()).toBe(4);
    await saving;
    expect(h.last()).toEqual({ composeId: id, state: 'save-failed', code: 'rate-limited' });
    await h.clock.advance(60_000);
    expect(updates()).toBe(4);
  });

  it('a disconnected account (generation changed) fails the save account-removed without a spawn', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.setGeneration(2);
    await h.service.save(id, fields({ body: 'after disconnect' }));
    expect(h.subs()).toEqual(['create']);
    expect(h.last()).toMatchObject({ state: 'save-failed', code: 'account-removed' });
  });
});

describe('send', () => {
  it('waits for the in-flight save, opens a 5 s Undo window, then sends once and asks for a check', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : undefined));
    const saving = h.service.save(id, fields({ body: 'final' }));
    await settle();
    const sending = h.service.send(id);
    await settle();
    expect(h.statuses.map((s) => s.state)).not.toContain('undo');
    g.open();
    await Promise.all([saving, sending]);
    expect(h.statuses.map((s) => s.state).slice(-3)).toEqual(['saving', 'saved', 'undo']);
    expect(h.last()).toEqual({ composeId: id, state: 'undo', sendsAt: T0 + UNDO_SEND_MS });
    await h.clock.advance(UNDO_SEND_MS - 1);
    expect(h.subs()).not.toContain('send');
    await h.clock.advance(1);
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(1);
    expect(h.statuses.map((s) => s.state).slice(-2)).toEqual(['sending', 'sent']);
    expect(h.requestCheck).toHaveBeenCalledTimes(1);
    expect(h.requestCheck).toHaveBeenCalledWith(h.accountId);
    expect(await h.side.getDraft(createdDraftId(h))).toBe('gone');
  });

  it('ignores a second Send during the Undo window', async () => {
    const h = harness();
    const id = await savedNew(h);
    await h.service.send(id);
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(1);
    expect(h.statuses.filter((s) => s.state === 'undo')).toHaveLength(1);
  });

  it('Undo cancels: back to saved, nothing sent, the draft kept', async () => {
    const h = harness();
    const id = await savedNew(h);
    await h.service.send(id);
    await h.clock.advance(3_000);
    h.service.undo(id);
    expect(h.last()).toEqual({ composeId: id, state: 'saved', at: T0 + 3_000 });
    await h.clock.advance(60_000);
    expect(h.subs()).not.toContain('send');
    expect((await draftOf(h, createdDraftId(h))).bodyText).toBe('Hi Bob');
  });

  it('Close during the Undo window keeps the timer, which still sends once', async () => {
    const h = harness();
    const id = await savedNew(h);
    await h.service.send(id);
    expect(await h.service.close(id, fields())).toBe('closed');
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(1);
    expect(h.last()).toMatchObject({ state: 'sent' });
  });

  it('stop clears the Undo timer: nothing is sent', async () => {
    const h = harness();
    const id = await savedNew(h);
    await h.service.send(id);
    await h.service.stop();
    await h.clock.advance(60_000);
    expect(h.subs()).not.toContain('send');
  });

  it('a send answered 429 is not-sent rate-limited and never retried', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub) => (sub === 'send' ? rateLimited() : undefined));
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.last()).toEqual({ composeId: id, state: 'not-sent', code: 'rate-limited' });
    await h.clock.advance(120_000);
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(1);
    expect(h.subs()).not.toContain('get');
    expect(h.requestCheck).not.toHaveBeenCalled();
  });

  it('an unknown outcome asks Gmail for the draft: gone means sent', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub, pass) => (sub === 'send' ? pass().then(spawnFailure) : undefined));
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.subs().slice(1)).toEqual(['send', 'get']);
    expect(h.last()).toMatchObject({ state: 'sent' });
    expect(h.requestCheck).toHaveBeenCalledTimes(1);
  });

  it('an unknown outcome with the draft still present is not-sent; Send again sends it exactly once', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub) => (sub === 'send' ? spawnFailure() : undefined));
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.subs().slice(1)).toEqual(['send', 'get']);
    expect(h.last()).toEqual({ composeId: id, state: 'not-sent', code: 'send-outcome-unknown' });
    await h.clock.advance(60_000);
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(1);

    h.intercept(undefined);
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(2);
    expect(h.last()).toMatchObject({ state: 'sent' });
  });

  it('when the check fails too the outcome is unknown; Check again settles it and Send stays blocked meanwhile', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub) => (sub === 'send' || sub === 'get' ? spawnFailure() : undefined));
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.last()).toEqual({ composeId: id, state: 'unknown' });
    await h.service.send(id);
    await h.clock.advance(60_000);
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(1);

    h.intercept(undefined);
    await h.service.checkSent(id);
    expect(h.last()).toEqual({ composeId: id, state: 'not-sent', code: 'send-outcome-unknown' });
    expect(h.subs().filter((s) => s === 'send')).toHaveLength(1);
  });
});

describe('discard, close and stop', () => {
  it('Discard deletes the draft; before any save it makes no writer call', async () => {
    const h = harness();
    const fresh = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    await h.service.discard(fresh.composeId);
    expect(h.spawned).toEqual([]);

    const id = await savedNew(h);
    await h.service.discard(id);
    expect(h.subs()).toEqual(['create', 'delete']);
    expect(await h.side.getDraft(String(h.spawned[1]?.args[3]))).toBe('gone');
    expect(h.last()).toEqual({ composeId: id, state: 'closed' });
    await h.service.save(id, fields({ body: 'too late' }));
    expect(h.subs()).toHaveLength(2);
  });

  it('Close saves changed fields once, then closes; a failing save leaves it unsaved', async () => {
    const h = harness();
    const id = await savedNew(h);
    expect(await h.service.close(id, fields({ body: 'closing words' }))).toBe('closed');
    expect(h.subs()).toEqual(['create', 'update']);

    const other = await savedNew2(h);
    h.intercept((sub) => (sub === 'update' ? serverError() : undefined));
    expect(await h.service.close(other, fields({ body: 'lost?' }))).toBe('unsaved');
    expect(h.last()).toMatchObject({ state: 'save-failed', code: 'helper-unavailable' });

    const blank = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    const before = h.spawned.length;
    expect(await h.service.close(blank.composeId, blank.fields)).toBe('closed');
    expect(h.spawned).toHaveLength(before);
  });

  it('stop lets a save in flight finish before it resolves', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : undefined));
    void h.service.save(id, fields({ body: 'last words' }));
    await settle();
    let stopped = false;
    const stopping = h.service.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(stopped).toBe(false);
    g.open();
    await stopping;
    expect(h.last()).toMatchObject({ state: 'saved' });
  });

  it('stop abandons a save still running after 3 s', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : undefined));
    void h.service.save(id, fields({ body: 'stuck' }));
    await settle();
    let stopped = false;
    const stopping = h.service.stop().then(() => {
      stopped = true;
    });
    await h.clock.advance(2_999);
    expect(stopped).toBe(false);
    await h.clock.advance(1);
    await stopping;
    expect(stopped).toBe(true);
    g.open();
    await settle();
  });
});

async function savedNew2(h: Harness): Promise<string> {
  const session = await h.service.open({ kind: 'new', accountId: h.accountId });
  await h.service.save(session.composeId, fields({ subject: 'Second' }));
  return session.composeId;
}

describe('edit draft', () => {
  it('resolves the draft id by message id and saves onto that draft', async () => {
    const h = harness();
    const ref = await h.side.createDraft({
      to: ['bob@icloud.com'],
      cc: [],
      bcc: [],
      subject: 'Plan',
      body: 'Draft text',
    });
    const recordId = seedMail(ref.messageId, 'Plan', [['to', 'bob@icloud.com']], ['DRAFT']);
    const s = await h.service.open({ kind: 'draft', recordId });
    expect(h.subs()).toEqual(['list', 'get']);
    expect(s.fields).toEqual({ to: 'bob@icloud.com', cc: '', bcc: '', subject: 'Plan', body: 'Draft text' });
    expect(s.htmlOnlyDraft).toBe(false);
    await h.service.save(s.composeId, { ...s.fields, body: 'Edited' });
    expect(h.subs()).toEqual(['list', 'get', 'update']);
    expect(h.spawned[2]?.args[3]).toBe(ref.draftId);
    expect(h.spawned[2]?.args).not.toContain('--quote');
    expect((await draftOf(h, ref.draftId)).bodyText).toBe('Edited');
  });

  it('an HTML-only draft opens with its stored text and says so', async () => {
    const h = harness();
    const ref = await h.side.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Rich', body: 'x' });
    const recordId = seedRecord(db, 'gmail', ref.messageId, {
      accountKey: FIXTURE_SELF_EMAIL,
      edit: (p) => {
        const g = p as SourcePayloads['gmail'];
        g.labels = ['DRAFT'];
        g.body = '<p>Hello <b>there</b></p>';
        g.bodyFormat = 'html';
      },
    }).id;
    h.intercept((sub) =>
      sub === 'get'
        ? {
            code: 0,
            stderr: '',
            stdout: JSON.stringify({
              draft: {
                id: ref.draftId,
                message: {
                  id: ref.messageId,
                  threadId: ref.threadId,
                  payload: {
                    mimeType: 'text/html',
                    headers: [
                      { name: 'To', value: 'bob@icloud.com' },
                      { name: 'Subject', value: 'Rich' },
                    ],
                    body: { data: encodeBase64Url('<p>Hello <b>there</b></p>') },
                  },
                },
              },
            }),
          }
        : undefined,
    );
    const s = await h.service.open({ kind: 'draft', recordId });
    expect(s.htmlOnlyDraft).toBe(true);
    expect(s.fields.body).toContain('Hello');
    expect(s.fields.body).not.toContain('<p>');
    expect(s.fields.subject).toBe('Rich');
  });

  it('a draft Gmail no longer has rejects draft-gone', async () => {
    const h = harness();
    const recordId = seedMail('fxd-missing', 'Gone', [['to', 'bob@icloud.com']], ['DRAFT']);
    await expect(h.service.open({ kind: 'draft', recordId })).rejects.toThrow('draft-gone');
    expect(h.subs()).toEqual(['list']);
  });

  // Value: protects=one composer per draft across targets (R41); fails_when=a second Edit draft of a draft a composer
  // already holds starts a second session that saves over the first; why_new=task 6.1 fix round 1; seam=open
  it('R41: Edit draft of a draft an open composer holds returns that live session with its current fields', async () => {
    const h = harness();
    const ref = await h.side.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Plan', body: 'Draft' });
    const recordId = seedMail(ref.messageId, 'Plan', [['to', 'bob@icloud.com']], ['DRAFT']);
    const first = await h.service.open({ kind: 'draft', recordId });
    // A save that writes nothing (an address that is not one) still makes these the composer's current fields.
    const typed = { ...first.fields, to: 'bob@', body: 'Typed since' };
    await h.service.save(first.composeId, typed);
    const second = await h.service.open({ kind: 'draft', recordId });
    expect(first.reused).toBe(false);
    expect(second.reused).toBe(true);
    expect(second.composeId).toBe(first.composeId);
    expect(second.fields).toEqual(typed);
    expect(second.from).toBe(first.from);
    expect(h.subs()).toEqual(['list', 'get', 'list']);
    // Once that composer is closed, Edit draft opens a session of its own.
    await h.service.abandon(first.composeId);
    const third = await h.service.open({ kind: 'draft', recordId });
    expect(third.composeId).not.toBe(first.composeId);
  });
});

describe('accounts', () => {
  it('lists Gmail accounts allowed to send', () => {
    const h = harness();
    expect(h.service.accounts()).toEqual([{ accountId: h.accountId, address: FIXTURE_SELF_EMAIL }]);
    const writerFor = vi.fn(() => null);
    const denied = harness({ canSend: () => false, writerFor });
    expect(denied.service.accounts()).toEqual([]);
    expect(writerFor).not.toHaveBeenCalled();
    expect(h.spawned).toEqual([]);
  });
});

describe('logs carry codes only', () => {
  let spies: MockInstance[];
  beforeEach(() => {
    spies = (['error', 'warn', 'log', 'info'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
  });

  it('no failure path logs a recipient, subject, body or gog text', async () => {
    const h = harness();
    const secret = fields({
      to: 'hidden.person@example.com',
      cc: 'Secret Name <second.hidden@example.com>',
      subject: 'Secret subject line',
      body: 'Confidential body text',
    });
    /** A fresh New message saved once with the secret fields; returns its id and draft id. */
    const fresh = async (): Promise<{ id: string; draftId: string }> => {
      h.intercept(undefined);
      const s = await h.service.open({ kind: 'new', accountId: h.accountId });
      await h.service.save(s.composeId, secret);
      return { id: s.composeId, draftId: createdDraftId(h) };
    };
    const changed = (n: number): ComposeFields => ({ ...secret, body: `Confidential body text ${n}` });
    const logLines = (): string =>
      spies.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(' '))).join('\n');

    // A send answered 429.
    const a = await fresh();
    h.intercept((sub) => (sub === 'send' ? rateLimited() : undefined));
    await h.service.send(a.id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.last()).toMatchObject({ composeId: a.id, state: 'not-sent', code: 'rate-limited' });
    // A save answered 429 four times.
    h.intercept((sub) => (sub === 'update' ? rateLimited() : undefined));
    const saving = h.service.save(a.id, changed(2));
    await h.clock.advance(20_000);
    await saving;
    expect(h.last()).toMatchObject({ composeId: a.id, state: 'save-failed', code: 'rate-limited' });
    // An unknown send whose check fails too.
    const b = await fresh();
    h.intercept((sub) => (sub === 'send' || sub === 'get' ? spawnFailure() : undefined));
    await h.service.send(b.id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.last()).toEqual({ composeId: b.id, state: 'unknown' });
    // A 500 on the save Close makes.
    const c = await fresh();
    h.intercept((sub) => (sub === 'update' ? serverError() : undefined));
    expect(await h.service.close(c.id, changed(3))).toBe('unsaved');
    // An update of a draft Gmail no longer has.
    const d = await fresh();
    await h.side.deleteDraft(d.draftId);
    await h.service.save(d.id, changed(4));
    expect(h.last()).toEqual({ composeId: d.id, state: 'draft-gone' });
    // A failed Discard.
    const e = await fresh();
    h.intercept((sub) => (sub === 'delete' ? serverError() : undefined));
    await expect(h.service.discard(e.id)).rejects.toThrow('helper-unavailable');
    // A failed Edit draft.
    const ref = await h.side.createDraft({
      to: ['hidden.person@example.com'],
      cc: [],
      bcc: [],
      subject: 'Secret',
      body: 'x',
    });
    const draftRecord = seedMail(
      ref.messageId,
      'Secret subject line',
      [['to', 'hidden.person@example.com']],
      ['DRAFT'],
    );
    h.intercept((sub) => (sub === 'list' ? serverError() : undefined));
    await expect(h.service.open({ kind: 'draft', recordId: draftRecord })).rejects.toThrow('helper-unavailable');
    // A writer that cannot be built.
    const broken = harness({
      writerFor: () => {
        throw new Error(GMAIL_NOT_CONFIGURED);
      },
    });
    await expect(broken.service.open({ kind: 'new', accountId: broken.accountId })).rejects.toThrow();

    const logged = logLines();
    for (const line of [
      'send failed: rate-limited',
      'save failed: rate-limited',
      'send failed: helper-unavailable',
      'send check failed: helper-unavailable',
      'save failed: helper-unavailable',
      'save failed: draft-gone',
      'discard failed: helper-unavailable',
      'open draft failed: helper-unavailable',
      'writer failed: helper-unavailable',
    ])
      expect(logged).toContain(line);
    for (const text of [
      'hidden.person',
      'second.hidden',
      'Secret',
      'Confidential',
      'request failed',
      'Too many',
      'Backend Error',
      'socket hang up',
      'BRIEF_GMAIL_OAUTH',
      'fixture-access-token',
    ])
      expect(logged).not.toContain(text);
  });
});

describe('fix round 1: interleavings', () => {
  const updates = (h: Harness): Array<string | undefined> =>
    h.spawned.filter((s) => s.sub === 'update').map((s) => s.stdin);
  const sends = (h: Harness): number => h.subs().filter((s) => s === 'send').length;

  it('Close during the pre-send save sends the last changes, not the ones in flight', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : undefined));
    void h.service.save(id, fields({ body: 'A' }));
    await settle();
    void h.service.save(id, fields({ body: 'B' }));
    const sending = h.service.send(id);
    // R28: Close waits for the pre-send save before it answers.
    const closing = h.service.close(id, fields({ body: 'B' }));
    g.open();
    await sending;
    expect(await closing).toBe('closed');
    expect(updates(h)).toEqual(['A', 'B']);
    expect(h.last()).toMatchObject({ state: 'undo' });
    await h.clock.advance(UNDO_SEND_MS);
    expect(sends(h)).toBe(1);
    expect(h.subs().lastIndexOf('update')).toBeLessThan(h.subs().indexOf('send'));
    expect(h.last()).toMatchObject({ state: 'sent' });
  });

  it('Send does not arm when the last changes failed to save: not-sent with the save’s code', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    let n = 0;
    h.intercept((sub, pass) => {
      if (sub !== 'update') return undefined;
      n += 1;
      return n === 1 ? g.wait.then(pass) : serverError();
    });
    void h.service.save(id, fields({ body: 'A' }));
    await settle();
    void h.service.save(id, fields({ body: 'B' }));
    const sending = h.service.send(id);
    g.open();
    await sending;
    expect(updates(h)).toEqual(['A', 'B']);
    expect(h.last()).toEqual({ composeId: id, state: 'not-sent', code: 'helper-unavailable' });
    await h.clock.advance(60_000);
    expect(sends(h)).toBe(0);
  });

  it('a failed Discard during the pre-send save arms nothing; a later Send arms one timer and sends once', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : sub === 'delete' ? serverError() : undefined));
    void h.service.save(id, fields({ body: 'A' }));
    await settle();
    const sending = h.service.send(id);
    const discarding = h.service.discard(id);
    g.open();
    await sending;
    await expect(discarding).rejects.toThrow('helper-unavailable');
    expect(h.last()).toEqual({ composeId: id, state: 'save-failed', code: 'helper-unavailable' });
    expect(h.statuses.map((s) => s.state)).not.toContain('undo');
    await h.clock.advance(60_000);
    expect(sends(h)).toBe(0);

    h.intercept(undefined);
    await h.service.send(id);
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(sends(h)).toBe(1);
    expect(h.statuses.filter((s) => s.state === 'undo')).toHaveLength(1);
  });

  it('a forward whose first read failed reads the draft again before its update, keeping the forwarded text', async () => {
    const h = harness();
    const s = await h.service.open({ kind: 'forward', recordId: replyRecord() });
    let failGet = true;
    h.intercept((sub) => {
      if (sub !== 'get' || !failGet) return undefined;
      failGet = false;
      return spawnFailure();
    });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    expect(h.last()).toMatchObject({ state: 'save-failed', code: 'helper-unavailable' });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI 2' });
    expect(h.subs()).toEqual(['forward', 'get', 'get', 'update']);
    const draft = await draftOf(h, lastDraftId(h));
    expect(draft.bodyText).toMatch(/^FYI 2\n\n---------- Forwarded message ---------\n/);
  });
});

describe('fix round 1: rulings', () => {
  const sends = (h: Harness): number => h.subs().filter((s) => s === 'send').length;

  it('R23: abandon after an unsaved close drops the composer without saving or deleting', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub) => (sub === 'update' ? serverError() : undefined));
    expect(await h.service.close(id, fields({ body: 'lost' }))).toBe('unsaved');
    const before = h.spawned.length;
    h.service.abandon(id);
    h.intercept(undefined);
    await h.service.save(id, fields({ body: 'after' }));
    await h.service.discard(id);
    await h.service.send(id);
    expect(h.spawned).toHaveLength(before);
    expect((await draftOf(h, createdDraftId(h))).bodyText).toBe('Hi Bob');
  });

  it('R23: abandon during the Undo window cancels the send', async () => {
    const h = harness();
    const id = await savedNew(h);
    await h.service.send(id);
    h.service.abandon(id);
    await h.clock.advance(60_000);
    expect(sends(h)).toBe(0);
    expect((await draftOf(h, createdDraftId(h))).bodyText).toBe('Hi Bob');
  });

  it('R27: once stop() begins nothing is written; the queued save is dropped and later calls do nothing', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : undefined));
    void h.service.save(id, fields({ body: 'A' }));
    await settle();
    void h.service.save(id, fields({ body: 'B' }));
    const stopping = h.service.stop();
    await h.service.save(id, fields({ body: 'C' }));
    await h.service.discard(id);
    await h.service.keepAsNewDraft(id);
    await h.service.send(id);
    g.open();
    await stopping;
    expect(h.subs()).toEqual(['create', 'update']);
    expect(h.spawned[1]?.stdin).toBe('A');
  });

  it('R27: stop() lets a drafts send in flight finish within its 3 s', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'send' ? g.wait.then(pass) : undefined));
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(sends(h)).toBe(1);
    let stopped = false;
    const stopping = h.service.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(stopped).toBe(false);
    g.open();
    await stopping;
    expect(h.last()).toMatchObject({ state: 'sent' });
    expect(h.requestCheck).toHaveBeenCalledTimes(1);
  });

  it('R27: a composer closed during an unknown outcome gets one more check, then is removed', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub) => (sub === 'send' || sub === 'get' ? spawnFailure() : undefined));
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.last()).toEqual({ composeId: id, state: 'unknown' });
    h.intercept(undefined);
    expect(await h.service.close(id, fields())).toBe('closed');
    expect(h.last()).toEqual({ composeId: id, state: 'not-sent', code: 'send-outcome-unknown' });
    expect(h.subs().filter((s) => s === 'get')).toHaveLength(2);
    const n = h.spawned.length;
    await h.service.checkSent(id);
    await h.service.send(id);
    expect(h.spawned).toHaveLength(n);
  });

  it('R27: Check again runs one check at a time', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.intercept((sub) => (sub === 'send' || sub === 'get' ? spawnFailure() : undefined));
    await h.service.send(id);
    await h.clock.advance(UNDO_SEND_MS);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'get' ? g.wait.then(pass) : undefined));
    const one = h.service.checkSent(id);
    const two = h.service.checkSent(id);
    await settle();
    g.open();
    await Promise.all([one, two]);
    expect(h.subs().filter((s) => s === 'get')).toHaveLength(2);
    expect(h.last()).toEqual({ composeId: id, state: 'not-sent', code: 'send-outcome-unknown' });
  });

  it('R27: a Reply or Reply all to a message with no stored sender refuses without writing', async () => {
    const h = harness();
    const record = seedMail('fx000003', 'Lunch?', [
      ['to', FIXTURE_SELF_EMAIL],
      ['to', 'anna@example.com'],
    ]);
    await expect(h.service.open({ kind: 'reply', recordId: record })).rejects.toThrow('helper-unavailable');
    await expect(h.service.open({ kind: 'reply-all', recordId: record })).rejects.toThrow('helper-unavailable');
    expect((await h.service.open({ kind: 'forward', recordId: record })).fields.subject).toBe('Fwd: Lunch?');
    expect(h.spawned).toEqual([]);
    expect(h.statuses).toEqual([]);
  });

  it('R27: a Discard after the account changed just ends the composer', async () => {
    const h = harness();
    const id = await savedNew(h);
    h.setGeneration(2);
    await h.service.discard(id);
    expect(h.last()).toEqual({ composeId: id, state: 'closed' });
    h.setGeneration(1);
    await h.service.save(id, fields({ body: 'after' }));
    expect(h.subs()).toEqual(['create']);
  });

  it('R27: Edit draft on a record that is not a draft refuses draft-gone without spawning', async () => {
    const h = harness();
    await expect(h.service.open({ kind: 'draft', recordId: replyRecord() })).rejects.toThrow('draft-gone');
    expect(h.spawned).toEqual([]);
  });
});

describe('attachments (task 5.3)', () => {
  const MB = 1024 * 1024;
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-compose-'));
    mkdirSync(join(dir, 'copies'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A file the fixture's gog can stat; `copy` puts it where Brief keeps verified copies. */
  const file = (name: string, text = name, copy = false): string => {
    const path = join(dir, copy ? 'copies' : '', name);
    writeFileSync(path, text);
    return path;
  };
  /** Declared sizes for named paths; any other path is stat'ed for real (a deleted one throws). */
  const sizesOf = (sizes: Map<string, number>) => (path: string) => sizes.get(path) ?? statSync(path).size;
  const attachArgs = (s: { args: string[] } | undefined): string[] =>
    (s?.args ?? []).filter((a) => a.startsWith('--attach') || a === '--clear-attachments');
  const lastUpdate = (h: Harness) => h.spawned.filter((s) => s.sub === 'update').at(-1);
  const logged = (): string =>
    vi.mocked(console.warn).mock.calls.flat().concat(vi.mocked(console.error).mock.calls.flat()).join('\n');
  const names = (list: Array<{ name: string }> | undefined): string[] => (list ?? []).map((a) => a.name);
  const savedAttachments = (h: Harness) => {
    const last = h.last();
    return last?.state === 'saved' ? last.attachments : undefined;
  };

  type GmailAttachmentPayload = SourcePayloads['gmail']['attachments'][number];
  const stored = (partKey: string, filename: string, size: number): GmailAttachmentPayload => ({
    partKey,
    attachmentId: `provider-${partKey}`,
    filename,
    mimeType: 'application/pdf',
    disposition: 'attachment',
    contentId: null,
    size,
    bodyFormat: null,
    charset: null,
    inlineData: null,
  });
  /** A held Gmail message with stored attachments; returns its record id and each stored attachment's id by filename. */
  function seedWithAttachments(
    key: string,
    subject: string,
    parties: Array<[Role, string]>,
    labels: string[],
    attachments: GmailAttachmentPayload[],
  ): { recordId: string; storedId: (filename: string) => string } {
    const recordId = seedRecord(db, 'gmail', key, {
      accountKey: FIXTURE_SELF_EMAIL,
      edit: (p) => {
        const g = p as SourcePayloads['gmail'];
        g.headers = [{ name: 'Subject', value: subject }];
        g.participants = parties.map(([role, value]) => ({ role, kind: 'email', value }));
        g.labels = labels;
        g.attachments = attachments;
      },
    }).id;
    const ids = new Map(gmailAttachments(db, recordId).map((a) => [a.filename, a.id]));
    return { recordId, storedId: (filename) => ids.get(filename) ?? '' };
  }
  /** fx000001 carrying `files` in the fixture, held with them stored (plus any `inline` stored parts). */
  function forwardOriginal(
    h: Harness,
    files: Array<[string, number]> = [
      ['a.pdf', 100],
      ['b.pdf', 200],
    ],
    inline: GmailAttachmentPayload[] = [],
  ): ReturnType<typeof seedWithAttachments> {
    const original = h.fx.messages.find((m) => m.id === 'fx000001');
    if (!original) throw new Error('fixture message missing');
    original.attachments = files.map(([filename, size]) => ({
      attachmentId: `orig-${filename}`,
      filename,
      size,
      mimeType: 'application/pdf',
    }));
    return seedWithAttachments(
      'fx000001',
      'Q3 launch sync',
      [
        ['sender', 'anna@example.com'],
        ['to', FIXTURE_SELF_EMAIL],
      ],
      ['INBOX'],
      [...files.map(([filename, size], i) => stored(String(i + 1), filename, size)), ...inline],
    );
  }

  it('a pick adds the files that fit in 25 MB; the next save passes every current path; the window sees no path', async () => {
    const small = file('small.pdf');
    const large = file('large.mov');
    const more = file('more.txt');
    const sizes = new Map([
      [small, 10 * MB],
      [large, 20 * MB],
      [more, 1 * MB],
    ]);
    let picks = [small, large, join(dir, 'never-there.pdf')];
    const h = harness({ pickFiles: () => Promise.resolve(picks), fileSize: sizesOf(sizes) });
    const s = await h.service.open({ kind: 'new', accountId: h.accountId });

    const picked = await h.service.pickAttachments(s.composeId);
    expect(picked).toEqual({
      attachments: [{ attachmentId: expect.any(String), name: 'small.pdf', size: 10 * MB, forwarded: false }],
      refused: 1,
      unreadable: 1,
    });
    expect(picked.attachments[0]?.attachmentId).not.toContain('/');
    expect(JSON.stringify(picked)).not.toContain(dir);
    // Nothing is written before the first words.
    await settle();
    expect(h.spawned).toEqual([]);

    await h.service.save(s.composeId, fields());
    expect(h.subs()).toEqual(['create']);
    expect(attachArgs(h.spawned[0])).toEqual([`--attach=${small}`]);
    expect(savedAttachments(h)).toEqual(picked.attachments);

    picks = [more];
    const second = await h.service.pickAttachments(s.composeId);
    expect(names(second.attachments)).toEqual(['small.pdf', 'more.txt']);
    await settle();
    expect(h.subs()).toEqual(['create', 'update']);
    expect(attachArgs(h.spawned[1])).toEqual([`--attach=${small}`, `--attach=${more}`]);
    expect(savedAttachments(h)).toEqual(second.attachments);
    expect((await draftOf(h, createdDraftId(h))).attachments.map((a) => a.filename)).toEqual(['small.pdf', 'more.txt']);

    // An unchanged set writes nothing more; the refused file never reached gog.
    await h.service.save(s.composeId, fields());
    expect(h.subs()).toHaveLength(2);
    expect(h.spawned.some((x) => x.args.some((a) => a.includes(large)))).toBe(false);

    // Removing a picked file passes the rest; removing the last clears the draft's attachments.
    const [first, last] = second.attachments;
    expect(names(await h.service.removeAttachment(s.composeId, first?.attachmentId ?? ''))).toEqual(['more.txt']);
    await settle();
    expect(attachArgs(lastUpdate(h))).toEqual([`--attach=${more}`]);
    expect(await h.service.removeAttachment(s.composeId, last?.attachmentId ?? '')).toEqual([]);
    await settle();
    expect(attachArgs(lastUpdate(h))).toEqual(['--clear-attachments']);
    expect(savedAttachments(h)).toEqual([]);
  });

  it("a Reply's first save carries the picked files", async () => {
    const note = file('note.txt');
    const h = harness({ pickFiles: () => Promise.resolve([note]), fileSize: () => 4 });
    const s = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    await h.service.pickAttachments(s.composeId);
    await h.service.save(s.composeId, { ...s.fields, body: 'See attached' });
    expect(h.subs()).toEqual(['reply', 'get']);
    expect(attachArgs(h.spawned[0])).toEqual([`--attach=${note}`]);
    await h.service.save(s.composeId, { ...s.fields, body: 'See attached!' });
    // Unchanged attachments are kept by passing none, and the status names none.
    expect(attachArgs(lastUpdate(h))).toEqual([]);
    expect(h.last()).toEqual({ composeId: s.composeId, state: 'saved', at: T0 });
    expect((await draftOf(h, lastDraftId(h))).attachments.map((a) => a.filename)).toEqual(['note.txt']);
  });

  it("a Forward opens with the original's attachments; its first save reports the draft's set; removing one re-attaches the rest from verified copies", async () => {
    const copies = new Map<string, string>();
    const h = harness({ attachmentCopyPath: async (id) => copies.get(id) });
    const { recordId, storedId } = forwardOriginal(h, undefined, [
      { ...stored('9', 'logo.png', 30), disposition: 'inline', contentId: '<logo@x>' },
    ]);
    copies.set(storedId('a.pdf'), file('a.pdf', 'A', true));
    copies.set(storedId('b.pdf'), file('b.pdf', 'B', true));
    const s = await h.service.open({ kind: 'forward', recordId });
    // R29: listed at open, without the inline logo.
    expect(s.attachments).toEqual([
      { attachmentId: expect.any(String), name: 'a.pdf', size: 100, forwarded: true },
      { attachmentId: expect.any(String), name: 'b.pdf', size: 200, forwarded: true },
    ]);
    expect(h.spawned).toEqual([]);

    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    expect(h.subs()).toEqual(['forward', 'get']);
    // The draft's actual set, reconciled: the same ids.
    expect(savedAttachments(h)).toEqual(s.attachments);
    // Kept by passing no paths while the set is unchanged.
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI 2' });
    expect(attachArgs(lastUpdate(h))).toEqual([]);

    const remaining = await h.service.removeAttachment(s.composeId, s.attachments[0]?.attachmentId ?? '');
    expect(names(remaining)).toEqual(['b.pdf']);
    await settle();
    expect(h.subs()).toEqual(['forward', 'get', 'update', 'update']);
    expect(attachArgs(lastUpdate(h))).toEqual([`--attach=${copies.get(storedId('b.pdf'))}`]);
    expect(savedAttachments(h)).toEqual(remaining);
    const draft = await draftOf(h, lastDraftId(h));
    expect(draft.attachments.map((a) => a.filename)).toEqual(['b.pdf']);
    expect(draft.bodyText).toMatch(/^FYI 2\n\n---------- Forwarded message ---------\n/);
  });

  it('a Forward whose first save finds a different set in Gmail lists what Gmail holds', async () => {
    const h = harness();
    const { recordId } = forwardOriginal(h);
    // Gmail forwards what the original carries now: one file Brief never stored, and not b.pdf.
    const original = h.fx.messages.find((m) => m.id === 'fx000001');
    if (original)
      original.attachments = [
        { attachmentId: 'x', filename: 'a.pdf', size: 100, mimeType: 'a/b' },
        { attachmentId: 'y', filename: 'new.doc', size: 7, mimeType: 'a/b' },
      ];
    const s = await h.service.open({ kind: 'forward', recordId });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    const reported = savedAttachments(h);
    expect(names(reported)).toEqual(['a.pdf', 'new.doc']);
    expect(reported?.[0]?.attachmentId).toBe(s.attachments[0]?.attachmentId);
    expect((await h.service.pickAttachments(s.composeId)).attachments).toEqual(reported);
  });

  it('a Forward with files picked before its first save re-attaches its forwarded parts with them', async () => {
    const copies = new Map<string, string>();
    const note = file('note.txt');
    let picks = [note];
    const h = harness({
      attachmentCopyPath: async (id) => copies.get(id),
      pickFiles: () => Promise.resolve(picks),
      fileSize: () => 4,
    });
    const { recordId, storedId } = forwardOriginal(h);
    copies.set(storedId('a.pdf'), file('a.pdf', 'A', true));
    copies.set(storedId('b.pdf'), file('b.pdf', 'B', true));
    const s = await h.service.open({ kind: 'forward', recordId });
    expect(names((await h.service.pickAttachments(s.composeId)).attachments)).toEqual(['a.pdf', 'b.pdf', 'note.txt']);
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    // gog's forward takes no paths: the forward, its read, then one update with every file.
    expect(h.subs()).toEqual(['forward', 'get', 'update']);
    expect(attachArgs(h.spawned[0])).toEqual([]);
    expect(attachArgs(h.spawned[2])).toEqual([
      `--attach=${copies.get(storedId('a.pdf'))}`,
      `--attach=${copies.get(storedId('b.pdf'))}`,
      `--attach=${note}`,
    ]);
    picks = []; // the chooser cancelled: the list as it stands
    expect((await h.service.pickAttachments(s.composeId)).attachments.map((a) => [a.name, a.forwarded])).toEqual([
      ['a.pdf', true],
      ['b.pdf', true],
      ['note.txt', false],
    ]);
  });

  it('R32: a Forward whose picked file plus forwarded parts exceed 25 MB refuses the file before any spawn', async () => {
    const video = file('video.mov');
    const h = harness({
      attachmentCopyPath: async () => file('big.zip', 'Z', true),
      pickFiles: () => Promise.resolve([video]),
      fileSize: () => 10 * MB,
    });
    const { recordId } = forwardOriginal(h, [['big.zip', 20 * MB]]);
    const s = await h.service.open({ kind: 'forward', recordId });
    const picked = await h.service.pickAttachments(s.composeId);
    expect(picked).toMatchObject({ refused: 1, unreadable: 0 });
    expect(names(picked.attachments)).toEqual(['big.zip']);
    await settle();
    expect(h.spawned).toEqual([]);
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    expect(h.subs()).toEqual(['forward', 'get']);
    expect(h.spawned.some((x) => x.args.some((a) => a.includes(video)))).toBe(false);
  });

  it('a forwarded part with no copy cannot be kept through a change: the change is refused and the set unchanged', async () => {
    const copies = new Map<string, string>();
    const note = file('note.txt');
    const h = harness({
      attachmentCopyPath: async (id) => copies.get(id),
      pickFiles: () => Promise.resolve([note]),
      fileSize: () => 4,
    });
    const { recordId, storedId } = forwardOriginal(h);
    copies.set(storedId('a.pdf'), file('a.pdf', 'A', true));
    const s = await h.service.open({ kind: 'forward', recordId });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    const [a, b] = s.attachments;

    await expect(h.service.removeAttachment(s.composeId, a?.attachmentId ?? '')).rejects.toThrow(
      /^helper-unavailable$/,
    );
    await expect(h.service.pickAttachments(s.composeId)).rejects.toThrow(/^helper-unavailable$/);
    expect(savedAttachments(h)).toEqual(s.attachments);
    await settle();
    expect(h.subs()).toEqual(['forward', 'get']);

    // The part with no copy can be removed: the other keeps its copy.
    expect(names(await h.service.removeAttachment(s.composeId, b?.attachmentId ?? ''))).toEqual(['a.pdf']);
    await settle();
    expect(attachArgs(lastUpdate(h))).toEqual([`--attach=${copies.get(storedId('a.pdf'))}`]);
    expect(logged()).not.toMatch(/a\.pdf|b\.pdf|note\.txt|copies/);
  });

  it("Edit draft lists the draft's attachments and keeps them until the set changes, then re-attaches its copies", async () => {
    const copies = new Map<string, string>();
    const more = file('more.txt');
    const h = harness({
      attachmentCopyPath: async (id) => copies.get(id),
      pickFiles: () => Promise.resolve([more]),
      fileSize: () => 8,
    });
    const x = file('x.pdf', 'xx');
    const ref = await h.side.createDraft({
      to: ['bob@icloud.com'],
      cc: [],
      bcc: [],
      subject: 'Plan',
      body: 'Draft text',
      attachPaths: [x],
    });
    const { recordId, storedId } = seedWithAttachments(
      ref.messageId,
      'Plan',
      [['to', 'bob@icloud.com']],
      ['DRAFT'],
      [stored('1', 'x.pdf', 2)],
    );
    const xCopy = file('x.pdf', 'xx', true);
    copies.set(storedId('x.pdf'), xCopy);

    const s = await h.service.open({ kind: 'draft', recordId });
    expect(s.attachments).toEqual([{ attachmentId: expect.any(String), name: 'x.pdf', size: 2, forwarded: true }]);
    await h.service.save(s.composeId, { ...s.fields, body: 'Edited' });
    expect(h.subs()).toEqual(['list', 'get', 'update']);
    expect(attachArgs(h.spawned[2])).toEqual([]);
    expect(h.last()).toEqual({ composeId: s.composeId, state: 'saved', at: T0 });
    expect((await draftOf(h, ref.draftId)).attachments.map((a) => a.filename)).toEqual(['x.pdf']);

    await h.service.pickAttachments(s.composeId);
    await settle();
    expect(attachArgs(lastUpdate(h))).toEqual([`--attach=${xCopy}`, `--attach=${more}`]);
    expect(names(savedAttachments(h))).toEqual(['x.pdf', 'more.txt']);
    expect((await draftOf(h, ref.draftId)).attachments.map((a) => a.filename)).toEqual(['x.pdf', 'more.txt']);
  });

  it('Keep as new draft carries every attachment into the new draft', async () => {
    const note = file('note.txt');
    const h = harness({ pickFiles: () => Promise.resolve([note]), fileSize: () => 4 });
    const s = await h.service.open({ kind: 'new', accountId: h.accountId });
    await h.service.pickAttachments(s.composeId);
    await h.service.save(s.composeId, fields());
    await h.side.deleteDraft(createdDraftId(h));
    await h.service.save(s.composeId, fields({ body: 'Changed' }));
    expect(h.last()).toEqual({ composeId: s.composeId, state: 'draft-gone' });
    await h.service.keepAsNewDraft(s.composeId);
    expect(h.subs()).toEqual(['create', 'update', 'create']);
    expect(attachArgs(h.spawned[2])).toEqual([`--attach=${note}`]);
  });

  it('attachments cannot change while a send is under way', async () => {
    const note = file('note.txt');
    const pickFiles = vi.fn(() => Promise.resolve([note]));
    const h = harness({ pickFiles, fileSize: () => 4 });
    const id = await savedNew(h);
    await h.service.send(id);
    expect(await h.service.pickAttachments(id)).toEqual({ attachments: [], refused: 0, unreadable: 0 });
    expect(pickFiles).not.toHaveBeenCalled();
  });

  it('Fix round 1: a picked file that grew past 25 MB or went away fails the save before any spawn', async () => {
    const note = file('note.txt');
    const sizes = new Map([[note, 1 * MB]]);
    const h = harness({ pickFiles: () => Promise.resolve([note]), fileSize: sizesOf(sizes) });
    const s = await h.service.open({ kind: 'new', accountId: h.accountId });
    await h.service.pickAttachments(s.composeId);

    sizes.set(note, 26 * MB);
    await h.service.save(s.composeId, fields());
    expect(h.spawned).toEqual([]);
    expect(h.last()).toEqual({ composeId: s.composeId, state: 'save-failed', code: 'attachments-too-large' });

    sizes.delete(note);
    rmSync(note);
    await h.service.save(s.composeId, fields({ body: 'Again' }));
    expect(h.spawned).toEqual([]);
    expect(h.last()).toEqual({ composeId: s.composeId, state: 'save-failed', code: 'attachments-invalid' });
    expect(logged()).toMatch(/attachments-invalid/);
    expect(logged()).not.toContain(dir);
    expect(logged()).not.toContain('note.txt');
  });

  it('R32: a chooser that fails is helper-unavailable, and a second pick while one is open answers with the set as it is', async () => {
    const failing = harness({ pickFiles: () => Promise.reject(new Error(`dialog failed at ${dir}`)) });
    const a = await failing.service.open({ kind: 'new', accountId: failing.accountId });
    await expect(failing.service.pickAttachments(a.composeId)).rejects.toThrow(/^helper-unavailable$/);

    const note = file('note.txt');
    const g = gate();
    const pickFiles = vi.fn(() => g.wait.then(() => [note]));
    const h = harness({ pickFiles, fileSize: () => 4 });
    const s = await h.service.open({ kind: 'new', accountId: h.accountId });
    const first = h.service.pickAttachments(s.composeId);
    expect(await h.service.pickAttachments(s.composeId)).toEqual({ attachments: [], refused: 0, unreadable: 0 });
    g.open();
    expect(names((await first).attachments)).toEqual(['note.txt']);
    expect(pickFiles).toHaveBeenCalledTimes(1);
    // The chooser is free again.
    await h.service.pickAttachments(s.composeId);
    expect(pickFiles).toHaveBeenCalledTimes(2);
  });

  describe('a change still finding its copies (5.4 fix round 2)', () => {
    /** A saved Forward of a.pdf and b.pdf whose copy lookups wait on `g`. */
    async function forwardWithSlowCopies(over: Partial<GmailComposeDeps> = {}) {
      const copies = new Map<string, string>();
      const g = gate();
      const h = harness({
        attachmentCopyPath: async (id) => {
          await g.wait;
          return copies.get(id);
        },
        ...over,
      });
      const { recordId, storedId } = forwardOriginal(h);
      copies.set(storedId('a.pdf'), file('a.pdf', 'A', true));
      copies.set(storedId('b.pdf'), file('b.pdf', 'B', true));
      const s = await h.service.open({ kind: 'forward', recordId });
      const fwd = { ...s.fields, to: 'bob@icloud.com', body: 'FYI' };
      await h.service.save(s.composeId, fwd);
      expect(h.subs()).toEqual(['forward', 'get']);
      return { h, g, s, fwd, recordId, copyOf: (name: string) => copies.get(storedId(name)) };
    }
    /** The spawns before `drafts send`, which must be the last one. */
    const beforeSend = (h: Harness) => {
      const subs = h.subs();
      expect(subs.filter((x) => x === 'send')).toHaveLength(1);
      expect(subs.at(-1)).toBe('send');
      return h.spawned.slice(0, -1);
    };

    it('Send waits for a removal in flight: the sent draft lacks the removed part', async () => {
      const { h, g, s, copyOf } = await forwardWithSlowCopies();
      const removal = h.service.removeAttachment(s.composeId, s.attachments[0]?.attachmentId ?? '');
      const sending = h.service.send(s.composeId);
      g.open();
      expect(names(await removal)).toEqual(['b.pdf']);
      await sending;
      await h.clock.advance(UNDO_SEND_MS);
      const updates = beforeSend(h).filter((x) => x.sub === 'update');
      expect(updates.length).toBeGreaterThan(0);
      expect(attachArgs(updates.at(-1))).toEqual([`--attach=${copyOf('b.pdf')}`]);
      expect(h.statuses.map((x) => x.state)).toContain('sent');
    });

    it('Send waits for a pick in flight: the picked file is in the sent draft', async () => {
      const note = file('note.txt');
      const { h, g, s, copyOf } = await forwardWithSlowCopies({
        pickFiles: () => Promise.resolve([note]),
        fileSize: () => 4,
      });
      const pick = h.service.pickAttachments(s.composeId);
      await settle();
      const sending = h.service.send(s.composeId);
      g.open();
      expect(names((await pick).attachments)).toEqual(['a.pdf', 'b.pdf', 'note.txt']);
      await sending;
      await h.clock.advance(UNDO_SEND_MS);
      expect(
        attachArgs(
          beforeSend(h)
            .filter((x) => x.sub === 'update')
            .at(-1),
        ),
      ).toEqual([`--attach=${copyOf('a.pdf')}`, `--attach=${copyOf('b.pdf')}`, `--attach=${note}`]);
    });

    it('Close waits for a removal in flight and saves the draft without the removed part', async () => {
      const { h, g, s, fwd, copyOf } = await forwardWithSlowCopies();
      const removal = h.service.removeAttachment(s.composeId, s.attachments[0]?.attachmentId ?? '');
      const closing = h.service.close(s.composeId, fwd);
      g.open();
      await removal;
      expect(await closing).toBe('closed');
      await settle();
      expect(attachArgs(lastUpdate(h))).toEqual([`--attach=${copyOf('b.pdf')}`]);
      expect(h.subs()).not.toContain('send');
    });

    // Value: protects=R54, a row reopened while its unmount's close waits for an attachment change gets the session
    // only once that close ended, resumed live, so its saves reach the draft; fails_when=the reopen gets the session
    // the close then ends under it, and later saves are dropped; why_new=task 6.2 fix round 2 (N2); seam=close + open
    it('R54: a Forward reopened while its close waits for a change resumes after it; saves reach it', async () => {
      const { h, g, s, fwd, recordId } = await forwardWithSlowCopies();
      const removal = h.service.removeAttachment(s.composeId, s.attachments[0]?.attachmentId ?? '');
      const closing = h.service.close(s.composeId, fwd);
      const reopening = h.service.open({ kind: 'forward', recordId });
      g.open();
      await removal;
      expect(await closing).toBe('closed');
      const reopened = await reopening;
      expect(reopened.composeId).toBe(s.composeId);
      expect(reopened.reused).toBe(true);
      expect(reopened.fields).toEqual(fwd);
      const updates = h.subs().filter((x) => x === 'update').length;
      await h.service.save(s.composeId, { ...fwd, body: 'FYI again' });
      expect(h.subs().filter((x) => x === 'update').length).toBe(updates + 1);
      expect(h.subs().filter((x) => x === 'forward')).toHaveLength(1);
    });

    it('stop() during a lookup drops the change: the set stays and nothing is written', async () => {
      const { h, g, s } = await forwardWithSlowCopies();
      const removal = h.service.removeAttachment(s.composeId, s.attachments[0]?.attachmentId ?? '');
      const stopped = h.service.stop();
      g.open();
      expect(names(await removal)).toEqual(['a.pdf', 'b.pdf']);
      await stopped;
      await h.clock.advance(UNDO_SEND_MS);
      expect(h.subs()).toEqual(['forward', 'get']);
    });

    // Value: protects=R37a, a Discard that lands while Send waits for an attachment change ends the composer for good:
    // Send neither saves nor arms; fails_when=Send's flush after the change creates a draft Discard never sees (an
    // orphan in the user's Gmail) or arms a send; why_new=final fix wave A3; seam=send + discard during changesSettled
    it('A3: Discard while Send waits for a change in flight: no save, no send, no orphan draft', async () => {
      const { h, g, s, fwd } = await forwardWithSlowCopies();
      // The last edit did not save: main holds fields Gmail lacks.
      h.intercept((sub) => (sub === 'update' ? serverError() : undefined));
      await h.service.save(s.composeId, { ...fwd, body: 'FYI, edited' });
      expect(h.subs()).toEqual(['forward', 'get', 'update']);
      // Discard's delete is held in flight, so the session has not ended (or aborted its writer) yet.
      const deleting = gate();
      h.intercept((sub, pass) => (sub === 'delete' ? deleting.wait.then(pass) : undefined));
      const removal = h.service.removeAttachment(s.composeId, s.attachments[0]?.attachmentId ?? '');
      const sending = h.service.send(s.composeId);
      await settle();
      const discarding = h.service.discard(s.composeId);
      await settle();
      g.open();
      await removal;
      await sending;
      deleting.open();
      await discarding;
      await h.clock.advance(UNDO_SEND_MS);
      expect(h.subs()).toEqual(['forward', 'get', 'update', 'delete']);
      expect(h.statuses.map((x) => x.state)).not.toContain('undo');
      expect(await h.side.findDraftByMessageId(lastDraftId(h))).toBeUndefined();
    });

    // Value: protects=R37b, a removal the user asked for that failed while Send waited is never sent with the part
    // still in; fails_when=Send arms with the part the user removed; why_new=final fix wave A4; seam=send after a
    // failed change in flight
    it('A4: Send refuses not-sent when the change it waited on failed; nothing is sent', async () => {
      const copies = new Map<string, string>();
      const g = gate();
      const h = harness({
        attachmentCopyPath: async (id) => {
          await g.wait;
          return copies.get(id);
        },
      });
      const { recordId, storedId } = forwardOriginal(h);
      // Only a.pdf has a copy: removing it keeps b.pdf, which cannot be re-attached.
      copies.set(storedId('a.pdf'), file('a.pdf', 'A', true));
      const s = await h.service.open({ kind: 'forward', recordId });
      await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
      expect(h.subs()).toEqual(['forward', 'get']);
      const removal = h.service.removeAttachment(s.composeId, s.attachments[0]?.attachmentId ?? '');
      const sending = h.service.send(s.composeId);
      g.open();
      await expect(removal).rejects.toThrow('helper-unavailable');
      await sending;
      await h.clock.advance(UNDO_SEND_MS);
      expect(h.subs()).not.toContain('send');
      expect(h.last()).toEqual({ composeId: s.composeId, state: 'not-sent', code: 'helper-unavailable' });
    });
  });
});

describe('fix round 2: rulings (R28)', () => {
  it('Close during the pre-send save waits for it and answers unsaved when the last fields did not save', async () => {
    const h = harness();
    const id = await savedNew(h);
    const g = gate();
    h.intercept((sub) => (sub === 'update' ? g.wait.then(serverError) : undefined));
    void h.service.save(id, fields({ body: 'A' }));
    await settle();
    const sending = h.service.send(id);
    let answer: string | undefined;
    const closing = h.service.close(id, fields({ body: 'A' })).then((a) => {
      answer = a;
      return a;
    });
    await settle();
    expect(answer).toBeUndefined();
    g.open();
    await sending;
    expect(await closing).toBe('unsaved');
    expect(h.last()).toEqual({ composeId: id, state: 'not-sent', code: 'helper-unavailable' });
    // The composer lives on: Keep editing saves the same text again.
    h.intercept(undefined);
    await h.service.save(id, fields({ body: 'A' }));
    expect(h.last()).toMatchObject({ state: 'saved' });
    expect((await draftOf(h, createdDraftId(h))).bodyText).toBe('A');
  });

  it("stop() during a reply's read after gog made it skips the exact-recipients update", async () => {
    const h = harness();
    const t = await h.service.open({ kind: 'reply-all', recordId: replyAllRecord() });
    const g = gate();
    h.intercept((sub, pass) => (sub === 'get' ? g.wait.then(pass) : undefined));
    const saving = h.service.save(t.composeId, { ...t.fields, to: 'anna@example.com', body: 'Only Anna' });
    await settle();
    const stopping = h.service.stop();
    g.open();
    await Promise.all([saving, stopping]);
    expect(h.subs()).toEqual(['reply', 'get']);
  });

  it("stop() during a forward's re-read skips its update", async () => {
    const h = harness();
    const s = await h.service.open({ kind: 'forward', recordId: replyRecord() });
    let failGet = true;
    h.intercept((sub) => {
      if (sub !== 'get' || !failGet) return undefined;
      failGet = false;
      return spawnFailure();
    });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    const g = gate();
    h.intercept((sub, pass) => (sub === 'get' ? g.wait.then(pass) : undefined));
    const saving = h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI 2' });
    await settle();
    const stopping = h.service.stop();
    g.open();
    await Promise.all([saving, stopping]);
    expect(h.subs()).toEqual(['forward', 'get', 'get']);
  });
});

// Value: protects=R45, a composer that outlives its session keeps its one Gmail draft; fails_when=a resumed composer
// creates a second draft, or a discarded, sent, abandoned or expired session comes back; why_new=task 6.1 fix round 1
// extension; seam=open({ kind: 'resume' })
describe('resume (R45)', () => {
  it('resumes a session ended by close with the same id, fields and draft: the next save updates it', async () => {
    const h = harness();
    const id = await savedNew(h);
    const draftId = createdDraftId(h);
    expect(await h.service.close(id, fields({ body: 'Closed text' }))).toBe('closed');
    expect(h.subs()).toEqual(['create', 'update']);
    const resumed = await h.service.open({ kind: 'resume', composeId: id });
    expect(resumed.reused).toBe(true);
    expect(resumed.composeId).toBe(id);
    expect(resumed.accountId).toBe(h.accountId);
    expect(resumed.fields).toEqual(fields({ body: 'Closed text' }));
    await h.service.save(id, fields({ body: 'Resumed text' }));
    expect(h.subs()).toEqual(['create', 'update', 'update']);
    expect(h.spawned[2]?.args[3]).toBe(draftId);
    expect((await draftOf(h, draftId)).bodyText).toBe('Resumed text');
    // A resumed session can be closed and resumed again.
    expect(await h.service.close(id, fields({ body: 'Resumed text' }))).toBe('closed');
    expect((await h.service.open({ kind: 'resume', composeId: id })).composeId).toBe(id);
  });

  it('a Forward resumed after close keeps its forwarded text on the next update', async () => {
    const h = harness();
    const forward = await h.service.open({ kind: 'forward', recordId: replyRecord() });
    await h.service.save(forward.composeId, { ...forward.fields, to: 'bob@icloud.com', body: 'FYI' });
    const draftId = createdDraftId(h);
    const before = (await draftOf(h, draftId)).bodyText;
    expect(await h.service.close(forward.composeId, { ...forward.fields, to: 'bob@icloud.com', body: 'FYI' })).toBe(
      'closed',
    );
    await h.service.open({ kind: 'resume', composeId: forward.composeId });
    await h.service.save(forward.composeId, { ...forward.fields, to: 'bob@icloud.com', body: 'FYI again' });
    expect(h.subs().filter((s) => s === 'forward')).toHaveLength(1);
    const after = (await draftOf(h, draftId)).bodyText;
    // The resumed update carries the forwarded original again, as every update of a forward does.
    expect(after).toBe(before.replace('FYI', 'FYI again'));
  });

  it('refuses draft-gone after Discard, after a send, after abandon, after stop and after 10 minutes', async () => {
    const h = harness();
    const discarded = await savedNew(h);
    await h.service.discard(discarded);
    await expect(h.service.open({ kind: 'resume', composeId: discarded })).rejects.toThrow('draft-gone');

    const sent = await savedNew2(h);
    await h.service.send(sent);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.statuses.at(-1)?.state).toBe('sent');
    await expect(h.service.open({ kind: 'resume', composeId: sent })).rejects.toThrow('draft-gone');

    const abandoned = await savedNew2(h);
    h.service.abandon(abandoned);
    await expect(h.service.open({ kind: 'resume', composeId: abandoned })).rejects.toThrow('draft-gone');

    const expired = await savedNew2(h);
    expect(await h.service.close(expired, fields({ subject: 'Second' }))).toBe('closed');
    await h.clock.advance(10 * 60_000 + 1);
    await expect(h.service.open({ kind: 'resume', composeId: expired })).rejects.toThrow('draft-gone');

    const stopped = await savedNew2(h);
    expect(await h.service.close(stopped, fields({ subject: 'Second' }))).toBe('closed');
    await h.service.stop();
    await expect(h.service.open({ kind: 'resume', composeId: stopped })).rejects.toThrow('draft-gone');
    await expect(h.service.open({ kind: 'resume', composeId: 'never-opened' })).rejects.toThrow('draft-gone');
  });

  it('keeps only the last 20 closed sessions', async () => {
    const h = harness();
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      const s = await h.service.open({ kind: 'new', accountId: h.accountId });
      expect(await h.service.close(s.composeId, s.fields)).toBe('closed');
      ids.push(s.composeId);
    }
    await expect(h.service.open({ kind: 'resume', composeId: ids[0]! })).rejects.toThrow('draft-gone');
    expect((await h.service.open({ kind: 'resume', composeId: ids[1]! })).composeId).toBe(ids[1]);
  });

  it('refuses account-removed when the account changed since the close, and compose-not-allowed without the grant', async () => {
    let allowed = true;
    const h = harness({ canSend: () => allowed });
    const id = await savedNew(h);
    expect(await h.service.close(id, fields())).toBe('closed');
    allowed = false;
    await expect(h.service.open({ kind: 'resume', composeId: id })).rejects.toThrow('compose-not-allowed');
    allowed = true;
    h.setGeneration(2);
    await expect(h.service.open({ kind: 'resume', composeId: id })).rejects.toThrow('account-removed');
    expect(h.subs()).toEqual(['create']);
  });
});

// Value: protects=R49, choosing Reply, Reply all or Forward again on a message whose composer was unmounted (a
// collapsed, recycled or refreshed row) continues that composer's session and Gmail draft instead of starting a
// second draft; fails_when=a second open of the same (kind, record) creates another session or draft, a different kind
// or a discarded session is reused; why_new=task 6.2 fix round 1; seam=open({ kind: 'reply' | 'reply-all' | 'forward' })
describe('one session per reply target (R49)', () => {
  it('a second Reply on the same message returns the live session, then the closed one, and saves onto its draft', async () => {
    const h = harness();
    const first = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    await h.service.save(first.composeId, { ...first.fields, body: 'Yes' });
    const draftId = lastDraftId(h);

    const live = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    expect(first.reused).toBe(false);
    expect(live.reused).toBe(true);
    expect(live.composeId).toBe(first.composeId);
    expect(live.target).toEqual({ kind: 'reply', recordId: replyRecord() });
    expect(live.fields.body).toBe('Yes');

    expect(await h.service.close(first.composeId, { ...first.fields, body: 'Yes, Thursday' })).toBe('closed');
    const again = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    expect(again.reused).toBe(true);
    expect(again.composeId).toBe(first.composeId);
    expect(again.fields.body).toBe('Yes, Thursday');
    await h.service.save(again.composeId, { ...again.fields, body: 'Yes, Thursday at 3' });
    expect(h.subs().filter((sub) => sub === 'reply')).toHaveLength(1);
    expect(lastDraftId(h)).toBe(draftId);
    expect((await draftOf(h, draftId)).bodyText).toMatch(/^Yes, Thursday at 3\n/);
  });

  it('Reply all and Forward on the same message are their own sessions; Discard frees the target', async () => {
    const h = harness();
    const reply = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    const all = await h.service.open({ kind: 'reply-all', recordId: replyRecord() });
    const forward = await h.service.open({ kind: 'forward', recordId: replyRecord() });
    expect(new Set([reply.composeId, all.composeId, forward.composeId]).size).toBe(3);
    expect((await h.service.open({ kind: 'forward', recordId: replyRecord() })).composeId).toBe(forward.composeId);

    await h.service.discard(reply.composeId);
    const fresh = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    expect(fresh.composeId).not.toBe(reply.composeId);
  });

  // Value: protects=R54, a row reopened while its unmount's close is still saving gets the session only once that close
  // ended, resumed live with the close's fields, so its saves reach the same draft; fails_when=the reopen gets the
  // session the close then ends under it and later saves are dropped; why_new=task 6.2 fix round 2 (N2); seam=close +
  // open, the update spawn held
  it('R54: a Reply reopened while its close is saving resumes after the close, and saves reach its draft', async () => {
    const h = harness();
    const first = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    await h.service.save(first.composeId, { ...first.fields, body: 'Yes' });
    const draftId = lastDraftId(h);
    const g = gate();
    h.intercept((sub, pass) => (sub === 'update' ? g.wait.then(pass) : undefined));
    const closing = h.service.close(first.composeId, { ...first.fields, body: 'Yes, Thursday' });
    await settle();
    const reopening = h.service.open({ kind: 'reply', recordId: replyRecord() });
    await settle();
    h.intercept(undefined);
    g.open();
    expect(await closing).toBe('closed');
    const reopened = await reopening;
    expect(reopened.composeId).toBe(first.composeId);
    expect(reopened.reused).toBe(true);
    expect(reopened.fields.body).toBe('Yes, Thursday');
    await h.service.save(reopened.composeId, { ...reopened.fields, body: 'Yes, Thursday at 3' });
    expect(h.subs().filter((sub) => sub === 'reply')).toHaveLength(1);
    expect((await draftOf(h, draftId)).bodyText).toMatch(/^Yes, Thursday at 3\n/);
  });

  it('a closed session from before the account changed is not reused', async () => {
    const h = harness();
    const first = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    await h.service.save(first.composeId, { ...first.fields, body: 'Yes' });
    expect(await h.service.close(first.composeId, { ...first.fields, body: 'Yes' })).toBe('closed');
    h.setGeneration(2);
    const fresh = await h.service.open({ kind: 'reply', recordId: replyRecord() });
    expect(fresh.composeId).not.toBe(first.composeId);
    expect(fresh.fields.body).toBe('');
  });
});

describe('final fix wave: content and opening', () => {
  function seedWithHeaders(
    key: string,
    subject: string,
    parties: Array<[Role, string]>,
    headers: Array<{ name: string; value: string }>,
    accountKey = FIXTURE_SELF_EMAIL,
  ): string {
    return seedRecord(db, 'gmail', key, {
      accountKey,
      edit: (p) => {
        const g = p as SourcePayloads['gmail'];
        g.headers = [{ name: 'Subject', value: subject }, ...headers];
        g.participants = parties.map(([role, value]) => ({ role, kind: 'email', value }));
        g.labels = ['INBOX'];
      },
    }).id;
  }

  // Value: protects=R75, Reply and Reply all answer the address the message asks replies to go to, as Gmail does;
  // fails_when=a reply to a list or an assistant-sent message goes to From; why_new=final fix wave C1; seam=answerFields
  it('C1: Reply and Reply all use the stored Reply-To in place of From; Reply all keeps the others less the account', async () => {
    const h = harness();
    const listed = seedWithHeaders(
      'fx000001',
      'Agenda',
      [
        ['sender', 'anna@example.com'],
        ['to', FIXTURE_SELF_EMAIL],
        ['to', 'dan@example.com'],
        ['cc', 'bob@icloud.com'],
      ],
      [{ name: 'Reply-To', value: 'Team list <team@lists.example>, anna.assistant@example.com' }],
    );
    const r = await h.service.open({ kind: 'reply', recordId: listed });
    expect(r.fields).toMatchObject({ to: 'team@lists.example, anna.assistant@example.com', cc: '' });
    const ra = await h.service.open({ kind: 'reply-all', recordId: listed });
    expect(ra.fields).toMatchObject({
      to: 'team@lists.example, anna.assistant@example.com, dan@example.com',
      cc: 'bob@icloud.com',
    });
    expect(ra.fields.to).not.toContain('anna@example.com,');
    expect(h.spawned).toEqual([]);
  });

  it('C1: without a Reply-To, Reply and Reply all answer From as before', async () => {
    const h = harness();
    const plain = seedWithHeaders(
      'fx000001',
      'Agenda',
      [
        ['sender', 'anna@example.com'],
        ['to', FIXTURE_SELF_EMAIL],
        ['to', 'dan@example.com'],
      ],
      [],
    );
    expect((await h.service.open({ kind: 'reply', recordId: plain })).fields.to).toBe('anna@example.com');
    expect((await h.service.open({ kind: 'reply-all', recordId: plain })).fields.to).toBe(
      'anna@example.com, dan@example.com',
    );
  });

  // Value: protects=R79, only the From account's own message is answered to its recipients; the user's other account
  // is someone else here; fails_when=a reply from account A to a message account B sent goes to A itself (or to B's
  // recipients); why_new=final fix wave C3; seam=answerFields own-message test
  it("C3: replying from account A to a message the user's other account B sent answers B", async () => {
    const h = harness();
    const other = 'other-self@gmail.com';
    seedRecord(db, 'gmail', 'other-seed', { accountKey: other });
    const fromB = seedWithHeaders(
      'fx000004',
      'From my other inbox',
      [
        ['sender', other],
        ['to', FIXTURE_SELF_EMAIL],
        ['to', 'dan@example.com'],
      ],
      [],
    );
    const r = await h.service.open({ kind: 'reply', recordId: fromB });
    expect(r.fields.to).toBe(other);
    const ra = await h.service.open({ kind: 'reply-all', recordId: fromB });
    expect(ra.fields.to).toBe(`${other}, dan@example.com`);
  });

  /** A forward whose draft gog read back with the note trimmed (Gmail and gog normalise trailing space). */
  async function forwardWithNormalisedNote(note: string) {
    const h = harness();
    const recordId = replyRecord();
    h.intercept((sub, pass) =>
      sub === 'get'
        ? pass().then((result) => {
            const json = JSON.parse(result.stdout) as {
              draft: { message: { payload: { parts: Array<{ mimeType: string; body: { data?: string } }> } } };
            };
            for (const part of json.draft.message.payload.parts) {
              if (part.mimeType !== 'text/plain' || part.body.data === undefined) continue;
              const text = Buffer.from(part.body.data, 'base64url').toString('utf8');
              part.body.data = encodeBase64Url(text.replace(note, note.trimEnd()));
            }
            return { ...result, stdout: JSON.stringify(json) };
          })
        : undefined,
    );
    const s = await h.service.open({ kind: 'forward', recordId });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: note });
    h.intercept(undefined);
    expect(h.subs()).toEqual(['forward', 'get']);
    return { h, s };
  }

  // Value: protects=R77, a forward's original message is found by Gmail's forward marker, so a note gog trimmed is
  // never carried twice; fails_when=the next update writes the old note again above the forwarded message;
  // why_new=final fix wave C2; seam=forwardedPart
  it.each(['FYI \n', 'FYI\n\n', 'FYI  '])('C2: a note read back trimmed (%j) is never duplicated', async (note) => {
    const { h, s } = await forwardWithNormalisedNote(note);
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'See below' });
    const update = h.spawned.filter((x) => x.sub === 'update').at(-1);
    expect(update?.stdin?.startsWith('See below\n\n---------- Forwarded message ---------\n')).toBe(true);
    expect(update?.stdin).not.toContain('FYI');
  });

  it('C2: without the marker the note-prefix rule still applies', async () => {
    const h = harness();
    const recordId = replyRecord();
    h.intercept((sub, pass) =>
      sub === 'get'
        ? pass().then((result) => ({
            ...result,
            stdout: result.stdout.replace(
              encodeBase64Url('FYI\n\n---------- Forwarded message ---------'),
              encodeBase64Url('FYI\n\n- - - original - - -'),
            ),
          }))
        : undefined,
    );
    const s = await h.service.open({ kind: 'forward', recordId });
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'FYI' });
    h.intercept(undefined);
    await h.service.save(s.composeId, { ...s.fields, to: 'bob@icloud.com', body: 'See below' });
    const update = h.spawned.filter((x) => x.sub === 'update').at(-1);
    expect(update?.stdin?.startsWith('See below\n\n')).toBe(true);
    expect(update?.stdin).not.toContain('FYI');
  });

  // Value: protects=R55b, an open waiting on a close never hands out a session once stop() began; fails_when=quitting
  // gives a composer a session main is ending; why_new=final fix wave C5; seam=continueAnswer after liveAfterClose
  it('C5: a Reply reopened while its close saves, then stop() begins, is refused', async () => {
    const h = harness();
    const recordId = replyRecord();
    const s = await h.service.open({ kind: 'reply', recordId });
    await h.service.save(s.composeId, { ...s.fields, body: 'Hi' });
    const held = gate();
    h.intercept((sub) => (sub === 'update' ? held.wait.then(() => serverError()) : undefined));
    const closing = h.service.close(s.composeId, { ...s.fields, body: 'Hi again' });
    await settle();
    const reopening = h.service.open({ kind: 'reply', recordId });
    reopening.catch(() => undefined);
    await settle();
    const stopped = h.service.stop();
    held.open();
    expect(await closing).toBe('unsaved');
    await expect(reopening).rejects.toThrow('helper-unavailable');
    await h.clock.advance(3_000);
    await stopped;
  });

  it('C5: an Edit draft whose draft lookup ends after stop() began is refused and reads nothing more', async () => {
    const h = harness();
    const ref = await h.side.createDraft({ to: ['bob@icloud.com'], cc: [], bcc: [], subject: 'Plan', body: 'Draft' });
    const recordId = seedMail(ref.messageId, 'Plan', [['to', 'bob@icloud.com']], ['DRAFT']);
    const held = gate();
    h.intercept((sub, pass) => (sub === 'list' ? held.wait.then(pass) : undefined));
    const opening = h.service.open({ kind: 'draft', recordId });
    opening.catch(() => undefined);
    await settle();
    const stopped = h.service.stop();
    held.open();
    await expect(opening).rejects.toThrow('helper-unavailable');
    await stopped;
    expect(h.subs()).toEqual(['list']);
  });

  // Value: protects=R55c, a resume that waited on another composer's close checks the account again; fails_when=a
  // composer resumes onto a session after its account was disconnected while it waited; why_new=final fix wave C5;
  // seam=resume after liveAfterClose
  it('C5: a resume that waited on a close is refused when the account changed meanwhile', async () => {
    const h = harness();
    const first = await savedNew(h);
    await h.service.close(first, fields());
    const recordId = seedMail(lastMessageOf(h), 'Hello', [['to', 'bob@icloud.com']], ['DRAFT']);
    const edit = await h.service.open({ kind: 'draft', recordId });
    const held = gate();
    h.intercept((sub, pass) => (sub === 'update' ? held.wait.then(pass) : undefined));
    const closing = h.service.close(edit.composeId, { ...edit.fields, body: 'Edited' });
    await settle();
    const resuming = h.service.open({ kind: 'resume', composeId: first });
    resuming.catch(() => undefined);
    await settle();
    h.setGeneration(2);
    held.open();
    await closing;
    await expect(resuming).rejects.toThrow('account-removed');
  });
});

/** The message id of the draft the newest create, reply or forward made. */
function lastMessageOf(h: Harness): string {
  for (const s of [...h.spawned].reverse()) {
    if ((s.sub === 'create' || s.sub === 'reply' || s.sub === 'forward') && s.result?.code === 0) {
      const json = JSON.parse(s.result.stdout) as { message?: { id?: string } };
      if (json.message?.id) return json.message.id;
    }
  }
  throw new Error('nothing created');
}

describe('compose takes precedence over acquisition (D10)', () => {
  /** A harness whose `holdReads` calls are recorded, as [accountId, untilMs offset from T0 or 0]. */
  function held(over: Partial<GmailComposeDeps> = {}): Harness & { holds: Array<[string, number]> } {
    const holds: Array<[string, number]> = [];
    const h = harness({
      holdReads: (accountId, untilMs) => holds.push([accountId, untilMs === 0 ? 0 : untilMs - T0]),
      ...over,
    });
    return Object.assign(h, { holds });
  }
  const lease = COMPOSE_HOLD_LEASE_MS;

  it('the values the design names', () => {
    expect(COMPOSE_HOLD_LEASE_MS).toBe(60_000);
    expect(COMPOSE_HOLD_RENEW_MS).toBe(20_000);
    expect(COMPOSE_HOLD_IDLE_MS).toBe(600_000);
  });

  it('open holds the account for a lease, renewed every 20 s while the composer is in use', async () => {
    const h = held();
    const session = await h.service.open({ kind: 'new', accountId: h.accountId });
    expect(h.holds).toEqual([[h.accountId, lease]]);
    await h.clock.advance(COMPOSE_HOLD_RENEW_MS);
    expect(h.holds.at(-1)).toEqual([h.accountId, COMPOSE_HOLD_RENEW_MS + lease]);
    await h.clock.advance(COMPOSE_HOLD_RENEW_MS);
    expect(h.holds.at(-1)).toEqual([h.accountId, 2 * COMPOSE_HOLD_RENEW_MS + lease]);
    h.service.abandon(session.composeId);
    expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
    const count = h.holds.length;
    await h.clock.advance(5 * COMPOSE_HOLD_RENEW_MS);
    expect(h.holds).toHaveLength(count);
  });

  it('a composer left idle 10 minutes lifts the hold, and its next save holds again', async () => {
    const h = held();
    const session = await h.service.open({ kind: 'new', accountId: h.accountId });
    await h.clock.advance(COMPOSE_HOLD_IDLE_MS - 1);
    expect(h.holds.at(-1)?.[1]).not.toBe(0);
    await h.clock.advance(COMPOSE_HOLD_RENEW_MS + 1);
    expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
    const count = h.holds.length;
    await h.clock.advance(COMPOSE_HOLD_RENEW_MS * 3);
    expect(h.holds).toHaveLength(count);
    await h.service.save(session.composeId, fields());
    expect(h.holds[count]?.[0]).toBe(h.accountId);
    expect(h.holds[count]?.[1]).toBeGreaterThan(COMPOSE_HOLD_IDLE_MS);
  });

  it('a save in flight holds past the idle time', async () => {
    const h = held();
    const composeId = await savedNew(h);
    const slow = gate();
    h.intercept((sub, pass) => (sub === 'update' ? slow.wait.then(pass) : undefined));
    const saving = h.service.save(composeId, fields({ body: 'Hi Bob, again' }));
    await h.clock.advance(COMPOSE_HOLD_IDLE_MS + 3 * COMPOSE_HOLD_RENEW_MS);
    expect(h.holds.at(-1)?.[1]).toBeGreaterThan(COMPOSE_HOLD_IDLE_MS + lease);
    slow.open();
    await saving;
    // Saved just now: still in use.
    await h.clock.advance(COMPOSE_HOLD_RENEW_MS);
    expect(h.holds.at(-1)?.[1]).not.toBe(0);
  });

  it('any save counts as use: an attachment picked after an idle lift holds the account again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-compose-hold-'));
    try {
      const file = join(dir, 'notes.txt');
      writeFileSync(file, 'twelve bytes');
      const h = held({ pickFiles: () => Promise.resolve([file]), fileSize: () => 12 });
      const composeId = await savedNew(h);
      await h.clock.advance(COMPOSE_HOLD_IDLE_MS + COMPOSE_HOLD_RENEW_MS);
      expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
      const count = h.holds.length;
      await h.service.pickAttachments(composeId);
      await settle();
      expect(h.holds[count]?.[0]).toBe(h.accountId);
      expect(h.holds[count]?.[1]).toBeGreaterThan(COMPOSE_HOLD_IDLE_MS);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Close's save after an idle lift holds while it saves, then lifts", async () => {
    const h = held();
    const composeId = await savedNew(h);
    await h.clock.advance(COMPOSE_HOLD_IDLE_MS + COMPOSE_HOLD_RENEW_MS);
    const count = h.holds.length;
    expect(await h.service.close(composeId, fields({ body: 'Hi Bob, one more line' }))).toBe('closed');
    expect(h.holds.slice(count).map(([, until]) => until > 0)).toEqual([true, false]);
  });

  it('a sent message lifts the hold', async () => {
    const h = held();
    const composeId = await savedNew(h);
    await h.service.send(composeId);
    await h.clock.advance(UNDO_SEND_MS);
    expect(h.last()).toMatchObject({ state: 'sent' });
    expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
  });

  it('Discard lifts it', async () => {
    const h = held();
    const composeId = await savedNew(h);
    await h.service.discard(composeId);
    expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
  });

  it('Close lifts it: a dormant closed session (resume window) does not hold', async () => {
    const h = held();
    const composeId = await savedNew(h);
    expect(await h.service.close(composeId, fields())).toBe('closed');
    expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
    const count = h.holds.length;
    await h.clock.advance(3 * COMPOSE_HOLD_RENEW_MS);
    expect(h.holds).toHaveLength(count);
    // Resumed, it holds again.
    await h.service.open({ kind: 'resume', composeId });
    expect(h.holds.at(-1)?.[1]).toBeGreaterThan(0);
  });

  it('stop() lifts every hold', async () => {
    const h = held();
    await h.service.open({ kind: 'new', accountId: h.accountId });
    await h.service.stop();
    expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
  });

  it('two accounts are held and lifted separately', async () => {
    const other = seedRecord(db, 'gmail', 'other-account', { accountKey: 'other@example.com' }).account_id;
    const h = held({
      accountAddress: (id) => (id === other ? 'other@example.com' : FIXTURE_SELF_EMAIL),
      generation: () => 1,
    });
    const a = await h.service.open({ kind: 'new', accountId: h.accountId });
    await h.service.open({ kind: 'new', accountId: other });
    expect(h.holds).toEqual([
      [h.accountId, lease],
      [other, lease],
    ]);
    h.service.abandon(a.composeId);
    expect(h.holds.at(-1)).toEqual([h.accountId, 0]);
    await h.clock.advance(COMPOSE_HOLD_RENEW_MS);
    expect(h.holds.at(-1)).toEqual([other, COMPOSE_HOLD_RENEW_MS + lease]);
    expect(h.holds.filter(([id, until]) => id === h.accountId && until !== 0)).toHaveLength(1);
  });
});

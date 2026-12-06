/**
 * The Slack driver against the in-process fixture (fixture-core.mjs): the
 * catalog step, a first import that walks DMs first, a quiet check that makes
 * no history request, change detection, the pause, a lost session, files by
 * age, and absence never deleting.
 */
import type { ImportProgressNote } from '../shared/web/importProgress';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AsyncResource } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../db';
import { activateSlack, pauseSlack, slackAccount } from '../db/slack/slackAccounts';
import {
  markSlackProfilesDue,
  markSlackUnavailable,
  setSlackSelection,
  slackConversation,
  slackFirstImportDone,
  slackPickerRows,
  slackProfilesDueConversationIds,
  slackRefusalBackoffMs,
  slackSelectionConfirmed,
  SLACK_UNAVAILABLE_RETRY_MS,
} from '../db/slack/slackConversations';
import { listInboxSource } from '../db/source/sourceInspection';
import { listInboxConversations } from '../db/inbox/inboxConversations';
import { inboxAccountCounts } from '../db/inbox/inboxMembership';
import { requestSlackFile, slackReclaimable } from '../db/slack/slackFiles';
import { fakeSlacrawl, FIXTURE_SESSION } from '../connectors/slack/test-fixtures';
import { SlacrawlError, type SlacrawlSpawnFn } from '../connectors/slack/slacrawl-client';
import { SLACRAWL_SCHEMA_VERSION } from '../connectors/slack/schema';
import { ownSlackAddresses, ownWorkAddresses } from '../db/contacts/ownAddresses';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../db/contacts/contactProjection';
import { projectionStatus } from '../db/source/sourceProjection';
import { classifyParticipants } from '../index/classify-context';
import {
  ENG_TOTAL,
  FIXTURE_ARRIVED_DURING_WALK,
  FIXTURE_CONVERSATIONS as C,
  FIXTURE_LATE_REPLIES,
  FIXTURE_SWEEP_UNSUPPORTED,
  FIXTURE_TEAMS,
  FIXTURE_USERS,
} from '../connectors/slack/fixture-core.mjs';
import { markSlackRead } from '../db/slack/slackAccounts';
import {
  markSlackThreadsRefused,
  SLACK_SWEEP_EVERY_MS,
  SLACK_SWEEPS_PER_CHECK,
  SLACK_THREAD_CHECK_MS,
} from '../db/slack/slackThreads';
import {
  planSlackWalk,
  assembleSlackRunResult,
  createSlackStepContext,
  runSlackFilesStep,
  pausedSlackRead,
  readSlackPickerStep,
  readSlackCheckCatalogStep,
  reconcileSlackMentionsStep,
  handleSlackStepError,
  importSlackProfilePass,
  importWalk,
  threadReads,
  sweep,
  runSlackSpec,
  SLACK_CATALOG_MAX_AGE_MS,
  SLACK_CONVERSATIONS_PER_CHECK,
  SLACK_PACE,
  SLACK_PAUSE_MS,
  type SlackSourceSpec,
  type SlackStepContext,
  withSlackHelperTurn,
  SLACK_EMOJI_BATCH,
  SLACK_EMOJI_SLICE,
  SLACK_EMOJI_MAX_AGE_MS,
  SLACK_EMOJI_RETRY_MS,
} from './slackSourceDriver';
import { runSlackWork } from './slackWorkQueue';
import { reconcileSlackEmoji } from '../db/slack/slackEmoji';
import { withRunActivity } from '../shared/node/runActivity';
import { catalogEntry, party, slackHarness, slackMessage, slackTs, walkedThrough } from '../db/testing/slack';
import { SLACK_THREADS_PER_CHECK } from '../db/slack/slackThreads';
import type { SourceEnvelope } from '../source/contract';
import Database from 'better-sqlite3';

const NOW = Date.UTC(2026, 8, 20);
const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'slack-driver-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/**
 * `paced`: the pace's waits move the clock (a run waits out its interval);
 * otherwise they are recorded and return at once, so other tests keep their
 * fixed clock.
 */
function setup(
  scenario = 'default',
  wrap: (spawnFn: SlacrawlSpawnFn) => SlacrawlSpawnFn = (f) => f,
  o: {
    paced?: boolean;
    env?: Record<string, string>;
    stallMs?: number;
    beforeAccept?: (envelope: SourceEnvelope) => Promise<void>;
  } = {},
) {
  const db = open(':memory:');
  const a = activateSlack(db, {
    teamId: FIXTURE_TEAMS.default.team,
    userId: FIXTURE_TEAMS.default.self,
    teamName: 'Fixture Co',
    teamUrl: 'https://fixture.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: NOW,
  });
  const dir = temp();
  const fake = fakeSlacrawl({ SLACRAWL_STUB_NOW: String(NOW), SLACRAWL_STUB_SCENARIO: scenario, ...o.env });
  const spec = (step: SlackSourceSpec['step'], extra: Partial<SlackSourceSpec> = {}): SlackSourceSpec => ({
    kind: 'slack',
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    binaryPath: '/fake/slacrawl',
    storeDir: join(dir, 'store'),
    storeEpoch: a.storeEpoch,
    session: { ...FIXTURE_SESSION },
    step,
    ...extra,
  });
  let clock = NOW;
  const waits: number[] = [];
  /** When each helper started, on Brief's clock. */
  const spawned: Array<{ command: string; at: number }> = [];
  const inner = wrap(fake.spawnFn);
  const spawnFn: SlacrawlSpawnFn = (file, args, options) => {
    spawned.push({ command: args[1]!, at: clock });
    return inner(file, args, options);
  };
  const sleep = async (ms: number, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted();
    waits.push(ms);
    if (o.paced) clock += ms;
  };
  /**
   * `pages`: the committed-page budget of the next runs (a scheduled check's SCHEDULED_COMMITTED_PAGES), none by default;
   * `pageSize`: the import's page size (records or profiles per page), the connector's own by default.
   */
  const budget: { pages?: number | undefined; pageSize?: number | undefined } = {};
  const run = (
    step: SlackSourceSpec['step'],
    extra: Partial<SlackSourceSpec> = {},
    signal = new AbortController().signal,
  ) =>
    runSlackSpec(db, spec(step, extra), {
      signal,
      region: 'US',
      filesRoot: join(dir, 'files'),
      emojiRoot: join(dir, 'emoji'),
      spawnFn,
      now: () => clock,
      ...(realSleep.on ? {} : { sleep }),
      ...(budget.pages !== undefined ? { maxCommittedPages: budget.pages } : {}),
      ...(budget.pageSize !== undefined ? { pageSize: budget.pageSize } : {}),
      ...(o.stallMs !== undefined ? { stallMs: o.stallMs } : {}),
      ...(o.beforeAccept ? { beforeAccept: o.beforeAccept } : {}),
    });
  /** `on`: the driver's own timer, for real. */
  const realSleep = { on: false };
  return {
    db,
    account: a.id,
    spec,
    spawnFn,
    fake,
    run,
    budget,
    filesRoot: join(dir, 'files'),
    emojiRoot: join(dir, 'emoji'),
    storeDir: join(dir, 'store'),
    waits,
    spawned,
    realSleep,
    now: () => clock,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

it.each(['threads', 'replies', 'sweep'] as const)(
  'yields the %s helper without completing its read marks',
  async (command) => {
    let marker: string | undefined;
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] === command) {
        const i = args.indexOf('--yield-file');
        marker = i >= 0 ? args[i + 1] : undefined;
        if (marker) writeFileSync(marker, '', { mode: 0o600 });
      }
      return spawn(file, args, options);
    });
    try {
      await t.run('catalog');
      setSlackSelection(
        t.db,
        t.account,
        [C.design, C.eng].map((conversationId) => ({ conversationId, selected: true })),
        NOW,
      );
      const result = await t.run('check');
      expect(marker).toBeTruthy();
      expect(result.yielded).toBe(true);
    } finally {
      t.db.close();
    }
  },
);
function rawStepContext(h: ReturnType<typeof setup>, step: SlackSourceSpec['step'] = 'check'): SlackStepContext {
  const spec = h.spec(step);
  const o = {
    signal: new AbortController().signal,
    region: 'US',
    filesRoot: h.filesRoot,
    spawnFn: h.spawnFn,
    now: h.now,
    sleep: async () => {},
  };
  return createSlackStepContext(h.db, spec, o);
}
function stepContext(h: ReturnType<typeof setup>): SlackStepContext {
  return {
    ...rawStepContext(h),
    turn: async (_command, work) => work(),
  };
}

describe('named Slack check steps', () => {
  it('createSlackStepContext binds the account and its first-import pace', () => {
    const h = setup();
    const c = rawStepContext(h);
    expect(c.account.id).toBe(h.account);
    expect(c.pace).toEqual(SLACK_PACE.firstImport);
    expect(c.row.catalog_read_at).toBeNull();
  });

  it('assembleSlackRunResult retains counts, yield and failed account outcome', () => {
    const c = rawStepContext(setup());
    expect(assembleSlackRunResult(c, { batches: 2, seen: 7, yielded: true, errorCode: 'slack-offline' })).toMatchObject(
      {
        batchesProcessed: 2,
        contentSeen: 7,
        yielded: true,
        accountOutcomes: [{ accountId: c.account.id, state: 'failed', errorCode: 'slack-offline' }],
      },
    );
  });

  it('runSlackFilesStep returns the free-space result without spawning a helper', async () => {
    const h = setup();
    expect((await runSlackFilesStep(rawStepContext(h, 'free-files'))).freed).toEqual({ files: 0, bytes: 0 });
    expect(h.spawned).toEqual([]);
  });

  it('pausedSlackRead records a paused picker read without contacting Slack', () => {
    const h = setup();
    pauseSlack(h.db, h.account, NOW + SLACK_PAUSE_MS);
    const result = pausedSlackRead(rawStepContext(h, 'catalog'));
    expect(result?.pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
    expect(slackAccount(h.db, h.account)?.catalog_failed_at).toBe(NOW);
    expect(h.spawned).toEqual([]);
  });

  it('readSlackPickerStep reads and stores the catalog', async () => {
    const h = setup();
    mkdirSync(h.storeDir, { recursive: true });
    await readSlackPickerStep(rawStepContext(h, 'catalog'));
    expect(h.spawned.map((call) => call.command)).toEqual(['boot', 'counts', 'suggest']);
    expect(slackAccount(h.db, h.account)?.catalog_read_at).toBe(NOW);
  });

  it('reconcileSlackMentionsStep accepts an absent local store without a provider read', () => {
    const h = setup();
    expect(reconcileSlackMentionsStep(rawStepContext(h))).toBe(0);
    expect(h.spawned).toEqual([]);
  });

  it('readSlackCheckCatalogStep reads counts after a fresh catalog without booting again', async () => {
    const h = setup();
    await h.run('catalog');
    const before = h.spawned.length;
    await readSlackCheckCatalogStep(rawStepContext(h));
    expect(h.spawned.slice(before).map((call) => call.command)).toEqual(['counts']);
    expect(slackAccount(h.db, h.account)?.counts_read_at).toBe(NOW);
  });

  it('handleSlackStepError returns offline and rate-pause outcomes', () => {
    const h = setup();
    const c = rawStepContext(h);
    expect(handleSlackStepError(c, new SlacrawlError('slack-offline')).accountOutcomes?.[0]?.errorCode).toBe(
      'slack-offline',
    );
    expect(handleSlackStepError(c, new SlacrawlError('slack-rate-paused')).pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
  });

  it('importSlackProfilePass delivers a previously due conversation without a new walk', async () => {
    const h = setup();
    await h.run('catalog');
    await h.run('check');
    markSlackProfilesDue(h.db, h.account, C.dm, NOW);
    expect(slackProfilesDueConversationIds(h.db, h.account)).toContain(C.dm);
    expect(await importSlackProfilePass(rawStepContext(h))).toBeNull();
    expect(slackProfilesDueConversationIds(h.db, h.account)).not.toContain(C.dm);
  });

  it('importWalk imports the catalog-selected conversations through its explicit context', async () => {
    const h = setup();
    await h.run('catalog');
    const context = stepContext(h);
    expect(await importWalk(context)).toBeNull();
    expect(context.totals.seen).toBeGreaterThan(0);
    expect(h.spawned.some((call) => call.command === 'sync')).toBe(true);
  });

  it('sweep returns bounded candidates and leaves their marks for the thread read', async () => {
    const h = setup();
    await h.run('catalog');
    await h.run('check');
    const context = stepContext(h);
    const result = await sweep(context, '0.000000');
    expect(result.sweeps.length).toBeLessThanOrEqual(SLACK_SWEEPS_PER_CHECK);
    expect(result.sweepOutcomes.length).toBeLessThanOrEqual(result.sweeps.length);
  });

  it('threadReads completes through its explicit context after a walk', async () => {
    const h = setup();
    await h.run('catalog');
    await h.run('check');
    const result = await threadReads(stepContext(h));
    expect(result.firstImportDone).toBe(true);
    expect(result.batchesProcessed).toBeGreaterThanOrEqual(0);
  });
});
const syncs = (calls: string[][]): number => calls.filter((c) => c[1] === 'sync').length;
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

/**
 * A files-fetch that Slack holds: `hang` starts streaming and waits until Brief
 * kills it; `rate-paused` exits as the helper does when Slack rate-limits it
 * twice. Every other command runs the fixture.
 */
function filesFetchStub(kind: 'hang' | 'rate-paused') {
  let started: () => void = () => {};
  const running = new Promise<void>((r) => {
    started = r;
  });
  const wrap =
    (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn =>
    (file, args, options) => {
      if (args[1] !== 'files-fetch') return spawnFn(file, args, options);
      const out = args[args.indexOf('--output') + 1]!;
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      const stdout = new PassThrough(),
        stderr = new PassThrough();
      Object.assign(child, {
        stdout,
        stderr,
        kill: () => {
          stdout.end();
          stderr.end();
          setImmediate(() => child.emit('close', null));
          return true;
        },
      });
      if (kind === 'hang') writeFileSync(`${out}.part`, 'partial');
      else {
        stdout.end(`${JSON.stringify({ event: 'error', code: 'rate-paused' })}\n`);
        stderr.end();
        setImmediate(() => child.emit('close', 4));
      }
      started();
      return child;
    };
  return { wrap, running };
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
/**
 * Resolves once `ready` holds, polling on the event loop (never a fixed wait):
 * a negative check made after it proves the gate held, however slow the machine.
 */
async function until(ready: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000 && !ready(); i++) await new Promise((r) => setImmediate(r));
  if (!ready()) throw new Error(`never reached: ${what}`);
  // One more turn: whatever follows the observed step synchronously has run.
  await new Promise((r) => setImmediate(r));
}
/** One helper command answers with a failure (`times` times, then runs the fixture); the rest run on the fixture. */
const failingCommand =
  (command: string, code: string, status = 5, times = Infinity) =>
  (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn => {
    let left = times;
    return (file, args, options) => {
      if (args[1] !== command || left <= 0) return spawnFn(file, args, options);
      left--;
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      const stdout = new PassThrough();
      Object.assign(child, { stdout, stderr: new PassThrough(), kill: () => true });
      setImmediate(() => {
        stdout.end(`${JSON.stringify({ event: 'error', code })}\n`);
        setImmediate(() => {
          child.emit('exit', status, null);
          child.emit('close', status, null);
        });
      });
      return child;
    };
  };

describe('which changed conversations a check walks first', () => {
  it('unread first, in tiers, newest first within each, capped per check; a quiet conversation never', () => {
    /** Slack's newest message `n`; every read point below is older than all of them. */
    const L = (n: number): string => `${1758300000 + n}.000100`;
    const OLD = '1758200000.000100';
    type Over = Parameters<typeof catalogEntry>[2];
    const conv = (id: string, kind: 'channel' | 'im' | 'mpim', latest: number, over: Over = {}) =>
      catalogEntry(id, kind, { latest: L(latest), lastRead: OLD, ...over });
    const read = (n: number): Over => ({ lastRead: L(n) });
    const catalog = [
      // Tier 1: unread DMs and group DMs, and unread mentions (a muted channel's too).
      conv('D1', 'im', 10),
      conv('D2', 'im', 11),
      conv('D3', 'im', 12),
      conv('G1', 'mpim', 13),
      conv('CMENTIONMUTED', 'channel', 5, { muted: true, mentionCount: 2 }),
      conv('CMENTION', 'channel', 6, { mentionCount: 1 }),
      // Tier 2: other unread, a starred muted channel's too.
      ...[20, 21, 22, 23, 24, 25].map((n) => conv(`CUNREAD${n}`, 'channel', n)),
      conv('CSTARMUTED', 'channel', 26, { muted: true, starred: true }),
      // Tier 3: read, unknown read point, or muted without a mention; DMs first.
      conv('CMUTED', 'channel', 30, { muted: true }),
      conv('D4', 'im', 31, read(31)),
      conv('D5', 'im', 32, { lastRead: null }),
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => conv(`CREAD${n}`, 'channel', n, read(n))),
      // Walked through its newest message: never walked again.
      conv('CQUIET', 'channel', 40, read(40)),
    ];
    const h = slackHarness(catalog);
    try {
      setSlackSelection(
        h.db,
        h.account,
        catalog.filter((c) => c.kind === 'channel').map((c) => ({ conversationId: c.conversationId, selected: true })),
        NOW,
      );
      walkedThrough(h.db, h.account, 'CQUIET', { imported: L(40), now: NOW });
      expect(catalog.length - 1).toBe(25);
      const picked = planSlackWalk(h.db, h.account, NOW, SLACK_CONVERSATIONS_PER_CHECK).map((t) => t.conversationId);
      expect(picked).toEqual([
        'G1',
        'D3',
        'D2',
        'D1',
        'CMENTION',
        'CMENTIONMUTED',
        'CSTARMUTED',
        'CUNREAD25',
        'CUNREAD24',
        'CUNREAD23',
        'CUNREAD22',
        'CUNREAD21',
        'CUNREAD20',
        'D5',
        'D4',
        'CMUTED',
        'CREAD9',
        'CREAD8',
        'CREAD7',
        'CREAD6',
      ]);
      // The rest wait for the next check; the quiet one is never planned.
      const all = planSlackWalk(h.db, h.account, NOW, 100).map((t) => t.conversationId);
      expect(all).toHaveLength(25);
      expect(all).not.toContain('CQUIET');
    } finally {
      h.db.close();
    }
  });
});

/** Records the JSON file each `sweep` and `replies` was handed, as the helper read it. */
function recordFiles(
  log: Array<{ command: string; at: number; body: Array<Record<string, string>> }>,
  now: () => number,
) {
  return (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn =>
    (file, args, options) => {
      const flag = args[1] === 'sweep' ? '--conversations-file' : args[1] === 'replies' ? '--threads-file' : null;
      if (flag)
        log.push({
          command: args[1]!,
          at: now(),
          body: JSON.parse(readFileSync(args[args.indexOf(flag) + 1]!, 'utf8')) as Array<Record<string, string>>,
        });
      return spawnFn(file, args, options);
    };
}

describe("a long walk (the helper's heartbeats, salvage and resume)", () => {
  const engCount = (db: Db): number =>
    count(db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.eng);
  const walkFiles =
    (log: Array<Array<Record<string, string>>>) =>
    (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn =>
    (file, args, options) => {
      if (args[1] === 'sync')
        log.push(
          JSON.parse(readFileSync(args[args.indexOf('--conversations-file') + 1]!, 'utf8')) as Array<
            Record<string, string>
          >,
        );
      return spawnFn(file, args, options);
    };
  const select = (t: ReturnType<typeof setup>): void => {
    setSlackSelection(
      t.db,
      t.account,
      [C.design, C.eng].map((id) => ({ conversationId: id, selected: true })),
      NOW,
    );
  };

  it('a channel that takes longer than the silence limit completes while its pages keep coming', async () => {
    // Seven pages 80 ms apart: about half a second in all, with a 250 ms silence limit.
    const t = setup('long-channel', (f) => f, { env: { SLACRAWL_STUB_PAGE_MS: '80' }, stallMs: 250 });
    await t.run('catalog');
    select(t);
    const r = await t.run('check', { maxConversations: 10 });
    expect(r.accountOutcomes).toBeUndefined();
    expect(engCount(t.db)).toBe(ENG_TOTAL);
    expect(slackConversation(t.db, t.account, C.eng)?.reached_window).toBe(1);
  });

  it('a walk cut short keeps the conversations it finished and the pages it committed; the next walk continues below them', async () => {
    const walks: Array<Array<Record<string, string>>> = [];
    const t = setup('long-channel-stall', walkFiles(walks), { env: { SLACRAWL_STUB_PAGE_MS: '10' }, stallMs: 250 });
    await t.run('catalog');
    select(t);
    // #eng goes silent after two pages and is killed: the check still fails...
    await expect(t.run('check', { maxConversations: 10 })).rejects.toMatchObject({ code: 'slack-helper-stalled' });
    // ...but what came before it is kept and marked, and #eng's committed pages are imported, not marked reached.
    const first = walks[0]!.map((w) => w.id!);
    expect(first.indexOf(C.design)).toBeLessThan(first.indexOf(C.eng));
    expect(slackConversation(t.db, t.account, C.design)?.reached_window).toBe(1);
    expect(slackConversation(t.db, t.account, C.eng)?.reached_window).toBe(0);
    const kept = engCount(t.db);
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(ENG_TOTAL);
    const oldest = t.db
      .prepare('SELECT min(ts) FROM slack_messages WHERE conversation_id=? AND (thread_ts IS NULL OR thread_ts=ts)')
      .pluck()
      .get(C.eng) as string;
    // The next check walks #eng from the window start up to its oldest committed message, and finishes.
    t.tick(30_000);
    const r = await t.run('check', { maxConversations: 10 });
    expect(r.accountOutcomes).toBeUndefined();
    const eng = walks[1]!.find((w) => w.id === C.eng)!;
    expect(eng.until).toBe(oldest);
    expect(eng.since! < oldest).toBe(true);
    expect(slackConversation(t.db, t.account, C.eng)?.reached_window).toBe(1);
    expect(engCount(t.db)).toBe(ENG_TOTAL);
    // A message posted while the walk was cut short is above what the continuing walk read: the next check catches it up.
    const bodies = (): string[] =>
      t.db.prepare('SELECT body FROM slack_messages WHERE conversation_id=?').pluck().all(C.eng) as string[];
    expect(bodies()).not.toContain(FIXTURE_ARRIVED_DURING_WALK);
    t.tick(30_000);
    await t.run('check', { maxConversations: 10 });
    expect(walks[2]!.find((w) => w.id === C.eng)).toMatchObject({ id: C.eng });
    expect(walks[2]!.find((w) => w.id === C.eng)!.until).toBeUndefined();
    expect(bodies()).toContain(FIXTURE_ARRIVED_DURING_WALK);
  });

  // Value: protects=a cut-short walk resumes below the oldest point it read itself, so a thread parent a late-reply read brought in between (older than that point) does not hide the messages between them from the walk for good; fails_when=the resume point (`until`) is the oldest top-level message held, which is the late-reply parent; why_new=pass-3 review finding (CRITICAL) on add-slack-source; seam=none
  it('resumes a cut-short walk below its own oldest point, not below an older thread parent a late-reply read brought', async () => {
    const walks: Array<Array<Record<string, string>>> = [];
    const t = setup('long-channel-stall', walkFiles(walks), { env: { SLACRAWL_STUB_PAGE_MS: '10' }, stallMs: 250 });
    await t.run('catalog');
    select(t);
    await expect(t.run('check', { maxConversations: 10 })).rejects.toMatchObject({ code: 'slack-helper-stalled' });
    const topLevel = (): string[] =>
      t.db
        .prepare(
          'SELECT ts FROM slack_messages WHERE conversation_id=? AND (thread_ts IS NULL OR thread_ts=ts) ORDER BY ts',
        )
        .pluck()
        .all(C.eng) as string[];
    const reached = topLevel()[0]!;
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({ reached_window: 0, walked_oldest: reached });
    // A thread in #eng the user follows, whose parent (12 days old) is older than where the walk stopped, with a reply an hour ago.
    const parent = `${Math.floor(NOW / 1000) - 12 * 86_400 - 300}.000999`,
      reply = `${Math.floor(NOW / 1000) - 3600}.000999`;
    expect(parent < reached).toBe(true);
    const store = new Database(join(t.storeDir, 'slacrawl.db'));
    try {
      const message =
        store.prepare(`INSERT INTO messages(channel_id,ts,workspace_id,user_id,subtype,client_msg_id,thread_ts,parent_user_id,text,normalized_text,
        reply_count,latest_reply,edited_ts,deleted_ts,source_rank,source_name,raw_json,updated_at) VALUES(?,?,?,?,'',NULL,?,NULL,?,?,?,NULL,'','',1,'api-user',?,'2026-09-20T00:00:00Z')`);
      message.run(
        C.eng,
        parent,
        FIXTURE_TEAMS.default.team,
        FIXTURE_USERS.dev,
        parent,
        'Old plan',
        'old plan',
        1,
        JSON.stringify({ type: 'message', ts: parent, text: 'Old plan', subscribed: true }),
      );
      message.run(
        C.eng,
        reply,
        FIXTURE_TEAMS.default.team,
        FIXTURE_USERS.ana,
        parent,
        'Back to the old plan',
        'back to the old plan',
        0,
        JSON.stringify({ type: 'message', ts: reply, text: 'Back to the old plan' }),
      );
      store
        .prepare(
          "INSERT INTO brief_threads(conversation_id,thread_ts,latest_reply,last_read,reply_count,subscribed,seen_at) VALUES(?,?,?,'',1,1,'2026-09-20T00:00:00Z')",
        )
        .run(C.eng, parent, reply);
    } finally {
      store.close();
    }
    // The next check walks only the DM (one conversation a check), then reads the followed thread: its parent is held now.
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 1 })).accountOutcomes).toBeUndefined();
    expect(walks[1]!.map((w) => w.id)).toEqual([C.dm]);
    expect(topLevel()[0]).toBe(parent);
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({ reached_window: 0, walked_oldest: reached });
    // The walk resumes below where it stopped, so the build logs between the parent and that point come in.
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(walks[2]!.find((w) => w.id === C.eng)!.until).toBe(reached);
    expect(slackConversation(t.db, t.account, C.eng)?.reached_window).toBe(1);
    expect(engCount(t.db)).toBe(ENG_TOTAL + 2);
  });
});

describe("the walk's own marks, saved before the import", () => {
  const engCount = (db: Db): number =>
    count(db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.eng);
  const walkFiles =
    (log: Array<Array<Record<string, string>>>) =>
    (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn =>
    (file, args, options) => {
      if (args[1] === 'sync')
        log.push(
          JSON.parse(readFileSync(args[args.indexOf('--conversations-file') + 1]!, 'utf8')) as Array<
            Record<string, string>
          >,
        );
      return spawnFn(file, args, options);
    };
  /** Only #eng: the DM and the group DM deselected. */
  const onlyEng = (t: ReturnType<typeof setup>): void => {
    setSlackSelection(
      t.db,
      t.account,
      [
        { conversationId: C.dm, selected: false },
        { conversationId: C.group, selected: false },
        { conversationId: C.eng, selected: true },
      ],
      NOW,
    );
  };
  const store = (t: ReturnType<typeof setup>) => new Database(join(t.storeDir, 'slacrawl.db'), { readonly: true });
  const lowerTs = (t: ReturnType<typeof setup>): string =>
    `${Math.floor(slackAccount(t.db, t.account)!.lower_bound! / 1000)}.000000`;

  // Value: protects=a walk that read a conversation down to the window start keeps that progress when Brief's import of it yields at the scheduled page budget, so the next check only imports the rest instead of walking the whole conversation again from its newest message; fails_when=walked_oldest is saved only when the conversation's import ends (conversationDone), or the planner walks a conversation whose walk already reached the window start; why_new=e1d080e1 review finding (CRITICAL: a first import whose import yields re-walked the conversation from the top every check); seam=none
  it('a finished walk whose import yields is imported by the next check, not walked again', async () => {
    const walks: Array<Array<Record<string, string>>> = [];
    const t = setup('default', walkFiles(walks));
    await t.run('catalog');
    onlyEng(t);
    t.budget.pages = 2;
    expect((await t.run('check', { maxConversations: 10 })).yielded).toBe(true);
    expect(walks).toHaveLength(1);
    expect(engCount(t.db)).toBeLessThan(ENG_TOTAL);
    // Saved from the walk, before the import: it read down to the window start; the import is still owed.
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({
      reached_window: 0,
      walked_oldest: lowerTs(t),
      import_since: lowerTs(t),
    });
    t.budget.pages = undefined;
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(walks).toHaveLength(1);
    expect(engCount(t.db)).toBe(ENG_TOTAL);
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({ reached_window: 1, import_since: null });
    expect(slackAccount(t.db, t.account)?.first_import_done_at).not.toBeNull();
  });

  // Value: protects=a walk cut short keeps its own oldest point when Brief's import of what it wrote also yields, so the next walk continues below it instead of starting from the newest message again (and being cut at the same place); fails_when=walked_oldest is saved only when the conversation's import ends; why_new=e1d080e1 review finding (CRITICAL); seam=none
  it('a walk cut short whose import yields still resumes below its own oldest point', async () => {
    const walks: Array<Array<Record<string, string>>> = [];
    const t = setup('long-channel-stall', walkFiles(walks), { env: { SLACRAWL_STUB_PAGE_MS: '10' }, stallMs: 250 });
    await t.run('catalog');
    onlyEng(t);
    t.budget.pages = 1;
    await expect(t.run('check', { maxConversations: 10 })).rejects.toMatchObject({ code: 'slack-helper-stalled' });
    const s = store(t);
    let oldest: string;
    try {
      oldest = s
        .prepare("SELECT min(ts) FROM messages WHERE channel_id=? AND COALESCE(thread_ts,'') IN ('',ts)")
        .pluck()
        .get(C.eng) as string;
    } finally {
      s.close();
    }
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({ reached_window: 0, walked_oldest: oldest });
    t.budget.pages = undefined;
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(walks[1]!.find((w) => w.id === C.eng)!.until).toBe(oldest);
    expect(slackConversation(t.db, t.account, C.eng)?.reached_window).toBe(1);
    expect(engCount(t.db)).toBe(ENG_TOTAL);
  });

  // Value: protects=the catch-up of a conversation starts from the newest message its own walk read, never from a newer thread parent a followed-thread read imported, so top-level messages posted between the two are walked; fails_when=the catch-up start or walked_latest comes from what Brief holds or imported (slackHeldRange, the import's newest) rather than the walk's own top; why_new=e1d080e1 adversarial review (CRITICAL); seam=none
  it("catches up from the walk's own top, not from a newer thread parent a reply read brought", async () => {
    const walks: Array<Array<Record<string, string>>> = [];
    const t = setup('long-channel-stall', walkFiles(walks), { env: { SLACRAWL_STUB_PAGE_MS: '10' }, stallMs: 250 });
    await t.run('catalog');
    onlyEng(t);
    // The first walk reads #eng's newest pages and is cut short.
    await expect(t.run('check', { maxConversations: 10 })).rejects.toMatchObject({ code: 'slack-helper-stalled' });
    const top = slackConversation(t.db, t.account, C.eng)!.walked_newest!;
    expect(top).not.toBeNull();
    // Three days on, a thread the user follows was started in #eng (after the message posted while the walk was cut
    // short) and got a reply: the followed-threads read imports its parent, newer than anything the walk read.
    t.tick(3 * 86_400_000);
    const parent = `${Math.floor(t.now() / 1000) - 300}.000999`,
      reply = `${Math.floor(t.now() / 1000) - 60}.000999`;
    const w = new Database(join(t.storeDir, 'slacrawl.db'));
    try {
      const message =
        w.prepare(`INSERT INTO messages(channel_id,ts,workspace_id,user_id,subtype,client_msg_id,thread_ts,parent_user_id,text,normalized_text,
        reply_count,latest_reply,edited_ts,deleted_ts,source_rank,source_name,raw_json,updated_at) VALUES(?,?,?,?,'',NULL,?,NULL,?,?,?,NULL,'','',1,'api-user',?,'2026-09-23T00:00:00Z')`);
      message.run(
        C.eng,
        parent,
        FIXTURE_TEAMS.default.team,
        FIXTURE_USERS.dev,
        parent,
        'New plan',
        'new plan',
        1,
        JSON.stringify({ type: 'message', ts: parent, text: 'New plan', subscribed: true }),
      );
      message.run(
        C.eng,
        reply,
        FIXTURE_TEAMS.default.team,
        FIXTURE_USERS.ana,
        parent,
        'Sounds good',
        'sounds good',
        0,
        JSON.stringify({ type: 'message', ts: reply, text: 'Sounds good' }),
      );
      w.prepare(
        "INSERT INTO brief_threads(conversation_id,thread_ts,latest_reply,last_read,reply_count,subscribed,seen_at) VALUES(?,?,?,'',1,1,'2026-09-23T00:00:00Z')",
      ).run(C.eng, parent, reply);
    } finally {
      w.close();
    }
    // The next check resumes the walk below where it stopped and reads the followed thread: the parent is held now.
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(walks[1]!.find((w2) => w2.id === C.eng)!.until).toBeDefined();
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({ reached_window: 1, walked_newest: top });
    expect(
      t.db.prepare('SELECT count(*) n FROM slack_messages WHERE conversation_id=? AND ts=?').get(C.eng, parent),
    ).toEqual({ n: 1 });
    // Slack's newest #eng message is the one posted while the walk was cut short: older than the parent, newer than the walk's top.
    const bodies = (): string[] =>
      t.db.prepare('SELECT body FROM slack_messages WHERE conversation_id=?').pluck().all(C.eng) as string[];
    expect(bodies()).not.toContain(FIXTURE_ARRIVED_DURING_WALK);
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    const catchUp = walks[2]!.find((w2) => w2.id === C.eng)!;
    expect(catchUp.until).toBeUndefined();
    expect(catchUp.since! <= `${Number(top.split('.')[0]) - 48 * 3600}.000000`).toBe(true);
    expect(bodies()).toContain(FIXTURE_ARRIVED_DURING_WALK);
  });

  // Value: protects=a walk cut short that only re-read what the helper's store already held (nothing new inserted) still moves its resume point down by the first history page it reported, so it does not restart from the newest message forever; fails_when=the walk's oldest point comes only from the rows it inserted; why_new=e1d080e1 adversarial review; seam=none
  it('a walk cut short that re-read only what the store held still moves its resume point down', async () => {
    const t = setup('long-channel-stall', (f) => f, { env: { SLACRAWL_STUB_PAGE_MS: '10' }, stallMs: 250 });
    await t.run('catalog');
    onlyEng(t);
    await expect(t.run('check', { maxConversations: 10 })).rejects.toMatchObject({ code: 'slack-helper-stalled' });
    // As a store walked before the walk's own marks were kept: Brief knows no resume point.
    t.db
      .prepare(
        'UPDATE slack_conversations SET walked_oldest=NULL,walked_newest=NULL WHERE account_id=? AND conversation_id=?',
      )
      .run(t.account, C.eng);
    // The same walk again: its two pages hold nothing the store lacks but the one message posted since.
    t.tick(30_000);
    await expect(t.run('check', { maxConversations: 10 })).rejects.toMatchObject({ code: 'slack-helper-stalled' });
    const s = store(t);
    let arrived: string, firstPage: string;
    try {
      arrived = s
        .prepare('SELECT ts FROM messages WHERE channel_id=? AND text=?')
        .pluck()
        .get(C.eng, FIXTURE_ARRIVED_DURING_WALK) as string;
      // Its first history page held 200 messages: the 200th newest message the store holds from the window start is no lower than that page reached.
      firstPage = s
        .prepare('SELECT ts FROM messages WHERE channel_id=? AND ts>=? ORDER BY ts DESC LIMIT 1 OFFSET 199')
        .pluck()
        .get(C.eng, lowerTs(t)) as string;
    } finally {
      s.close();
    }
    expect(firstPage < arrived).toBe(true);
    expect(slackConversation(t.db, t.account, C.eng)?.walked_oldest).toBe(firstPage);
  });
});

describe('late replies in old threads (D122)', () => {
  const bodies = (db: Db, conversation: string): string[] =>
    db
      .prepare('SELECT body FROM slack_messages WHERE conversation_id=? ORDER BY ts')
      .pluck()
      .all(conversation) as string[];

  it('reads the followed-threads view at the first check and then every five minutes, from where it stopped', async () => {
    const t = setup('default', (f) => f, { paced: true });
    const threadCalls = (): string[][] => t.fake.calls.filter((c) => c[1] === 'threads');
    await t.run('catalog');
    await t.run('check');
    expect(threadCalls()).toHaveLength(1);
    expect(threadCalls()[0]).not.toContain('--until-ts');
    // The cadence lives in the database, so a restart of the worker does not reset it.
    expect(slackAccount(t.db, t.account)?.threads_checked_at).toBeGreaterThanOrEqual(NOW);
    t.tick(30_000);
    await t.run('check');
    expect(threadCalls()).toHaveLength(1);
    t.tick(SLACK_THREAD_CHECK_MS);
    await t.run('check');
    expect(threadCalls()).toHaveLength(2);
    // The second read stops at the newest reply the first one saw.
    expect(threadCalls()[1]).toContain('--until-ts');
    expect(threadCalls()[1]![threadCalls()[1]!.indexOf('--until-ts') + 1]).toBe(
      slackAccount(t.db, t.account)?.threads_until,
    );
  });

  it('reads the view at the next check when Slack counts unread replies in a followed thread of a selected conversation', async () => {
    const t = setup();
    const threadCalls = (): number => t.fake.calls.filter((c) => c[1] === 'threads').length;
    await t.run('catalog');
    await t.run('check');
    expect(threadCalls()).toBe(1);
    // #design's followed threads have unread replies; once it is selected, the next check reads the view, well before five minutes.
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    t.tick(30_000);
    await t.run('check', { maxConversations: 10 });
    expect(threadCalls()).toBe(2);
    expect(t.db.prepare('SELECT body FROM slack_messages WHERE conversation_id=?').pluck().all(C.design)).toContain(
      FIXTURE_LATE_REPLIES.followed,
    );
    // While they stay unread in Slack, each check reads it once more (it stops at the newest reply already seen).
    t.tick(30_000);
    await t.run('check', { maxConversations: 10 });
    expect(threadCalls()).toBe(3);
    expect(t.fake.calls.filter((c) => c[1] === 'threads').at(-1)).toContain('--until-ts');
  });

  it('waits for the five-minute cadence when no followed thread is unread, or only one of a conversation not imported', async () => {
    for (const o of [
      { env: { SLACRAWL_STUB_THREADS_READ: '1' }, select: C.design },
      { env: {}, select: C.random },
    ]) {
      const t = setup('default', (f) => f, { env: o.env });
      const threadCalls = (): number => t.fake.calls.filter((c) => c[1] === 'threads').length;
      await t.run('catalog');
      await t.run('check');
      setSlackSelection(t.db, t.account, [{ conversationId: o.select, selected: true }], NOW);
      t.tick(30_000);
      await t.run('check', { maxConversations: 10 });
      t.tick(SLACK_THREAD_CHECK_MS - 60_000);
      await t.run('check', { maxConversations: 10 });
      expect(threadCalls()).toBe(1);
      t.tick(60_000);
      await t.run('check', { maxConversations: 10 });
      expect(threadCalls()).toBe(2);
    }
  });

  it('brings a late reply in an old thread the user follows, and reads only threads that moved', async () => {
    const files: Array<{ command: string; at: number; body: Array<Record<string, string>> }> = [];
    const t = setup('default', (f) => recordFiles(files, () => 0)(f));
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    // The walk read #design's window: not the roadmap thread, whose parent is 400 days old.
    const replies = files.filter((f) => f.command === 'replies');
    expect(replies).toHaveLength(1);
    // The followed thread whose replies the walk already brought is not read again.
    expect(replies[0]!.body.map((x) => x.conversation)).toEqual([C.design]);
    expect(bodies(t.db, C.design)).toContain(FIXTURE_LATE_REPLIES.followed);
    // Nothing moved since: the next read of the view reads no thread.
    t.tick(SLACK_THREAD_CHECK_MS);
    await t.run('check', { maxConversations: 10 });
    expect(t.fake.calls.filter((c) => c[1] === 'threads')).toHaveLength(2);
    expect(files.filter((f) => f.command === 'replies')).toHaveLength(1);
    // Thread replies never move the conversation's walk marks.
    expect(slackConversation(t.db, t.account, C.design)?.imported_mark).not.toBe(
      t.db.prepare('SELECT ts FROM slack_messages WHERE body=?').pluck().get(FIXTURE_LATE_REPLIES.followed),
    );
  });

  it('brings a late reply in an old thread nobody follows through the sweep', async () => {
    const files: Array<{ command: string; at: number; body: Array<Record<string, string>> }> = [];
    const t = setup('default', (f) => recordFiles(files, () => 0)(f));
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.random, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    const sweep = files.find((f) => f.command === 'sweep');
    expect(sweep?.body.map((x) => x.conversation)).toContain(C.random);
    // A first sweep searches the walk's own 48 hours.
    expect(sweep?.body.find((x) => x.conversation === C.random)?.after_ts).toBe(
      `${Math.floor((NOW - 48 * 3600_000) / 1000)}.000000`,
    );
    expect(bodies(t.db, C.random)).toContain(FIXTURE_LATE_REPLIES.unfollowed);
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({ sweep_status: 'ok', swept_at: NOW });
    // Swept, imported: a later round finds the reply again and reads nothing.
    t.tick(SLACK_SWEEP_EVERY_MS);
    await t.run('check', { maxConversations: 10 });
    expect(files.filter((f) => f.command === 'sweep')).toHaveLength(2);
    expect(
      files.filter((f) => f.command === 'replies' && f.body.some((x) => x.conversation === C.random)),
    ).toHaveLength(1);
  });

  /** More swept replies in #random than one check reads: `n` threads nobody follows, each with a reply 30 hours ago, put in the helper's store. */
  const extraSweepHits = (t: ReturnType<typeof setup>, n: number): string[] => {
    const store = new Database(join(t.storeDir, 'slacrawl.db'));
    const replyTs = `${Math.floor((NOW - 30 * 3600_000) / 1000)}.000100`;
    const threadsTs = Array.from({ length: n }, (_, i) => `${Math.floor((NOW - 500 * 86_400_000) / 1000) + i}.000100`);
    try {
      const hit = store.prepare(
        "INSERT INTO brief_sweep_hits(conversation_id,reply_ts,thread_ts,seen_at) VALUES(?,?,?,'2026-09-20T00:00:00Z')",
      );
      threadsTs.forEach((thread, i) =>
        hit.run(C.random, replyTs.replace('.000100', `.${String(200 + i).padStart(6, '0')}`), thread),
      );
    } finally {
      store.close();
    }
    return threadsTs;
  };

  // Value: protects=a sweep never moves its mark past replies a check could not read (the read budget is shared with followed threads); fails_when=swept_through advances before the swept threads are imported, or swept threads are cut behind followed ones, so a reply in a thread nobody follows is lost until Reimport; why_new=review finding (CRITICAL) on add-slack-source; seam=none
  it("reads swept threads first and moves a conversation's sweep mark only once all its swept threads are imported", async () => {
    const files: Array<{ command: string; at: number; body: Array<Record<string, string>> }> = [];
    const t = setup('default', (f) => recordFiles(files, () => 0)(f));
    await t.run('catalog');
    const extra = extraSweepHits(t, SLACK_THREADS_PER_CHECK + 5);
    setSlackSelection(t.db, t.account, [{ conversationId: C.random, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    const replies = (): Array<Array<Record<string, string>>> =>
      files.filter((f) => f.command === 'replies').map((f) => f.body);
    // The budget is all swept threads, oldest reply first: #random's real late reply (two hours ago) did not fit.
    expect(replies()[0]).toHaveLength(SLACK_THREADS_PER_CHECK);
    expect(replies()[0]!.every((x) => x.conversation === C.random && extra.includes(x.thread_ts!))).toBe(true);
    expect(bodies(t.db, C.random)).not.toContain(FIXTURE_LATE_REPLIES.unfollowed);
    // Cut short: #random keeps its mark (none yet), and the DMs, with nothing to read, are recorded.
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({
      swept_at: null,
      swept_through: null,
      sweep_status: null,
    });
    expect(slackConversation(t.db, t.account, C.dm)).toMatchObject({ swept_at: NOW, sweep_status: 'ok' });
    // The next check sweeps #random again, still a first sweep (the last 48 hours), and reads what was left, the late reply included.
    t.tick(30_000);
    await t.run('check', { maxConversations: 10 });
    const sweeps = files
      .filter((f) => f.command === 'sweep')
      .map((f) => f.body.find((x) => x.conversation === C.random)?.after_ts);
    expect(sweeps).toEqual([
      `${Math.floor((NOW - 48 * 3600_000) / 1000)}.000000`,
      `${Math.floor((NOW + 30_000 - 48 * 3600_000) / 1000)}.000000`,
    ]);
    expect(replies()[1]!.map((x) => x.thread_ts)).toHaveLength(6);
    expect(bodies(t.db, C.random)).toContain(FIXTURE_LATE_REPLIES.unfollowed);
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({ swept_at: NOW + 30_000, sweep_status: 'ok' });
    expect(slackConversation(t.db, t.account, C.random)?.swept_through).not.toBeNull();
  });

  // Value: protects=an unread reply in a followed thread arrives within the check that sees it (D122) even when a sweep found more threads than one check reads, and the sweep still advances; fails_when=swept threads take every read slot ahead of unread followed threads, or the sweep gets no share and its mark never moves; why_new=pass-2 review finding on add-slack-source (swept threads starved followed ones); seam=none
  it('reads an unread followed thread in the first check beside a sweep bigger than the budget, and the sweep still moves on', async () => {
    const files: Array<{ command: string; at: number; body: Array<Record<string, string>> }> = [];
    const t = setup('default', (f) => recordFiles(files, () => 0)(f));
    await t.run('catalog');
    const extra = extraSweepHits(t, SLACK_THREADS_PER_CHECK + 5);
    setSlackSelection(
      t.db,
      t.account,
      [C.design, C.random].map((id) => ({ conversationId: id, selected: true })),
      NOW,
    );
    // #design was swept a moment ago: its late reply (in the roadmap thread the user follows, unread) can come only through the view.
    t.db
      .prepare(
        "UPDATE slack_conversations SET swept_at=?,sweep_status='ok',swept_through=? WHERE account_id=? AND conversation_id=?",
      )
      .run(NOW, `${Math.floor(NOW / 1000) - 600}.000000`, t.account, C.design);
    await t.run('check', { maxConversations: 10 });
    const replies = (): Array<Array<Record<string, string>>> =>
      files.filter((f) => f.command === 'replies').map((f) => f.body);
    expect(replies()[0]).toHaveLength(SLACK_THREADS_PER_CHECK);
    expect(replies()[0]!.filter((x) => x.conversation === C.design)).toHaveLength(1);
    expect(bodies(t.db, C.design)).toContain(FIXTURE_LATE_REPLIES.followed);
    // Every other slot went to the sweep, which could not finish #random: its mark waits.
    expect(replies()[0]!.filter((x) => x.conversation === C.random && extra.includes(x.thread_ts!))).toHaveLength(
      SLACK_THREADS_PER_CHECK - 1,
    );
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({ swept_at: null, swept_through: null });
    // The next check reads the rest of #random, its own late reply included, and its mark moves.
    t.tick(30_000);
    await t.run('check', { maxConversations: 10 });
    expect(replies()[1]!.every((x) => x.conversation === C.random)).toBe(true);
    expect(replies()[1]).toHaveLength(extra.length + 1 - (SLACK_THREADS_PER_CHECK - 1));
    expect(bodies(t.db, C.random)).toContain(FIXTURE_LATE_REPLIES.unfollowed);
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({ swept_at: NOW + 30_000, sweep_status: 'ok' });
  });

  // Value: protects=a check whose replies read fails keeps every sweep mark that waited on it, so the next check finds the replies again; fails_when=the mark moves at the sweep, before the replies are read; why_new=review finding (CRITICAL) on add-slack-source; seam=none
  it('keeps the sweep mark when the replies read fails, and brings the reply at the next check', async () => {
    const t = setup('default', failingCommand('replies', 'offline', 5, 1));
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.random, selected: true }], NOW);
    const failed = await t.run('check', { maxConversations: 10 });
    expect(failed.accountOutcomes?.[0]).toMatchObject({ errorCode: 'slack-offline' });
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({ swept_at: null, swept_through: null });
    expect(bodies(t.db, C.random)).not.toContain(FIXTURE_LATE_REPLIES.unfollowed);
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(bodies(t.db, C.random)).toContain(FIXTURE_LATE_REPLIES.unfollowed);
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({ swept_at: NOW + 30_000, sweep_status: 'ok' });
  });

  // Value: protects=a followed-threads view that keeps failing never stops the rest of a check (the sweep, the replies, its end), and is tried again at the five-minute cadence, not by every 30-second check while Slack counts unread thread replies; fails_when=a failed view re-throws, the unread trigger ignores the failure, or markSlackThreadCheck is not called; why_new=pass-2 review finding on add-slack-source (the unread trigger re-read a failing view every check, so the sweep and finishSlackCheck never ran); seam=console.warn (the failure's only signal besides threads_failed_at)
  it('a failing followed-threads view leaves the rest of the check running, is logged, and waits out the cadence even while Slack counts unread replies', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // The view fails twice, then reads.
      const t = setup('default', failingCommand('threads', 'forbidden', 5, 2));
      // Every threads spawn, the failing ones included (they never reach the fake).
      const threadCalls = (): number => t.spawned.filter((x) => x.command === 'threads').length;
      await t.run('catalog');
      // #design's followed threads have unread replies in Slack's counts: each check would read the view at once.
      setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
      const first = await t.run('check', { maxConversations: 10 });
      expect(first.accountOutcomes).toBeUndefined();
      expect(threadCalls()).toBe(1);
      // The same check swept, read the swept thread's replies and finished.
      expect(t.spawned.map((x) => x.command)).toEqual(expect.arrayContaining(['sweep', 'replies']));
      expect(bodies(t.db, C.design)).toContain(FIXTURE_LATE_REPLIES.followed);
      expect(slackAccount(t.db, t.account)).toMatchObject({
        last_success_at: NOW,
        threads_checked_at: NOW,
        threads_failed_at: NOW,
      });
      expect(warn).toHaveBeenCalledWith(
        '[slack] followed-threads view failed:',
        expect.stringMatching(/^slack-forbidden \(/),
      );
      // Still unread in Slack, 30 seconds later: no view read within the cool-down, and the check still finishes.
      t.tick(30_000);
      expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
      expect(threadCalls()).toBe(1);
      expect(slackAccount(t.db, t.account)?.last_success_at).toBe(NOW + 30_000);
      // At the cadence it is tried again (and fails again), then reads, which ends the failure.
      t.tick(SLACK_THREAD_CHECK_MS);
      await t.run('check', { maxConversations: 10 });
      expect(threadCalls()).toBe(2);
      t.tick(SLACK_THREAD_CHECK_MS);
      await t.run('check', { maxConversations: 10 });
      expect(threadCalls()).toBe(3);
      expect(slackAccount(t.db, t.account)?.threads_failed_at).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  // Value: protects=a store Brief cannot read after the followed-threads view (a schema that drifted, as after a helper upgrade) fails the check like every other store read, and the view is not asked again before its cadence (a store that stays unreadable must not spawn the helper at every 30-second check); fails_when=the store failure is taken for the view's own failure (the check passes), or it is rethrown without recording the view's cadence, so the next check within five minutes runs `threads` again; why_new=pass-3 review finding on add-slack-source, extended for the e1d080e1 review (the catch could never see a helper failure and left the cadence unmoved); seam=none
  it('a store whose schema drifted under the followed-threads read fails the check, and the view waits out its cadence', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let drift = false;
      const t = setup('default', (f) => (file, args, options) => {
        const child = f(file, args, options);
        // The view's helper run leaves a store of another schema behind it.
        if (args[1] === 'threads' && drift)
          child.once('close', () => {
            const store = new Database(join(t.storeDir, 'slacrawl.db'));
            try {
              store.pragma('user_version = 99');
            } finally {
              store.close();
            }
          });
        return child;
      });
      await t.run('catalog');
      await t.run('check');
      const success = slackAccount(t.db, t.account)?.last_success_at;
      // Five minutes on the view is due again; the conversations were swept less than 15 minutes ago, so nothing else reads the store after it.
      drift = true;
      t.tick(SLACK_THREAD_CHECK_MS);
      await expect(t.run('check')).rejects.toMatchObject({ code: 'slack-schema-drift' });
      expect(t.fake.calls.filter((c) => c[1] === 'threads')).toHaveLength(2);
      expect(slackAccount(t.db, t.account)).toMatchObject({
        last_success_at: success,
        threads_checked_at: t.now(),
        threads_failed_at: t.now(),
      });
      expect(warn).not.toHaveBeenCalledWith('[slack] followed-threads view failed:', expect.anything());
      // The store is readable again 30 seconds on (and Slack still reports unread followed replies): the check passes
      // without asking the view again before its cadence.
      drift = false;
      const store = new Database(join(t.storeDir, 'slacrawl.db'));
      try {
        store.pragma(`user_version = ${SLACRAWL_SCHEMA_VERSION}`);
      } finally {
        store.close();
      }
      t.tick(30_000);
      expect((await t.run('check')).accountOutcomes).toBeUndefined();
      expect(t.fake.calls.filter((c) => c[1] === 'threads')).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  // Value: protects=a followed-threads view cut short at its page cap keeps its stop mark, so the next read pages from the top again instead of stopping above threads it never listed; fails_when=threads_until moves to the newest reply of a read that did not reach it; why_new=the fixture could not stop at a page cap before; seam=none
  it('keeps the stop mark when the view stops at its page cap, and reads from the top again', async () => {
    const t = setup('default', (f) => f, { env: { SLACRAWL_STUB_THREAD_PAGE_CAP: '1' } });
    const threadCalls = (): string[][] => t.fake.calls.filter((c) => c[1] === 'threads');
    await t.run('catalog');
    await t.run('check');
    expect(threadCalls()).toHaveLength(1);
    expect(slackAccount(t.db, t.account)).toMatchObject({ threads_checked_at: NOW, threads_until: null });
    t.tick(SLACK_THREAD_CHECK_MS);
    await t.run('check');
    expect(threadCalls()).toHaveLength(2);
    expect(threadCalls()[1]).not.toContain('--until-ts');
    expect(slackAccount(t.db, t.account)?.threads_until).toBeNull();
  });

  it('sweeps at most five conversations a check, each once per 15 minutes, on the search pace; an unsupported one waits for the catalog', async () => {
    const files: Array<{ command: string; at: number; body: Array<Record<string, string>> }> = [];
    let now = (): number => NOW;
    const t = setup('default', (f) => recordFiles(files, () => now())(f), { paced: true });
    now = t.now;
    await t.run('catalog');
    // Two DMs by default, and four channels: six to sweep.
    setSlackSelection(
      t.db,
      t.account,
      [C.design, C.random, C.eng, C.announcements].map((id) => ({ conversationId: id, selected: true })),
      NOW,
    );
    await t.run('check', { maxConversations: 10 });
    await t.run('check', { maxConversations: 10 });
    await t.run('check', { maxConversations: 10 });
    const sweeps = (): Array<{ at: number; ids: string[] }> =>
      files.filter((f) => f.command === 'sweep').map((f) => ({ at: f.at, ids: f.body.map((x) => x.conversation!) }));
    expect(sweeps().map((x) => x.ids.length)).toEqual([SLACK_SWEEPS_PER_CHECK, 1]);
    expect(new Set(sweeps().flatMap((x) => x.ids)).size).toBe(6);
    // Back to back, the second sweep still waits out the search interval.
    expect(sweeps()[1]!.at - sweeps()[0]!.at).toBeGreaterThanOrEqual(60_000 / SLACK_PACE.steady.search);
    expect(slackConversation(t.db, t.account, FIXTURE_SWEEP_UNSUPPORTED)?.sweep_status).toBe('unsupported');
    // A round later every conversation is swept again, except the one Slack would not scope.
    t.tick(SLACK_SWEEP_EVERY_MS);
    await t.run('check', { maxConversations: 10 });
    await t.run('check', { maxConversations: 10 });
    const round = sweeps()
      .slice(2)
      .flatMap((x) => x.ids);
    expect(round).toHaveLength(5);
    expect(round).not.toContain(FIXTURE_SWEEP_UNSUPPORTED);
    // A new catalog read: it is tried again.
    t.tick(SLACK_SWEEP_EVERY_MS);
    markSlackRead(t.db, t.account, 'catalog', t.now());
    await t.run('check', { maxConversations: 10 });
    await t.run('check', { maxConversations: 10 });
    expect(
      sweeps()
        .slice(-2)
        .flatMap((x) => x.ids),
    ).toContain(FIXTURE_SWEEP_UNSUPPORTED);
  });
});

describe('a conversation or thread Slack refuses (fork brief-v0.2.3)', () => {
  /**
   * `knobs`: the fixture's SLACRAWL_STUB_REFUSE* knobs, read at every helper start (a test changes them between checks);
   * `walks`: each sync's conversations file; `replies`: each replies' threads file.
   */
  const refusing =
    (knobs: Record<string, string>, walks: string[][], replies: Array<Array<Record<string, string>>>) =>
    (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn =>
    (file, args, options) => {
      if (args[1] === 'sync')
        walks.push(
          (
            JSON.parse(readFileSync(args[args.indexOf('--conversations-file') + 1]!, 'utf8')) as Array<{ id: string }>
          ).map((w) => w.id),
        );
      if (args[1] === 'replies')
        replies.push(
          JSON.parse(readFileSync(args[args.indexOf('--threads-file') + 1]!, 'utf8')) as Array<Record<string, string>>,
        );
      return spawnFn(file, args, { ...options, env: { ...options.env, ...knobs } });
    };
  const HOUR = 60 * 60_000;
  const messages = (db: Db, id: string): number =>
    count(db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', id);
  const bodies = (db: Db, conversation: string): string[] =>
    db.prepare('SELECT body FROM slack_messages WHERE conversation_id=?').pluck().all(conversation) as string[];
  const refusal = (db: Db, account: string, id: string) => {
    const c = slackConversation(db, account, id)!;
    return { failed_at: c.failed_at, failure_code: c.failure_code, failure_count: c.failure_count };
  };

  // Value: protects=a conversation Slack refuses (restricted_action) first in the stable plan order no longer blocks the conversations behind it: they are walked and imported, the check succeeds, and the first import can finish once the refused one is set aside; fails_when=a conversation_error fails the check or is read as a finished walk, the refusal is not recorded, or the refused conversation still holds slackFirstImportDone after SLACK_REFUSED_SET_ASIDE refusals; why_new=P1 TODO "one refused conversation blocks every later check" (2026-10-04 /ship adversarial review); seam=none
  it('walks and imports the conversations behind a refused one, succeeds, and lets the first import finish once it is set aside', async () => {
    const knobs: Record<string, string> = { SLACRAWL_STUB_REFUSE: C.random };
    const walks: string[][] = [];
    const t = setup('default', refusing(knobs, walks, []));
    await t.run('catalog');
    setSlackSelection(
      t.db,
      t.account,
      [
        { conversationId: C.design, selected: true },
        { conversationId: C.random, selected: true },
      ],
      NOW,
    );
    const first = await t.run('check', { maxConversations: 10 });
    // The refused channel was first in the plan (an unread mention), and every conversation behind it was walked and imported.
    expect(walks[0]![0]).toBe(C.random);
    expect(walks[0]!.length).toBe(4);
    expect(first.accountOutcomes).toBeUndefined();
    expect(messages(t.db, C.random)).toBe(0);
    for (const id of [C.dm, C.group, C.design]) {
      expect(messages(t.db, id)).toBeGreaterThan(0);
      expect(slackConversation(t.db, t.account, id)?.reached_window).toBe(1);
    }
    expect(refusal(t.db, t.account, C.random)).toEqual({
      failed_at: NOW,
      failure_code: 'restricted_action',
      failure_count: 1,
    });
    expect(slackConversation(t.db, t.account, C.random)).toMatchObject({
      reached_window: 0,
      walked_oldest: null,
      unavailable_at: null,
    });
    expect(slackAccount(t.db, t.account)?.last_success_at).toBe(NOW);
    // One or two refusals may be passing: the channel still holds the first import open.
    expect(first.firstImportDone).toBe(false);
    for (const [after, n] of [
      [HOUR, 2],
      [2 * HOUR, 3],
    ] as const) {
      t.tick(after);
      expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
      expect(slackConversation(t.db, t.account, C.random)?.failure_count).toBe(n);
    }
    // Refused three times in a row: set aside, the first import is over, and every check after it says so.
    expect(slackFirstImportDone(t.db, t.account)).toBe(true);
    expect(slackAccount(t.db, t.account)?.first_import_done_at).toBe(t.now());
  });

  // Value: protects=a refused conversation waits out its backoff (1 h, then 2 h, doubling to 24 h) and takes no place in a check's plan meanwhile, and a walk that finishes ends the refusal and imports it; fails_when=slackConversationsToWalk ignores failed_at, the wait does not double, or a finished walk leaves the refusal marks; why_new=P1 TODO "one refused conversation blocks every later check"; seam=none
  it('waits out a doubling backoff, then walks it again, and a finished walk clears the refusal', async () => {
    const knobs: Record<string, string> = {
      SLACRAWL_STUB_REFUSE: C.dm,
      SLACRAWL_STUB_REFUSE_CODE: 'team_access_not_granted',
    };
    const walks: string[][] = [];
    const t = setup('default', refusing(knobs, walks, []));
    await t.run('catalog');
    await t.run('check');
    expect(refusal(t.db, t.account, C.dm)).toEqual({
      failed_at: NOW,
      failure_code: 'team_access_not_granted',
      failure_count: 1,
    });
    const walkedDm = (): number => walks.filter((w) => w.includes(C.dm)).length;
    expect(walkedDm()).toBe(1);
    // Inside the first hour: not walked (the DM has a new message by now, so it would be).
    t.tick(HOUR - 60_000);
    await t.run('check');
    expect(walkedDm()).toBe(1);
    t.tick(60_000);
    await t.run('check');
    expect(walkedDm()).toBe(2);
    expect(refusal(t.db, t.account, C.dm)).toMatchObject({ failure_count: 2, failed_at: t.now() });
    // The second refusal waits two hours.
    t.tick(2 * HOUR - 60_000);
    await t.run('check');
    expect(walkedDm()).toBe(2);
    // Slack lets Brief read it again: walked, imported, reached, the refusal gone.
    delete knobs.SLACRAWL_STUB_REFUSE;
    t.tick(60_000);
    await t.run('check');
    expect(walkedDm()).toBe(3);
    expect(messages(t.db, C.dm)).toBeGreaterThan(0);
    expect(refusal(t.db, t.account, C.dm)).toEqual({ failed_at: null, failure_code: null, failure_count: null });
    expect(slackConversation(t.db, t.account, C.dm)?.reached_window).toBe(1);
    expect(slackFirstImportDone(t.db, t.account)).toBe(true);
  });

  // Value: protects=errors about the session, the pace or the network still fail (or pause, or sign out) the whole check as before and never mark a conversation refused; fails_when=the driver records a run-level failure as a conversation refusal or swallows it; why_new=P1 TODO "one refused conversation blocks every later check" (the run-level boundary); seam=failingCommand (a sync that answers a run-level error)
  it.each([
    ['offline', 5],
    ['rate-paused', 4],
    ['invalid-auth', 3],
  ] as const)('a run-level %s during the walk behaves as before and marks nothing refused', async (code, status) => {
    const t = setup('default', failingCommand('sync', code, status));
    await t.run('catalog');
    const run = t.run('check');
    if (code === 'invalid-auth') {
      await expect(run).rejects.toMatchObject({ code: 'slack-invalid-auth' });
      expect(slackAccount(t.db, t.account)?.session_lost_at).toBe(NOW);
    } else {
      const r = await run;
      expect(r.accountOutcomes?.[0]).toMatchObject({ state: 'failed', errorCode: `slack-${code}` });
      if (code === 'rate-paused') expect(r.pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
    }
    expect(
      count(
        t.db,
        'SELECT count(*) n FROM slack_conversations WHERE account_id=? AND (failed_at IS NOT NULL OR failure_count IS NOT NULL)',
        t.account,
      ),
    ).toBe(0);
  });

  // Value: protects=a thread Slack refuses in the late-reply read fails nothing, waits out its own backoff, keeps the followed thread's latest_reply (and fetched_through) so it is read again after it, and a successful read clears the refusal; fails_when=a thread_error fails the check, the thread is marked fetched, latest_reply moves, or it is read again before its backoff; why_new=P1 TODO "one refused conversation blocks every later check" (the replies turn rethrew too); seam=none
  it('sets a refused thread aside without failing the check, and reads it again after its backoff', async () => {
    const knobs: Record<string, string> = {
      SLACRAWL_STUB_REFUSE_THREADS: C.design,
      SLACRAWL_STUB_REFUSE_CODE: 'ekm_access_denied',
    };
    const replies: Array<Array<Record<string, string>>> = [];
    const t = setup('default', refusing(knobs, [], replies));
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    const first = await t.run('check', { maxConversations: 10 });
    expect(first.accountOutcomes).toBeUndefined();
    expect(slackAccount(t.db, t.account)?.last_success_at).toBe(NOW);
    // The walk read #design; the followed roadmap thread's late reply was refused.
    expect(bodies(t.db, C.design)).not.toContain(FIXTURE_LATE_REPLIES.followed);
    const thread = replies[0]!.find((r) => r.conversation === C.design)!;
    const row = () =>
      t.db
        .prepare(
          'SELECT latest_reply,fetched_through,failed_at,failure_code,failure_count FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?',
        )
        .get(t.account, C.design, thread.thread_ts) as {
        latest_reply: string | null;
        fetched_through: string | null;
        failed_at: number | null;
        failure_code: string | null;
        failure_count: number | null;
      };
    expect(row()).toMatchObject({
      fetched_through: null,
      failed_at: NOW,
      failure_code: 'ekm_access_denied',
      failure_count: 1,
    });
    expect(row().latest_reply).not.toBeNull();
    // Within its hour the thread is not asked again, though the view is read again.
    t.tick(SLACK_THREAD_CHECK_MS);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(
      replies.slice(1).some((r) => r.some((x) => x.conversation === C.design && x.thread_ts === thread.thread_ts)),
    ).toBe(false);
    // After it, Slack lets Brief read it: the late reply arrives and the refusal is gone.
    delete knobs.SLACRAWL_STUB_REFUSE_THREADS;
    t.tick(60 * 60_000);
    await t.run('check', { maxConversations: 10 });
    expect(bodies(t.db, C.design)).toContain(FIXTURE_LATE_REPLIES.followed);
    expect(row()).toMatchObject({ failed_at: null, failure_code: null, failure_count: null });
    expect(row().fetched_through).not.toBeNull();
  });

  const DAY_S = 86_400;
  /** The fixture's thread parents: #design's onboarding thread (inside the window) and #random's office move (400 days old, nobody follows it). */
  const onboarding = `${NOW / 1000 - 3 * DAY_S}.000100`;
  const officeMove = `${NOW / 1000 - 400 * DAY_S}.000300`;
  const threadRow = (t: ReturnType<typeof setup>, conversation: string, ts: string) =>
    t.db
      .prepare(
        'SELECT fetched_through,failed_at,failure_code,failure_count FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?',
      )
      .get(t.account, conversation, ts) as
      | {
          fetched_through: string | null;
          failed_at: number | null;
          failure_code: string | null;
          failure_count: number | null;
        }
      | undefined;
  const sweepMark = (t: ReturnType<typeof setup>, id: string) => {
    const c = slackConversation(t.db, t.account, id)!;
    return { swept_at: c.swept_at, swept_through: c.swept_through };
  };
  const firstSweepStart = (at: number): string => `${Math.floor((at - 48 * 3600_000) / 1000)}.000000`;
  /** One helper command answers these event lines, then exits with `status`; the rest run on the fixture. */
  const scripted =
    (command: string, lines: Array<Record<string, unknown>>, status: number) =>
    (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn =>
    (file, args, options) => {
      if (args[1] !== command) return spawnFn(file, args, options);
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      const stdout = new PassThrough();
      Object.assign(child, { stdout, stderr: new PassThrough(), kill: () => true });
      setImmediate(() => {
        stdout.end(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
        setImmediate(() => {
          child.emit('exit', status, null);
          child.emit('close', status, null);
        });
      });
      return child;
    };
  const onlySelected = (t: ReturnType<typeof setup>, ids: string[]): void => {
    setSlackSelection(
      t.db,
      t.account,
      [C.dm, C.group, C.design, C.random, C.eng, C.announcements].map((id) => ({
        conversationId: id,
        selected: ids.includes(id),
      })),
      NOW,
    );
  };

  // Value: protects=a conversation Slack refuses after its walk committed a page keeps that page: imported, its walk marks recorded as a walk cut short (never reached), the refusal recorded; and while it waits out the backoff, the import a yield left owed still runs without walking it; fails_when=a conversation_error after pages drops the committed pages, marks the conversation reached, or slackConversationsToWalk's backoff filter drops its import-only plan; why_new=2026-10-05 review findings: refused-after-pages had no test, and the backoff filter dropped import-only plans; seam=none
  it('keeps the pages a refused walk committed, records it as cut short, and imports what is owed while it waits', async () => {
    const walks: string[][] = [];
    const t = setup('default', refusing({ SLACRAWL_STUB_REFUSE_AFTER_PAGE: C.eng }, walks, []));
    await t.run('catalog');
    onlySelected(t, [C.eng]);
    t.budget.pageSize = 50;
    t.budget.pages = 1;
    const first = await t.run('check', { maxConversations: 10 });
    expect(first.yielded).toBe(true);
    expect(walks).toEqual([[C.eng]]);
    const store = new Database(join(t.storeDir, 'slacrawl.db'), { readonly: true });
    let held: number, pageOldest: string;
    try {
      held = store.prepare('SELECT count(*) FROM messages WHERE channel_id=?').pluck().get(C.eng) as number;
      pageOldest = store
        .prepare("SELECT min(ts) FROM messages WHERE channel_id=? AND COALESCE(thread_ts,'') IN ('',ts)")
        .pluck()
        .get(C.eng) as string;
    } finally {
      store.close();
    }
    expect(held).toBeLessThan(ENG_TOTAL);
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({
      reached_window: 0,
      walked_oldest: pageOldest,
      failure_count: 1,
      failure_code: 'restricted_action',
    });
    expect(slackConversation(t.db, t.account, C.eng)?.import_since).not.toBeNull();
    expect(messages(t.db, C.eng)).toBeLessThan(held);
    // Inside the backoff: never walked, but every committed page is imported.
    t.budget.pages = undefined;
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(walks).toHaveLength(1);
    expect(messages(t.db, C.eng)).toBe(held);
    expect(slackConversation(t.db, t.account, C.eng)).toMatchObject({
      reached_window: 0,
      walked_oldest: pageOldest,
      import_since: null,
      failure_count: 1,
    });
  });

  // Value: protects=a run-level failure after the helper reported a refused conversation still fails the check and keeps the refusal, and marks no other conversation refused; fails_when=the failure path drops the refusals, swallows the failure, or marks a later conversation refused; why_new=2026-10-05 review finding: refused-then-run-level failure had no test; seam=scripted (a sync that reports a refusal, then fails offline)
  it('keeps a refusal reported before the walk failed run-level, and still fails the check', async () => {
    const t = setup(
      'default',
      scripted(
        'sync',
        [
          { event: 'start', command: 'sync' },
          { event: 'conversation_error', conversation_id: C.dm, code: 'restricted_action', done: 1, total: 2 },
          { event: 'error', code: 'offline' },
        ],
        5,
      ),
    );
    await t.run('catalog');
    const r = await t.run('check');
    expect(r.accountOutcomes?.[0]).toMatchObject({ state: 'failed', errorCode: 'slack-offline' });
    expect(refusal(t.db, t.account, C.dm)).toEqual({
      failed_at: NOW,
      failure_code: 'restricted_action',
      failure_count: 1,
    });
    expect(refusal(t.db, t.account, C.group)).toEqual({ failed_at: null, failure_code: null, failure_count: null });
    expect(slackConversation(t.db, t.account, C.dm)).toMatchObject({ walked_oldest: null, reached_window: 0 });
  });

  // Value: protects=a thread Slack refuses inside a conversation's walk (fork brief-v0.2.4 thread_error) never refuses the conversation: its walk finishes and reaches the window, the thread is set aside on its own row, and is read once Slack allows it after its backoff; fails_when=the walk's thread_error is dropped, the conversation is marked refused or not reached, or the thread is never read again; why_new=2026-10-05 review finding (CRITICAL): a refused thread ended its conversation's walk; seam=none
  it('a thread refused inside the walk: the conversation finishes, the thread is set aside and read once Slack allows it', async () => {
    const knobs: Record<string, string> = {
      SLACRAWL_STUB_REFUSE_WALK_THREADS: C.design,
      SLACRAWL_STUB_REFUSE_CODE: 'ekm_access_denied',
    };
    const t = setup('default', refusing(knobs, [], []));
    await t.run('catalog');
    onlySelected(t, [C.design]);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(refusal(t.db, t.account, C.design)).toEqual({ failed_at: null, failure_code: null, failure_count: null });
    expect(slackConversation(t.db, t.account, C.design)?.reached_window).toBe(1);
    expect(threadRow(t, C.design, onboarding)).toMatchObject({
      failed_at: NOW,
      failure_code: 'ekm_access_denied',
      failure_count: 1,
    });
    expect(bodies(t.db, C.design)).not.toContain('Love the second screen');
    delete knobs.SLACRAWL_STUB_REFUSE_WALK_THREADS;
    t.tick(slackRefusalBackoffMs(1));
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(bodies(t.db, C.design)).toContain('Love the second screen');
    expect(threadRow(t, C.design, onboarding)).toMatchObject({
      failed_at: null,
      failure_code: null,
      failure_count: null,
    });
  });

  // Value: protects=a swept thread Slack refuses holds its conversation's sweep mark for its first two refusals and is let go at the third (the mark moves), and its own row still reads it once Slack allows it, so its reply is imported and the refusal cleared; fails_when=the mark moves at the first refusal, never moves, or a let-go thread is never read again (its reply lost until Reimport); why_new=2026-10-05 review finding (CRITICAL): after three refusals the sweep mark moved past the thread and nothing retried it; seam=none
  it('a refused swept thread holds the mark twice, is let go at the third refusal, and is still read once Slack allows it', async () => {
    const knobs: Record<string, string> = { SLACRAWL_STUB_REFUSE_THREADS: C.random };
    const replies: Array<Array<Record<string, string>>> = [];
    const t = setup('default', refusing(knobs, [], replies));
    await t.run('catalog');
    onlySelected(t, [C.random]);
    const start = firstSweepStart(NOW);
    for (const [n, after] of [
      [1, 0],
      [2, slackRefusalBackoffMs(1)],
      [3, slackRefusalBackoffMs(2)],
    ] as const) {
      t.tick(after);
      expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
      expect(threadRow(t, C.random, officeMove)).toMatchObject({
        failure_count: n,
        failed_at: t.now(),
        fetched_through: null,
      });
      if (n < 3) expect(sweepMark(t, C.random)).toEqual({ swept_at: t.now(), swept_through: start });
    }
    // Let go: the mark moved past the reply.
    expect(sweepMark(t, C.random).swept_through! > start).toBe(true);
    expect(bodies(t.db, C.random)).not.toContain(FIXTURE_LATE_REPLIES.unfollowed);
    // Waiting out the third backoff, nothing reads it, even once Slack would allow it.
    delete knobs.SLACRAWL_STUB_REFUSE_THREADS;
    const asked = (): number =>
      replies.filter((r) => r.some((x) => x.conversation === C.random && x.thread_ts === officeMove)).length;
    const before = asked();
    t.tick(slackRefusalBackoffMs(3) - 60_000);
    await t.run('check', { maxConversations: 10 });
    expect(asked()).toBe(before);
    // Its own row brings it back: the reply is imported and the refusal ends.
    t.tick(60_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(asked()).toBe(before + 1);
    expect(bodies(t.db, C.random)).toContain(FIXTURE_LATE_REPLIES.unfollowed);
    expect(threadRow(t, C.random, officeMove)).toMatchObject({
      failed_at: null,
      failure_code: null,
      failure_count: null,
    });
  });

  // Value: protects=a conversation whose swept thread Slack refused is recorded as swept (its point kept) so it is not searched again before the 15-minute cadence, while its thread waits out an hour or more, and the other conversations get the sweep's slots; fails_when=the held conversation keeps swept_at unset (oldest unswept), so it is swept at every 30-second check and wins a slot ahead of the others; why_new=2026-10-05 review finding (CRITICAL): re-sweep starvation; seam=none
  it('does not sweep a conversation held by a refused thread again before the cadence, and gives its slot to the others', async () => {
    const files: Array<{ command: string; at: number; body: Array<Record<string, string>> }> = [];
    const t = setup('default', (f) =>
      recordFiles(files, () => 0)(refusing({ SLACRAWL_STUB_REFUSE_THREADS: C.random }, [], [])(f)),
    );
    await t.run('catalog');
    onlySelected(t, [C.dm, C.group, C.design, C.random, C.eng, C.announcements]);
    const swept = (): string[][] =>
      files.filter((f) => f.command === 'sweep').map((f) => f.body.map((x) => x.conversation!));
    await t.run('check', { maxConversations: 10 });
    expect(swept()[0]).toHaveLength(SLACK_SWEEPS_PER_CHECK);
    expect(swept()[0]).toContain(C.random);
    expect(threadRow(t, C.random, officeMove)?.failure_count).toBe(1);
    const mark = sweepMark(t, C.random);
    expect(mark).toEqual({ swept_at: NOW, swept_through: firstSweepStart(NOW) });
    // 30 s later: only the conversation left out is swept.
    t.tick(30_000);
    await t.run('check', { maxConversations: 10 });
    expect(swept()[1]).toEqual([C.group]);
    // At the cadence #random is swept again; its thread still waits (an hour), so it is held again, its point kept, and not swept 30 s later.
    t.tick(SLACK_SWEEP_EVERY_MS);
    await t.run('check', { maxConversations: 10 });
    expect(swept()[2]).toContain(C.random);
    expect(sweepMark(t, C.random)).toEqual({ swept_at: t.now(), swept_through: mark.swept_through });
    t.tick(30_000);
    await t.run('check', { maxConversations: 10 });
    expect(swept().slice(3).flat()).not.toContain(C.random);
  });

  // Value: protects=thread refusals the helper reported before a replies run failed run-level (offline, a rate pause, a lost session) are kept, so those threads wait out their backoff instead of being asked again at once and never counted; fails_when=the driver records thread_error only after a successful run; why_new=2026-10-05 review finding: refusals were dropped when the replies run later failed; seam=scripted (a replies run that reports a refusal, then fails offline)
  it('keeps thread refusals reported before a replies run failed', async () => {
    const t = setup(
      'default',
      scripted(
        'replies',
        [
          { event: 'start', command: 'replies' },
          {
            event: 'thread_error',
            conversation_id: C.random,
            thread_ts: officeMove,
            code: 'restricted_action',
            done: 1,
            total: 1,
          },
          { event: 'error', code: 'offline' },
        ],
        5,
      ),
    );
    await t.run('catalog');
    onlySelected(t, [C.random]);
    const r = await t.run('check', { maxConversations: 10 });
    expect(r.accountOutcomes?.[0]).toMatchObject({ errorCode: 'slack-offline' });
    expect(threadRow(t, C.random, officeMove)).toMatchObject({
      failed_at: NOW,
      failure_code: 'restricted_action',
      failure_count: 1,
      fetched_through: null,
    });
    expect(sweepMark(t, C.random)).toEqual({ swept_at: null, swept_through: null });
  });

  // Value: protects=a let-go swept thread (refused SLACK_REFUSED_SET_ASIDE times) that this check reads again moves its conversation's sweep mark only after its replies are imported, so a failed read loses nothing; fails_when=sweptIn is decided by the let-go rule, so the mark moves at the sweep, before the read, and a failed read loses the reply; why_new=2026-10-05 review finding: marks moved before a let-go thread's import; seam=failingCommand (the replies read fails once)
  it('moves the mark past a let-go thread read in this check only after its import', async () => {
    const t = setup('default', failingCommand('replies', 'offline', 5, 1));
    await t.run('catalog');
    onlySelected(t, [C.random]);
    for (let n = 0; n < 3; n++)
      markSlackThreadsRefused(
        t.db,
        t.account,
        [{ conversationId: C.random, threadTs: officeMove, code: 'restricted_action' }],
        NOW - slackRefusalBackoffMs(3) - 1,
      );
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes?.[0]).toMatchObject({
      errorCode: 'slack-offline',
    });
    expect(sweepMark(t, C.random)).toEqual({ swept_at: null, swept_through: null });
    t.tick(30_000);
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(bodies(t.db, C.random)).toContain(FIXTURE_LATE_REPLIES.unfollowed);
    expect(threadRow(t, C.random, officeMove)).toMatchObject({ failed_at: null, failure_count: null });
    expect(sweepMark(t, C.random).swept_at).toBe(NOW + 30_000);
  });
});

describe('Slack driver', () => {
  it('reads the catalog at sign-in: DMs selected, starred channels suggested, VIPs kept', async () => {
    const t = setup();
    await t.run('catalog');
    const rows = slackPickerRows(t.db, t.account, NOW);
    expect(rows.find((r) => r.conversationId === C.design)).toMatchObject({
      starred: true,
      suggested: true,
      selected: false,
      fromMe: 6,
    });
    expect(rows.find((r) => r.conversationId === C.dm)).toMatchObject({ selected: true });
    expect(count(t.db, 'SELECT count(*) n FROM slack_vip_users WHERE account_id=?', t.account)).toBe(1);
    expect(t.fake.calls.map((c) => c[1])).toEqual(['boot', 'counts', 'suggest']);
  });

  it('imports DMs first, then selected channels, and stays quiet when nothing changed', async () => {
    const t = setup();
    await t.run('catalog');
    const first = await t.run('check');
    expect(first.accountOutcomes).toBeUndefined();
    // DMs and group DMs only until the user picks channels.
    expect(count(t.db, "SELECT count(*) n FROM slack_messages WHERE conversation_kind IN ('im','mpim')")).toBe(4);
    expect(count(t.db, "SELECT count(*) n FROM slack_messages WHERE conversation_kind NOT IN ('im','mpim')")).toBe(0);
    setSlackSelection(
      t.db,
      t.account,
      [
        { conversationId: C.design, selected: true },
        { conversationId: C.random, selected: true },
        { conversationId: C.eng, selected: true },
      ],
      NOW,
    );
    const second = await t.run('check', { maxConversations: 10 });
    expect(second.firstImportDone).toBe(true);
    expect(count(t.db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.eng)).toBe(ENG_TOTAL);
    expect(count(t.db, 'SELECT count(*) n FROM slack_profiles')).toBeGreaterThanOrEqual(6);
    // The fixture's second sync added Anna's new DM; one more check catches it, then nothing changes.
    await t.run('check', { maxConversations: 10 });
    expect(count(t.db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.dm)).toBe(3);
    const before = syncs(t.fake.calls);
    await t.run('check', { maxConversations: 10 });
    expect(syncs(t.fake.calls)).toBe(before);
    expect(slackAccount(t.db, t.account)?.first_import_done_at).not.toBeNull();
    // Inbox: the DM, the starred channel's messages, the muted channel's direct mention, #eng's mention and the followed thread's reply.
    const inbox = listInboxSource(t.db, { source: 'slack', accountId: t.account, limit: 50 }).rows;
    expect(inbox.length).toBeGreaterThan(5);
    expect(slackConversation(t.db, t.account, C.design)?.reached_window).toBe(1);
  });

  // Value: protects=Settings shows a Slack first import as conversations done of the chosen total, and names Slack's pause (show-import-progress D5); fails_when=the walk stops noting the chosen total, its done count, or the pause; why_new=the walk's progress stayed inside the driver; seam=none (withRunActivity)
  it('a first import notes its chosen conversations done of their total', async () => {
    const t = setup();
    await t.run('catalog');
    const notes: ImportProgressNote[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => t.run('check'),
    );
    const listed = notes.find((n) => n.listed);
    expect(listed).toMatchObject({ accountId: t.account, listed: { noun: 'conversations' } });
    const total = listed!.listed!.total;
    expect(total).toBeGreaterThan(0);
    const dones = notes.filter((n) => n.of).map((n) => n.of!);
    expect(dones.every((o) => o.total === total && o.done <= total)).toBe(true);
    expect(dones.at(-1)!.done).toBeGreaterThan(dones[0]!.done);
    expect(notes.some((n) => n.span)).toBe(false);
  });

  it("notes Slack's pause as the reason a check is quiet", async () => {
    const t = setup('rate-paused');
    await t.run('catalog');
    const notes: ImportProgressNote[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => t.run('check'),
    );
    expect(notes).toContainEqual({ accountId: t.account, slowReason: 'provider-paused' });
  });

  // Value: protects=the WS-02 UAT row I03-e can use the Slack fixture's later sync: Anna's new D1 DM qualifies for Standard
  // Inbox and is unread, so it is listed and counted by Unread (design Open Questions, D9); fails_when=the later DM is
  // outside Inbox membership or read, so the "arrival stays unread" row must use iMessage later-arrival instead;
  // why_new=complete-uat-ws02-inbox-unread-attention 3.3
  it("the fixture's later Anna DM qualifies for Inbox and Unread", async () => {
    const t = setup();
    try {
      await t.run('catalog');
      await t.run('check');
      const later = (): string | undefined =>
        t.db.prepare("SELECT record_id FROM slack_messages WHERE body LIKE '%send the deck%'").pluck().get() as
          string | undefined;
      expect(later()).toBeUndefined();
      await t.run('check');
      const id = later()!;
      expect(id).toBeTruthy();
      const inbox = listInboxSource(t.db, { source: 'slack', accountId: t.account, limit: 50 }).rows;
      expect(inbox.map((r) => r.id)).toContain(id);
      const unread = listInboxConversations(
        t.db,
        { source: 'slack', accountId: t.account, unread: true, limit: 25 },
        t.now(),
      );
      const dm = unread.rows.find((r) => r.conversation.identity.id === C.dm);
      expect(dm).toMatchObject({ targetId: id, targetUnread: true });
      expect(inboxAccountCounts(t.db, { unread: true }).find((c) => c.accountId === t.account)?.count).toBeGreaterThan(
        0,
      );
    } finally {
      t.db.close();
    }
  });

  it('walks a selected conversation with nothing in the window once, then makes no history request for it', async () => {
    const t = setup();
    await t.run('catalog');
    // #announcements has no messages: its walk imports nothing.
    setSlackSelection(t.db, t.account, [{ conversationId: C.announcements, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    expect(slackConversation(t.db, t.account, C.announcements)).toMatchObject({
      reached_window: 1,
      imported_mark: null,
    });
    expect(count(t.db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.announcements)).toBe(0);
    // The fixture's second sync added Anna's new DM; the next check walks only that.
    await t.run('check', { maxConversations: 10 });
    const before = syncs(t.fake.calls);
    t.tick(60_000);
    await t.run('check', { maxConversations: 10 });
    t.tick(60_000);
    await t.run('check', { maxConversations: 10 });
    expect(syncs(t.fake.calls)).toBe(before);
  });

  it("imports the user's own profile when every imported message is incoming: their email is theirs and a work domain, never a Contact", async () => {
    const t = setup();
    await t.run('catalog');
    // Only the group DM, where the user never wrote: no message of theirs names them.
    setSlackSelection(t.db, t.account, [{ conversationId: C.dm, selected: false }], NOW);
    await t.run('check', { maxConversations: 10 });
    expect(
      count(t.db, "SELECT count(*) n FROM slack_messages WHERE account_id=? AND direction='outgoing'", t.account),
    ).toBe(0);
    expect(count(t.db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.group)).toBeGreaterThan(0);
    expect(
      t.db.prepare('SELECT user_id,email FROM slack_profiles WHERE account_id=? AND is_self=1').all(t.account),
    ).toEqual([{ user_id: FIXTURE_TEAMS.default.self, email: 'fixture-work@example.com' }]);
    expect(ownSlackAddresses(t.db)).toEqual(['fixture-work@example.com']);
    expect(ownWorkAddresses(t.db)).toContain('fixture-work@example.com');
    expect(
      classifyParticipants(['colleague@example.com'], { account: null, addresses: ownWorkAddresses(t.db) }, []),
    ).toBe('work');
    await stepContactProjection(t.db, 'US');
    for (
      let i = 0;
      i < 40 && !(projectionStatus(t.db, CONTACT_TARGET) === 'current' && contactProjectionStatus(t.db).pending === 0);
      i++
    )
      await stepContactProjection(t.db, 'US');
    expect(contactProjectionStatus(t.db).pending).toBe(0);
    expect(
      count(
        t.db,
        'SELECT count(*) n FROM contact_identities WHERE identity_value IN (?,?)',
        'fixture-work@example.com',
        `slack:${FIXTURE_TEAMS.default.team}:${FIXTURE_TEAMS.default.self}`,
      ),
    ).toBe(0);
    // The people the user talks to are Contacts.
    expect(count(t.db, "SELECT count(*) n FROM contact_identities WHERE identity_value='anna@example.com'")).toBe(1);
  });

  // Value: protects=steady checks include acquired catalog counterparts without re-reading unrelated channel people or issuing another history request; fails_when=catalog-only profiles wait for new messages; seam=beforeAccept (committed profile envelopes)
  it('re-delivers local catalog counterparts plus the walked conversation people after the first import', async () => {
    const profiles: string[][] = [];
    let current: string[] = [];
    const t = setup('default', (f) => f, {
      beforeAccept: async (envelope) => {
        if (envelope.type === 'batch')
          for (const m of envelope.mutations)
            if (m.type === 'upsert' && m.payload.source === 'slack' && m.payload.type === 'profile')
              current.push(m.payload.userId);
      },
    });
    const check = async (): Promise<string[]> => {
      current = [];
      await t.run('check', { maxConversations: 10 });
      profiles.push(current);
      return [...current].sort();
    };
    await t.run('catalog');
    setSlackSelection(
      t.db,
      t.account,
      [C.design, C.random, C.eng].map((id) => ({ conversationId: id, selected: true })),
      NOW,
    );
    // The first import: everyone seen in every imported conversation.
    expect((await check()).length).toBeGreaterThanOrEqual(6);
    expect(slackAccount(t.db, t.account)?.first_import_done_at).not.toBeNull();
    // Only the DM is walked: its people, and the group DM's, whose members the first import's walk acquired after
    // its catalog import (a membership change).
    expect(await check()).toEqual([FIXTURE_TEAMS.default.self, FIXTURE_USERS.ana, FIXTURE_USERS.dev].sort());
    expect(syncs(t.fake.calls)).toBe(2);
    // A fresh catalog, no membership change and unchanged local profiles: nothing is re-delivered.
    // profile repair runs when the catalog, membership or local profiles change (stop-unchanged-source-rewrites D5)
    t.tick(30_000);
    expect(await check()).toEqual([]);
    expect(syncs(t.fake.calls)).toBe(2);
    // A walk delivers its own conversation's people, never every catalog counterpart again.
    t.db
      .prepare('UPDATE slack_conversations SET walked_latest=NULL WHERE account_id=? AND conversation_id=?')
      .run(t.account, C.dm);
    t.tick(30_000);
    expect(await check()).toEqual([FIXTURE_TEAMS.default.self, FIXTURE_USERS.ana].sort());
    expect(syncs(t.fake.calls)).toBe(3);
  });

  // Value: protects=a check that yields during its import (the scheduled committed-page budget) still gets its walked conversations' people delivered by a later check that imports other conversations; fails_when=the profiles pass covers only the running check's targets, or profiles_due_at is cleared before a profiles pass commits; why_new=pass-2 review finding on add-slack-source (a yielded walk moved the marks, so its senders never got a card until walked again); seam=beforeAccept (the envelopes the import committed)
  it('a check that yields before its profiles pass leaves them due: the next check, importing something else, delivers them', async () => {
    let current: string[] = [];
    const walks: string[][] = [];
    const t = setup(
      'default',
      (f) => (file, args, options) => {
        if (args[1] === 'sync')
          walks.push(
            (
              JSON.parse(readFileSync(args[args.indexOf('--conversations-file') + 1]!, 'utf8')) as Array<{ id: string }>
            ).map((w) => w.id),
          );
        return f(file, args, options);
      },
      {
        beforeAccept: async (envelope) => {
          if (envelope.type === 'batch')
            for (const m of envelope.mutations)
              if (m.type === 'upsert' && m.payload.source === 'slack' && m.payload.type === 'profile')
                current.push(m.payload.userId);
        },
      },
    );
    const due = (id: string): number | null => slackConversation(t.db, t.account, id)?.profiles_due_at ?? null;
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.random, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    expect(slackAccount(t.db, t.account)?.first_import_done_at).not.toBeNull();
    expect([C.dm, C.group, C.random].map(due)).toEqual([null, null, null]);
    // Anna writes again in the DM, and #random changed too: a check on a small budget walks the DM, then yields in #random.
    t.db
      .prepare('UPDATE slack_conversations SET walked_latest=NULL WHERE account_id=? AND conversation_id=?')
      .run(t.account, C.random);
    t.budget.pages = 3;
    t.tick(30_000);
    current = [];
    expect((await t.run('check', { maxConversations: 10 })).yielded).toBe(true);
    expect(walks.at(-1)).toEqual([C.dm, C.random]);
    expect(current).toEqual([]);
    const dm = slackConversation(t.db, t.account, C.dm)!;
    expect(dm.walked_latest).toBe(dm.latest);
    expect(due(C.dm)).toBe(NOW + 30_000);
    // The walk of #random was done (its marks saved before the import): the next check imports the rest of it without
    // walking it again, and #random's people do not include Anna: her profile still comes, as the DM's was due.
    expect(slackConversation(t.db, t.account, C.random)?.import_since).not.toBeNull();
    t.budget.pages = undefined;
    t.tick(30_000);
    current = [];
    const walked = walks.length;
    expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
    expect(walks).toHaveLength(walked);
    expect(slackConversation(t.db, t.account, C.random)?.import_since).toBeNull();
    expect(current).toContain(FIXTURE_USERS.ana);
    expect([C.dm, C.group, C.random].map(due)).toEqual([null, null, null]);
  });

  // Value: protects=profiles a check left due by yielding inside its profiles pass are delivered by the next check even when it has nothing to walk or read, in the first import and after it is over; fails_when=the profiles pass runs only inside a walk or reply import, or a check after the first import leaves due profiles undelivered; why_new=pass-3 review finding on add-slack-source, extended for the e1d080e1 review (the first import no longer waits for due profiles); seam=beforeAccept (the envelopes the import committed)
  it('a check that yields inside its profiles pass leaves them due: a later check with nothing to walk delivers them, before and after the first import is over', async () => {
    let current: string[] = [];
    const t = setup('default', (f) => f, {
      beforeAccept: async (envelope) => {
        if (envelope.type === 'batch')
          for (const m of envelope.mutations)
            if (m.type === 'upsert' && m.payload.source === 'slack' && m.payload.type === 'profile')
              current.push(m.payload.userId);
      },
    });
    await t.run('catalog');
    // Only the group DM (Anna, Dev and the user): its walk never changes, so a later check has nothing to walk.
    setSlackSelection(t.db, t.account, [{ conversationId: C.dm, selected: false }], NOW);
    // Two profiles a page: the walk commits, then the budget runs out after the first profiles page.
    t.budget.pageSize = 2;
    t.budget.pages = 3;
    expect((await t.run('check', { maxConversations: 10 })).yielded).toBe(true);
    expect(current.sort()).toEqual([FIXTURE_TEAMS.default.self, FIXTURE_USERS.ana].sort());
    expect(slackConversation(t.db, t.account, C.group)).toMatchObject({ reached_window: 1, profiles_due_at: NOW });
    expect(slackAccount(t.db, t.account)?.first_import_done_at).toBeNull();
    // Nothing changed: no walk, no thread to read; the profiles still come, and the first import ends with them.
    t.budget.pages = undefined;
    t.tick(30_000);
    current = [];
    const before = syncs(t.fake.calls);
    const next = await t.run('check', { maxConversations: 10 });
    expect(next.accountOutcomes).toBeUndefined();
    expect(syncs(t.fake.calls)).toBe(before);
    expect(t.fake.calls.filter((c) => c[1] === 'replies')).toHaveLength(0);
    expect(current).toContain(FIXTURE_USERS.dev);
    expect(slackConversation(t.db, t.account, C.group)?.profiles_due_at).toBeNull();
    expect(
      count(
        t.db,
        'SELECT count(*) n FROM slack_profiles WHERE account_id=? AND user_id=?',
        t.account,
        FIXTURE_USERS.dev,
      ),
    ).toBe(1);
    expect(next.firstImportDone).toBe(true);
    expect(slackAccount(t.db, t.account)?.first_import_done_at).toBe(NOW + 30_000);
    // After the first import: a check that yielded in its profiles pass left the group's people due (as its import
    // marks them); the next check, with nothing to walk, still delivers them.
    markSlackProfilesDue(t.db, t.account, C.group, t.now());
    t.tick(30_000);
    current = [];
    const after = await t.run('check', { maxConversations: 10 });
    expect(after.accountOutcomes).toBeUndefined();
    expect(syncs(t.fake.calls)).toBe(before);
    expect(current).toContain(FIXTURE_USERS.dev);
    expect(slackConversation(t.db, t.account, C.group)?.profiles_due_at).toBeNull();
    expect(slackAccount(t.db, t.account)?.first_import_done_at).toBe(NOW + 30_000);
  });

  describe('profile repair runs only when naming evidence can have changed (stop-unchanged-source-rewrites D5)', () => {
    /**
     * The first import done, with nothing left to walk (the DM deselected; the group DM's walk never changes), so a
     * later check delivers profiles only when profile repair is due. `delivered` holds the profile envelopes a check
     * committed; `dueWrites` every write of a conversation's `profiles_due_at`, even one that leaves its value.
     */
    async function settled() {
      const delivered: string[] = [];
      /** `batch`: runs before each envelope a check accepts (its walk's helper writes are done by then). */
      const hooks: { batch?: (() => void) | undefined } = {};
      const t = setup('default', (f) => f, {
        beforeAccept: async (envelope) => {
          hooks.batch?.();
          if (envelope.type === 'batch')
            for (const m of envelope.mutations)
              if (m.type === 'upsert' && m.payload.source === 'slack' && m.payload.type === 'profile')
                delivered.push(m.payload.userId);
        },
      });
      t.db.exec(
        `CREATE TEMP TABLE due_writes(conversation_id TEXT);
        CREATE TEMP TRIGGER due_written AFTER UPDATE OF profiles_due_at ON slack_conversations
        BEGIN INSERT INTO due_writes VALUES(new.conversation_id); END`,
      );
      await t.run('catalog');
      setSlackSelection(t.db, t.account, [{ conversationId: C.dm, selected: false }], NOW);
      await t.run('check', { maxConversations: 10 });
      expect(slackAccount(t.db, t.account)?.first_import_done_at).not.toBeNull();
      const check = async (): Promise<string[]> => {
        delivered.length = 0;
        t.db.exec('DELETE FROM temp.due_writes');
        expect((await t.run('check', { maxConversations: 10 })).accountOutcomes).toBeUndefined();
        return [...new Set(delivered)].sort();
      };
      // The first import's walk acquired the group DM's members after its catalog import: a membership change the next
      // check repairs. From then on the naming evidence is settled.
      t.tick(30_000);
      expect(await check()).toEqual(expect.arrayContaining([FIXTURE_USERS.ana, FIXTURE_USERS.dev]));
      const dueWrites = (): string[] =>
        t.db.prepare('SELECT DISTINCT conversation_id FROM temp.due_writes ORDER BY 1').pluck().all() as string[];
      const dues = () =>
        t.db
          .prepare('SELECT conversation_id,profiles_due_at FROM slack_conversations WHERE account_id=? ORDER BY 1')
          .all(t.account);
      const store = (sql: string, ...args: unknown[]): void => {
        const w = new Database(join(t.storeDir, 'slacrawl.db'));
        try {
          w.prepare(sql).run(...args);
        } finally {
          w.close();
        }
      };
      return { t, check, dueWrites, dues, store, hooks };
    }
    /** A user the helper fetched long ago: adding them leaves the store's newest profile update where it was. */
    const OLD_PROFILE = '2000-01-01T00:00:00.000Z';
    const addStoreUser = (store: (sql: string, ...args: unknown[]) => void, id: string, display: string): void =>
      store(
        `INSERT INTO users(id,workspace_id,name,real_name,display_name,title,is_bot,is_deleted,raw_json,updated_at)
        VALUES(?,?,?,?,?,NULL,0,0,?,?)`,
        id,
        FIXTURE_TEAMS.default.team,
        display.toLowerCase(),
        display,
        display,
        JSON.stringify({
          id,
          team_id: FIXTURE_TEAMS.default.team,
          is_app_user: false,
          profile: { real_name: display },
        }),
        OLD_PROFILE,
      );

    // Value: protects=a scheduled check with a fresh catalog, unchanged membership and unchanged local profiles re-delivers no profile and rewrites no due state; fails_when=every check marks every DM and group DM due (the ~101 profile cards per check on the real profile); why_new=stop-unchanged-source-rewrites D5; seam=beforeAccept + a temp trigger on profiles_due_at
    it('a check with a fresh catalog and unchanged profiles re-delivers no profile', async () => {
      const s = await settled();
      const before = s.dues();
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
      expect(s.dueWrites()).toEqual([]);
      expect(s.dues()).toEqual(before);
    });

    // Value: protects=a catalog read again (every SLACK_CATALOG_MAX_AGE_MS) still repairs every DM and group DM's names; fails_when=profile repair waits for a membership or profile change after the catalog refresh; why_new=stop-unchanged-source-rewrites D5; seam=beforeAccept
    it('a re-read catalog makes profiles due', async () => {
      const s = await settled();
      s.t.tick(SLACK_CATALOG_MAX_AGE_MS + 1);
      expect(await s.check()).toEqual(expect.arrayContaining([FIXTURE_USERS.ana, FIXTURE_USERS.dev]));
    });

    // Value: protects=a profile the helper rewrote (its users.updated_at moved) is delivered by the next check without waiting for the catalog refresh; fails_when=only a catalog re-read makes profiles due; why_new=stop-unchanged-source-rewrites D5; seam=beforeAccept
    it('a moved profile stamp makes profiles due', async () => {
      const s = await settled();
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
      s.store("UPDATE users SET updated_at='2999-01-01T00:00:00.000Z' WHERE id=?", FIXTURE_USERS.dev);
      s.t.tick(30_000);
      expect(await s.check()).toEqual(expect.arrayContaining([FIXTURE_USERS.ana, FIXTURE_USERS.dev]));
      // The pass committed: the next check sees the stamp it covered, and is quiet again.
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
    });

    // Value: protects=profiles the check's own walk rewrote (the helper's sync moves users.updated_at) are covered by that check's profiles pass, so the next check is quiet instead of re-delivering every DM's people; fails_when=the stamp is kept only at the catalog import, before the walk; why_new=stop-unchanged-source-rewrites D5 ("moved since the last profile pass"); seam=beforeAccept
    it("a check's own walk that rewrites profiles leaves the next check quiet", async () => {
      const s = await settled();
      s.t.db
        .prepare('UPDATE slack_conversations SET walked_latest=NULL WHERE account_id=? AND conversation_id=?')
        .run(s.t.account, C.group);
      s.hooks.batch = () => {
        s.hooks.batch = undefined;
        s.store("UPDATE users SET updated_at='2999-01-01T00:00:00.000Z' WHERE id=?", FIXTURE_USERS.dev);
      };
      s.t.tick(30_000);
      expect(await s.check()).toEqual(expect.arrayContaining([FIXTURE_USERS.ana, FIXTURE_USERS.dev]));
      expect(s.hooks.batch).toBeUndefined();
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
      expect(s.dueWrites()).toEqual([]);
    });

    // Value: protects=a profile the helper rewrote during a check's own walk, of someone that check's profiles pass did not deliver (the counterpart of a DM not walked), is repaired by the next check instead of waiting for the catalog refresh; fails_when=the pass end saves the store-wide stamp whatever it delivered; why_new=task 5.1 review finding A (stop-unchanged-source-rewrites D5); seam=beforeAccept + the helper store
    it("a check's own walk that rewrites the profile of someone it did not deliver leaves that profile due", async () => {
      const s = await settled();
      // A DM with a newcomer, held and repaired once, then never walked: only its counterpart is ever in it.
      addStoreUser(s.store, 'U6NEW', 'Newcomer');
      s.store(
        `INSERT INTO brief_catalog(conversation_id,kind,name,user_id,is_member,is_archived,starred,muted,priority,member_count,updated_at)
        VALUES('D9NEW','im','','U6NEW',1,0,0,0,NULL,NULL,?)`,
        OLD_PROFILE,
      );
      s.t.tick(30_000);
      expect(await s.check()).toContain('U6NEW');
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
      // The group DM is walked again; the helper's sync also rewrites the newcomer's profile, who is not in the group.
      s.t.db
        .prepare('UPDATE slack_conversations SET walked_latest=NULL WHERE account_id=? AND conversation_id=?')
        .run(s.t.account, C.group);
      s.hooks.batch = () => {
        s.hooks.batch = undefined;
        s.store("UPDATE users SET updated_at='2999-01-01T00:00:00.000Z' WHERE id=?", 'U6NEW');
      };
      s.t.tick(30_000);
      const walked = await s.check();
      expect(s.hooks.batch).toBeUndefined();
      expect(walked).toEqual(expect.arrayContaining([FIXTURE_USERS.ana, FIXTURE_USERS.dev]));
      expect(walked).not.toContain('U6NEW');
      // The next check sees the change that pass did not deliver, and repairs it.
      s.t.tick(30_000);
      expect(await s.check()).toContain('U6NEW');
      // Delivered now: quiet again.
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
    });

    // Value: protects=the picker's suggestion read, which reads no catalog, writes no profile due state for unchanged DMs and group DMs; fails_when=the suggest step marks every DM and group DM due (markProfiles 'all'); why_new=task 5.1 review finding B; seam=a temp trigger on profiles_due_at
    it('a suggestion read with unchanged DMs makes no profile due', async () => {
      const s = await settled();
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
      s.t.db.exec('DELETE FROM temp.due_writes');
      const before = s.dues();
      s.t.tick(60_000);
      await readSlackPickerStep(rawStepContext(s.t, 'suggest'));
      expect(s.t.fake.calls.at(-1)?.[1]).toBe('suggest');
      expect(s.dueWrites()).toEqual([]);
      expect(s.dues()).toEqual(before);
    });

    // Value: protects=a DM the counts read reports before the next catalog refresh gets its counterpart's local profile; fails_when=only the conversations of a re-read catalog are marked due; why_new=stop-unchanged-source-rewrites Review Focus 4; seam=beforeAccept + a temp trigger on profiles_due_at
    it("a DM new to the catalog has its people's profiles due", async () => {
      const s = await settled();
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
      addStoreUser(s.store, 'U6NEW', 'Newcomer');
      s.store(
        `INSERT INTO brief_catalog(conversation_id,kind,name,user_id,is_member,is_archived,starred,muted,priority,member_count,updated_at)
        VALUES('D9NEW','im','','U6NEW',1,0,0,0,NULL,NULL,?)`,
        OLD_PROFILE,
      );
      s.t.tick(30_000);
      expect(await s.check()).toContain('U6NEW');
      expect(s.dueWrites()).toContain('D9NEW');
      expect(s.dueWrites()).not.toContain(C.group);
    });

    // Value: protects=a group DM whose helper-acquired members change (a sync rewrites its channel row) gets the new member's local profile before the next catalog refresh; fails_when=membership changes wait for the catalog re-read; why_new=stop-unchanged-source-rewrites D5 (membership change); seam=beforeAccept
    it("a group DM whose members change has its people's profiles due", async () => {
      const s = await settled();
      s.t.tick(30_000);
      expect(await s.check()).toEqual([]);
      addStoreUser(s.store, 'U6NEW', 'Newcomer');
      s.store(
        'UPDATE channels SET raw_json=? WHERE id=?',
        JSON.stringify({
          id: C.group,
          name: 'mpdm-me--anna--dev-1',
          is_mpim: true,
          members: [FIXTURE_TEAMS.default.self, FIXTURE_USERS.ana, FIXTURE_USERS.dev, 'U6NEW'],
        }),
        C.group,
      );
      s.t.tick(30_000);
      expect(await s.check()).toContain('U6NEW');
      expect(s.dueWrites()).toEqual([C.group]);
    });
  });

  // Value: protects=a DM the helper found unavailable is not walked again at every catalog read (every 6 hours), since a DM always reads as a member, and is tried again a week after the finding; fails_when=the catalog upsert clears unavailable_at whenever the catalog lists the user as a member, or never retries it; why_new=e1d080e1 adversarial review (a permanently unavailable DM was re-walked every 6 hours); seam=none
  it('leaves a DM found unavailable alone across catalog reads, and tries it again a week later', async () => {
    const t = setup();
    await t.run('catalog');
    await t.run('check');
    // The helper found the DM unavailable (Slack answered channel_not_found).
    t.tick(10);
    markSlackUnavailable(t.db, t.account, C.dm, t.now());
    // Anna wrote again in it; six hours on, the catalog is read again and lists the user in it, as it does every DM: not walked.
    t.tick(SLACK_CATALOG_MAX_AGE_MS);
    const before = syncs(t.fake.calls);
    await t.run('check');
    expect(t.fake.calls.filter((c) => c[1] === 'boot')).toHaveLength(2);
    expect(syncs(t.fake.calls)).toBe(before);
    expect(slackConversation(t.db, t.account, C.dm)?.unavailable_at).toBe(NOW + 10);
    expect(count(t.db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.dm)).toBe(2);
    // A week after the finding: walked again, the new message imported.
    t.tick(SLACK_UNAVAILABLE_RETRY_MS);
    await t.run('check');
    expect(slackConversation(t.db, t.account, C.dm)?.unavailable_at).toBeNull();
    expect(syncs(t.fake.calls)).toBe(before + 1);
    expect(count(t.db, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', C.dm)).toBe(3);
  });

  it("pauses the workspace for 15 minutes on Slack's rate limit and spawns nothing until then", async () => {
    const t = setup('rate-paused');
    await t.run('catalog');
    const r = await t.run('check');
    expect(r.pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
    expect(r.accountOutcomes?.[0]).toMatchObject({ state: 'failed', errorCode: 'slack-rate-paused' });
    const calls = t.fake.calls.length;
    t.tick(60_000);
    expect((await t.run('check')).accountOutcomes?.[0]?.errorCode).toBe('slack-rate-paused');
    expect(t.fake.calls.length).toBe(calls);
  });

  it('marks a refused session lost and keeps every record', async () => {
    const t = setup();
    await t.run('catalog');
    await t.run('check');
    const kept = count(t.db, 'SELECT count(*) n FROM slack_messages');
    const lost = setup('invalid-auth');
    await expect(lost.run('check')).rejects.toMatchObject({ code: 'slack-invalid-auth' });
    expect(slackAccount(lost.db, lost.account)?.session_lost_at).toBe(NOW);
    expect(count(t.db, 'SELECT count(*) n FROM slack_messages')).toBe(kept);
  });

  it('downloads small files regardless of age and reports a file Slack no longer serves', async () => {
    const t = setup();
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    await t.run('files');
    const state = (key: string): string =>
      (
        t.db
          .prepare(
            'SELECT d.state FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.attachment_key=?',
          )
          .get(key) as { state: string }
      ).state;
    expect(state('F1MOCK')).toBe('downloaded');
    expect(state('F2OLD')).toBe('downloaded');
    expect(state('F3GONE')).toBe('unavailable');
    expect(state('F4LINK')).toBe('unavailable');
  });

  // Value: protects=an offline download fails only until the next pass, which downloads it by itself; a real failure waits for Retry; fails_when=transient codes are not requeued (stuck failed) or every failure is (a broken file retried forever); why_new=only the rate-paused requeue was tested; seam=none
  it('a download that failed offline is queued again and downloaded by the next pass; a real failure waits for Retry', async () => {
    let offline = true;
    const t = setup('default', (spawnFn) => (file, args, options) => {
      if (args[1] !== 'files-fetch' || !offline) return spawnFn(file, args, options);
      offline = false;
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      const stdout = new PassThrough(),
        stderr = new PassThrough();
      Object.assign(child, { stdout, stderr, kill: () => true });
      stdout.end(`${JSON.stringify({ event: 'error', code: 'offline' })}\n`);
      stderr.end();
      setImmediate(() => child.emit('close', 4));
      return child;
    });
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    const row = (key: string) =>
      t.db
        .prepare(
          'SELECT d.state, d.error_code FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.attachment_key=?',
        )
        .get(key);
    await expect(t.run('files')).rejects.toMatchObject({ code: 'slack-offline' });
    expect(row('F1MOCK')).toEqual({ state: 'failed', error_code: 'slack-offline' });
    // A copy that failed for its own reason (here F2OLD) is not the network's fault: only Retry brings it back.
    t.db
      .prepare(
        "UPDATE slack_attachment_downloads SET state='failed', error_code='download-failed' WHERE attachment_id=(SELECT id FROM slack_attachments WHERE attachment_key='F2OLD')",
      )
      .run();
    await t.run('files');
    expect(row('F1MOCK')).toEqual({ state: 'downloaded', error_code: null });
    expect(row('F2OLD')).toEqual({ state: 'failed', error_code: 'download-failed' });
  });

  it("never sweeps a live download's staging: Free up space waits for the running download", async () => {
    // files-fetch starts streaming and then hangs until Brief kills it.
    const stub = filesFetchStub('hang');
    const t = setup('default', stub.wrap);
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    const abort = new AbortController();
    const files = t.run('files', {}, abort.signal);
    await stub.running;
    const staging = (): string[] => readdirSync(join(t.filesRoot, t.account)).filter((n) => n.endsWith('.tmp.staging'));
    expect(staging()).toHaveLength(1);
    await expect(t.run('free-files')).rejects.toMatchObject({ code: 'slack-import-already-running' });
    expect(staging()).toHaveLength(1);
    expect(existsSync(join(t.filesRoot, t.account, staging()[0]!, 'file.part'))).toBe(true);
    abort.abort();
    await files.catch(() => {});
  });

  // Value: protects=one helper process per workspace talks to Slack (D119): a check queued behind a download starts nothing until the download ends, and an aborted wait never starts its helper; fails_when=withSlackHelperTurn stops gating, or a given-up wait still runs; why_new=the negative check slept 30 ms instead of observing that the check had reached its turn, so it could pass without testing the gate; seam=the injected sleep (the pace wait right before the turn)
  it('one helper at a time per workspace: a check waits for the running download, and gives up its wait when aborted', async () => {
    const stub = filesFetchStub('hang');
    const t = setup('default', stub.wrap);
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    const download = new AbortController();
    const files = t.run('files', {}, download.signal);
    await stub.running;
    const commands = (): string[] => t.fake.calls.map((c) => c[1]!);
    const before = commands().length;
    // A check reaches its turn once it has waited out the counts interval (the injected sleep records it; the
    // previous check's counts were just now): from there it is queued behind the download.
    const queued = (): Promise<void> => {
      const waited = t.waits.length;
      return until(() => t.waits.length > waited, 'the check waiting its turn');
    };
    // A check aborted while it waits rejects and never starts its helper.
    const abandoned = new AbortController();
    let reached = queued();
    const gaveUp = t.run('check', {}, abandoned.signal);
    await reached;
    expect(commands().slice(before)).toEqual([]);
    abandoned.abort();
    await expect(gaveUp).rejects.toBeDefined();
    // A scheduled check waits its turn: no counts while the download talks to Slack.
    reached = queued();
    const check = t.run('check');
    await reached;
    expect(commands().slice(before)).toEqual([]);
    download.abort();
    await files.catch(() => {});
    expect((await check).accountOutcomes).toBeUndefined();
    // Only the waiting check talked to Slack after the download, the abandoned one never.
    expect(commands().slice(before)[0]).toBe('counts');
    expect(
      commands()
        .slice(before)
        .filter((c) => c === 'counts'),
    ).toHaveLength(1);
  });

  it('a paused workspace downloads nothing and fails nothing; downloads go on once the pause ends', async () => {
    const t = setup();
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    t.db.prepare('UPDATE slack_accounts SET paused_until=? WHERE account_id=?').run(NOW + SLACK_PAUSE_MS, t.account);
    const paused = await t.run('files');
    expect(paused.accountOutcomes).toBeUndefined();
    expect(paused.pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
    expect(t.fake.calls.some((c) => c[1] === 'files-fetch')).toBe(false);
    t.tick(SLACK_PAUSE_MS + 1);
    await t.run('files');
    expect(count(t.db, "SELECT count(*) n FROM slack_attachment_downloads WHERE state='downloaded'")).toBe(2);
  });

  it('a rate-limited download pauses the workspace for 15 minutes: the file waits pending, and a check spawns nothing until then', async () => {
    const stub = filesFetchStub('rate-paused');
    const t = setup('default', stub.wrap);
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    const r = await t.run('files');
    expect(r.accountOutcomes).toBeUndefined();
    expect(r.pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
    expect(slackAccount(t.db, t.account)?.paused_until).toBe(NOW + SLACK_PAUSE_MS);
    expect(count(t.db, "SELECT count(*) n FROM slack_attachment_downloads WHERE state='failed'")).toBe(0);
    expect(
      count(
        t.db,
        "SELECT count(*) n FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.attachment_key='F1MOCK' AND d.state='pending'",
      ),
    ).toBe(1);
    const calls = t.fake.calls.length;
    t.tick(60_000);
    expect((await t.run('check')).pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
    expect(t.fake.calls.length).toBe(calls);
  });

  describe('the pace across helper processes (D119)', () => {
    const fileId = (db: Db, key: string): string =>
      db.prepare('SELECT a.id FROM slack_attachments a WHERE a.attachment_key=?').pluck().get(key) as string;
    const fetchTimes = (spawned: Array<{ command: string; at: number }>): number[] =>
      spawned.filter((x) => x.command === 'files-fetch').map((x) => x.at);
    const gaps = (times: number[]): number[] => times.slice(1).map((t, i) => t - times[i]!);
    const requeue = (db: Db, keys: string[], at: number): void => {
      for (const key of keys)
        db.prepare(
          "UPDATE slack_attachment_downloads SET state='pending',phase='queued',relative_path=NULL,byte_count=NULL,digest=NULL,error_code=NULL,requested_at=? WHERE attachment_id=?",
        ).run(at, fileId(db, key));
    };

    it('spaces one-file download steps by the files interval: 3 s in the first import, 6 s after', async () => {
      const t = setup('default', (f) => f, { paced: true });
      await t.run('catalog');
      setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
      await t.run('check', { maxConversations: 10 });
      // First import: 20 files a minute.
      t.db.prepare('UPDATE slack_accounts SET first_import_done_at=NULL WHERE account_id=?').run(t.account);
      requeue(t.db, ['F2OLD'], t.now());
      for (let i = 0; i < 3; i++) await t.run('files', { maxFileJobs: 1 });
      const first = fetchTimes(t.spawned);
      expect(first).toHaveLength(3);
      for (const gap of gaps(first)) expect(gap).toBeGreaterThanOrEqual(60_000 / SLACK_PACE.firstImport.files);
      // Steady: 10 a minute, counted from the last download of the first import too.
      t.db.prepare('UPDATE slack_accounts SET first_import_done_at=? WHERE account_id=?').run(t.now(), t.account);
      requeue(t.db, ['F1MOCK', 'F2OLD'], t.now());
      for (let i = 0; i < 2; i++) await t.run('files', { maxFileJobs: 1 });
      const all = fetchTimes(t.spawned);
      expect(all).toHaveLength(5);
      for (const gap of gaps(all.slice(2))) expect(gap).toBeGreaterThanOrEqual(60_000 / SLACK_PACE.steady.files);
      expect(count(t.db, "SELECT count(*) n FROM slack_attachment_downloads WHERE state='downloaded'")).toBe(2);
    });

    it('a check right after a download is not held by the files interval', async () => {
      const t = setup('default', (f) => f, { paced: true });
      await t.run('catalog');
      setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
      await t.run('check', { maxConversations: 10 });
      t.tick(60_000);
      await t.run('files', { maxFileJobs: 1 });
      const at = t.now();
      expect(fetchTimes(t.spawned).at(-1)).toBe(at);
      await t.run('check');
      expect(t.spawned.find((x) => x.command === 'counts' && x.at >= at)?.at).toBe(at);
    });

    it('a download waiting out its interval gives up when aborted, and starts no helper', async () => {
      const t = setup();
      await t.run('catalog');
      setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
      await t.run('check', { maxConversations: 10 });
      await t.run('files', { maxFileJobs: 1 });
      requeue(t.db, ['F2OLD'], t.now());
      const before = fetchTimes(t.spawned).length;
      // The clock stands still: the next download must wait the whole interval, on the driver's real timer.
      t.realSleep.on = true;
      const abort = new AbortController();
      const waiting = t.run('files', { maxFileJobs: 1 }, abort.signal);
      await settle();
      abort.abort();
      await expect(waiting).rejects.toBeDefined();
      expect(fetchTimes(t.spawned)).toHaveLength(before);
    });
  });

  it('never deletes a message missing from a later walk', async () => {
    const t = setup();
    await t.run('catalog');
    await t.run('check');
    const before = count(t.db, "SELECT count(*) n FROM source_records WHERE kind='slack' AND state='live'");
    t.db.prepare('UPDATE slack_conversations SET reached_window=0 WHERE account_id=?').run(t.account);
    // The user deselects the DM: nothing of it is deleted.
    setSlackSelection(t.db, t.account, [{ conversationId: C.dm, selected: false }], NOW);
    await t.run('check');
    expect(
      count(t.db, "SELECT count(*) n FROM source_records WHERE kind='slack' AND state='live'"),
    ).toBeGreaterThanOrEqual(before);
  });

  describe("the picker's reads (D118)", () => {
    /** One helper command answers with a failure; the rest run on the fixture. */
    const failing =
      (command: string, code = 'offline', status = 5) =>
      (spawnFn: SlacrawlSpawnFn): SlacrawlSpawnFn =>
      (file, args, options) => {
        if (args[1] !== command) return spawnFn(file, args, options);
        const child = new EventEmitter() as ChildProcess & EventEmitter;
        const stdout = new PassThrough();
        Object.assign(child, { stdout, stderr: new PassThrough(), kill: () => true });
        setImmediate(() => {
          stdout.end(`${JSON.stringify({ event: 'error', code })}\n`);
          setImmediate(() => {
            child.emit('exit', status, null);
            child.emit('close', status, null);
          });
        });
        return child;
      };

    it('a failed catalog read is recorded, not an empty catalog: nothing read, the failure kept until a read succeeds', async () => {
      const t = setup('default', failing('boot'));
      const result = await t.run('catalog');
      expect(result.accountOutcomes?.[0]).toMatchObject({ state: 'failed', errorCode: 'slack-offline' });
      expect(slackAccount(t.db, t.account)).toMatchObject({ catalog_read_at: null, catalog_failed_at: NOW });
      expect(slackPickerRows(t.db, t.account, NOW)).toEqual([]);
    });

    it('a suggestion search that fails keeps the catalog and records only the suggestions as failed; the suggest step reads them again', async () => {
      const t = setup('default', failing('suggest'));
      await t.run('catalog');
      expect(slackAccount(t.db, t.account)).toMatchObject({
        catalog_read_at: NOW,
        catalog_failed_at: null,
        suggest_read_at: null,
        suggest_failed_at: NOW,
      });
      expect(slackPickerRows(t.db, t.account, NOW).length).toBeGreaterThan(0);
      const ok = setup();
      await ok.run('catalog');
      ok.tick(60_000);
      await ok.run('suggest');
      expect(ok.fake.calls.map((c) => c[1])).toEqual(['boot', 'counts', 'suggest', 'suggest']);
      expect(slackAccount(ok.db, ok.account)).toMatchObject({ suggest_read_at: NOW + 60_000, suggest_failed_at: null });
    });

    it('the suggest step refuses a workspace whose catalog was never read', async () => {
      const t = setup();
      await expect(t.run('suggest')).rejects.toMatchObject({ code: 'slack-catalog-unavailable' });
      expect(t.fake.calls).toEqual([]);
    });

    it('saving the picker confirms it even with nothing to choose, so DMs that appear later import', async () => {
      const t = setup();
      await t.run('catalog');
      expect(slackSelectionConfirmed(t.db, t.account)).toBe(false);
      setSlackSelection(t.db, t.account, [], NOW);
      expect(slackSelectionConfirmed(t.db, t.account)).toBe(true);
      expect(slackAccount(t.db, t.account)?.selection_confirmed_at).toBe(NOW);
    });
  });

  it('a catalog or suggestion read whose store import fails is recorded as failed; an earlier catalog stays', async () => {
    // The fixture marks the store with a schema this Brief does not read: every command runs, the import refuses.
    const t = setup('schema-drift');
    t.db.prepare('UPDATE slack_accounts SET catalog_read_at=? WHERE account_id=?').run(NOW - 1000, t.account);
    await expect(t.run('catalog')).rejects.toMatchObject({ code: 'slack-schema-drift' });
    expect(slackAccount(t.db, t.account)).toMatchObject({ catalog_read_at: NOW - 1000, catalog_failed_at: NOW });
    t.tick(60_000);
    await expect(t.run('suggest')).rejects.toMatchObject({ code: 'slack-schema-drift' });
    expect(slackAccount(t.db, t.account)).toMatchObject({ suggest_failed_at: NOW + 60_000 });
  });

  it('Free up space reports only the copies it deleted; one it could not delete stays downloaded and still counts as reclaimable', async () => {
    const t = setup();
    await t.run('catalog');
    setSlackSelection(t.db, t.account, [{ conversationId: C.design, selected: true }], NOW);
    await t.run('check', { maxConversations: 10 });
    const id = (key: string): string =>
      (t.db.prepare('SELECT id FROM slack_attachments WHERE attachment_key=?').get(key) as { id: string }).id;
    requestSlackFile(t.db, id('F2OLD'), NOW);
    await t.run('files');
    const row = (key: string) =>
      t.db
        .prepare('SELECT state, relative_path, byte_count FROM slack_attachment_downloads WHERE attachment_id=?')
        .get(id(key)) as { state: string; relative_path: string | null; byte_count: number | null };
    expect(row('F1MOCK').state).toBe('downloaded');
    expect(row('F2OLD').state).toBe('downloaded');
    // Both copies old and unopened; F1's path is obstructed (a directory), so the cleanup cannot delete it.
    t.db
      .prepare(
        'UPDATE slack_messages SET timestamp=? WHERE record_id IN (SELECT record_id FROM slack_attachments WHERE attachment_key IN (?,?))',
      )
      .run(NOW - 200 * 86_400_000, 'F1MOCK', 'F2OLD');
    t.db.prepare('UPDATE slack_attachment_downloads SET last_viewed_at=NULL, requested_at=NULL').run();
    const f1 = row('F1MOCK'),
      f2 = row('F2OLD');
    rmSync(join(t.filesRoot, f1.relative_path!));
    mkdirSync(join(t.filesRoot, f1.relative_path!));
    const result = await t.run('free-files');
    expect(result.freed).toEqual({ files: 1, bytes: f2.byte_count });
    expect(existsSync(join(t.filesRoot, f2.relative_path!))).toBe(false);
    expect(row('F2OLD')).toMatchObject({ state: 'on-demand', relative_path: null });
    expect(row('F1MOCK')).toEqual(f1);
    expect(count(t.db, 'SELECT count(*) n FROM slack_file_cleanup')).toBe(0);
    expect(slackReclaimable(t.db, t.account, NOW)).toMatchObject({ files: 1, bytes: f1.byte_count });
  });
});

it('publishes native broadcast facts before a committed message page exhausts its budget', async () => {
  const f = setup('chat-threads');
  try {
    await f.run('catalog');
    setSlackSelection(f.db, f.account, [{ conversationId: C.design, selected: true }], NOW);
    f.budget.pages = 1;
    let reachedDesign = false;
    for (let i = 0; i < 8; i++) {
      const result = await f.run('check', { maxConversations: 10 });
      const held = count(
        f.db,
        `SELECT count(*) n FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
     WHERE m.account_id=? AND m.conversation_id=?`,
        f.account,
        C.design,
      );
      if (!held) continue;
      reachedDesign = true;
      expect(result.yielded).toBe(true);
      const matching = count(
        f.db,
        `SELECT count(*) n FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
     JOIN slack_chat_mentions f ON f.record_id=r.id AND f.revision=r.revision AND f.input_hash=r.input_hash
     WHERE m.account_id=? AND m.conversation_id=?`,
        f.account,
        C.design,
      );
      expect(matching).toBe(held);
      expect(
        count(
          f.db,
          `SELECT count(*) n FROM slack_chat_mentions WHERE account_id=? AND conversation_id=? AND broadcast_mask>0`,
          f.account,
          C.design,
        ),
      ).toBeGreaterThan(0);
      break;
    }
    expect(reachedDesign).toBe(true);
  } finally {
    f.db.close();
  }
});

it('publishes matching native broadcasts after accepted pages and repairs old evidence without new messages', async () => {
  const f = setup('chat-threads');
  try {
    await f.run('catalog');
    setSlackSelection(f.db, f.account, [{ conversationId: C.design, selected: true }], NOW);
    await f.run('check');
    const { countChatThreads } = await import('../db/chat/chatThreads');
    const { slackChatMentionSequence } = await import('../db/slack/slackChatMentions');
    const scope = { sources: ['slack'] as ['slack'], accountIds: [f.account] };
    expect(countChatThreads(f.db, { scope })).toBe(126);
    const before = f.db.prepare('SELECT id,revision,input_hash FROM source_records ORDER BY id').all();
    f.db.prepare('DELETE FROM slack_chat_mentions').run();
    f.db.prepare('DELETE FROM slack_chat_mention_progress').run();
    const { reconcileSlackChatMentionStore } = await import('./slackSourceDriver');
    const a = slackAccount(f.db, f.account)!;
    const spec = {
      kind: 'slack',
      sourceAccount: { id: f.account, key: 'unused', generation: 1 },
      storeDir: f.storeDir,
      storeEpoch: a.store_epoch,
      step: 'check',
    } as SlackSourceSpec;
    const options = { signal: new AbortController().signal, region: 'US', filesRoot: f.filesRoot, now: f.now };
    let processed = 0;
    for (let i = 0; i < 30; i++) {
      const n = reconcileSlackChatMentionStore(f.db, spec, options);
      processed += n;
      if (n < 50) break;
    }
    expect(processed).toBeGreaterThan(300);
    expect(countChatThreads(f.db, { scope })).toBe(126);
    expect(f.db.prepare('SELECT id,revision,input_hash FROM source_records ORDER BY id').all()).toEqual(before);
    const sequence = slackChatMentionSequence(f.db, f.account);
    expect(reconcileSlackChatMentionStore(f.db, spec, options)).toBe(0);
    expect(slackChatMentionSequence(f.db, f.account)).toBe(sequence);
  } finally {
    f.db.close();
  }
});

// Value: protects=a Slack run waiting behind its workspace's long sync or download keeps reporting as moving, so the backfill progress deadline never ends it and retires the worker holding the workspace's turn and pace (D119, refactoring-roadmap-2026-10 D9); fails_when=waitTurn stops reporting, so a healthy queued run is ended as run-stalled and a second helper starts on a fresh worker; why_new=R5 adversarial review P1; seam=none (the shared run-activity context)
it('a run waiting for its workspace turn counts as moving until its turn comes', async () => {
  vi.useFakeTimers();
  try {
    let releaseFirst: () => void = () => {};
    const first = withSlackHelperTurn(
      'slack-turn-test',
      new AbortController().signal,
      () => new Promise<void>((r) => (releaseFirst = r)),
    );
    let notes = 0;
    let ran = false;
    const second = withRunActivity(
      () => notes++,
      () =>
        withSlackHelperTurn('slack-turn-test', new AbortController().signal, async () => {
          ran = true;
        }),
    );
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(ran).toBe(false);
    expect(notes).toBeGreaterThanOrEqual(15 * 60);
    releaseFirst();
    await first;
    await second;
    expect(ran).toBe(true);
    const after = notes;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(notes).toBe(after);
  } finally {
    vi.useRealTimers();
  }
});

// add-slack-custom-emoji-images D5: the emoji list and the image downloads.
describe('custom emoji runs', () => {
  const emojiRows = (t: ReturnType<typeof setup>) =>
    t.db.prepare('SELECT name,state,attempts,failure,relative_path FROM slack_emoji ORDER BY name').all() as Array<{
      name: string;
      state: string;
      attempts: number;
      failure: string | null;
      relative_path: string | null;
    }>;
  const commands = (t: ReturnType<typeof setup>, command: string) => t.spawned.filter((s) => s.command === command);
  /** A helper process that prints these events and exits. */
  const scripted =
    (events: Array<Record<string, unknown>>, code = 0): SlacrawlSpawnFn =>
    () => {
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      const stdout = new PassThrough(),
        stderr = new PassThrough();
      Object.assign(child, { stdout, stderr, stdin: new PassThrough(), kill: () => true });
      setImmediate(() => {
        for (const e of events) stdout.write(`${JSON.stringify(e)}\n`);
        stdout.end();
        stderr.end();
        setImmediate(() => child.emit('close', code));
      });
      return child;
    };
  const statusOf = (t: ReturnType<typeof setup>) => ({
    account: t.db
      .prepare(
        'SELECT session_lost_at,paused_until,last_success_at,catalog_failed_at FROM slack_accounts WHERE account_id=?',
      )
      .get(t.account),
    connection: t.db.prepare('SELECT * FROM source_connections WHERE account_id=?').get(t.account),
  });

  it('reads the list after the first catalog read, then at most every 24 hours', async () => {
    const t = setup();
    try {
      expect(await t.run('emoji')).toMatchObject({ emojiPending: false });
      expect(commands(t, 'emoji')).toHaveLength(0);
      await t.run('catalog');
      expect(await t.run('emoji')).toMatchObject({ emojiPending: true });
      expect(commands(t, 'emoji')).toHaveLength(1);
      expect(emojiRows(t).map((r) => `${r.name}:${r.state}`)).toEqual([
        'chef-kiss:pending',
        'party-blob:pending',
        'shipit-now:held',
      ]);
      expect(slackAccount(t.db, t.account)?.emoji_checked_at).toBe(t.now());
      t.tick(SLACK_EMOJI_MAX_AGE_MS - 1);
      await t.run('emoji');
      expect(commands(t, 'emoji')).toHaveLength(1);
      t.tick(1);
      await t.run('emoji');
      expect(commands(t, 'emoji')).toHaveLength(2);
    } finally {
      t.db.close();
    }
  });

  it('runs neither command in a rate pause or after the session is lost', async () => {
    const t = setup();
    try {
      await t.run('catalog');
      pauseSlack(t.db, t.account, t.now() + 60_000);
      expect(await t.run('emoji')).toMatchObject({ pausedUntil: t.now() + 60_000 });
      expect(await t.run('emoji-files')).toMatchObject({ pausedUntil: t.now() + 60_000 });
      t.tick(60_001);
      t.db.prepare('UPDATE slack_accounts SET session_lost_at=1 WHERE account_id=?').run(t.account);
      await t.run('emoji');
      await t.run('emoji-files');
      expect([...commands(t, 'emoji'), ...commands(t, 'emoji-fetch')]).toHaveLength(0);
      expect((await t.run('emoji')).accountOutcomes).toBeUndefined();
    } finally {
      t.db.close();
    }
  });

  it('a rate-limit answer pauses the workspace as other reads do and does not set the stamp', async () => {
    const t = setup('default', (f) => f, { env: { SLACRAWL_STUB_EMOJI: 'rate-paused' } });
    try {
      await t.run('catalog');
      const result = await t.run('emoji');
      expect(result.pausedUntil).toBe(t.now() + SLACK_PAUSE_MS);
      expect(result.accountOutcomes).toBeUndefined();
      expect(slackAccount(t.db, t.account)?.emoji_checked_at).toBeNull();
    } finally {
      t.db.close();
    }
  });

  it('a list Slack refuses changes nothing, logs one code, and waits an hour before the next try', async () => {
    const t = setup('default', (f) => f, { env: { SLACRAWL_STUB_EMOJI: 'fail' } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await t.run('catalog');
      const before = statusOf(t);
      warn.mockClear();
      const result = await t.run('emoji');
      expect(result.accountOutcomes).toBeUndefined();
      expect(warn.mock.calls).toEqual([['[slack-emoji] slack-helper-failed']]);
      expect(statusOf(t)).toEqual(before);
      expect(slackAccount(t.db, t.account)?.emoji_checked_at).toBeNull();
      await t.run('emoji');
      expect(commands(t, 'emoji')).toHaveLength(1);
      t.tick(SLACK_EMOJI_RETRY_MS);
      await t.run('emoji');
      expect(commands(t, 'emoji')).toHaveLength(2);
    } finally {
      warn.mockRestore();
      t.db.close();
    }
  });

  it('downloads a batch in queue order, saves the verified images and leaves the alias alone', async () => {
    let names: unknown,
      argv: readonly string[] = [];
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] === 'emoji-fetch') {
        argv = args;
        names = JSON.parse(readFileSync(args[args.indexOf('--names-file') + 1]!, 'utf8'));
      }
      return spawn(file, args, options);
    });
    try {
      await t.run('catalog');
      await t.run('emoji');
      const result = await t.run('emoji-files');
      expect(result).toMatchObject({ emojiPending: false, emojiMoved: true });
      expect(result.accountOutcomes).toBeUndefined();
      expect(names).toEqual(['chef-kiss', 'party-blob']);
      expect(argv[argv.indexOf('--names-file') + 1]).toBe(join(t.storeDir, 'emoji-names.json'));
      expect(argv[argv.indexOf('--yield-file') + 1]).toBe(join(t.storeDir, 'read-yield'));
      const rows = emojiRows(t);
      expect(rows.map((r) => `${r.name}:${r.state}`)).toEqual(['chef-kiss:held', 'party-blob:held', 'shipit-now:held']);
      for (const r of rows.slice(0, 2)) expect(existsSync(join(t.emojiRoot, r.relative_path!))).toBe(true);
      expect(rows[0]?.relative_path).toMatch(new RegExp(`^${t.account}/[0-9a-f]{64}\\.png$`));
      expect(existsSync(join(t.storeDir, 'emoji-staging'))).toBe(false);
      expect(existsSync(join(t.storeDir, 'emoji-names.json'))).toBe(false);
      // Nothing is pending: the next run starts no helper.
      await t.run('emoji-files');
      expect(commands(t, 'emoji-fetch')).toHaveLength(1);
    } finally {
      t.db.close();
    }
  });

  it('takes at most SLACK_EMOJI_BATCH names, the ones imported messages use first', async () => {
    let names: string[] = [];
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] !== 'emoji-fetch') return spawn(file, args, options);
      names = JSON.parse(readFileSync(args[args.indexOf('--names-file') + 1]!, 'utf8')) as string[];
      return scripted([{ event: 'done', emoji_fetch: { yielded: false } }])(file, args, options);
    });
    try {
      await t.run('catalog');
      const listed = Array.from({ length: 120 }, (_, i) => ({
        name: `n${String(i).padStart(3, '0')}`,
        url: `https://emoji.slack-edge.com/T/n${i}/1.png`,
        alias_for: null,
      }));
      reconcileSlackEmoji(t.db, t.account, listed, t.now());
      const h = slackHarness([], t.db);
      h.send([
        slackMessage({ conversation: 'C9', ts: slackTs(1_700_000_100), from: party('U1'), body: 'so :n119: good' }),
      ]);
      // The harness began a new operation for the account: the run names its current generation.
      const generation = (
        t.db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(t.account) as {
          generation: number;
        }
      ).generation;
      await t.run('emoji-files', { sourceAccount: { ...t.spec('emoji-files').sourceAccount, generation } });
      expect(names).toHaveLength(SLACK_EMOJI_BATCH);
      expect(names.slice(0, 3)).toEqual(['n119', 'n000', 'n001']);
    } finally {
      t.db.close();
    }
  });

  it('counts each refusal and a refused file one time, and keeps the code as the failure', async () => {
    const svg = 'b'.repeat(64);
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] !== 'emoji-fetch') return spawn(file, args, options);
      writeFileSync(join(args[args.indexOf('--out') + 1]!, svg), '<svg xmlns="http://www.w3.org/2000/svg"/>');
      const line = (name: string, outcome: string, f?: string) => ({
        event: 'emoji_image',
        emoji_image: { name, outcome, ...(f ? { file: f } : {}) },
      });
      return scripted([
        line('a-big', 'too-large'),
        line('b-gone', 'http-error'),
        line('c-moved', 'redirect-refused'),
        line('d-unlisted', 'not-listed'),
        line('e-svg', 'ok', svg),
        line('not-asked-for', 'http-error'),
        { event: 'done', emoji_fetch: { yielded: false } },
      ])(file, args, options);
    });
    try {
      await t.run('catalog');
      const listed = ['a-big', 'b-gone', 'c-moved', 'd-unlisted', 'e-svg'].map((name) => ({
        name,
        url: `https://emoji.slack-edge.com/T/${name}/1.png`,
        alias_for: null,
      }));
      reconcileSlackEmoji(t.db, t.account, listed, t.now());
      await t.run('emoji-files');
      expect(emojiRows(t).map((r) => `${r.name}:${r.state}:${r.attempts}:${r.failure}`)).toEqual([
        'a-big:failed:1:too-large',
        'b-gone:failed:1:http-error',
        'c-moved:failed:1:redirect-refused',
        'd-unlisted:failed:1:not-listed',
        'e-svg:failed:1:not-an-image',
      ]);
      expect(existsSync(join(t.emojiRoot, t.account))).toBe(false);
    } finally {
      t.db.close();
    }
  });

  // Review Focus 1: a day offline must not fail any image for good.
  it('30 runs that cannot reach the host leave every image pending with no counted try, then they download', async () => {
    let reachable = false;
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] === 'emoji-fetch' && !reachable)
        options = { ...options, env: { ...options.env, SLACRAWL_STUB_EMOJI_FETCH: 'unreachable' } };
      return spawn(file, args, options);
    });
    try {
      await t.run('catalog');
      await t.run('emoji');
      for (let i = 0; i < 30; i++) {
        expect(await t.run('emoji-files')).toMatchObject({ emojiPending: true, emojiMoved: false });
        t.tick(60 * 60_000);
      }
      expect(
        emojiRows(t)
          .filter((r) => r.name !== 'shipit-now')
          .map((r) => `${r.state}:${r.attempts}`),
      ).toEqual(['pending:0', 'pending:0']);
      reachable = true;
      await t.run('emoji-files');
      expect(emojiRows(t).map((r) => r.state)).toEqual(['held', 'held', 'held']);
    } finally {
      t.db.close();
    }
  });

  // Review finding 3: images that the host cannot serve now must not hold up every other image.
  it('puts names that could not be reached at the back of the next batch', async () => {
    const batches: string[][] = [];
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] !== 'emoji-fetch') return spawn(file, args, options);
      const names = JSON.parse(readFileSync(args[args.indexOf('--names-file') + 1]!, 'utf8')) as string[];
      batches.push(names);
      // The first three names answer 5xx every time; the helper ends the batch after three in a row.
      const bad = names.filter((n) => ['n000', 'n001', 'n002'].includes(n));
      const lines =
        names.slice(0, 3).every((n) => bad.includes(n)) && bad.length === 3
          ? bad.map((name) => ({ event: 'emoji_image', emoji_image: { name, outcome: 'unreachable' } }))
          : names
              .filter((n) => !bad.includes(n))
              .map((name) => ({ event: 'emoji_image', emoji_image: { name, outcome: 'http-error' } }));
      return scripted([...lines, { event: 'done', emoji_fetch: { yielded: false } }])(file, args, options);
    });
    try {
      await t.run('catalog');
      const listed = Array.from({ length: 60 }, (_, i) => ({
        name: `n${String(i).padStart(3, '0')}`,
        url: `https://emoji.slack-edge.com/T/n${i}/1.png`,
        alias_for: null,
      }));
      reconcileSlackEmoji(t.db, t.account, listed, t.now());
      expect(await t.run('emoji-files')).toMatchObject({ emojiMoved: false, emojiPending: true });
      expect(batches[0]?.slice(0, 3)).toEqual(['n000', 'n001', 'n002']);
      expect(await t.run('emoji-files')).toMatchObject({ emojiMoved: true });
      expect(batches[1]?.slice(0, 2)).toEqual(['n003', 'n004']);
      expect(batches[1]).toHaveLength(SLACK_EMOJI_BATCH);
      expect(batches[1]).not.toContain('n000');
    } finally {
      t.db.close();
    }
  });

  // Review finding 2: the scan of the account's messages is not repeated for every batch.
  it('reads the names that messages use one time for a run of batches, and again after 10 minutes', async () => {
    const batches: string[][] = [];
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] !== 'emoji-fetch') return spawn(file, args, options);
      batches.push(JSON.parse(readFileSync(args[args.indexOf('--names-file') + 1]!, 'utf8')) as string[]);
      return scripted([{ event: 'done', emoji_fetch: { yielded: false } }])(file, args, options);
    });
    try {
      await t.run('catalog');
      const listed = ['blob-a', 'blob-z'].map((name) => ({
        name,
        url: `https://emoji.slack-edge.com/T/${name}/1.png`,
        alias_for: null,
      }));
      reconcileSlackEmoji(t.db, t.account, listed, t.now());
      const current = () => ({
        ...t.spec('emoji-files').sourceAccount,
        generation: (
          t.db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(t.account) as {
            generation: number;
          }
        ).generation,
      });
      await t.run('emoji-files', { sourceAccount: current() });
      const h = slackHarness([], t.db);
      h.send([
        slackMessage({ conversation: 'C9', ts: slackTs(1_700_000_100), from: party('U1'), body: 'so :blob-z:' }),
      ]);
      await t.run('emoji-files', { sourceAccount: current() });
      t.tick(10 * 60_000);
      await t.run('emoji-files', { sourceAccount: current() });
      expect(batches).toEqual([
        ['blob-a', 'blob-z'],
        ['blob-a', 'blob-z'],
        ['blob-z', 'blob-a'],
      ]);
    } finally {
      t.db.close();
    }
  });

  // interleave-slack-emoji-downloads: emoji download between the checks of a long import.
  const many = (t: ReturnType<typeof setup>, count: number) =>
    reconcileSlackEmoji(
      t.db,
      t.account,
      Array.from({ length: count }, (_, i) => ({
        name: `n${String(i).padStart(3, '0')}`,
        url: `https://emoji.slack-edge.com/T/n${i}/1.png`,
        alias_for: null,
      })),
      t.now(),
    );
  /** Runs `work` as queued work of the workspace from outside the run that holds it. */
  const queued = (t: () => ReturnType<typeof setup>, kind: 'acquire' | 'send') =>
    AsyncResource.bind(() => runSlackWork(t().account, kind, new AbortController().signal, async () => undefined));

  it('takes a slice of 10 names while a sync or a download of the workspace waits', async () => {
    let names: string[] = [];
    const t = setup('default', (spawn) => (file, args, options) => {
      if (args[1] !== 'emoji-fetch') return spawn(file, args, options);
      names = JSON.parse(readFileSync(args[args.indexOf('--names-file') + 1]!, 'utf8')) as string[];
      return scripted([{ event: 'done', emoji_fetch: { yielded: false } }])(file, args, options);
    });
    try {
      await t.run('catalog');
      many(t, 60);
      const signal = new AbortController().signal;
      let release!: () => void;
      const first = runSlackWork(t.account, 'acquire', signal, async () => {
        await new Promise<void>((r) => {
          release = r;
        });
      });
      await Promise.resolve();
      const emoji = runSlackWork(t.account, 'acquire', signal, () => t.run('emoji-files'));
      const check = runSlackWork(t.account, 'acquire', signal, async () => undefined);
      release();
      await emoji;
      await Promise.all([first, check]);
      expect(names).toHaveLength(SLACK_EMOJI_SLICE);
      expect(SLACK_EMOJI_SLICE).toBe(10);
    } finally {
      t.db.close();
    }
  });

  it('starts no download while a send of the workspace waits', async () => {
    // eslint-disable-next-line prefer-const -- `t` is read by `send` inside the run
    let t!: ReturnType<typeof setup>;
    const send = queued(() => t, 'send');
    t = setup();
    try {
      await t.run('catalog');
      await t.run('emoji');
      let waiting: Promise<unknown> | undefined;
      const result = await runSlackWork(t.account, 'acquire', new AbortController().signal, () => {
        waiting = send();
        return t.run('emoji-files');
      });
      await waiting;
      expect(result).toMatchObject({ yielded: true, emojiPending: true, emojiMoved: false });
      expect(commands(t, 'emoji-fetch')).toHaveLength(0);
    } finally {
      t.db.close();
    }
  });

  /** A helper that reports one image per tick and records whether the yield file exists before each report. */
  const stepped =
    (count: number, seen: boolean[], onFirst: () => void): SlacrawlSpawnFn =>
    (_file, args) => {
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      const stdout = new PassThrough(),
        stderr = new PassThrough();
      Object.assign(child, { stdout, stderr, stdin: new PassThrough(), kill: () => true });
      const names = JSON.parse(readFileSync(args[args.indexOf('--names-file') + 1]!, 'utf8')) as string[];
      const marker = args[args.indexOf('--yield-file') + 1]!;
      let i = 0;
      const step = (): void => {
        if (i === 0) onFirst();
        const stop = existsSync(marker);
        if (i < count && !stop) seen.push(stop);
        if (i >= count || stop) {
          stdout.write(`${JSON.stringify({ event: 'done', emoji_fetch: { yielded: stop } })}\n`);
          stdout.end();
          stderr.end();
          setImmediate(() => child.emit('close', 0));
          return;
        }
        stdout.write(
          `${JSON.stringify({ event: 'emoji_image', emoji_image: { name: names[i], outcome: 'http-error' } })}\n`,
        );
        i++;
        setTimeout(step, 5);
      };
      setImmediate(step);
      return child;
    };

  it('gives the turn 10 images after a sync starts to wait during a batch', async () => {
    const seen: boolean[] = [];
    let waiting: Promise<unknown> | undefined;
    // eslint-disable-next-line prefer-const -- `t` is read by `check` before the helper starts
    let t!: ReturnType<typeof setup>;
    const check = queued(() => t, 'acquire');
    t = setup(
      'default',
      (spawn) => (file, args, options) =>
        args[1] === 'emoji-fetch'
          ? stepped(40, seen, () => {
              waiting = check();
            })(file, args, options)
          : spawn(file, args, options),
    );
    try {
      await t.run('catalog');
      many(t, 60);
      const result = await runSlackWork(t.account, 'acquire', new AbortController().signal, () => t.run('emoji-files'));
      await waiting;
      expect(result).toMatchObject({ yielded: true, emojiPending: true, emojiMoved: true });
      // The check arrived before the first image: exactly 10 images were reported before the helper saw the file.
      expect(seen).toHaveLength(10);
      expect(existsSync(join(t.storeDir, 'read-yield'))).toBe(false);
    } finally {
      t.db.close();
    }
  });

  it('gives the turn at once when a send starts to wait during a batch', async () => {
    const seen: boolean[] = [];
    let waiting: Promise<unknown> | undefined;
    // eslint-disable-next-line prefer-const -- `t` is read by `send` before the helper starts
    let t!: ReturnType<typeof setup>;
    const send = queued(() => t, 'send');
    t = setup(
      'default',
      (spawn) => (file, args, options) =>
        args[1] === 'emoji-fetch'
          ? stepped(40, seen, () => {
              waiting = send();
            })(file, args, options)
          : spawn(file, args, options),
    );
    try {
      await t.run('catalog');
      many(t, 60);
      const result = await runSlackWork(t.account, 'acquire', new AbortController().signal, () => t.run('emoji-files'));
      await waiting;
      expect(result).toMatchObject({ yielded: true, emojiPending: true });
      expect(seen).toHaveLength(0);
    } finally {
      t.db.close();
    }
  });

  it('a helper that fails logs one code with no name, and changes no account state', async () => {
    const t = setup(
      'default',
      (spawn) => (file, args, options) =>
        args[1] === 'emoji-fetch'
          ? scripted([{ event: 'error', code: 'failed' }], 1)(file, args, options)
          : spawn(file, args, options),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await t.run('catalog');
      await t.run('emoji');
      const before = statusOf(t);
      warn.mockClear();
      const result = await t.run('emoji-files');
      expect(result.accountOutcomes).toBeUndefined();
      expect(result).toMatchObject({ emojiMoved: false });
      expect(warn.mock.calls).toEqual([['[slack-emoji] slack-helper-failed']]);
      expect(statusOf(t)).toEqual(before);
    } finally {
      warn.mockRestore();
      t.db.close();
    }
  });

  it('a store an older helper wrote has no list: one code is logged and nothing else changes', async () => {
    const t = setup(
      'default',
      (spawn) => (file, args, options) =>
        args[1] === 'emoji'
          ? scripted([{ event: 'done', emoji: { listed: 0 } }])(file, args, options)
          : spawn(file, args, options),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await t.run('catalog');
      const raw = new Database(join(t.storeDir, 'slacrawl.db'));
      raw.exec('DROP TABLE brief_emoji; UPDATE brief_ext SET version = 5 WHERE id = 1');
      raw.close();
      warn.mockClear();
      expect((await t.run('emoji')).accountOutcomes).toBeUndefined();
      expect(warn.mock.calls).toEqual([['[slack-emoji] slack-schema-drift']]);
    } finally {
      warn.mockRestore();
      t.db.close();
    }
  });
});

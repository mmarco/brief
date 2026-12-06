import { slacrawlFixtureOptions } from '../../../tests/fixtures/helper-spawn';
/**
 * The real SlacrawlClient and store reader against both the spawned stub
 * (seeds/slacrawl-fixture/slacrawl-stub.sh) and the in-process fake: one
 * corpus, identical results for every scenario.
 */
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { SlacrawlClient, type SlackPace } from './slacrawl-client';
import { SlackStoreReader } from './store-reader';
import { FIXTURE_SESSION, fakeSlacrawl } from './test-fixtures';
import {
  ENG_TOTAL,
  FIXTURE_CONVERSATIONS as C,
  FIXTURE_EMOJI,
  FIXTURE_EMOJI_TEXT,
  FIXTURE_LATE_REPLIES,
  FIXTURE_SWEEP_UNSUPPORTED,
  FIXTURE_TEAMS,
  FIXTURE_USERS as U,
  FIXTURE_WS03,
} from './fixture-core.mjs';

const STUB = resolve('seeds/slacrawl-fixture/slacrawl-stub.sh');
const NOW = String(Date.UTC(2026, 8, 20));
const PACE: SlackPace = { history: 40, files: 20, search: 10, meta: 30 };
const dirs: string[] = [];
const storeDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'slack-fixture-'));
  dirs.push(d);
  const s = join(d, 'store');
  mkdirSync(s);
  return s;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Mode = 'stub' | 'fake';
function client(
  mode: Mode,
  scenario = 'default',
  o: { stallMs?: number; env?: Record<string, string> } = {},
): SlacrawlClient {
  const fixtureEnv = { SLACRAWL_STUB_SCENARIO: scenario, SLACRAWL_STUB_NOW: NOW, ...o.env };
  const dir = storeDir();
  return mode === 'stub'
    ? new SlacrawlClient({
        ...slacrawlFixtureOptions,
        binaryPath: STUB,
        storeDir: dir,
        session: FIXTURE_SESSION,
        fixtureEnv,
        stallMs: o.stallMs ?? 15_000,
      })
    : new SlacrawlClient({
        ...slacrawlFixtureOptions,
        binaryPath: '/fake/slacrawl',
        storeDir: dir,
        session: FIXTURE_SESSION,
        fixtureEnv,
        spawnFn: fakeSlacrawl().spawnFn,
        stallMs: o.stallMs ?? 300,
      });
}

async function fullRun(c: SlacrawlClient): Promise<unknown> {
  const auth = await c.authTest();
  const boot = await c.boot(PACE);
  const counts = await c.counts(PACE);
  const suggest = await c.suggest(PACE);
  const walk = join(c.storeDir, 'walk.json');
  writeFileSync(
    walk,
    JSON.stringify([C.dm, C.group, C.design, C.random, C.eng, 'C9MISSING'].map((id) => ({ id, since: '' }))),
  );
  const progress: unknown[] = [];
  const sync = await c.sync(walk, PACE, { onProgress: (p) => progress.push(p) });
  const reader = SlackStoreReader.open(c.storeDir);
  try {
    const self = reader.self()!;
    return {
      auth,
      boot,
      counts,
      suggest,
      sync,
      unavailable: progress.filter((p) => (p as { unavailable?: boolean }).unavailable).length,
      self: { team: self.team_id, user: self.user_id },
      catalog: reader.catalog().length,
      vips: reader.vipUsers(),
      eng: reader.messagesAfter(C.eng, '0', null, self.user_id, 5000).length,
      design: reader.messagesAfter(C.design, '0', null, self.user_id, 50).map((m) => m.ts),
      users: reader.seenUserIds([C.dm, C.group, C.design, C.random, C.eng], self.user_id),
      threadCounts: reader.threadCounts(),
    };
  } finally {
    reader.close();
  }
}

describe('the Slack fixture', () => {
  it('answers the same through the stub and the in-process fake', async () => {
    const [stub, fake] = [await fullRun(client('stub')), await fullRun(client('fake'))];
    expect(stub).toEqual(fake);
    expect(fake).toMatchObject({
      auth: { teamId: FIXTURE_TEAMS.default.team },
      unavailable: 1,
      eng: ENG_TOTAL,
      vips: ['U3PRI'],
    });
    // client.counts' threads section: #design's followed threads have unread replies.
    expect((fake as { threadCounts: unknown }).threadCounts).toMatchObject({
      has_unreads: 1,
      channels: [{ conversation_id: C.design }],
    });
  }, 30_000);

  it('reads followed threads, thread replies and the sweep the same through the stub and the in-process fake', async () => {
    const lateRun = async (c: SlacrawlClient): Promise<unknown> => {
      await c.boot(PACE);
      const walk = join(c.storeDir, 'walk.json');
      // A walk of the last year: the 400-day-old threads and their late replies are outside it.
      const since = `${Math.floor(Number(NOW) / 1000) - 365 * 86_400}.000000`;
      writeFileSync(walk, JSON.stringify([C.design, C.random].map((id) => ({ id, since }))));
      await c.sync(walk, PACE);
      const first = await c.threads(null, PACE);
      const again = await c.threads(first.newestLatestReply, PACE);
      const sweepFile = join(c.storeDir, 'sweep.json');
      const after = `${Math.floor(Number(NOW) / 1000) - 48 * 3600}.000000`;
      writeFileSync(
        sweepFile,
        JSON.stringify(
          [C.random, FIXTURE_SWEEP_UNSUPPORTED].map((conversation) => ({ conversation, after_ts: after })),
        ),
      );
      const sweep = await c.sweep(sweepFile, PACE);
      const reader = SlackStoreReader.open(c.storeDir);
      let followed, states, hits;
      try {
        followed = reader.followedThreads();
        states = reader
          .sweepStates([C.random, FIXTURE_SWEEP_UNSUPPORTED])
          .map((x) => [x.conversation_id, x.status, x.error_code]);
        hits = reader.sweepHits(C.random, after);
      } finally {
        reader.close();
      }
      const texts = (): string[] => {
        const r = SlackStoreReader.open(c.storeDir);
        try {
          return [C.design, C.random].flatMap((id) =>
            r.messagesAfter(id, '0', null, FIXTURE_TEAMS.default.self, 100).map((m) => m.text),
          );
        } finally {
          r.close();
        }
      };
      const before = texts();
      const repliesFile = join(c.storeDir, 'replies.json');
      const late = [followed[0]!, { conversation_id: C.random, thread_ts: hits[0]!.thread_ts }];
      writeFileSync(
        repliesFile,
        JSON.stringify(late.map((t) => ({ conversation: t.conversation_id, thread_ts: t.thread_ts, since: after }))),
      );
      const replies = await c.replies(repliesFile, PACE);
      return {
        first,
        again,
        sweep,
        followed: followed.map((t) => [t.conversation_id, t.subscribed]),
        states,
        hits: hits.length,
        before,
        after: texts(),
        replies,
      };
    };
    const [stub, fake] = [await lateRun(client('stub')), await lateRun(client('fake'))];
    expect(stub).toEqual(fake);
    const r = fake as {
      first: { threads: number; reached: boolean };
      again: { threads: number };
      followed: unknown[];
      states: unknown[];
      hits: number;
      before: string[];
      after: string[];
      replies: unknown;
    };
    // Three followed threads (#design's two, #eng's), the 400-day-old roadmap one newest.
    expect(r.first).toMatchObject({ threads: 3, reached: true });
    expect(r.again.threads).toBe(0);
    expect(r.followed[0]).toEqual([C.design, 1]);
    expect(r.states).toEqual([
      [C.random, 'ok', ''],
      [FIXTURE_SWEEP_UNSUPPORTED, 'unsupported', 'scope-ignored'],
    ]);
    expect(r.hits).toBe(1);
    // The walk brought neither late reply; the replies read brings both.
    expect(r.before).not.toContain(FIXTURE_LATE_REPLIES.followed);
    expect(r.before).not.toContain(FIXTURE_LATE_REPLIES.unfollowed);
    expect(r.after).toEqual(expect.arrayContaining([FIXTURE_LATE_REPLIES.followed, FIXTURE_LATE_REPLIES.unfollowed]));
    // Each thread's late reply, and its parent (Slack returns it on every read).
    expect(r.replies).toEqual({ threads: 2, unavailable: 0, failed: 0, messages: 4 });
  }, 30_000);

  // Value: protects=the refusal knobs (SLACRAWL_STUB_REFUSE*, the fork's brief-v0.2.3 conversation_error and thread_error) answer the same through the spawned stub and the in-process fake, so a dev-fixture run and the unit tests see one behaviour; fails_when=the stub and the fake differ, or the knob does not refuse the named conversation's walk and threads while the rest is walked; why_new=the knobs are new (P1 "one refused conversation blocks every later check"); seam=none
  it('refuses a named conversation and its threads the same through the stub and the in-process fake', async () => {
    const run = async (c: SlacrawlClient): Promise<unknown> => {
      await c.boot(PACE);
      const walk = join(c.storeDir, 'walk.json');
      writeFileSync(walk, JSON.stringify([C.random, C.dm].map((id) => ({ id, since: '' }))));
      const refused: unknown[] = [],
        done: string[] = [];
      const sync = await c.sync(walk, PACE, {
        onConversationError: (e) => refused.push(e),
        onProgress: (p) => {
          if (p.phase === 'conversation') done.push(p.conversationId ?? '');
        },
      });
      const repliesFile = join(c.storeDir, 'replies.json');
      writeFileSync(
        repliesFile,
        JSON.stringify([{ conversation: C.random, thread_ts: '1700000000.000100', since: '' }]),
      );
      const threads: unknown[] = [];
      const replies = await c.replies(repliesFile, PACE, { onThreadError: (e) => threads.push(e) });
      const reader = SlackStoreReader.open(c.storeDir);
      try {
        const self = reader.self()!.user_id;
        return {
          sync,
          refused,
          done,
          replies,
          threads,
          random: reader.messagesAfter(C.random, '0', null, self, 50).length,
          dm: reader.messagesAfter(C.dm, '0', null, self, 50).length,
        };
      } finally {
        reader.close();
      }
    };
    const env = { SLACRAWL_STUB_REFUSE: C.random, SLACRAWL_STUB_REFUSE_CODE: 'ekm_access_denied' };
    const [stub, fake] = [await run(client('stub', 'default', { env })), await run(client('fake', 'default', { env }))];
    expect(stub).toEqual(fake);
    expect(fake).toMatchObject({
      sync: { conversations: 2 },
      refused: [{ conversationId: C.random, code: 'ekm_access_denied' }],
      done: [C.dm],
      replies: { threads: 0, failed: 1 },
      threads: [{ conversationId: C.random, threadTs: '1700000000.000100', code: 'ekm_access_denied' }],
      random: 0,
    });
    expect((fake as { dm: number }).dm).toBeGreaterThan(0);
  }, 30_000);

  // Value: protects=the knobs for a conversation Slack refuses after its first page and for threads refused inside the walk (fork brief-v0.2.4: thread_error, the walk goes on) answer the same through the spawned stub and the in-process fake; fails_when=the stub and the fake differ, the refused-after-page conversation commits more or less than its first page, or a refused walk thread is written, reported as a conversation refusal, or ends the conversation; why_new=2026-10-05 review findings (refused after pages, refused thread mid-walk) need fixture knobs; seam=none
  it('refuses a conversation after its first page, and threads inside the walk, the same through the stub and the in-process fake', async () => {
    const run = async (c: SlacrawlClient): Promise<unknown> => {
      await c.boot(PACE);
      const walk = join(c.storeDir, 'walk.json');
      writeFileSync(walk, JSON.stringify([C.eng, C.design, C.dm].map((id) => ({ id, since: '' }))));
      const refused: unknown[] = [],
        threads: unknown[] = [],
        done: string[] = [],
        pages: unknown[] = [];
      const sync = await c.sync(walk, PACE, {
        onConversationError: (e) => refused.push(e),
        onThreadError: (e) => threads.push(e),
        onProgress: (p) => {
          if (p.phase === 'conversation') done.push(p.conversationId ?? '');
          if (p.phase === 'page') pages.push(p);
        },
      });
      const reader = SlackStoreReader.open(c.storeDir);
      try {
        const self = reader.self()!.user_id;
        const design = reader.messagesAfter(C.design, '0', null, self, 50);
        return {
          sync,
          refused,
          threads,
          done,
          pages,
          eng: reader.messagesAfter(C.eng, '0', null, self, 5000).length,
          designReplies: design.filter((m) => m.thread_ts && m.thread_ts !== m.ts).length,
          designParents: design.filter((m) => m.thread_ts && m.thread_ts === m.ts).length,
        };
      } finally {
        reader.close();
      }
    };
    const env = {
      SLACRAWL_STUB_REFUSE_AFTER_PAGE: C.eng,
      SLACRAWL_STUB_REFUSE_WALK_THREADS: C.design,
      SLACRAWL_STUB_REFUSE_CODE: 'team_access_not_granted',
    };
    const [stub, fake] = [await run(client('stub', 'default', { env })), await run(client('fake', 'default', { env }))];
    expect(stub).toEqual(fake);
    const f = fake as { eng: number; threads: Array<{ threadTs: string }>; designParents: number };
    expect(fake).toMatchObject({
      sync: { conversations: 3 },
      refused: [{ conversationId: C.eng, code: 'team_access_not_granted' }],
      done: [C.design, C.dm],
      pages: [{ phase: 'page', conversationId: C.eng, messages: 200 }],
      designReplies: 0,
    });
    // #eng's first page only: its newest 200 top-level messages (and the replies of a thread among them).
    expect(f.eng).toBeGreaterThanOrEqual(200);
    expect(f.eng).toBeLessThan(ENG_TOTAL);
    // #design's two threads (the walk has no lower bound here): each refused once, their parents kept; the walk went on.
    expect(f.threads).toHaveLength(2);
    expect(f.threads.every((x) => /^\d{10}\.\d{6}$/.test(x.threadTs))).toBe(true);
    expect(f.designParents).toBe(2);
  }, 30_000);

  it.each(['invalid-auth', 'rate-paused', 'offline', 'malformed', 'schema-drift'] as const)(
    'reports scenario %s identically',
    async (scenario) => {
      const outcome = async (c: SlacrawlClient): Promise<string> => {
        try {
          await c.boot(PACE);
          const walk = join(c.storeDir, 'walk.json');
          writeFileSync(walk, JSON.stringify([{ id: C.dm, since: '' }]));
          await c.sync(walk, PACE);
          try {
            SlackStoreReader.open(c.storeDir).close();
            return 'ok';
          } catch (e) {
            return (e as { code: string }).code;
          }
        } catch (e) {
          return (e as { code: string }).code;
        }
      };
      const [a, b] = [await outcome(client('stub', scenario)), await outcome(client('fake', scenario))];
      expect(a).toBe(b);
      expect(a).toBe(
        {
          'invalid-auth': 'slack-invalid-auth',
          'rate-paused': 'slack-rate-paused',
          offline: 'slack-offline',
          malformed: 'slack-helper-malformed',
          'schema-drift': 'slack-schema-drift',
        }[scenario],
      );
    },
    30_000,
  );

  it.each(['stub', 'fake'] as const)(
    'walks a long channel page by page through the %s, and goes silent once in the stall variant',
    async (mode) => {
      const c = client(mode, 'long-channel-stall', { stallMs: 1_500, env: { SLACRAWL_STUB_PAGE_MS: '10' } });
      await c.boot(PACE);
      const walk = join(c.storeDir, 'walk.json');
      const since = `${Math.floor(Number(NOW) / 1000) - 365 * 86_400}.000000`;
      writeFileSync(walk, JSON.stringify([{ id: C.eng, since }]));
      const pages: unknown[] = [];
      await expect(
        c.sync(walk, PACE, {
          onProgress: (p) => {
            if (p.phase === 'page') pages.push(p);
          },
        }),
      ).rejects.toMatchObject({ code: 'slack-helper-stalled' });
      expect(pages).toEqual([
        { phase: 'page', done: 0, total: 0, conversationId: C.eng, messages: 200 },
        { phase: 'page', done: 0, total: 0, conversationId: C.eng, messages: 400 },
      ]);
      const reader = SlackStoreReader.open(c.storeDir);
      let oldest: string;
      try {
        const top = reader
          .messagesAfter(C.eng, since, null, FIXTURE_TEAMS.default.self, 5000)
          .filter((m) => !m.thread_ts || m.thread_ts === m.ts);
        expect(top).toHaveLength(400);
        oldest = top[0]!.ts;
      } finally {
        reader.close();
      }
      // Continued below what it committed, the walk finishes.
      writeFileSync(walk, JSON.stringify([{ id: C.eng, since, until: oldest }]));
      await expect(c.sync(walk, PACE)).resolves.toMatchObject({ conversations: 1 });
      const after = SlackStoreReader.open(c.storeDir);
      try {
        expect(after.messagesAfter(C.eng, since, null, FIXTURE_TEAMS.default.self, 5000).length).toBe(ENG_TOTAL);
      } finally {
        after.close();
      }
    },
    30_000,
  );

  it('reports a wrong user and a stall', async () => {
    expect((await client('fake', 'wrong-user').authTest()).userId).toBe('U9OTHER');
    await expect(client('fake', 'stall').counts(PACE)).rejects.toMatchObject({ code: 'slack-helper-stalled' });
  });

  it('downloads a file, and reports one Slack no longer serves', async () => {
    const c = client('fake');
    await c.boot(PACE);
    const walk = join(c.storeDir, 'walk.json');
    writeFileSync(walk, JSON.stringify([{ id: C.design, since: '' }]));
    await c.sync(walk, PACE);
    const out = join(c.storeDir, 'out.bin');
    await expect(c.filesFetch('F1MOCK', out, PACE)).resolves.toMatchObject({ size: expect.any(Number) });
    await expect(c.filesFetch('F3GONE', join(c.storeDir, 'gone.bin'), PACE)).rejects.toMatchObject({
      code: 'slack-file-gone',
    });
  });

  // erase-helper-cached-records: the stub implements Delete from Brief's local erase like the pinned helper.
  it('erases one message offline and keeps it out of a later walk, the same through the stub and the in-process fake', async () => {
    const run = async (mode: Mode): Promise<unknown> => {
      const c = client(mode);
      await fullRun(c);
      const reader = SlackStoreReader.open(c.storeDir);
      const self = reader.self()!;
      const ts = reader.messagesAfter(C.design, '0', null, self.user_id, 50)[0]!.ts;
      reader.close();
      const offline = new SlacrawlClient({
        ...slacrawlFixtureOptions,
        binaryPath: mode === 'stub' ? STUB : '/fake/slacrawl',
        storeDir: c.storeDir,
        fixtureEnv: { SLACRAWL_STUB_NOW: NOW },
        ...(mode === 'fake' ? { spawnFn: fakeSlacrawl().spawnFn } : {}),
      });
      const target = { teamId: self.team_id, conversationId: C.design, ts };
      const first = await offline.eraseMessage(target);
      await fullRun(c);
      const again = SlackStoreReader.open(c.storeDir);
      try {
        const left = again.messagesAfter(C.design, '0', null, self.user_id, 50).map((m) => m.ts);
        return { first, second: await offline.eraseMessage(target), back: left.includes(ts) };
      } finally {
        again.close();
      }
    };
    const [stub, fake] = [await run('stub'), await run('fake')];
    expect(stub).toEqual(fake);
    expect(fake).toEqual({
      first: { erased: true, checkpoint: 'truncated' },
      second: { erased: false, checkpoint: 'truncated' },
      back: false,
    });
  }, 60_000);
});

describe('the ws03-threads scenario (WS-03, dev-only)', () => {
  it('ws03-threads scenario has the five discussions and a second-check mention', async () => {
    const W = FIXTURE_WS03;
    const run = async (mode: Mode, env: Record<string, string> = {}): Promise<unknown> => {
      const c = client(mode, 'ws03-threads', { env });
      await c.boot(PACE);
      const walk = join(c.storeDir, 'walk.json');
      writeFileSync(walk, JSON.stringify([{ id: W.channel, since: '' }]));
      const check = async (): Promise<{ self: string; rows: unknown[] }> => {
        await c.sync(walk, PACE);
        const r = SlackStoreReader.open(c.storeDir);
        try {
          const self = r.self()!.user_id;
          const rows = r
            .messagesAfter(W.channel, '0', null, self, 50)
            .map((m) => ({
              ts: m.ts,
              root: !m.thread_ts || m.thread_ts === m.ts,
              thread: m.thread_ts || null,
              user: m.user_id,
              text: m.text,
              mentionsSelf: m.mentions_self,
            }))
            .sort((x, y) => (x.ts < y.ts ? -1 : 1));
          return { self, rows };
        } finally {
          r.close();
        }
      };
      return { first: await check(), second: await check() };
    };
    const [stub, fake] = [await run('stub'), await run('fake')];
    expect(stub).toEqual(fake);
    type Row = { ts: string; root: boolean; thread: string | null; user: string; text: string; mentionsSelf: number };
    type Check = { self: string; rows: Row[] };
    const { first, second } = fake as { first: Check; second: Check };
    const self = FIXTURE_TEAMS.default.self;
    const root = (rows: Row[], text: string): Row => rows.find((m) => m.root && m.text.endsWith(text))!;
    const replies = (rows: Row[], parent: Row): Row[] => rows.filter((m) => !m.root && m.thread === parent.ts);
    // Four discussions in #design-ws03 on the first check.
    const [r1, r2, r3, r4] = [W.unanswered, W.answered, W.irrelevant, W.mentioned].map((t) => root(first.rows, t));
    expect(first.rows.filter((m) => m.root).map((m) => m.text.replace(/^<@\w+> /, ''))).toEqual([
      W.unanswered,
      W.answered,
      W.irrelevant,
      W.mentioned,
    ]);
    expect(r1).toMatchObject({ user: self, thread: null });
    expect(replies(first.rows, r1!)).toEqual([]);
    expect(r2).toMatchObject({ user: self, thread: r2!.ts });
    expect(replies(first.rows, r2!)).toEqual([expect.objectContaining({ user: U.ana, mentionsSelf: 0 })]);
    expect(r3).toMatchObject({ user: U.dev, mentionsSelf: 0 });
    expect(replies(first.rows, r3!).map((m) => [m.user, m.mentionsSelf])).toEqual([
      [U.priya, 0],
      [U.priya, 0],
    ]);
    expect(r4).toMatchObject({ user: U.ana, mentionsSelf: 1 });
    expect(replies(first.rows, r4!).some((m) => m.text.endsWith(W.lateMention))).toBe(false);
    // The second check brings a new reply in R4 that mentions the user.
    expect(replies(second.rows, r4!).filter((m) => m.text.endsWith(W.lateMention))).toEqual([
      expect.objectContaining({ user: U.ana, mentionsSelf: 1 }),
    ]);
    // The second workspace: the same channel and timestamps, authored by its own user.
    const other = (await run('fake', { SLACRAWL_STUB_ACCOUNT: 'second' })) as { first: Check };
    expect(other.first.self).toBe(FIXTURE_TEAMS.second.self);
    expect(other.first.rows.map((m) => m.ts)).toEqual(first.rows.map((m) => m.ts));
    expect(root(other.first.rows, W.unanswered)).toMatchObject({ user: FIXTURE_TEAMS.second.self });
    expect(root(other.first.rows, W.mentioned)).toMatchObject({ mentionsSelf: 1 });
  }, 60_000);
});

describe.each(['stub', 'fake'] as const)('custom emoji (%s)', (mode) => {
  it('lists three emoji, then downloads the two images and reports the alias as not listed', async () => {
    const c = client(mode);
    await c.authTest();
    await c.boot(PACE);
    await expect(c.emojiList(PACE)).resolves.toEqual({ listed: 3 });
    const reader = SlackStoreReader.open(c.storeDir);
    try {
      expect(reader.emoji()).toEqual([
        { name: 'chef-kiss', url: FIXTURE_EMOJI['chef-kiss'].url, alias_for: null },
        { name: 'party-blob', url: FIXTURE_EMOJI['party-blob'].url, alias_for: null },
        { name: 'shipit-now', url: null, alias_for: 'rocket' },
      ]);
    } finally {
      reader.close();
    }
    const out = join(c.storeDir, 'emoji-staging');
    mkdirSync(out);
    const names = join(c.storeDir, 'emoji-names.json');
    writeFileSync(names, JSON.stringify(['chef-kiss', 'party-blob', 'shipit-now']));
    const lines: Array<{ name: string; outcome: string; file?: string }> = [];
    await expect(
      c.emojiFetch(names, out, join(c.storeDir, 'read-yield'), { onImage: (l) => lines.push(l) }),
    ).resolves.toEqual({ yielded: false });
    expect(lines.map((l) => `${l.name}:${l.outcome}`)).toEqual([
      'chef-kiss:ok',
      'party-blob:ok',
      'shipit-now:not-listed',
    ]);
    expect(readdirSync(out).sort()).toEqual(lines.flatMap((l) => (l.file ? [l.file] : [])).sort());
    expect(
      readFileSync(join(out, lines[0]?.file ?? ''))
        .subarray(1, 4)
        .toString(),
    ).toBe('PNG');
    expect(
      readFileSync(join(out, lines[1]?.file ?? ''))
        .subarray(0, 6)
        .toString(),
    ).toBe('GIF89a');
  });

  it('the source-formatting scenario holds one DM with custom emoji and two reactions', async () => {
    const c = client(mode, 'source-formatting');
    await c.authTest();
    await c.boot(PACE);
    const file = join(c.storeDir, 'walk.json');
    writeFileSync(file, JSON.stringify([{ id: C.dm, since: '' }]));
    await c.sync(file, PACE);
    const db = new Database(join(c.storeDir, 'slacrawl.db'), { readonly: true });
    try {
      const row = db.prepare('SELECT raw_json raw FROM messages WHERE text=?').get(FIXTURE_EMOJI_TEXT) as {
        raw: string;
      };
      expect((JSON.parse(row.raw) as { reactions: Array<{ name: string; count: number }> }).reactions).toEqual([
        expect.objectContaining({ name: 'chef-kiss', count: 2 }),
        expect.objectContaining({ name: 'tada', count: 1 }),
      ]);
    } finally {
      db.close();
    }
  });

  it('stops before the first image when the yield file exists', async () => {
    const c = client(mode);
    await c.authTest();
    await c.boot(PACE);
    await c.emojiList(PACE);
    const out = join(c.storeDir, 'emoji-staging');
    mkdirSync(out);
    const names = join(c.storeDir, 'emoji-names.json');
    writeFileSync(names, JSON.stringify(['chef-kiss']));
    const marker = join(c.storeDir, 'read-yield');
    writeFileSync(marker, '');
    await expect(c.emojiFetch(names, out, marker)).resolves.toEqual({ yielded: true });
    expect(readdirSync(out)).toEqual([]);
  });
});

/**
 * The Slack driver through the acquisition seam (add-browser-session-sources D14): the named check steps, the catalog
 * step and a check that walks 2 conversations and 1 thread, over a fake workspace source
 * (src/connectors/slack/testing/fakeWorkspaceSource.ts). The page source itself is tested against the fixture Slack
 * web client in slackSourceDriver.browser.test.ts and connectors/slack/browser.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { open } from '../db';
import { activateSlack, pauseSlack, slackAccount } from '../db/slack/slackAccounts';
import { setSlackSelection, slackConversation, slackFirstImportDone } from '../db/slack/slackConversations';
import { SLACK_SWEEP_EVERY_MS, SLACK_THREAD_CHECK_MS } from '../db/slack/slackThreads';
import { SlackError } from '../connectors/slack/errors';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import {
  assembleSlackRunResult,
  createSlackStepContext,
  runSlackFilesStep,
  pausedSlackRead,
  readSlackPickerStep,
  reconcileSlackMentionsStep,
  handleSlackStepError,
  runSlackSpec,
  SLACK_PACE,
  SLACK_PAUSE_MS,
  type SlackSourceSpec,
  type SlackStepContext,
} from './slackSourceDriver';
import type { SourceEnvelope } from '../source/contract';
import type { SlackWalkTarget, SlackWorkspaceSource } from '../connectors/slack/workspace-source';
import { SlackHeldWorkspace } from '../connectors/slack/held-workspace';
import { requestSlackReadYield } from './slackWorkQueue';
import {
  createFakeWorkspaceSource,
  fakeSlackUser,
  type FakeSlackWorkspace,
} from '../connectors/slack/testing/fakeWorkspaceSource';

const NOW = Date.UTC(2026, 8, 20);
const TEAM = 'T0001',
  SELF = 'U0001';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A profile with one Slack workspace, and the run spec of each step. */
function setup() {
  const db = open(':memory:');
  const a = activateSlack(db, {
    teamId: TEAM,
    userId: SELF,
    teamName: 'Acme',
    teamUrl: 'https://acme.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: NOW,
  });
  const dir = mkdtempSync(join(tmpdir(), 'slack-driver-'));
  dirs.push(dir);
  const spec = (step: SlackSourceSpec['step']): SlackSourceSpec => ({
    kind: 'slack',
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    storeDir: join(dir, 'store'),
    storeEpoch: a.storeEpoch,
    step,
    browser: { endpoint: '', account: { provider: 'slack', accountKey: a.key }, origins: PROVIDER_ORIGINS.slack },
  });
  return { db, account: a.id, spec, filesRoot: join(dir, 'files'), now: () => NOW };
}

/** A small workspace: #general and a DM, as Slack holds them. */
function smallWorkspace() {
  return createFakeWorkspaceSource({
    self: {
      team_id: TEAM,
      team_name: 'Acme',
      team_domain: 'acme',
      team_url: 'https://acme.slack.com/',
      enterprise_id: '',
      user_id: SELF,
      user_name: 'me',
    },
    conversations: [
      { id: 'C1001', kind: 'channel', name: 'general' },
      { id: 'D1001', kind: 'im', name: '', dmUser: 'U0002' },
    ],
    messages: { C1001: [{ ts: `${NOW / 1000 - 3600}.000100`, user: 'U0002', text: 'Welcome' }] },
    users: [fakeSlackUser(SELF, 'Me', TEAM), fakeSlackUser('U0002', 'Ana', TEAM)],
  });
}

function rawStepContext(
  h: ReturnType<typeof setup>,
  step: SlackSourceSpec['step'] = 'check',
  source: SlackWorkspaceSource = smallWorkspace().source,
): SlackStepContext {
  return createSlackStepContext(h.db, h.spec(step), {
    signal: new AbortController().signal,
    region: 'US',
    filesRoot: h.filesRoot,
    now: h.now,
    sleep: async () => {},
    workspaceSource: source,
  });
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

  it('runSlackFilesStep returns the free-space result without a Slack read', async () => {
    const h = setup();
    const { source, calls } = smallWorkspace();
    expect((await runSlackFilesStep(rawStepContext(h, 'free-files', source))).freed).toEqual({ files: 0, bytes: 0 });
    expect(calls).toEqual([]);
  });

  it('pausedSlackRead records a paused picker read without contacting Slack', () => {
    const h = setup();
    pauseSlack(h.db, h.account, NOW + SLACK_PAUSE_MS);
    const { source, calls } = smallWorkspace();
    const result = pausedSlackRead(rawStepContext(h, 'catalog', source));
    expect(result?.pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
    expect(slackAccount(h.db, h.account)?.catalog_failed_at).toBe(NOW);
    expect(calls).toEqual([]);
  });

  it('readSlackPickerStep reads and stores the catalog', async () => {
    const h = setup();
    const { source, calls } = smallWorkspace();
    await readSlackPickerStep(rawStepContext(h, 'catalog', source));
    expect(calls).toEqual(['catalog', 'counts', 'suggest']);
    expect(slackAccount(h.db, h.account)?.catalog_read_at).toBe(NOW);
    expect(slackConversation(h.db, h.account, 'C1001')).toMatchObject({ name: 'general', kind: 'channel' });
  });

  it('reconcileSlackMentionsStep accepts a source that holds nothing yet, without a provider read', () => {
    const h = setup();
    const { source, calls } = smallWorkspace();
    expect(reconcileSlackMentionsStep(rawStepContext(h, 'check', source))).toBe(0);
    expect(calls).toEqual([]);
  });

  it('handleSlackStepError returns offline and rate-pause outcomes', () => {
    const c = rawStepContext(setup());
    expect(handleSlackStepError(c, new SlackError('slack-offline')).accountOutcomes?.[0]?.errorCode).toBe(
      'slack-offline',
    );
    expect(handleSlackStepError(c, new SlackError('slack-rate-paused')).pausedUntil).toBe(NOW + SLACK_PAUSE_MS);
  });
});

describe('the SlackWorkspaceSource seam (add-browser-session-sources D14, task 8.1)', () => {
  /** A fake workspace source: its reads are recorded, and its view holds 2 catalog rows and 1 new DM from the counts. */
  function fakeWorkspaceSource() {
    const reads: string[] = [];
    const row = (id: string, kind: 'channel' | 'im', name: string, user = '') => ({
      conversation_id: id,
      kind,
      name,
      user_id: user,
      member_ids: kind === 'im' ? [user] : null,
      is_member: 1,
      is_archived: 0,
      starred: id === 'CSEAM1' ? 1 : 0,
      muted: 0,
      priority: null,
      member_count: kind === 'im' ? null : 12,
      section_id: null,
      section_name: null,
      last_read: '1700000000.000100',
      latest: '1700000100.000100',
      mention_count: 0,
      has_unreads: 1,
      from_me: null,
      mentions: null,
      last_ts: null,
    });
    const view = {
      ...new SlackHeldWorkspace().view(),
      close: () => reads.push('close'),
      self: () => ({
        team_id: TEAM,
        team_name: 'Fixture Co',
        team_domain: 'fixture',
        team_url: 'https://fixture.slack.com/',
        enterprise_id: '',
        user_id: SELF,
        user_name: 'me',
      }),
      catalog: () => [row('CSEAM1', 'channel', 'seam-design'), row('DSEAM1', 'im', '', 'USEAM1')],
      countsOnly: () => [
        { conversation_id: 'DSEAM2', kind: 'im' as const, last_read: '1700000000.000100', latest: '1700000200.000100' },
      ],
      vipUsers: () => ['USEAM1'],
      emoji: () => [],
      user: () => null,
      conversation: () => null,
      files: () => [],
      profilesUpdatedAt: () => null,
      profilesUpdatedAfter: () => [],
      seenUserIds: () => [],
    };
    const source: SlackWorkspaceSource = {
      view: () => {
        reads.push('view');
        return view;
      },
      readCatalog: async () => void reads.push('catalog'),
      readCounts: async () => void reads.push('counts'),
      readSuggestions: async () => void reads.push('suggest'),
      readEmojiList: async () => void reads.push('emoji'),
      fetchEmojiImages: async () => ({ yielded: false }),
      downloadFile: async () => ({ size: 0, sha256: '' }),
      walk: async () => ({}),
      prepareImport: async () => ({ refused: [], unavailable: [], waiting: [], read: [] }),
      readFollowedThreads: async () => ({ pages: 0, threads: 0, newestLatestReply: '', reached: true }),
      readThreadReplies: async () => undefined,
      searchThreadReplies: async () => undefined,
    };
    return { source, reads };
  }

  it('a fake workspace source drives the catalog step', async () => {
    const t = setup();
    const { source, reads } = fakeWorkspaceSource();
    try {
      const result = await runSlackSpec(t.db, t.spec('catalog'), {
        signal: new AbortController().signal,
        region: 'US',
        filesRoot: t.filesRoot,
        now: t.now,
        sleep: async () => undefined,
        workspaceSource: source,
      });
      expect(result.accountOutcomes).toBeUndefined();
      expect(reads).toEqual(['catalog', 'counts', 'suggest', 'view', 'close']);
      expect(slackConversation(t.db, t.account, 'CSEAM1')).toMatchObject({ name: 'seam-design', kind: 'channel' });
      expect(slackConversation(t.db, t.account, 'DSEAM1')).toMatchObject({ kind: 'im' });
      expect(slackConversation(t.db, t.account, 'DSEAM2')).toMatchObject({ kind: 'im' });
      expect(slackAccount(t.db, t.account)?.catalog_read_at).toBe(NOW);
    } finally {
      t.db.close();
    }
  });
});

describe('messages and threads through the seam, in timestamp terms (add-browser-session-sources D14, task 8.2)', () => {
  it('a fake source drives the check step with 2 conversations and 1 thread', async () => {
    const t = setup();
    const team = TEAM;
    const self = SELF;
    const ts = (hoursAgo: number): string => `${Math.floor((NOW - hoursAgo * 3_600_000) / 1000)}.000100`;
    const readPoints: Record<string, string> = {};
    const { source, calls } = createFakeWorkspaceSource({
      readPoints,
      self: {
        team_id: team,
        team_name: 'Fixture Co',
        team_domain: 'fixture',
        team_url: 'https://fixture.slack.com/',
        enterprise_id: '',
        user_id: self,
        user_name: 'me',
      },
      conversations: [
        { id: 'CSEAM2', kind: 'channel', name: 'seam-eng' },
        { id: 'DSEAM3', kind: 'im', name: '', dmUser: 'USEAM2' },
      ],
      messages: {
        CSEAM2: [
          { ts: ts(30), user: 'USEAM2', text: 'Release plan' },
          { ts: ts(29), user: self, text: 'Looks good', threadTs: ts(30) },
          { ts: ts(20), user: 'USEAM2', text: 'Shipped' },
        ],
        DSEAM3: [
          { ts: ts(10), user: 'USEAM2', text: 'Lunch?' },
          { ts: ts(9), user: self, text: 'Yes' },
        ],
      },
      users: [fakeSlackUser(self, 'Me', team), fakeSlackUser('USEAM2', 'Ana', team)],
      followed: [`CSEAM2:${ts(30)}`],
    });
    const messages: string[] = [];
    const o = {
      signal: new AbortController().signal,
      region: 'US',
      filesRoot: t.filesRoot,
      now: t.now,
      sleep: async () => undefined,
      workspaceSource: source,
      beforeAccept: async (envelope: SourceEnvelope) => {
        for (const m of 'mutations' in envelope ? envelope.mutations : [])
          if (m.type === 'upsert' && m.payload.source === 'slack' && m.payload.type === 'message')
            messages.push(m.payload.nativeKey);
      },
    };
    try {
      await runSlackSpec(t.db, t.spec('catalog'), o);
      setSlackSelection(
        t.db,
        t.account,
        ['CSEAM2', 'DSEAM3'].map((conversationId) => ({ conversationId, selected: true })),
        NOW,
      );
      const result = await runSlackSpec(t.db, t.spec('check'), o);
      expect(result.accountOutcomes).toBeUndefined();
      expect(result.yielded).toBeUndefined();
      expect(calls.filter((c) => c.startsWith('walk'))).toEqual(['walk DSEAM3,CSEAM2']);
      expect(calls).toContain('followed');
      expect(new Set(messages).size).toBe(5);
      for (const id of ['CSEAM2', 'DSEAM3']) {
        expect(slackConversation(t.db, t.account, id)?.reached_window).toBe(1);
        expect(slackConversation(t.db, t.account, id)?.walked_newest).not.toBeNull();
      }
      expect(slackConversation(t.db, t.account, 'CSEAM2')?.walked_newest).toBe(ts(20));
      readPoints.CSEAM2 = ts(20);
      readPoints[`CSEAM2:${ts(30)}`] = ts(29);
      await runSlackSpec(t.db, t.spec('check'), o);
      expect(slackConversation(t.db, t.account, 'CSEAM2')?.last_read).toBe(ts(20));
      const point = () =>
        t.db
          .prepare('SELECT last_read FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?')
          .get(t.account, 'CSEAM2', ts(30));
      expect(point()).toEqual({ last_read: ts(29) });
      delete readPoints[`CSEAM2:${ts(30)}`];
      await runSlackSpec(t.db, t.spec('check'), o);
      expect(point()).toEqual({ last_read: ts(29) });
    } finally {
      t.db.close();
    }
  });
});

/**
 * Driver behaviour that the Slack helper fixture tests covered before task 17.6 removed them (32f84be51), ported to the fake
 * workspace source: the walk's own marks, a refusal and its backoff, thread reads, the reply sweep, profile repair,
 * files and a walk that yields. Helper-only cases (a stalled or crashed helper process, its store lock and schema, the
 * files-fetch process, the pace across helper processes) have no counterpart on the browser path.
 */
describe('the check over the fake workspace source (ported from the Slack helper fixture tests, task 17.6)', () => {
  const HOUR = 3_600_000;
  const ts = (at: number, n = 100): string => `${Math.floor(at / 1000)}.${String(n).padStart(6, '0')}`;
  const CHANNEL = 'CPORT1',
    DM = 'DPORT1',
    ANA = 'U0002';
  /** #general with 5 top-level messages (the second has a reply) and a DM with Ana, as Slack holds them. */
  function workspace(): FakeSlackWorkspace {
    return {
      self: {
        team_id: TEAM,
        team_name: 'Acme',
        team_domain: 'acme',
        team_url: 'https://acme.slack.com/',
        enterprise_id: '',
        user_id: SELF,
        user_name: 'me',
      },
      conversations: [
        { id: CHANNEL, kind: 'channel', name: 'general' },
        { id: DM, kind: 'im', name: '', dmUser: ANA },
      ],
      messages: {
        [CHANNEL]: [
          { ts: ts(NOW - 80 * HOUR), user: ANA, text: 'Plan A' },
          { ts: ts(NOW - 40 * HOUR), user: ANA, text: 'Plan B' },
          { ts: ts(NOW - 39 * HOUR), user: SELF, text: 'Agreed on B', threadTs: ts(NOW - 40 * HOUR) },
          { ts: ts(NOW - 30 * HOUR), user: ANA, text: 'Plan C' },
          { ts: ts(NOW - 20 * HOUR), user: SELF, text: 'Plan D' },
          { ts: ts(NOW - 10 * HOUR), user: ANA, text: 'Plan E' },
        ],
        [DM]: [{ ts: ts(NOW - 5 * HOUR), user: ANA, text: 'Lunch?' }],
      },
      users: [fakeSlackUser(SELF, 'Me', TEAM), fakeSlackUser(ANA, 'Ana', TEAM)],
    };
  }
  function harness(remote: FakeSlackWorkspace = workspace()) {
    const t = setup();
    let clock = NOW;
    const { source, calls } = createFakeWorkspaceSource(remote);
    const walks: SlackWalkTarget[][] = [];
    const walk = source.walk.bind(source);
    source.walk = (targets, pace, o) => {
      walks.push(targets.map((target) => ({ ...target })));
      return walk(targets, pace, o);
    };
    const budget: { pages?: number | undefined; pageSize?: number | undefined } = {};
    const profiles: string[] = [];
    const run = (step: SlackSourceSpec['step'], extra: Partial<SlackSourceSpec> = {}) =>
      runSlackSpec(
        t.db,
        { ...t.spec(step), maxConversations: 10, ...extra },
        {
          signal: new AbortController().signal,
          region: 'US',
          filesRoot: t.filesRoot,
          now: () => clock,
          sleep: async () => undefined,
          workspaceSource: source,
          ...(budget.pages !== undefined ? { maxCommittedPages: budget.pages } : {}),
          ...(budget.pageSize !== undefined ? { pageSize: budget.pageSize } : {}),
          beforeAccept: async (envelope) => {
            if (envelope.type === 'batch')
              for (const m of envelope.mutations)
                if (m.type === 'upsert' && m.payload.source === 'slack' && m.payload.type === 'profile')
                  profiles.push(m.payload.userId);
          },
        },
      );
    const bodies = (conversation: string): string[] =>
      t.db
        .prepare('SELECT body FROM slack_messages WHERE conversation_id=? ORDER BY ts')
        .pluck()
        .all(conversation) as string[];
    const refusal = (id: string) => {
      const c = slackConversation(t.db, t.account, id)!;
      return { failed_at: c.failed_at, failure_code: c.failure_code, failure_count: c.failure_count };
    };
    const walked = (id: string): number => walks.filter((w) => w.some((target) => target.id === id)).length;
    return {
      ...t,
      remote,
      calls,
      walks,
      budget,
      profiles,
      run,
      bodies,
      refusal,
      walked,
      now: () => clock,
      tick: (ms: number) => {
        clock += ms;
      },
    };
  }
  /** The catalog read, then both conversations selected. */
  async function ready(remote?: FakeSlackWorkspace) {
    const h = harness(remote);
    await h.run('catalog');
    setSlackSelection(
      h.db,
      h.account,
      [CHANNEL, DM].map((conversationId) => ({ conversationId, selected: true })),
      NOW,
    );
    return h;
  }
  const searched = (calls: readonly string[], conversation: string): boolean =>
    calls.some((c) => c.startsWith('search') && c.includes(conversation));
  const repliesRead = (calls: readonly string[], key: string): boolean =>
    calls.some((c) => c.startsWith('replies') && c.includes(key));

  // Value: protects=a send imports the recent history of its one selected conversation only (messaging-polish D6);
  // fails_when=a scoped check walks another conversation or walks a conversation down to its window start;
  // why_new=SlackSourceSpec.conversations; seam=runSlackSpec
  it('a scoped check walks only the asked conversation, and only its recent history', async () => {
    const h = await ready();
    expect((await h.run('check', { conversations: [DM] })).accountOutcomes).toBeUndefined();
    // Still reading down to the window start: left to the ordinary check.
    expect(h.walks).toEqual([]);
    await h.run('check');
    h.walks.length = 0;
    h.tick(HOUR);
    h.remote.messages[DM]!.push({ ts: ts(h.now()), user: SELF, text: 'Sent from Brief' });
    h.remote.messages[CHANNEL]!.push({ ts: ts(h.now(), 200), user: ANA, text: 'Plan F' });
    await h.run('check', { conversations: [DM] });
    expect(h.walks.map((walk) => walk.map((target) => target.id))).toEqual([[DM]]);
    expect(h.bodies(DM)).toContain('Sent from Brief');
    expect(h.bodies(CHANNEL)).not.toContain('Plan F');
  });

  // Ported from "walks and imports the conversations behind a refused one, succeeds, and lets the first import finish
  // once it is set aside" (679d62a89).
  it('walks the conversations behind a refused one, succeeds, and ends the first import once it is set aside', async () => {
    const h = await ready();
    h.remote.refused = { [DM]: 'restricted_action' };
    const first = await h.run('check');
    expect(first.accountOutcomes).toBeUndefined();
    expect(h.walks[0]!.map((w) => w.id)).toEqual([DM, CHANNEL]);
    expect(h.bodies(DM)).toEqual([]);
    expect(h.bodies(CHANNEL)).toContain('Plan E');
    expect(slackConversation(h.db, h.account, CHANNEL)?.reached_window).toBe(1);
    expect(h.refusal(DM)).toEqual({ failed_at: NOW, failure_code: 'restricted_action', failure_count: 1 });
    expect(slackConversation(h.db, h.account, DM)).toMatchObject({ reached_window: 0, walked_oldest: null });
    expect(slackAccount(h.db, h.account)?.last_success_at).toBe(NOW);
    expect(first.firstImportDone).toBe(false);
    for (const [after, n] of [
      [HOUR, 2],
      [2 * HOUR, 3],
    ] as const) {
      h.tick(after);
      expect((await h.run('check')).accountOutcomes).toBeUndefined();
      expect(h.refusal(DM).failure_count).toBe(n);
    }
    // Refused SLACK_REFUSED_SET_ASIDE times in a row: set aside, and the first import is over.
    expect(slackFirstImportDone(h.db, h.account)).toBe(true);
  });

  // Ported from "waits out a doubling backoff, then walks it again, and a finished walk clears the refusal".
  it('waits out a doubling backoff, then walks it again, and a finished walk clears the refusal', async () => {
    const h = await ready();
    h.remote.refused = { [DM]: 'team_access_not_granted' };
    await h.run('check');
    expect(h.refusal(DM)).toEqual({ failed_at: NOW, failure_code: 'team_access_not_granted', failure_count: 1 });
    expect(h.walked(DM)).toBe(1);
    h.tick(HOUR - 60_000);
    await h.run('check');
    expect(h.walked(DM)).toBe(1);
    h.tick(60_000);
    await h.run('check');
    expect(h.walked(DM)).toBe(2);
    expect(h.refusal(DM)).toMatchObject({ failure_count: 2, failed_at: h.now() });
    h.tick(2 * HOUR - 60_000);
    await h.run('check');
    expect(h.walked(DM)).toBe(2);
    h.remote.refused = {};
    h.tick(60_000);
    await h.run('check');
    expect(h.walked(DM)).toBe(3);
    expect(h.bodies(DM)).toEqual(['Lunch?']);
    expect(h.refusal(DM)).toEqual({ failed_at: null, failure_code: null, failure_count: null });
    expect(slackConversation(h.db, h.account, DM)?.reached_window).toBe(1);
  });

  // Ported from "a thread refused inside the walk: the conversation finishes, the thread is set aside and read once
  // Slack allows it".
  it('a thread refused inside the walk is set aside, the check succeeds, and its replies come after its backoff', async () => {
    const h = await ready();
    const parent = ts(NOW - 40 * HOUR);
    h.remote.refusedThreads = { [`${CHANNEL}:${parent}`]: 'ekm_access_denied' };
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(slackConversation(h.db, h.account, CHANNEL)?.reached_window).toBe(1);
    expect(h.bodies(CHANNEL)).not.toContain('Agreed on B');
    const row = () =>
      h.db
        .prepare(
          'SELECT failed_at,failure_code,failure_count FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?',
        )
        .get(h.account, CHANNEL, parent);
    expect(row()).toEqual({ failed_at: NOW, failure_code: 'ekm_access_denied', failure_count: 1 });
    // Within its backoff the thread is not asked again.
    h.tick(SLACK_THREAD_CHECK_MS);
    await h.run('check');
    expect(repliesRead(h.calls, parent)).toBe(false);
    // After it, Slack lets Brief read it: the reply arrives and the refusal is gone.
    h.remote.refusedThreads = {};
    h.tick(HOUR);
    await h.run('check');
    expect(repliesRead(h.calls, parent)).toBe(true);
    expect(h.bodies(CHANNEL)).toContain('Agreed on B');
    expect(row()).toEqual({ failed_at: null, failure_code: null, failure_count: null });
  });

  // Ported from "a walk cut short keeps the conversations it finished and the pages it committed; the next walk
  // continues below them".
  it('a walk cut short keeps what it finished and read; the next walk continues below its own oldest point', async () => {
    const h = await ready();
    h.remote.cut = { conversation: CHANNEL, messages: 2, error: new SlackError('slack-offline') };
    const first = await h.run('check');
    expect(first.accountOutcomes?.[0]).toMatchObject({ state: 'failed', errorCode: 'slack-offline' });
    expect(slackConversation(h.db, h.account, DM)?.reached_window).toBe(1);
    // The 2 newest messages of #general were read and imported; the walk's own oldest point is the second of them.
    expect(h.bodies(CHANNEL)).toEqual(['Plan D', 'Plan E']);
    expect(slackConversation(h.db, h.account, CHANNEL)).toMatchObject({
      reached_window: 0,
      walked_oldest: ts(NOW - 20 * HOUR),
    });
    delete h.remote.cut;
    h.tick(30_000);
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(h.walks[1]!.find((w) => w.id === CHANNEL)?.until).toBe(ts(NOW - 20 * HOUR));
    expect(slackConversation(h.db, h.account, CHANNEL)?.reached_window).toBe(1);
    expect(h.bodies(CHANNEL)).toEqual(['Plan A', 'Plan B', 'Agreed on B', 'Plan C', 'Plan D', 'Plan E']);
  });

  // Ported from "a finished walk whose import yields is imported by the next check, not walked again" (the walk's own
  // marks, saved before the import).
  it('a finished walk whose import yields is imported by the next check, not walked again', async () => {
    const h = await ready();
    setSlackSelection(h.db, h.account, [{ conversationId: DM, selected: false }], NOW);
    h.budget.pages = 1;
    h.budget.pageSize = 2;
    expect((await h.run('check')).yielded).toBe(true);
    expect(h.walks).toHaveLength(1);
    const lower = `${Math.floor(slackAccount(h.db, h.account)!.lower_bound! / 1000)}.000000`;
    expect(h.bodies(CHANNEL).length).toBeLessThan(6);
    expect(slackConversation(h.db, h.account, CHANNEL)).toMatchObject({
      reached_window: 0,
      walked_oldest: lower,
      import_since: lower,
    });
    h.budget.pages = undefined;
    h.tick(30_000);
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(h.walks).toHaveLength(1);
    expect(h.bodies(CHANNEL)).toHaveLength(6);
    expect(slackConversation(h.db, h.account, CHANNEL)).toMatchObject({ reached_window: 1, import_since: null });
  });

  // Value: protects=a send does not wait for a whole Slack check; fails_when=a yield asked for during the first read
  // of a check is seen only inside the conversation walk, so the steps between run to their end first; why_new=a real send
  // waited 45 s behind 1 check (2026-12-15); seam=runStep with the yield request of the work queue
  it('gives way at the next step when a yield is asked for during the first read of a check', async () => {
    const h = await ready();
    h.remote.onCounts = () => requestSlackReadYield(h.account);
    expect((await h.run('check')).yielded).toBe(true);
    expect(h.walks).toHaveLength(0);
    delete h.remote.onCounts;
    h.tick(30_000);
    expect((await h.run('check')).yielded).toBeUndefined();
    expect(h.walks).toHaveLength(1);
    expect(slackConversation(h.db, h.account, CHANNEL)?.reached_window).toBe(1);
  });

  // Ported from the yield of the sync helper: a walk that yields at a page boundary keeps what it finished.
  it('a walk that yields keeps the conversations it finished, and the next check walks the rest', async () => {
    const h = await ready();
    h.remote.yieldAfter = 1;
    expect((await h.run('check')).yielded).toBe(true);
    expect(slackConversation(h.db, h.account, DM)?.reached_window).toBe(1);
    expect(slackConversation(h.db, h.account, CHANNEL)?.reached_window).toBe(0);
    delete h.remote.yieldAfter;
    h.tick(30_000);
    expect((await h.run('check')).yielded).toBeUndefined();
    expect(h.walks[1]!.map((w) => w.id)).toEqual([CHANNEL]);
    expect(slackConversation(h.db, h.account, CHANNEL)?.reached_window).toBe(1);
  });

  // Ported from "brings a late reply in an old thread nobody follows through the sweep" (458d7c8a6).
  it('brings a late reply in an old thread nobody follows through the sweep, and moves the sweep mark after it', async () => {
    const h = await ready();
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    // A reply to Plan A (80 hours old, older than a catch-up's 48-hour overlap) arrives later: no walk meets its parent.
    h.tick(SLACK_SWEEP_EVERY_MS + 60_000);
    const parent = ts(NOW - 80 * HOUR);
    const reply = ts(h.now() - 60_000);
    h.remote.messages[CHANNEL]!.push({ ts: reply, user: ANA, text: 'Late reply to A', threadTs: parent });
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(searched(h.calls, CHANNEL)).toBe(true);
    expect(repliesRead(h.calls, `${CHANNEL}:${parent}`)).toBe(true);
    expect(h.bodies(CHANNEL)).toContain('Late reply to A');
    expect(slackConversation(h.db, h.account, CHANNEL)?.swept_through).toBe(reply);
  });

  // Ported from "a refused swept thread holds the mark twice, is let go at the third refusal, and is still read once
  // Slack allows it".
  it('a thread Slack refuses in the sweep holds the sweep mark, and its reply comes once Slack allows it', async () => {
    const h = await ready();
    await h.run('check');
    h.tick(SLACK_SWEEP_EVERY_MS + 60_000);
    const parent = ts(NOW - 80 * HOUR);
    const reply = ts(h.now() - 60_000);
    h.remote.messages[CHANNEL]!.push({ ts: reply, user: ANA, text: 'Late reply to A', threadTs: parent });
    h.remote.refusedThreads = { [`${CHANNEL}:${parent}`]: 'restricted_action' };
    const before = slackConversation(h.db, h.account, CHANNEL)?.swept_through;
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(h.bodies(CHANNEL)).not.toContain('Late reply to A');
    expect(slackConversation(h.db, h.account, CHANNEL)?.swept_through).toBe(before);
    h.remote.refusedThreads = {};
    h.tick(HOUR + SLACK_SWEEP_EVERY_MS);
    await h.run('check');
    expect(h.bodies(CHANNEL)).toContain('Late reply to A');
  });

  // Ported from "profile repair runs only when naming evidence can have changed" (stop-unchanged-source-rewrites D5).
  it('a settled check re-delivers no profile; a changed profile that a walk brings is delivered again', async () => {
    const h = await ready();
    await h.run('check');
    h.tick(30_000);
    await h.run('check');
    h.profiles.length = 0;
    h.tick(30_000);
    expect((await h.run('check')).accountOutcomes).toBeUndefined();
    expect(h.profiles).toEqual([]);
    // Ana renames herself and writes again: the walk brings her new profile, so her DM's profiles are due.
    h.remote.users = [fakeSlackUser(SELF, 'Me', TEAM), fakeSlackUser(ANA, 'Ana Lima', TEAM)];
    h.remote.messages[DM]!.push({ ts: ts(h.now() - 1_000), user: ANA, text: 'Still on?' });
    h.tick(30_000);
    await h.run('check');
    expect(h.profiles).toContain(ANA);
  });

  // Ported from "downloads small files regardless of age and reports a file Slack no longer serves".
  it('downloads a file through the source and reports a file Slack no longer serves as unavailable', async () => {
    const remote = workspace();
    remote.files = {
      [`${CHANNEL}:${ts(NOW - 10 * HOUR)}`]: [
        { id: 'FPORT1', name: 'notes.txt', size: 5, bytes: 'notes' },
        { id: 'FPORT2', name: 'gone.txt', size: 4 },
      ],
    };
    const h = await ready(remote);
    await h.run('check');
    await h.run('files');
    const state = (key: string): string =>
      h.db
        .prepare(
          'SELECT d.state FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.attachment_key=?',
        )
        .pluck()
        .get(key) as string;
    expect(state('FPORT1')).toBe('downloaded');
    expect(state('FPORT2')).toBe('unavailable');
    expect(h.calls).toEqual(expect.arrayContaining(['download FPORT1', 'download FPORT2']));
  });
});

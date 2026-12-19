/**
 * Slack in the item resilience suite (make-source-imports-resilient 9.2, D7, D8, D13). The real driver
 * (`runSlackSpec`), the browser workspace source and the real connector read the fixture Slack web client in a test
 * Chromium, and the real ingestion commits to a database in memory.
 *
 * The workspace is the fixture's Acme: the DM D1001 (2 messages) is walked first, then the channel C1001 (4 messages,
 * 1 of them a thread reply), then the empty Slackbot DM. The faults:
 *
 * - `bad-item`, `item-returns`: 1 message of C1001 has a file with no id. It is set aside as 1 `message` in the shared
 *   table. The message is due again when its own wait ends: the next check then reads its conversation at the
 *   message's timestamp. A later walk of the conversation that reaches the message restores it too.
 * - `dead-item`: the history of D1001 answers 503 for ever. Slack has no read of 1 message: the smallest read that can
 *   fail to answer is the history of 1 conversation, so 1 `conversation` is set aside, in Slack's own columns (D8).
 * - `dead-container`: the history of D1001 repeats its cursor. Its first page is read and kept, and the conversation
 *   is set aside in Slack's own columns. A conversation waits out its own backoff before the next walk.
 * - `bad-page`: the history of C1001 has another form. The account stops, and D1001, walked before it, stays imported.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../../db';
import { activateSlack } from '../../db/slack/slackAccounts';
import { markSlackConversationRefused, setSlackSelection, slackConversation } from '../../db/slack/slackConversations';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  useBrowserFixture,
} from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
  type ResilienceSetup,
} from '../../index/testing/sourceItemResilience';
import { runSlackSpec, type SlackSourceSpec } from '../../main/slackSourceDriver';
import { SlackHeldWorkspace } from './held-workspace';
import { createSlackBrowserWorkspaceSource } from './browser/workspaceSource';
import {
  addSlackConversation,
  createSlackWebFixture,
  fixtureTs,
  type SlackHistoryFault,
  type SlackWebFixture,
} from './browser/__fixtures__/slackWeb';
import { sourceSetAsideList } from '../../db/source/sourceSetAsideReads';

const browser = useBrowserFixture();

/** The records of a clean first check: 6 messages and the 2 profiles of the people in them. */
const ALL = 8;

interface SlackSetupOptions {
  /** The message of C1001 (by its index in the fixture) whose file has no id. */
  badMessage?: number;
  /** More messages whose file has no id, by conversation and index in the fixture. */
  badMessages?: Array<[string, number]>;
  /** More chosen channels, each with 1 message. */
  extraChannels?: string[];
  /** History faults by conversation. */
  history?: Record<string, SlackHistoryFault>;
  /** The most conversations that 1 check walks. */
  maxConversations?: number;
}

/** 1 Slack workspace on the fixture pages, with its catalog read and C1001 and D1001 chosen. */
async function slackSetup(
  clock: ResilienceClock,
  o: SlackSetupOptions = {},
): Promise<ResilienceSetup & { fixture: SlackWebFixture; badTs: string | null }> {
  const fixture = createSlackWebFixture({
    teams: () => [{ team: 'T0001', user: 'U0001', name: 'Acme' }],
    now: clock.now(),
    emojiOrigin: () => browser.origins('slack').app.emoji!,
  });
  browser.serve(fixture.route);
  const page = await browser.newPage();
  const db = open(':memory:');
  const workDir = mkdtempSync(join(tmpdir(), 'brief-slack-resilience-'));
  const a = activateSlack(db, {
    teamId: 'T0001',
    userId: 'U0001',
    teamName: 'Acme',
    teamUrl: 'https://acme.slack.com/',
    enterpriseId: null,
    windowDays: 30,
    now: clock.now(),
  });
  const held = new SlackHeldWorkspace();
  const spec = (step: SlackSourceSpec['step']): SlackSourceSpec => ({
    kind: 'slack',
    sourceAccount: { id: a.id, key: a.key, generation: a.generation },
    storeDir: join(workDir, 'work'),
    storeEpoch: a.storeEpoch,
    step,
    ...(o.maxConversations !== undefined ? { maxConversations: o.maxConversations } : {}),
    browser: { endpoint: '', account: { provider: 'slack', accountKey: a.key }, origins: browser.origins('slack') },
  });
  const signal = new AbortController().signal;
  const step = (name: SlackSourceSpec['step']) =>
    runSlackSpec(db, spec(name), {
      signal,
      region: 'US',
      filesRoot: join(workDir, 'files'),
      now: clock.now,
      sleep: async () => undefined,
      workspaceSource: createSlackBrowserWorkspaceSource(page, {
        origins: browser.origins('slack'),
        pacer: { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined },
        signal,
        team: 'T0001',
        user: 'U0001',
        held,
        now: clock.now,
        sleep: async () => undefined,
      }),
    });
  for (const id of o.extraChannels ?? [])
    addSlackConversation(fixture.workspace('T0001'), {
      conversation: { id, name: id.toLowerCase(), kind: 'channel', member: true },
      messages: [{ ts: fixtureTs(clock.now(), 3_600_000), user: 'U0002', text: `Note in ${id}` }],
    });
  await step('catalog');
  setSlackSelection(
    db,
    a.id,
    ['C1001', 'D1001', ...(o.extraChannels ?? [])].map((conversationId) => ({ conversationId, selected: true })),
    clock.now(),
  );
  const badTs = o.badMessage === undefined ? null : fixture.workspace('T0001').messages.get('C1001')![o.badMessage]!.ts;
  if (badTs !== null) fixture.setMessageFault('T0001', 'C1001', badTs, 'file-without-id');
  for (const [conversation, index] of o.badMessages ?? [])
    fixture.setMessageFault(
      'T0001',
      conversation,
      fixture.workspace('T0001').messages.get(conversation)![index]!.ts,
      'file-without-id',
    );
  for (const [conversation, fault] of Object.entries(o.history ?? {}))
    fixture.setHistoryFault('T0001', conversation, fault);
  const browserAccount = { db, source: 'slack' as const, accountId: a.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    badTs,
    db,
    accountId: a.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    // A check that records a failed outcome is a failed run, as the sync runtime reads it.
    run: () =>
      resilienceRun(async () => {
        const result = await step('check');
        const failed = result.accountOutcomes?.find((x) => x.state === 'failed');
        if (failed) throw Object.assign(new Error(failed.errorCode), { code: failed.errorCode });
        return result;
      }, browserAccount),
    heal: () => {
      if (badTs !== null) fixture.setMessageFault('T0001', 'C1001', badTs, null);
    },
    close: () => {
      db.close();
      rmSync(workDir, { recursive: true, force: true });
      void page.close().catch(() => undefined);
    },
    expected: { stored: ALL - 1, kind: 'message' },
  };
}

/** The message of C1001 whose fault the item faults use: "Thanks", a top-level message of the user. */
const BAD = 1;

const FAULTS: Record<ResilienceFault, SlackSetupOptions> = {
  'bad-item': { badMessage: BAD },
  'item-returns': { badMessage: BAD },
  'dead-item': { history: { D1001: 'server-error' } },
  'dead-container': { history: { D1001: 'repeated-cursor' } },
  'bad-page': { history: { C1001: 'malformed' } },
};

sourceItemResilienceSuite({
  source: 'slack',
  containers: true,
  optional: {
    // The message's file never gets an id: the due read of it sets it aside again.
    'item-still-fails': { setup: (clock) => slackSetup(clock, { badMessage: BAD }) },
    'held-refresh-fails': {
      none: 'a later walk reads only the messages after its mark: no held message is read again by a walk',
    },
  },
  async setup(fault, clock) {
    const s = await slackSetup(clock, FAULTS[fault]);
    switch (fault) {
      case 'dead-item':
        // D1001 gives nothing: its 2 messages are missing.
        return { ...s, expected: { stored: ALL - 2, kind: 'conversation' } };
      case 'dead-container':
        // D1001's first page is read before its cursor repeats: every record is stored.
        return { ...s, expected: { stored: ALL, kind: 'conversation', containerKind: 'conversation' } };
      case 'bad-page':
        // D1001, walked before C1001, is imported with the profiles of its 2 people.
        return { ...s, expected: { stored: 4, kind: 'message' } };
      default:
        return s;
    }
  },
});

describe('Slack conversation faults (make-source-imports-resilient 9.2)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };
  const refusal = (s: ResilienceSetup, id: string) => {
    const row = slackConversation(s.db, s.accountId, id)!;
    return { code: row.failure_code, count: row.failure_count };
  };

  it('sets aside a conversation whose history answers 503 in its own columns, and walks the next one', async () => {
    const s = await slackSetup(clock, { history: { D1001: 'server-error' } });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(refusal(s, 'D1001')).toEqual({ code: 'slack-conversation-unavailable', count: 1 });
      expect(slackConversation(s.db, s.accountId, 'C1001')!.reached_window).toBe(1);
    } finally {
      s.close?.();
    }
  });

  it('sets aside a conversation whose history repeats its cursor', async () => {
    const s = await slackSetup(clock, { history: { D1001: 'repeated-cursor' } });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(refusal(s, 'D1001')).toEqual({ code: 'slack-conversation-unreadable', count: 1 });
    } finally {
      s.close?.();
    }
  });

  it('stops the source for a history answer of another form, and keeps the conversations walked before it', async () => {
    const s = await slackSetup(clock, { history: { C1001: 'malformed' } });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(slackConversation(s.db, s.accountId, 'D1001')!.reached_window).toBe(1);
      expect(slackConversation(s.db, s.accountId, 'C1001')!.reached_window).toBe(0);
    } finally {
      s.close?.();
    }
  });

  it('ends the check as Slack offline after 5 conversations in a row with no answer, and sets none aside', async () => {
    const extra = ['C9001', 'C9002'];
    const s = await slackSetup(clock, {
      extraChannels: extra,
      history: Object.fromEntries(['D1001', 'C1001', 'D1002', ...extra].map((id) => [id, 'server-error' as const])),
    });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'slack-offline' });
      expect(sourceSetAsideList(s.db, s.accountId, 'slack')).toEqual([]);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most messages of a check have another form, and sets none of the last page aside', async () => {
    const s = await slackSetup(clock, {
      badMessages: [
        ['D1001', 0],
        ['D1001', 1],
        ['C1001', 0],
        ['C1001', 1],
      ],
    });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      // D1001 was walked whole before the page of C1001 stopped the check: its 2 messages stay set aside, as the pages
      // that a source committed before a stop keep theirs (review M4). Nothing of C1001's page is set aside.
      expect(sourceSetAsideList(s.db, s.accountId, 'slack').map((entry) => entry.kind)).toEqual(['message', 'message']);
    } finally {
      s.close?.();
    }
  });

  // Value: protects=a bad message of a conversation that a check walked whole before a stop is not lost; fails_when=
  // the stop saves the conversation's walk mark past the message and imports it with no set-aside entry, so no later
  // walk reads it; why_new=review M4; seam=importWalk
  it('keeps the bad message of a conversation walked before a stop of the account in the set-aside list', async () => {
    const s = await slackSetup(clock, { badMessages: [['D1001', 0]], history: { C1001: 'malformed' } });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(slackConversation(s.db, s.accountId, 'D1001')!.reached_window).toBe(1);
      expect(sourceSetAsideList(s.db, s.accountId, 'slack').map((entry) => entry.kind)).toEqual(['message']);
    } finally {
      s.close?.();
    }
  });

  // Value: protects=a few odd conversations among many do not stop the account; fails_when=the tally counts each
  // conversation only when its walk starts, so 4 odd conversations walked first read as a changed page; why_new=review
  // M1; seam=SlackWorkspaceSource.walk
  it('keeps the account going when 4 of 49 conversations repeat their cursor', async () => {
    const extra = Array.from({ length: 46 }, (_, i) => `C9${String(i + 1).padStart(3, '0')}`);
    const s = await slackSetup(clock, {
      extraChannels: extra,
      maxConversations: 60,
      // The walk reads D1001 first, then the channels by id: the 4 odd conversations are the first 4 of the walk.
      history: Object.fromEntries(['D1001', 'C9001', 'C9002', 'C9003'].map((id) => [id, 'repeated-cursor' as const])),
    });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(sourceSetAsideList(s.db, s.accountId, 'slack').map((entry) => entry.kind)).toEqual(
        Array(4).fill('conversation'),
      );
    } finally {
      s.close?.();
    }
  }, 60_000);

  // Value: protects=a message with no id that Slack gives again keeps 1 row; fails_when=its key names the page cursor
  // and its place, which change as new messages arrive, so each check adds a row; why_new=review S5;
  // seam=SlackWorkspaceSource.walk
  it('gives a message with no timestamp the same set-aside key at each walk', async () => {
    const keys = async (newer: boolean): Promise<string[]> => {
      const s = await slackSetup(clock);
      try {
        const messages = s.fixture.workspace('T0001').messages.get('C1001')!;
        s.fixture.setMessageFault('T0001', 'C1001', messages[BAD]!.ts, 'no-ts');
        // A newer message moves the message to another place of the history page.
        if (newer) messages.unshift({ ts: fixtureTs(clock.now(), 60_000), user: 'U0002', text: 'Newer' });
        await s.run();
        return s.db
          .prepare("SELECT item_key FROM source_set_aside_items WHERE account_id=? AND item_key LIKE 'page:%'")
          .pluck()
          .all(s.accountId) as string[];
      } finally {
        s.close?.();
      }
    };
    const first = await keys(false);
    expect(first).toHaveLength(1);
    expect(await keys(true)).toEqual(first);
  });

  // Value: protects=a due message whose conversation waits out a refusal keeps its turn; fails_when=the retry takes
  // every due message, which moves its next try, also for a message that it cannot read in this check; why_new=review
  // S6; seam=retrySlackSetAside
  it('does not take a due message whose conversation waits out a refusal', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await slackSetup(later, { badMessage: BAD });
    const nextTry = () =>
      s.db
        .prepare("SELECT next_try_at FROM source_set_aside_items WHERE account_id=? AND kind='message'")
        .pluck()
        .get(s.accountId) as number;
    try {
      await s.run();
      const before = nextTry();
      time += SET_ASIDE_MAX_WAIT_MS + 1;
      markSlackConversationRefused(s.db, s.accountId, 'C1001', 'slack-conversation-unavailable', time);
      await s.run();
      expect(nextTry()).toBe(before);
    } finally {
      s.close?.();
    }
  });

  it('reads a set-aside message again only when its wait ends', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await slackSetup(later, { badMessage: BAD });
    const reads = () =>
      s.fixture.apiCalls().filter((c) => c.method === 'conversations.history' && c.latest === s.badTs).length;
    try {
      await s.run();
      time += 60_000;
      await s.run();
      expect(reads()).toBe(0);
      time += SET_ASIDE_MAX_WAIT_MS;
      await s.run();
      expect(reads()).toBe(1);
    } finally {
      s.close?.();
    }
  });
});

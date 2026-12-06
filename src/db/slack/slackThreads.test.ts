/**
 * The marks behind late replies in old Slack threads (D122, migration 057):
 * when the followed-threads view is due, which threads to read again, which
 * conversations a check sweeps, and which swept replies Brief does not hold.
 * Injected clock throughout.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { catalogEntry, party, slackHarness, slackMessage, type SlackHarness } from '../testing/slack';
import { markSlackRead } from './slackAccounts';
import { markSlackConversationRefused, setSlackSelection, slackRefusalBackoffMs } from './slackConversations';
import {
  applyFollowedThreads,
  applySlackSweep,
  followedThreadsToFetch,
  holdSlackSweep,
  markSlackThreadCheck,
  slackRefusedThreadsToRetry,
  markSlackThreadsFetched,
  markSlackThreadsRefused,
  planSlackThreadReads,
  slackConversationsToSweep,
  slackFollowedThreadsUnread,
  slackThreadCheckDue,
  slackThreadRefusals,
  slackThreadsUntil,
  slackThreadViewFailedRecently,
  sweptThreadsToFetch,
  unreadFollowedThreads,
  SLACK_SWEEP_EVERY_MS,
  SLACK_SWEEP_LAG_MS,
  SLACK_THREAD_CHECK_MS,
  type SlackThreadFetch,
} from './slackThreads';

const NOW = Date.UTC(2026, 8, 20);
/** Slack ts `s` seconds after an anchor well inside the window. */
const T = (s: number): string => `${1758000000 + s}.000100`;
const LOWER = '1700000000.000000';
const tsOf = (ms: number): string => `${Math.floor(ms / 1000)}.000000`;
let h: SlackHarness | null = null;
afterEach(() => {
  h?.db.close();
  h = null;
});

function setup(): SlackHarness {
  h = slackHarness([
    catalogEntry('C1', 'channel'),
    catalogEntry('C2', 'channel'),
    catalogEntry('C3', 'channel'),
    catalogEntry('CX', 'channel'),
    catalogEntry('D1', 'im'),
  ]);
  // The DM is selected by default; leave it out so each test names every selected conversation.
  setSlackSelection(
    h.db,
    h.account,
    [
      ...['C1', 'C2', 'C3'].map((id) => ({ conversationId: id, selected: true })),
      { conversationId: 'D1', selected: false },
    ],
    NOW,
  );
  return h;
}
const followed = (conversationId: string, threadTs: string, latestReply: string, lastRead: string | null = null) => ({
  conversationId,
  threadTs,
  latestReply,
  lastRead,
  subscribed: true,
});

describe('the followed-threads view', () => {
  it('is due at once, then every five minutes; its stop mark moves only after a complete read', () => {
    const t = setup();
    expect(slackThreadCheckDue(t.db, t.account, NOW)).toBe(true);
    applyFollowedThreads(t.db, t.account, [followed('C1', T(0), T(50))], { newest: T(50), reached: false }, NOW);
    // Cut short at its page cap: the next read pages as far again.
    expect(slackThreadsUntil(t.db, t.account)).toBeNull();
    expect(slackThreadCheckDue(t.db, t.account, NOW + SLACK_THREAD_CHECK_MS - 1)).toBe(false);
    expect(slackThreadCheckDue(t.db, t.account, NOW + SLACK_THREAD_CHECK_MS)).toBe(true);
    applyFollowedThreads(t.db, t.account, [], { newest: T(50), reached: true }, NOW + SLACK_THREAD_CHECK_MS);
    expect(slackThreadsUntil(t.db, t.account)).toBe(T(50));
    // A read that saw nothing newer keeps the mark; a failed read waits for the next cadence.
    applyFollowedThreads(t.db, t.account, [], { newest: '', reached: true }, NOW + 2 * SLACK_THREAD_CHECK_MS);
    expect(slackThreadsUntil(t.db, t.account)).toBe(T(50));
    markSlackThreadCheck(t.db, t.account, NOW + 3 * SLACK_THREAD_CHECK_MS);
    expect(slackThreadCheckDue(t.db, t.account, NOW + 3 * SLACK_THREAD_CHECK_MS + 1)).toBe(false);
  });

  // Value: protects=a view that failed is not re-read by Slack's thread unreads before the cadence, and a read that succeeds ends the failure; fails_when=markSlackThreadCheck does not stamp threads_failed_at, the cool-down is not SLACK_THREAD_CHECK_MS, or a successful read leaves the failure; why_new=migration 060 adds the mark (pass-2 review of add-slack-source); seam=none
  it('remembers a failed read for the cadence, and forgets it once a read succeeds', () => {
    const t = setup();
    expect(slackThreadViewFailedRecently(t.db, t.account, NOW)).toBe(false);
    markSlackThreadCheck(t.db, t.account, NOW);
    expect(slackThreadViewFailedRecently(t.db, t.account, NOW + SLACK_THREAD_CHECK_MS - 1)).toBe(true);
    expect(slackThreadViewFailedRecently(t.db, t.account, NOW + SLACK_THREAD_CHECK_MS)).toBe(false);
    applyFollowedThreads(t.db, t.account, [], { newest: '', reached: true }, NOW + 1);
    expect(slackThreadViewFailedRecently(t.db, t.account, NOW + 2)).toBe(false);
    expect(
      t.db.prepare('SELECT threads_failed_at FROM slack_accounts WHERE account_id=?').pluck().get(t.account),
    ).toBeNull();
  });

  // Value: protects=the replies D122 promises within a check are told apart from replies the user already read in Slack; fails_when=a reply past the read point, a thread with no read point or one in a conversation Slack counts unread is not unread, or a read one is; why_new=the read planner needs it (pass-2 review of add-slack-source); seam=none
  it('tells unread followed threads from read ones', () => {
    const t = setup();
    applyFollowedThreads(
      t.db,
      t.account,
      [
        followed('C1', T(0), T(50), T(40)),
        followed('C2', T(1), T(60), T(60)),
        followed('C3', T(2), T(70)),
        followed('C1', T(3), T(80), T(80)),
      ],
      { newest: T(80), reached: true },
      NOW,
    );
    const plan = followedThreadsToFetch(t.db, t.account, LOWER, Infinity);
    expect(plan).toHaveLength(4);
    const ids = (xs: SlackThreadFetch[]): string[] => xs.map((x) => `${x.conversationId}@${x.threadTs}`).sort();
    expect(ids(unreadFollowedThreads(t.db, t.account, plan, new Set()))).toEqual([`C1@${T(0)}`, `C3@${T(2)}`]);
    // Slack counts unread followed-thread replies in C2: its threads count as unread whatever their stored read point.
    expect(ids(unreadFollowedThreads(t.db, t.account, plan, new Set(['C2'])))).toEqual([
      `C1@${T(0)}`,
      `C2@${T(1)}`,
      `C3@${T(2)}`,
    ]);
  });

  it("keeps each thread's follow state and read point, which the Inbox reads", () => {
    const t = setup();
    applyFollowedThreads(t.db, t.account, [followed('C1', T(0), T(50), T(40))], { newest: T(50), reached: true }, NOW);
    expect(
      t.db.prepare('SELECT subscribed,last_read,latest_reply FROM slack_threads WHERE conversation_id=?').get('C1'),
    ).toEqual({ subscribed: 1, last_read: T(40), latest_reply: T(50) });
    // An older listing never moves a thread's newest reply back.
    applyFollowedThreads(
      t.db,
      t.account,
      [followed('C1', T(0), T(30), T(50))],
      { newest: T(30), reached: true },
      NOW + 1,
    );
    expect(t.db.prepare('SELECT last_read,latest_reply FROM slack_threads WHERE conversation_id=?').get('C1')).toEqual({
      last_read: T(50),
      latest_reply: T(50),
    });
  });

  it('reads again only threads of selected conversations whose newest reply passed what Brief holds', () => {
    const t = setup();
    // C1's thread: Brief imported the parent and a reply at T(20); Slack's newest reply is T(50).
    t.send([
      slackMessage({ conversation: 'C1', ts: T(0), from: party('U1ANA'), threadTs: T(0), replyCount: 2 }),
      slackMessage({ conversation: 'C1', ts: T(20), from: party('U2DEV'), threadTs: T(0) }),
    ]);
    // C2's thread: everything imported. C3's: nothing imported, its parent far before the window. CX: not selected.
    t.send([
      slackMessage({ conversation: 'C2', ts: T(5), from: party('U1ANA'), threadTs: T(5) }),
      slackMessage({ conversation: 'C2', ts: T(60), from: party('U2DEV'), threadTs: T(5) }),
    ]);
    applyFollowedThreads(
      t.db,
      t.account,
      [
        followed('C1', T(0), T(50)),
        followed('C2', T(5), T(60)),
        followed('C3', '1500000000.000100', T(70)),
        followed('CX', T(1), T(80)),
        followed('C1', '1600000000.000100', '1650000000.000100'),
      ],
      { newest: T(80), reached: true },
      NOW,
    );
    const plan = followedThreadsToFetch(t.db, t.account, LOWER, 20);
    expect(plan).toEqual([
      { conversationId: 'C3', threadTs: '1500000000.000100', since: LOWER, through: T(70) },
      { conversationId: 'C1', threadTs: T(0), since: T(20), through: T(50) },
    ]);
    expect(followedThreadsToFetch(t.db, t.account, LOWER, 1)).toHaveLength(1);
    markSlackThreadsFetched(t.db, t.account, plan);
    expect(followedThreadsToFetch(t.db, t.account, LOWER, 20)).toEqual([]);
    // A newer reply later: read again from the last one asked for.
    applyFollowedThreads(
      t.db,
      t.account,
      [followed('C1', T(0), T(90))],
      { newest: T(90), reached: true },
      NOW + SLACK_THREAD_CHECK_MS,
    );
    expect(followedThreadsToFetch(t.db, t.account, LOWER, 20)).toEqual([
      { conversationId: 'C1', threadTs: T(0), since: T(50), through: T(90) },
    ]);
  });
});

describe("Slack's own thread unreads", () => {
  it('read the view at once only for a followed thread of a selected conversation', () => {
    const t = setup();
    const unread = (hasUnreads: boolean, channels: Array<[string, number, number]>) =>
      slackFollowedThreadsUnread(t.db, t.account, {
        hasUnreads,
        channels: channels.map(([conversationId, u, m]) => ({ conversationId, unread: u, mentions: m })),
      });
    expect(slackFollowedThreadsUnread(t.db, t.account, null)).toBe(false);
    expect(unread(false, [])).toBe(false);
    // Per conversation when Slack says where: selected C1 yes, unselected CX or the deselected DM no.
    expect(unread(true, [['C1', 2, 0]])).toBe(true);
    expect(
      unread(true, [
        ['CX', 2, 0],
        ['D1', 0, 1],
      ]),
    ).toBe(false);
    expect(
      unread(true, [
        ['CX', 2, 0],
        ['C2', 0, 1],
      ]),
    ).toBe(true);
    // Zero counts name nothing; then the section's own flag decides.
    expect(unread(true, [['C1', 0, 0]])).toBe(true);
    expect(unread(false, [['C1', 0, 0]])).toBe(false);
  });
});

describe('the thread-reply sweep', () => {
  it('rotates through selected conversations, each at most every 15 minutes, from the last 48 hours at first', () => {
    const t = setup();
    const first = slackConversationsToSweep(t.db, t.account, NOW, 2);
    expect(first).toEqual([
      { conversationId: 'C1', afterTs: tsOf(NOW - 48 * 3600_000) },
      { conversationId: 'C2', afterTs: tsOf(NOW - 48 * 3600_000) },
    ]);
    applySlackSweep(
      t.db,
      t.account,
      first,
      [
        { conversationId: 'C1', status: 'ok', newestHit: null },
        { conversationId: 'C2', status: 'ok', newestHit: T(0) },
      ],
      NOW,
    );
    // Never-swept conversations first; the swept ones wait their 15 minutes.
    expect(slackConversationsToSweep(t.db, t.account, NOW + 30_000, 5).map((p) => p.conversationId)).toEqual(['C3']);
    applySlackSweep(t.db, t.account, [{ conversationId: 'C3', afterTs: 'x' }], [], NOW + 30_000);
    expect(slackConversationsToSweep(t.db, t.account, NOW + SLACK_SWEEP_EVERY_MS - 1, 5)).toEqual([]);
    const again = slackConversationsToSweep(t.db, t.account, NOW + SLACK_SWEEP_EVERY_MS, 5);
    // The next sweep searches after the newest hit, or a little before the last sweep when that is later.
    expect(again).toEqual([
      { conversationId: 'C1', afterTs: tsOf(NOW - SLACK_SWEEP_LAG_MS) },
      { conversationId: 'C2', afterTs: tsOf(NOW - SLACK_SWEEP_LAG_MS) },
    ]);
  });

  it('a failed sweep keeps its point and is tried at the next round; an unsupported one waits for the catalog to change', () => {
    const t = setup();
    const plans = slackConversationsToSweep(t.db, t.account, NOW, 5);
    applySlackSweep(
      t.db,
      t.account,
      plans,
      [
        { conversationId: 'C1', status: 'error', newestHit: null },
        { conversationId: 'C2', status: 'unsupported', newestHit: null },
        { conversationId: 'C3', status: 'ok', newestHit: null },
      ],
      NOW,
    );
    const later = NOW + SLACK_SWEEP_EVERY_MS;
    expect(slackConversationsToSweep(t.db, t.account, later, 5)).toEqual([
      { conversationId: 'C1', afterTs: tsOf(NOW - 48 * 3600_000) },
      { conversationId: 'C3', afterTs: tsOf(NOW - SLACK_SWEEP_LAG_MS) },
    ]);
    markSlackRead(t.db, t.account, 'catalog', later);
    expect(slackConversationsToSweep(t.db, t.account, later, 5).map((p) => p.conversationId)).toEqual([
      'C1',
      'C2',
      'C3',
    ]);
  });

  it('reads only threads with a reply Brief does not hold, each from its oldest such reply', () => {
    const t = setup();
    t.send([slackMessage({ conversation: 'C1', ts: T(30), from: party('U2DEV'), threadTs: T(0) })]);
    markSlackThreadsFetched(t.db, t.account, [{ conversationId: 'C2', threadTs: T(1), through: T(40) }]);
    const plan = sweptThreadsToFetch(
      t.db,
      t.account,
      [
        { conversationId: 'C1', replyTs: T(30), threadTs: T(0) }, // imported
        { conversationId: 'C1', replyTs: T(45), threadTs: T(0) },
        { conversationId: 'C1', replyTs: T(35), threadTs: T(0) },
        { conversationId: 'C2', replyTs: T(40), threadTs: T(1) }, // already read through it
        { conversationId: 'C2', replyTs: T(41), threadTs: T(1) },
        { conversationId: 'C3', replyTs: '1600000000.000100', threadTs: '1500000000.000100' }, // before the window
      ],
      LOWER,
      20,
    );
    expect(plan).toEqual([
      { conversationId: 'C1', threadTs: T(0), since: T(35), through: T(45) },
      { conversationId: 'C2', threadTs: T(1), since: T(41), through: T(41) },
    ]);
  });
});

describe('which threads a check reads', () => {
  const thread = (conversationId: string, n: number): SlackThreadFetch => ({
    conversationId,
    threadTs: T(n),
    since: T(n + 1),
    through: T(n + 2),
  });
  const ids = (xs: SlackThreadFetch[]): string[] => xs.map((x) => `${x.conversationId}@${x.threadTs}`);
  const many = (conversationId: string, from: number, n: number): SlackThreadFetch[] =>
    Array.from({ length: n }, (_, i) => thread(conversationId, from + i * 10));

  // Value: protects=unread followed threads are read first but leave the sweep at least half the budget, swept conversations are read whole when they fit (so their marks can move), a conversation too big to fit still progresses, and a thread in two lists is read once over both ranges; fails_when=swept threads crowd out unread followed ones, unread ones crowd out the sweep, a swept conversation is split while it could fit whole, or a duplicate takes two slots; why_new=pass-2 review finding on add-slack-source (followed-thread starvation); seam=none
  it('reads unread followed threads first, swept conversations whole, and never starves either', () => {
    const unread = [thread('C1', 0)];
    const bigSweep = many('C2', 1000, 26);
    // A sweep bigger than the budget: the unread thread is read, and the sweep has every other slot.
    const first = planSlackThreadReads({ unread, swept: bigSweep, followed: [], limit: 20 });
    expect(first).toHaveLength(20);
    expect(ids(first)).toContain(`C1@${T(0)}`);
    expect(first.filter((x) => x.conversationId === 'C2')).toHaveLength(19);
    // Many unread threads: they get half, the sweep the other half.
    const unreadMany = many('C1', 0, 30);
    const half = planSlackThreadReads({ unread: unreadMany, swept: bigSweep, followed: [], limit: 20 });
    expect(half.filter((x) => x.conversationId === 'C1')).toHaveLength(10);
    expect(half.filter((x) => x.conversationId === 'C2')).toHaveLength(10);
    // Without a sweep, unread threads take the whole budget; without unread ones, the sweep does.
    expect(planSlackThreadReads({ unread: unreadMany, swept: [], followed: [], limit: 20 })).toHaveLength(20);
    // Swept conversations whole when they fit, in sweep order, skipping one too big for what is left; then other followed threads.
    const swept = [...many('C2', 1000, 4), ...many('C3', 2000, 20), ...many('CX', 3000, 12)];
    const followedRest = many('C1', 5000, 5);
    const whole = planSlackThreadReads({ unread, swept, followed: followedRest, limit: 20 });
    expect(whole.filter((x) => x.conversationId === 'C2')).toHaveLength(4);
    expect(whole.filter((x) => x.conversationId === 'C3')).toHaveLength(0);
    expect(whole.filter((x) => x.conversationId === 'CX')).toHaveLength(12);
    // 1 unread + 16 swept: the other followed threads fill what is left.
    expect(whole.filter((x) => x.conversationId === 'C1')).toHaveLength(4);
    // A thread both unread and swept is read once, from the earlier point through the later one.
    const both = planSlackThreadReads({
      unread: [{ conversationId: 'C2', threadTs: T(1000), since: T(900), through: T(1001) }],
      swept: many('C2', 1000, 2),
      followed: [],
      limit: 20,
    });
    expect(both).toEqual([
      { conversationId: 'C2', threadTs: T(1000), since: T(900), through: T(1002) },
      thread('C2', 1010),
    ]);
  });

  // Value: protects=threads Slack refused whose backoff is over are read again with a share of the budget (a quarter) below unread followed threads and beside the sweep's half, so a busy check never starves them and they never crowd out the others, even when the other lists leave room (a sign-in resets every refused thread to due at once); fails_when=refused threads get no slot while unread and swept threads fill the budget, take more than their share (also when budget is left over), or push unread threads below their remaining share; why_new=2026-10-05 review finding (CRITICAL): a refused thread let go by the sweep was never read again; seam=none
  it('gives refused threads a quarter of the budget below unread ones, beside the sweep', () => {
    const unreadMany = many('C1', 0, 30),
      bigSweep = many('C2', 1000, 26),
      refused = many('C3', 2000, 10);
    const all = planSlackThreadReads({ unread: unreadMany, swept: bigSweep, followed: [], refused, limit: 20 });
    expect(all.filter((x) => x.conversationId === 'C1')).toHaveLength(5);
    expect(all.filter((x) => x.conversationId === 'C2')).toHaveLength(10);
    expect(all.filter((x) => x.conversationId === 'C3')).toHaveLength(5);
    // Without a sweep, unread threads take all but the refused share; with few unread, refused threads still keep to their quarter and other followed threads take the rest.
    const noSweep = planSlackThreadReads({ unread: unreadMany, swept: [], followed: [], refused, limit: 20 });
    expect([
      noSweep.filter((x) => x.conversationId === 'C1').length,
      noSweep.filter((x) => x.conversationId === 'C3').length,
    ]).toEqual([15, 5]);
    const few = planSlackThreadReads({
      unread: many('C1', 0, 2),
      swept: [],
      followed: many('CX', 5000, 30),
      refused,
      limit: 20,
    });
    expect([
      few.filter((x) => x.conversationId === 'C1').length,
      few.filter((x) => x.conversationId === 'C3').length,
      few.filter((x) => x.conversationId === 'CX').length,
    ]).toEqual([2, 5, 13]);
    // A refused thread another list brings is read once, and takes no refused slot.
    const dup = planSlackThreadReads({
      unread: [],
      swept: [thread('C3', 2000)],
      followed: [],
      refused: [thread('C3', 2000)],
      limit: 20,
    });
    expect(dup).toEqual([thread('C3', 2000)]);
  });
});

describe('a thread Slack refuses', () => {
  // Value: protects=a refused thread counts its refusals in a row, waits out the shared backoff, keeps its followed latest_reply and fetched_through (so it is read again after the backoff), and a successful read clears it; fails_when=a refusal moves latest_reply or fetched_through, the count does not grow, the waiting flag disagrees with slackRefusalBackoffMs, or markSlackThreadsFetched leaves the refusal; why_new=P1 TODO "one refused conversation blocks every later check"; seam=none
  it("counts refusals, waits out the backoff, keeps the thread's marks, and a read clears it", () => {
    const t = setup();
    applyFollowedThreads(t.db, t.account, [followed('C1', T(0), T(50))], { newest: T(50), reached: true }, NOW);
    markSlackThreadsFetched(t.db, t.account, [{ conversationId: 'C1', threadTs: T(0), through: T(40) }]);
    const key = `C1\u0000${T(0)}`;
    expect(
      markSlackThreadsRefused(
        t.db,
        t.account,
        [{ conversationId: 'C1', threadTs: T(0), code: 'restricted_action' }],
        NOW,
      ).get(key),
    ).toBe(1);
    expect(
      markSlackThreadsRefused(
        t.db,
        t.account,
        [{ conversationId: 'C1', threadTs: T(0), code: 'restricted_action' }],
        NOW,
      ).get(key),
    ).toBe(2);
    // A swept thread nobody follows gets a row of its own.
    expect(
      markSlackThreadsRefused(
        t.db,
        t.account,
        [{ conversationId: 'C2', threadTs: T(1), code: 'ekm_access_denied' }],
        NOW,
      ).get(`C2\u0000${T(1)}`),
    ).toBe(1);
    const row = t.db
      .prepare(
        'SELECT latest_reply,fetched_through,failure_code,failure_count FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?',
      )
      .get(t.account, 'C1', T(0));
    expect(row).toEqual({
      latest_reply: T(50),
      fetched_through: T(40),
      failure_code: 'restricted_action',
      failure_count: 2,
    });
    expect(slackThreadRefusals(t.db, t.account, NOW + slackRefusalBackoffMs(2) - 1).get(key)).toEqual({
      count: 2,
      waiting: true,
    });
    expect(slackThreadRefusals(t.db, t.account, NOW + slackRefusalBackoffMs(2)).get(key)).toEqual({
      count: 2,
      waiting: false,
    });
    // Still owed: the followed thread is planned again once its backoff passes (the driver filters on `waiting`).
    expect(followedThreadsToFetch(t.db, t.account, LOWER, 20).map((x) => x.threadTs)).toEqual([T(0)]);
    markSlackThreadsFetched(t.db, t.account, [{ conversationId: 'C1', threadTs: T(0), through: T(50) }]);
    expect(slackThreadRefusals(t.db, t.account, NOW).has(key)).toBe(false);
    expect(slackThreadRefusals(t.db, t.account, NOW).get(`C2\u0000${T(1)}`)).toEqual({ count: 1, waiting: true });
  });
});

describe("a refused thread's own retry", () => {
  // Value: protects=a thread Slack refused is read again once its backoff passes, from its own row whatever the view or the sweep says (a let-go swept thread has no other way back), from what Brief holds of it (else its parent, never before the window), through its followed reply; and not while it, or its conversation, waits out a refusal, nor in a conversation no longer selected; fails_when=slackRefusedThreadsToRetry lists a waiting thread, misses one whose backoff passed, reads from before the window or skips a held point; why_new=2026-10-05 review finding (CRITICAL): after three refusals nothing retried a swept thread; seam=none
  it('lists refused threads whose backoff passed, from what Brief holds, in selected conversations not themselves waiting', () => {
    const t = setup();
    // C1: a followed thread Brief read through T(40), newest reply T(50). C2: a swept thread with nothing held, its parent before the window.
    applyFollowedThreads(t.db, t.account, [followed('C1', T(0), T(50))], { newest: T(50), reached: true }, NOW);
    markSlackThreadsFetched(t.db, t.account, [{ conversationId: 'C1', threadTs: T(0), through: T(40) }]);
    const old = '1600000000.000100';
    markSlackThreadsRefused(
      t.db,
      t.account,
      [
        { conversationId: 'C1', threadTs: T(0), code: 'x' },
        { conversationId: 'C2', threadTs: old, code: 'x' },
      ],
      NOW,
    );
    markSlackThreadsRefused(t.db, t.account, [{ conversationId: 'C3', threadTs: T(5), code: 'x' }], NOW + 1);
    expect(slackRefusedThreadsToRetry(t.db, t.account, LOWER, NOW + slackRefusalBackoffMs(1) - 1, 20)).toEqual([]);
    const due = NOW + slackRefusalBackoffMs(1) + 1;
    expect(slackRefusedThreadsToRetry(t.db, t.account, LOWER, due, 20)).toEqual([
      { conversationId: 'C1', threadTs: T(0), since: T(40), through: T(50) },
      { conversationId: 'C2', threadTs: old, since: LOWER, through: LOWER },
      { conversationId: 'C3', threadTs: T(5), since: T(5), through: T(5) },
    ]);
    // A conversation waiting out its own refusal, or no longer selected, holds its threads back.
    markSlackConversationRefused(t.db, t.account, 'C2', 'restricted_action', due);
    setSlackSelection(t.db, t.account, [{ conversationId: 'C3', selected: false }], due);
    expect(slackRefusedThreadsToRetry(t.db, t.account, LOWER, due, 20).map((x) => x.conversationId)).toEqual(['C1']);
    // A read that succeeds ends the retry.
    markSlackThreadsFetched(t.db, t.account, [{ conversationId: 'C1', threadTs: T(0), through: T(50) }]);
    expect(slackRefusedThreadsToRetry(t.db, t.account, LOWER, due, 20)).toEqual([]);
  });

  // Value: protects=a thread refused inside a walk is retried from its parent, not from a broadcast reply the walk stored (thread_ts = parent), so its other replies are still requested; fails_when=the retry starts from the newest message held of the thread and the replies before it are never read, while the successful retry clears the refusal; why_new=2026-10-05 review finding (CRITICAL) on the refused-thread retry; seam=none
  it('retries a walk-refused thread from its parent, not from a broadcast reply the walk stored', () => {
    const t = setup();
    t.send([
      slackMessage({ conversation: 'C3', ts: T(5), from: party('U1ANA'), threadTs: T(5), replyCount: 3 }),
      slackMessage({ conversation: 'C3', ts: T(30), from: party('U2DEV'), threadTs: T(5) }),
    ]);
    markSlackThreadsRefused(
      t.db,
      t.account,
      [{ conversationId: 'C3', threadTs: T(5), code: 'restricted_action' }],
      NOW,
    );
    const due = NOW + slackRefusalBackoffMs(1) + 1;
    expect(slackRefusedThreadsToRetry(t.db, t.account, LOWER, due, 20)).toEqual([
      { conversationId: 'C3', threadTs: T(5), since: T(5), through: T(5) },
    ]);
  });

  // Value: protects=a conversation whose sweep mark waits on refused threads is recorded as swept with its point kept, so it is not searched again before the sweep cadence and the next sweep finds the refused replies again; fails_when=holdSlackSweep moves swept_through, leaves swept_at (the conversation stays due at every check), or the status is lost; why_new=2026-10-05 review finding (CRITICAL): a conversation held by waiting refused threads was re-swept every 30 s, starving the others; seam=none
  it('holds a sweep: swept now, its point kept, not due again before the cadence', () => {
    const t = setup();
    const [plan] = slackConversationsToSweep(t.db, t.account, NOW, 5).filter((p) => p.conversationId === 'C1');
    holdSlackSweep(t.db, t.account, [plan!], [{ conversationId: 'C1', status: 'ok', newestHit: T(9) }], NOW);
    expect(
      t.db
        .prepare(
          'SELECT swept_at,sweep_status,swept_through FROM slack_conversations WHERE account_id=? AND conversation_id=?',
        )
        .get(t.account, 'C1'),
    ).toEqual({ swept_at: NOW, sweep_status: 'ok', swept_through: plan!.afterTs });
    expect(
      slackConversationsToSweep(t.db, t.account, NOW + SLACK_SWEEP_EVERY_MS - 1, 5).map((p) => p.conversationId),
    ).not.toContain('C1');
    expect(
      slackConversationsToSweep(t.db, t.account, NOW + SLACK_SWEEP_EVERY_MS, 5).find((p) => p.conversationId === 'C1'),
    ).toEqual(plan);
  });
});

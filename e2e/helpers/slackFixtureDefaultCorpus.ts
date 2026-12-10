/**
 * The default corpus of the removed Slack helper fixture ("Fixture Co"), moved into the fixture Slack workspace Acme
 * (add-browser-session-sources task 17.6). Anna Lopez (`U1ANA`) is the iMessage fixture's Anna (+14155551234) and the
 * Gmail fixture's anna@example.com, as she was in the removed corpus. Add it with `connectSlackFixtureWith`, then save
 * the picker with `chooseDefaultSlackCorpus`.
 *
 * Left out, because the fixture web client has no form of them: the bot message, the join message, edited messages,
 * Erin's Slack Connect home team, and the 400-day-old threads with late replies.
 */
import type { Page } from '@playwright/test';
import { SLACK_FIXTURE_NOTES } from '../../src/connectors/slack/browser/__fixtures__/slackWeb';
import { slackTs, type FixtureSlackConversation } from './slackFixtureConversations';

const DAY = 86_400;

/** Users of the removed default corpus. The user is Acme's own `U0001`. */
export const SLACK_DEFAULT_USERS = {
  ana: 'U1ANA',
  dev: 'U2DEV',
  priya: 'U3PRI',
  bot: 'B0DEPLOY',
  ext: 'U5EXT',
} as const;

/** Conversations of the removed default corpus. */
export const SLACK_DEFAULT_IDS = {
  dm: 'D1ANA',
  group: 'G1TRIO',
  design: 'C1DESIGN',
  random: 'C2RANDOM',
  eng: 'C3ENG',
  announcements: 'C4ANNOUNCE',
} as const;

/** The conversations that the removed picker held chosen after the user checked #random and #eng. */
export const SLACK_DEFAULT_CHOSEN: string[] = ['D1ANA', 'G1TRIO', 'C1DESIGN', 'C2RANDOM', 'C3ENG'];

/** Acme's own conversations, which the removed corpus did not have. */
const ACME_OWN = ['C1001', 'C1002', 'D1001', 'D1002'];

/** The users of the removed corpus that Acme lacks. */
export const slackDefaultUsers = (): NonNullable<FixtureSlackConversation['users']> => {
  const U = SLACK_DEFAULT_USERS;
  return [
    {
      id: U.ana,
      name: 'anna',
      real_name: 'Anna Lopez',
      display_name: 'anna',
      email: 'anna@example.com',
      phone: '+1 (415) 555-1234',
      title: 'Designer',
    },
    {
      id: U.dev,
      name: 'dev',
      real_name: 'Dev Patel',
      display_name: 'devp',
      email: 'dev@fixture.example',
      title: 'Engineer',
    },
    {
      id: U.priya,
      name: 'priya',
      real_name: 'Priya Rao',
      display_name: 'priya',
      email: 'priya@fixture.example',
      title: 'VP Product',
    },
    { id: U.bot, name: 'deploy-bot', real_name: 'deploy-bot', display_name: '', is_bot: true },
    { id: U.ext, name: 'erin', real_name: 'Erin External', display_name: 'erin', email: 'erin@partner.example' },
  ];
};

/**
 * The removed default corpus, for the fixture workspace Acme (the user `U0001`): the DM with Anna, the group DM with
 * Anna and Dev, #design (starred: a followed thread with 2 replies, and "Mockup attached" with Acme's file F1001),
 * #random (muted: a mention, an @channel and Priya's message), #eng (a mention, a followed thread with 3 replies and
 * `logs` build logs 10 minutes apart from 7 days back), and #announcements (never chosen). Times are relative to
 * `nowMs`.
 */
export function defaultSlackCorpus(
  nowMs: number,
  o: { logs?: number; self?: string } = {},
): FixtureSlackConversation[] {
  const self = o.self ?? 'U0001';
  const logs = o.logs ?? 120;
  const U = SLACK_DEFAULT_USERS;
  const C = SLACK_DEFAULT_IDS;
  const ts = (ago: number, micros = 100) => slackTs(nowMs, ago, micros);
  const onboarding = ts(3 * DAY);
  const engThread = ts(5 * DAY);
  const eng: NonNullable<FixtureSlackConversation['messages']> = [
    { ts: ts(6 * DAY), user: U.dev, text: `<@${self}> can you review the migration?` },
    { ts: engThread, user: U.dev, text: 'Migration plan for v2', thread_ts: engThread },
    { ts: ts(5 * DAY - 60), user: U.ana, text: 'Index the new column first', thread_ts: engThread },
    { ts: ts(5 * DAY - 120), user: U.dev, text: 'Good call, adding it', thread_ts: engThread },
    { ts: ts(5 * DAY - 180), user: U.ext, text: 'Partner API is ready for it', thread_ts: engThread },
  ];
  for (let i = 0; i < logs; i++) eng.push({ ts: ts(7 * DAY + i * 600, 200 + i), user: U.dev, text: `Build log ${i}` });
  const byTs = (a: { ts: string }, b: { ts: string }) => Number(a.ts) - Number(b.ts);
  return [
    {
      conversation: { id: C.dm, name: '', kind: 'im', member: true, user: U.ana, members: [self, U.ana] },
      users: slackDefaultUsers(),
      messages: [
        { ts: ts(2 * DAY + 600), user: U.ana, text: 'Lunch on Thursday?' },
        { ts: ts(2 * DAY + 300), user: self, text: 'Yes, *noon* works' },
      ],
    },
    {
      conversation: {
        id: C.group,
        name: 'mpdm-me--anna--dev-1',
        kind: 'mpim',
        member: true,
        members: [self, U.ana, U.dev],
      },
      messages: [
        { ts: ts(DAY + 900), user: U.dev, text: 'Shipping the beta tomorrow' },
        { ts: ts(DAY + 600), user: U.ana, text: 'Mockups are in <#C1DESIGN|design>' },
      ],
    },
    {
      conversation: { id: C.design, name: 'design', kind: 'channel', member: true, starred: true },
      messages: [
        {
          ts: onboarding,
          user: U.ana,
          text: 'New onboarding flow, thoughts?',
          thread_ts: onboarding,
          reactions: [{ name: 'eyes', users: [U.dev, self], count: 2 }],
        },
        { ts: ts(3 * DAY - 120), user: self, text: 'Love the second screen', thread_ts: onboarding },
        { ts: ts(3 * DAY - 240), user: U.dev, text: 'Agreed, ship it', thread_ts: onboarding },
        {
          ts: ts(2 * DAY),
          user: U.ana,
          text: 'Mockup attached',
          files: [
            {
              id: 'F1001',
              name: 'notes.txt',
              title: 'Release notes',
              mimetype: 'text/plain',
              size: SLACK_FIXTURE_NOTES.length,
            },
          ],
        },
      ].sort(byTs),
      followed: [onboarding],
    },
    {
      conversation: { id: C.random, name: 'random', kind: 'channel', member: true, muted: true },
      messages: [
        { ts: ts(DAY), user: U.dev, text: `Hey <@${self}>, are you joining standup?` },
        { ts: ts(DAY - 60), user: U.dev, text: '<!channel> office closed Friday' },
        { ts: ts(DAY - 120), user: U.priya, text: 'Roadmap review moved to 3pm' },
      ],
    },
    {
      conversation: { id: C.eng, name: 'eng', kind: 'private', member: true },
      messages: eng.sort(byTs),
      followed: [engThread],
    },
    {
      conversation: { id: C.announcements, name: 'announcements', kind: 'channel', member: true },
      messages: [{ ts: ts(4 * DAY), user: U.priya, text: 'All hands on Friday' }],
    },
    // Acme's #general, not starred: the removed corpus starred #design only, so it was the one provider favorite.
    { conversation: { id: 'C1001', name: 'general', kind: 'channel', member: true, starred: false }, messages: [] },
  ];
}

/**
 * Saves the picker of `accountId` as the removed corpus held it: `chosen` selected, and Acme's own conversations and
 * #announcements not selected.
 */
export async function chooseDefaultSlackCorpus(
  page: Page,
  accountId: string,
  chosen: readonly string[] = SLACK_DEFAULT_CHOSEN,
): Promise<void> {
  const off = [...ACME_OWN, SLACK_DEFAULT_IDS.announcements].filter((id) => !chosen.includes(id));
  await page.evaluate(
    (o) =>
      window.brief.setSlackSelection(o.accountId, [
        ...o.chosen.map((conversationId) => ({ conversationId, selected: true })),
        ...o.off.map((conversationId) => ({ conversationId, selected: false })),
      ]),
    { accountId, chosen: [...chosen], off },
  );
}

/**
 * The removed `source-timelines` scenario: the user's question to Anna in D1ANA, #release-planning (C1DESIGN, with
 * Anna) holding the user's checklist note, and the group DM in which Dev asks who takes the pilot status update and
 * Anna's answer opens a thread with the user's and Dev's replies (its parent has 2 `+1` reactions). Times are about a
 * day before `nowMs`.
 */
export function sourceTimelinesCorpus(nowMs: number, self = 'U0001'): FixtureSlackConversation[] {
  const U = SLACK_DEFAULT_USERS;
  const C = SLACK_DEFAULT_IDS;
  const ts = (ago: number) => slackTs(nowMs, ago);
  const parent = ts(DAY - 15 * 3600 - 18 * 60);
  return [
    {
      conversation: { id: C.dm, name: '', kind: 'im', member: true, user: U.ana, members: [self, U.ana] },
      users: slackDefaultUsers(),
      messages: [
        {
          ts: ts(DAY - 14 * 3600 - 32 * 60),
          user: self,
          text: 'Could you review the fallback section before Monday’s check-in?',
        },
      ],
    },
    {
      conversation: {
        id: C.design,
        name: 'release-planning',
        kind: 'channel',
        member: true,
        starred: true,
        members: [self, U.ana],
      },
      messages: [
        {
          ts: ts(DAY - 16 * 3600 - 6 * 60),
          user: self,
          text: 'The checklist is ready. I added an owner to each step.',
        },
      ],
    },
    {
      conversation: {
        id: C.group,
        name: 'mpdm-me--anna--dev-1',
        kind: 'mpim',
        member: true,
        members: [self, U.ana, U.dev],
      },
      messages: [
        {
          ts: parent,
          user: U.ana,
          text: 'I can take the status update for the pilot.',
          thread_ts: parent,
          reactions: [{ name: '+1', users: [U.dev, U.priya], count: 2 }],
        },
        { ts: ts(DAY - 15 * 3600 - 14 * 60), user: U.dev, text: 'Can someone take the pilot status update on Monday?' },
        {
          ts: ts(DAY - 15 * 3600 - 22 * 60),
          user: self,
          text: 'Thanks. I’ll cover the rollout checklist right after.',
          thread_ts: parent,
        },
        {
          ts: ts(DAY - 15 * 3600 - 28 * 60),
          user: U.dev,
          text: 'Great. I’ll leave time for questions at the end.',
          thread_ts: parent,
        },
      ].sort((a, b) => Number(a.ts) - Number(b.ts)),
    },
    { conversation: { id: 'C1001', name: 'general', kind: 'channel', member: true, starred: false }, messages: [] },
  ];
}

/** Adds `messages` and `followed` thread parents to the conversation `id` of `corpus`. */
export function withSlackMessages(
  corpus: FixtureSlackConversation[],
  id: string,
  messages: NonNullable<FixtureSlackConversation['messages']>,
  followed: readonly string[] = [],
): FixtureSlackConversation[] {
  return corpus.map((c) =>
    c.conversation.id !== id
      ? c
      : {
          ...c,
          messages: [...(c.messages ?? []), ...messages].sort((a, b) => Number(a.ts) - Number(b.ts)),
          followed: [...(c.followed ?? []), ...followed],
        },
  );
}

/**
 * The removed `chat-threads` scenario: the default corpus, with #design holding 125 paged discussions from 10 days
 * back (the first with 122 replies, the others with 3; every second one followed, with `<!channel>`, `<!here>` and
 * `<!everyone>` in turn in its first reply) and 10 unrelated followed discussions with 1 reply from 20 days back.
 */
export function chatThreadsCorpus(nowMs: number, self = 'U0001'): FixtureSlackConversation[] {
  const U = SLACK_DEFAULT_USERS;
  const ts = (ago: number) => slackTs(nowMs, ago);
  const messages: NonNullable<FixtureSlackConversation['messages']> = [];
  const followed: string[] = [];
  for (let i = 0; i < 125; i++) {
    const ago = 10 * DAY + i * 120;
    const parent = ts(ago);
    const replies = i === 0 ? 122 : 3;
    messages.push({ ts: parent, user: U.ana, text: `Paged thread ${i}`, thread_ts: parent });
    if (i % 2 === 0) followed.push(parent);
    for (let j = 1; j <= replies; j++) {
      const ping = j === 1 ? (i % 3 === 0 ? ' <!channel>' : i % 3 === 1 ? ' <!here>' : ' <!everyone>') : '';
      messages.push({ ts: ts(ago - j), user: U.dev, text: `Paged reply ${i} ${j}${ping}`, thread_ts: parent });
    }
  }
  for (let i = 0; i < 10; i++) {
    const ago = 20 * DAY + i * 120;
    const parent = ts(ago);
    followed.push(parent);
    messages.push(
      { ts: parent, user: U.ana, text: `Unrelated subscribed ${i}`, thread_ts: parent },
      { ts: ts(ago - 1), user: U.dev, text: 'Unrelated reply', thread_ts: parent },
    );
  }
  return withSlackMessages(defaultSlackCorpus(nowMs, { self }), SLACK_DEFAULT_IDS.design, messages, followed);
}

/**
 * The removed `recent-rail` scenario's additions to the default corpus: 20 named DMs (DRECENT1 to DRECENT20, with
 * Recent Person 1 to 20, `300 + i` seconds ago) and 60 channels (CRAIL1 to CRAIL60, `rail-01` to `rail-60`); the
 * first 20 hold a message `400 + i` seconds ago, and #rail-01 one more between the DMs (305 seconds ago). Choose
 * `RECENT_RAIL_CHOSEN`. `recentRailPromotion` is the later message that promotes DRECENT20.
 */
export function recentRailCorpus(nowMs: number): FixtureSlackConversation[] {
  const ts = (ago: number, micros = 100) => slackTs(nowMs, ago, micros);
  const dms: FixtureSlackConversation[] = Array.from({ length: 20 }, (_, n) => {
    const i = n + 1;
    const user = `URECENT${i}`;
    return {
      conversation: { id: `DRECENT${i}`, name: '', kind: 'im', member: true, user, members: ['U0001', user] },
      users: [{ id: user, name: `recent${i}`, real_name: `Recent Person ${i}`, display_name: `Recent ${i}` }],
      messages: [{ ts: ts(300 + i), user, text: `Recent message ${i}` }],
    };
  });
  const channels: FixtureSlackConversation[] = Array.from({ length: 60 }, (_, n) => {
    const i = n + 1;
    const messages: NonNullable<FixtureSlackConversation['messages']> =
      i <= 20 ? [{ ts: ts(400 + i), user: SLACK_DEFAULT_USERS.dev, text: `Recent channel message ${i}` }] : [];
    if (i === 1)
      messages.push({ ts: ts(305, 500), user: SLACK_DEFAULT_USERS.dev, text: 'Recent channel message between DMs' });
    return {
      conversation: { id: `CRAIL${i}`, name: `rail-${String(i).padStart(2, '0')}`, kind: 'channel', member: true },
      messages,
    };
  });
  return [...defaultSlackCorpus(nowMs), ...dms, ...channels];
}

/** The removed picker's choice for `recentRailCorpus`: its defaults, the 20 DMs and the first 20 channels. */
export const RECENT_RAIL_CHOSEN: string[] = [
  'D1ANA',
  'G1TRIO',
  'C1DESIGN',
  ...Array.from({ length: 20 }, (_, i) => `DRECENT${i + 1}`),
  ...Array.from({ length: 20 }, (_, i) => `CRAIL${i + 1}`),
];

/** The later message of `recentRailCorpus` that promotes DRECENT20 above the other DMs (1 second before `nowMs`). */
export function recentRailPromotion(nowMs: number): { ts: string; user: string; text: string } {
  return { ts: slackTs(nowMs, 1, 2), user: 'URECENT20', text: 'New message promotes an older DM' };
}

/** The removed `ws03-threads` corpus (WS-03 Threads membership): #design-ws03 and its texts. */
export const SLACK_WS03 = {
  channel: 'C5WS03',
  name: 'design-ws03',
  unanswered: 'WS03 started, nobody answered',
  answered: 'WS03 started, Anna answered',
  answer: 'WS03 answer from Anna',
  irrelevant: 'WS03 discussion between Dev and Priya',
  mentioned: 'WS03 question for you',
  lateMention: 'WS03 following up with you',
} as const;

/**
 * #design-ws03 of the removed `ws03-threads` scenario, with times relative to `nowMs`: R1 (6 h ago), the user's
 * original nobody answered; R2 (5 h), the user's original Anna answered without a mention; R3 (4 h), Dev's discussion
 * with 2 replies from Priya and no mention; R4 (3 h), Anna's original mentioning the user, followed, with 1 reply from
 * Dev. The later mention in R4 (30 min ago, `ws03LateMention`) arrives through `slack.add` before a later check.
 */
export function ws03Corpus(nowMs: number, self = 'U0001'): FixtureSlackConversation {
  const U = SLACK_DEFAULT_USERS;
  const W = SLACK_WS03;
  const at = (ago: number) => slackTs(nowMs, ago);
  const r2 = at(5 * 3600);
  const r3 = at(4 * 3600);
  const r4 = at(3 * 3600);
  return {
    conversation: { id: W.channel, name: W.name, kind: 'channel', member: true },
    users: slackDefaultUsers(),
    messages: [
      { ts: at(6 * 3600), user: self, text: W.unanswered },
      { ts: r2, user: self, text: W.answered, thread_ts: r2 },
      { ts: at(5 * 3600 - 600), user: U.ana, text: W.answer, thread_ts: r2 },
      { ts: r3, user: U.dev, text: W.irrelevant, thread_ts: r3 },
      { ts: at(4 * 3600 - 300), user: U.priya, text: 'WS03 first note from Priya', thread_ts: r3 },
      { ts: at(4 * 3600 - 600), user: U.priya, text: 'WS03 second note from Priya', thread_ts: r3 },
      { ts: r4, user: U.ana, text: `<@${self}> ${W.mentioned}`, thread_ts: r4 },
      { ts: at(3 * 3600 - 300), user: U.dev, text: 'WS03 reply from Dev', thread_ts: r4 },
    ],
    followed: [r4],
  };
}

/** The later mention in R4 of `ws03Corpus`, for `slack.add`. */
export function ws03LateMention(
  nowMs: number,
  self = 'U0001',
): { ts: string; user: string; text: string; thread_ts: string } {
  return {
    ts: slackTs(nowMs, 1800),
    user: SLACK_DEFAULT_USERS.ana,
    text: `<@${self}> ${SLACK_WS03.lateMention}`,
    thread_ts: slackTs(nowMs, 3 * 3600),
  };
}

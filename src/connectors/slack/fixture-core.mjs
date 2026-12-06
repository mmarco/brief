/**
 * The ONE Slack fixture (add-slack-source, BRIEF_SLACK_FIXTURE=1): a fake
 * `slacrawl brief` that answers the commands Brief runs against a real
 * slacrawl.db built from the captured pinned schema
 * (seeds/slacrawl-fixture/schema.sql). The spawned stub
 * (seeds/slacrawl-fixture/slacrawl-stub.mjs) and the in-process fake
 * (test-fixtures.ts) both call runSlacrawlFixture, so they cannot drift.
 *
 * Store state lives beside the database, like the real helper's:
 *   slacrawl.db          what Brief reads
 *   .fixture-state.json  {syncs, posts, reacts, reactionReads}
 *
 * Corpus (workspace "Fixture Co", T0FIXTURE, the user U0ME; times relative to
 * `now`, the anchor):
 *   - Anna Lopez (U1ANA): the iMessage fixture's Anna (+14155551234) and the
 *     Gmail fixture's anna@example.com, so her Contact consolidates
 *   - Dev Patel (U2DEV), Priya Rao (U3PRI, a VIP), deploy-bot (B0DEPLOY, a
 *     bot), Old Timer (U4OLD, deactivated), Erin External (U5EXT, Slack Connect)
 *   - D1 DM with Anna: her question, the user's reply (edited 2 days ago)
 *   - G1 group DM with Anna and Dev
 *   - C1 #design, starred: a thread the user follows (parent + 2 replies), a
 *     mockup photo (recent), an old photo (200 days, on demand), a file gone
 *     from Slack, and a Google Doc link (no bytes)
 *   - C2 #random, muted: a direct mention, an @channel, a VIP message
 *   - C3 #eng, busy and unstarred: 1,200 build logs from Dev (several pages,
 *     none from a VIP), a direct mention, a thread the user follows (Dev's
 *     parent and 3 replies from others), a bot message and a join message.
 *     Inbox takes the mention and the 3 replies; Content keeps all.
 *   - C4 #announcements: catalog only (never imported unless selected); its
 *     thread-reply sweep is unsupported (Slack ignores the scope)
 *   - Late replies in threads older than the window (D122), which no walk
 *     brings: in #design a thread the user follows (Anna's roadmap, 400 days
 *     old) with Dev's reply an hour ago, through the followed-threads view;
 *     in #random a thread nobody follows (Priya's office move, 400 days old)
 *     with Dev's reply two hours ago, through the sweep
 *   Second and later syncs: Anna writes again in D1.
 *
 * Like the real helper, a walk (`sync`) reads a thread's replies only when
 * its parent is inside the walk, and `counts`' newest message is a top-level
 * one: a reply never moves it.
 *
 * client.counts' threads section reports the followed threads' unread replies
 * (#design's onboarding thread and its roadmap thread); SLACRAWL_STUB_THREADS_READ=1
 * reports none, as after the user read them in Slack. SLACRAWL_STUB_THREAD_PAGE_CAP=N
 * makes the followed-threads view stop at its page cap after the N newest
 * threads (`reached: false`), as a long view does.
 *
 * Long walks: `long-channel` walks #eng newest first in pages of 200 with a
 * pause between them (SLACRAWL_STUB_PAGE_MS, default 50), each page committed
 * and followed by a `page` heartbeat; `long-channel-stall` goes silent after
 * #eng's second page until it is killed, unless the walk names an `until`
 * (Brief continuing below what it committed), which completes.
 *
 * Refusals (fork brief-v0.2.3): SLACRAWL_STUB_REFUSE=<id>[,<id>…] makes Slack refuse
 * those conversations' own requests: `sync` reports `conversation_error` for each
 * (before writing anything) and walks the next, and `replies` reports
 * `thread_error` for each of their threads. SLACRAWL_STUB_REFUSE_THREADS=<id>[,…]
 * refuses only their threads' replies in `replies` (the walk reads them).
 * SLACRAWL_STUB_REFUSE_AFTER_PAGE=<id>[,…] lets `sync` write the conversation's
 * first history page (its newest 200 top-level messages and their threads,
 * then a `page` heartbeat) and then refuses it (`conversation_error`), as
 * Slack refusing a later page does. SLACRAWL_STUB_REFUSE_WALK_THREADS=<id>[,…]
 * refuses their threads' replies inside `sync`'s walk only (fork
 * brief-v0.2.4): a `thread_error` for each thread parent the walk reads (done
 * = the conversations finished before it), the parents and every other
 * message written, and the conversation finishes; `replies` reads them.
 * SLACRAWL_STUB_REFUSE_CODE is Slack's code (default restricted_action).
 *
 * recent-rail adds 20 named DMs and 60 catalog channels for sidebar acceptance.
 * TEST-ONLY corpora added to the default one: chat-threads (125 paged #design
 * discussions, the first with 122 replies, plus 10 unrelated subscribed ones),
 * catalog-naming (55 group DMs and naming edge cases), inbox-conversations
 * (2/2/3-reply originals, a 120-reply original and 55 DMs) and ws03-threads
 * (FIXTURE_WS03) and source-formatting (one formatted DM from Anna, FIXTURE_FORMATTED, and one with custom emoji,
 * FIXTURE_EMOJI_TEXT).
 * Reactions (fork brief-v0.2.9): `react` adds or removes the user's own reaction and reads it back into the
 * message's row, and `reaction-status` reads it again; Slack's side is kept apart (fixture_reactions), so a later
 * walk keeps it. SLACRAWL_STUB_REACT=<slack code> refuses the write with that code, =lost dies after the write
 * before its answer, =stale confirms with a stale mirror; SLACRAWL_STUB_REACTION_STATUS=unavailable fails the read.
 * .fixture-state.json counts `reacts` (writes that reached Slack) and `reactionReads`.
 * Custom emoji (fork brief-v0.2.8): `emoji` lists FIXTURE_EMOJI (SLACRAWL_STUB_EMOJI=fail refuses the list, =rate-paused rate-limits it);
 * `emoji-fetch` writes their bytes (SLACRAWL_STUB_EMOJI_FETCH=unreachable reports every image as unreachable).
 *
 * Scenarios (SLACRAWL_STUB_SCENARIO): default, recent-rail, invalid-auth (every command
 * but auth-test), rate-paused, schema-drift, ext-drift, malformed, stall,
 * offline, file-gone (every download), wrong-user (auth-test names another
 * user). SLACRAWL_STUB_ACCOUNT=second signs in to a second workspace.
 * SLACRAWL_STUB_NOW anchors the corpus (default today 00:00 UTC). The session
 * must start with `xoxc-fixture`, else every command answers invalid-auth.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { heldReactions, REACTIONS_SQL, runSlackReactionFixture, runSlackSendFixture } from './fixture-send.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SCHEMA_SQL = resolve(HERE, '../../../seeds/slacrawl-fixture/schema.sql');
const DAY = 86_400;

export const FIXTURE_TEAMS = {
  default: { team: 'T0FIXTURE', name: 'Fixture Co', domain: 'fixture', self: 'U0ME' },
  second: { team: 'T0SECOND', name: 'Second Co', domain: 'second', self: 'U0ME2' },
};
export const FIXTURE_USERS = {
  ana: 'U1ANA',
  dev: 'U2DEV',
  priya: 'U3PRI',
  bot: 'B0DEPLOY',
  old: 'U4OLD',
  ext: 'U5EXT',
};
/** Conversations: D1 DM, G1 group DM, C1 #design (starred), C2 #random (muted), C3 #eng, C4 #announcements. */
export const FIXTURE_CONVERSATIONS = {
  dm: 'D1ANA',
  group: 'G1TRIO',
  design: 'C1DESIGN',
  random: 'C2RANDOM',
  eng: 'C3ENG',
  announcements: 'C4ANNOUNCE',
};
export const ENG_MESSAGES = 1200;
/** Every #eng message: the build logs, the mention, the bot, the join notice, and the followed thread's parent and 3 replies. */
export const ENG_TOTAL = ENG_MESSAGES + 7;
/** The two late replies to threads older than the window (texts), and the conversation whose sweep is unsupported. */
export const FIXTURE_LATE_REPLIES = { followed: 'Late note on the roadmap', unfollowed: 'Movers come on Monday' };
export const FIXTURE_SWEEP_UNSUPPORTED = 'C4ANNOUNCE';
/** In `long-channel-stall`, the #eng message that arrives after the first, cut-short walk. */
export const FIXTURE_ARRIVED_DURING_WALK = 'Hotfix deployed while you were away';
/**
 * `ws03-threads` (WS-03 Threads membership, dev-only): #design-ws03 (C5WS03) holds
 * R1, the user's own original nobody answered; R2, the user's original Anna
 * answered without a mention; R3, Dev's discussion with two replies from
 * Priya and no mention (the Follow target); R4, Anna's original mentioning
 * the user with one reply from Dev (the Unfollow target, the channel's newest
 * original). From the second walk on, Anna replies in R4 mentioning the user.
 * The second workspace (SLACRAWL_STUB_ACCOUNT=second) holds the same channel
 * and timestamps, authored by and mentioning its own user.
 */
export const FIXTURE_WS03 = {
  channel: 'C5WS03',
  name: 'design-ws03',
  unanswered: 'WS03 started, nobody answered',
  answered: 'WS03 started, Anna answered',
  answer: 'WS03 answer from Anna',
  irrelevant: 'WS03 discussion between Dev and Priya',
  mentioned: 'WS03 question for you',
  lateMention: 'WS03 following up with you',
};

/**
 * `source-formatting` (preserve-source-formatting 6.1, dev-only): Anna's DM
 * holds this text 30 minutes before the anchor. It has a nested bullet list
 * (`◦` lines indented by 4 spaces) and a code block whose fences share its
 * first and last code lines, as Slack writes them.
 */
export const FIXTURE_FORMATTED = 'Offsite plan:\n• Venue\n    ◦ Room A\n    ◦ Room B\n• Food\n```git pull\nnpm test```';

/** Default anchor: today 00:00 UTC, stable across spawns of one day. */
/**
 * The workspace's custom emoji (brief-v0.2.8, add-slack-custom-emoji-images): one PNG, one 2-frame GIF and one alias
 * of a standard emoji. `emoji` lists them into brief_emoji; `emoji-fetch` writes the image bytes with no network.
 */
export const FIXTURE_EMOJI = {
  'chef-kiss': {
    url: 'https://emoji.slack-edge.com/T0FIXTURE/chef-kiss/0a1b2c3d4e5f.png',
    base64:
      'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQ4jWN4FmDznxLMMGrA/9EwsBkNg4BhEQYAuutxH9u34pMAAAAASUVORK5CYII=',
  },
  'party-blob': {
    url: 'https://emoji.slack-edge.com/T0FIXTURE/party-blob/6f7a8b9c0d1e.gif',
    base64:
      'R0lGODlhAgACAIAAAFCg5vrIPCH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAACBARBEAUAIfkEAAoAAAAsAAAAAAIAAgAAAgQMwzAFADs=',
  },
  'shipit-now': { alias: 'rocket' },
};

/**
 * The text of the `source-formatting` scenario's custom emoji DM from Anna: an image, an animated image, an alias of
 * a standard emoji and a code the workspace does not list. Its reactions are `chef-kiss` (2) and `tada` (1).
 */
export const FIXTURE_EMOJI_TEXT = 'Nice :chef-kiss: :party-blob: :shipit-now: :unknown-one:';

export function fixtureNow(env = process.env) {
  return env.SLACRAWL_STUB_NOW ? Number(env.SLACRAWL_STUB_NOW) : Math.floor(Date.now() / 86_400_000) * 86_400_000;
}

const ts = (nowMs, agoSeconds, micros = 100) =>
  `${Math.floor(nowMs / 1000) - agoSeconds}.${String(micros).padStart(6, '0')}`;

function account(env) {
  return env.SLACRAWL_STUB_ACCOUNT === 'second' ? FIXTURE_TEAMS.second : FIXTURE_TEAMS.default;
}

function users(a, scenario = 'default') {
  const U = FIXTURE_USERS;
  return [
    ...(scenario === 'catalog-naming'
      ? [
          ...Array.from({ length: 55 }, (_, i) => ({
            id: `UCATALOG${i + 1}`,
            name: `catalog${i + 1}`,
            real: `Catalog${String(i + 1).padStart(2, '0')} Person`,
            display: `Catalog${String(i + 1).padStart(2, '0')} Person`,
          })),
          { id: 'UNATIVEONLY', name: 'native-only', display: 'Native Only Partner' },
          { id: 'UUNRELATED', name: 'unrelated', display: 'Unrelated Directory' },
        ]
      : []),
    ...(scenario === 'recent-rail'
      ? Array.from({ length: 20 }, (_, i) => ({
          id: `URECENT${i + 1}`,
          name: `recent${i + 1}`,
          real: `Recent Person ${i + 1}`,
          display: `Recent ${i + 1}`,
        }))
      : []),
    {
      id: a.self,
      name: 'me',
      real: 'Fixture User',
      display: 'me',
      email: a.team === FIXTURE_TEAMS.second.team ? 'me@second.example' : 'fixture-work@example.com',
      title: 'Product Manager',
    },
    {
      id: U.ana,
      name: 'anna',
      real: scenario === 'assistant-dock' ? 'Anna Lindqvist' : 'Anna Lopez',
      display: scenario === 'assistant-dock' ? 'Anna Lindqvist' : 'anna',
      email: 'anna@example.com',
      phone: '+1 (415) 555-1234',
      title: 'Designer',
    },
    {
      id: U.dev,
      name: 'dev',
      real: scenario === 'assistant-dock' ? 'Jonas Berg' : scenario === 'source-timelines' ? 'Maya Alder' : 'Dev Patel',
      display: scenario === 'assistant-dock' ? 'Jonas Berg' : scenario === 'source-timelines' ? 'Maya' : 'devp',
      email: 'dev@fixture.example',
      title: 'Engineer',
    },
    {
      id: U.priya,
      name: 'priya',
      real: 'Priya Rao',
      display: 'priya',
      email: 'priya@fixture.example',
      title: 'VP Product',
    },
    { id: U.bot, name: 'deploy-bot', real: 'deploy-bot', display: '', bot: true },
    { id: U.old, name: 'old', real: 'Old Timer', display: '', email: 'old@fixture.example', deleted: true },
    {
      id: U.ext,
      name: 'erin',
      real: 'Erin External',
      display: 'erin',
      email: 'erin@partner.example',
      homeTeam: 'T0PARTNER',
    },
  ];
}

/** Every message of the corpus, by conversation. Times are seconds ago. */
function corpus(nowMs, a, syncs, scenario = 'default') {
  const U = FIXTURE_USERS,
    C = FIXTURE_CONVERSATIONS;
  const msg = (channel, ago, user, text, extra = {}) => ({
    channel,
    ts: ts(nowMs, ago, extra.micros ?? 100),
    user,
    text,
    ...extra,
  });
  const parent = ts(nowMs, 3 * DAY),
    engThread = ts(nowMs, 5 * DAY);
  const roadmap = ts(nowMs, 400 * DAY),
    officeMove = ts(nowMs, 400 * DAY, 300);
  if (scenario === 'assistant-dock') {
    const parent = ts(nowMs, 19 * 60);
    return [
      msg(C.eng, 19 * 60, U.dev, 'The finance team needs the tier table before the Berlin deck locks.', {
        threadTs: parent,
        replyCount: 2,
        subscribed: true,
      }),
      msg(C.eng, 16 * 60, U.ana, 'I’ll check the estimates this morning.', { threadTs: parent }),
      msg(C.eng, 12 * 60, U.dev, 'Thanks. I can add them to the deck after lunch.', { threadTs: parent }),
    ];
  }
  const out = [
    ...(scenario === 'source-timelines'
      ? [
          msg(
            C.dm,
            DAY - 14 * 3600 - 32 * 60,
            a.self,
            'Could you review the fallback section before Monday’s check-in?',
          ),
          msg(C.design, DAY - 16 * 3600 - 6 * 60, a.self, 'The checklist is ready. I added an owner to each step.'),
          msg(C.group, DAY - 15 * 3600 - 14 * 60, U.dev, 'Can someone take the pilot status update on Monday?'),
          msg(C.group, DAY - 15 * 3600 - 18 * 60, U.ana, 'I can take the status update for the pilot.', {
            threadTs: ts(nowMs, DAY - 15 * 3600 - 18 * 60),
            replyCount: 2,
            reactions: [{ name: '+1', users: [U.dev, U.priya] }],
          }),
          msg(C.group, DAY - 15 * 3600 - 22 * 60, a.self, 'Thanks. I’ll cover the rollout checklist right after.', {
            threadTs: ts(nowMs, DAY - 15 * 3600 - 18 * 60),
          }),
          msg(C.group, DAY - 15 * 3600 - 28 * 60, U.dev, 'Great. I’ll leave time for questions at the end.', {
            threadTs: ts(nowMs, DAY - 15 * 3600 - 18 * 60),
          }),
        ]
      : [
          msg(C.dm, 2 * DAY + 600, U.ana, 'Lunch on Thursday?'),
          msg(C.dm, 2 * DAY + 300, a.self, 'Yes, *noon* works', { edited: ts(nowMs, 2 * DAY) }),
          msg(C.group, DAY + 900, U.dev, 'Shipping the beta tomorrow'),
          msg(C.group, DAY + 600, U.ana, 'Mockups are in #design', { text: 'Mockups are in <#C1DESIGN|design>' }),
        ]),
    msg(C.design, 3 * DAY, U.ana, 'New onboarding flow, thoughts?', {
      threadTs: parent,
      replyCount: 2,
      lastRead: ts(nowMs, 3 * DAY - 60),
      subscribed: true,
      reactions: [{ name: 'eyes', users: [U.dev, a.self] }],
    }),
    msg(C.design, 3 * DAY - 120, a.self, 'Love the second screen', { threadTs: parent }),
    msg(C.design, 3 * DAY - 240, U.dev, 'Agreed, ship it', { threadTs: parent }),
    msg(C.design, 2 * DAY, U.ana, 'Mockup attached', {
      files: [{ id: 'F1MOCK', name: 'mockup.png', mime: 'image/png', size: 2048 }],
    }),
    msg(C.design, 200 * DAY, U.dev, 'Old moodboard', {
      files: [{ id: 'F2OLD', name: 'moodboard.jpg', mime: 'image/jpeg', size: 4096 }],
    }),
    msg(C.design, 5 * DAY, U.dev, 'Removed file', {
      files: [{ id: 'F3GONE', name: 'draft.pdf', mime: 'application/pdf', size: 1024 }],
    }),
    msg(C.design, 4 * DAY, U.ext, 'Spec doc', {
      files: [
        {
          id: 'F4LINK',
          name: 'Spec',
          mime: 'application/vnd.google-apps.document',
          size: 0,
          mode: 'external',
          url: null,
        },
      ],
    }),
    msg(C.random, DAY, U.dev, 'Hey <@U0ME>, are you joining standup?', { mentions: [a.self] }),
    msg(C.random, DAY - 60, U.dev, '<!channel> office closed Friday'),
    msg(C.random, DAY - 120, U.priya, 'Roadmap review moved to 3pm'),
    msg(C.eng, 6 * DAY, U.dev, '<@U0ME> can you review the migration?', { mentions: [a.self] }),
    msg(C.eng, 6 * DAY - 60, U.bot, 'Deploy finished', { user: '', botId: U.bot, subtype: 'bot_message' }),
    msg(C.eng, 6 * DAY - 120, U.old, '<@U4OLD> has joined the channel', { subtype: 'channel_join' }),
    msg(C.eng, 5 * DAY, U.dev, 'Migration plan for v2', {
      threadTs: engThread,
      replyCount: 3,
      lastRead: ts(nowMs, 5 * DAY - 180),
      subscribed: true,
    }),
    msg(C.eng, 5 * DAY - 60, U.ana, 'Index the new column first', { threadTs: engThread }),
    msg(C.eng, 5 * DAY - 120, U.dev, 'Good call, adding it', { threadTs: engThread }),
    msg(C.eng, 5 * DAY - 180, U.ext, 'Partner API is ready for it', { threadTs: engThread }),
  ];
  out.push(
    msg(C.design, 400 * DAY, U.ana, 'Roadmap for next year', {
      threadTs: roadmap,
      replyCount: 1,
      lastRead: roadmap,
      subscribed: true,
    }),
    msg(C.design, 3600, U.dev, FIXTURE_LATE_REPLIES.followed, { threadTs: roadmap }),
    msg(C.random, 400 * DAY, U.priya, 'Office move plan', { threadTs: officeMove, replyCount: 1, micros: 300 }),
    msg(C.random, 7200, U.dev, FIXTURE_LATE_REPLIES.unfollowed, { threadTs: officeMove }),
  );
  for (let i = 0; i < ENG_MESSAGES; i++)
    out.push(msg(C.eng, 7 * DAY + i * 600, U.dev, `Build log ${i}`, { micros: 200 + (i % 1000) }));
  if (syncs > 1) out.push(msg(C.dm, 600, U.ana, 'Also, can you send the deck?'));
  // Posted in #eng while a long first walk of it was cut short (the second walk on).
  if (scenario === 'long-channel-stall' && syncs > 1) out.push(msg(C.eng, 60, U.dev, FIXTURE_ARRIVED_DURING_WALK));
  // TEST-ONLY formatted DM (preserve-source-formatting 6.1); see FIXTURE_FORMATTED.
  if (scenario === 'source-formatting') out.push(msg(C.dm, 1800, U.ana, FIXTURE_FORMATTED));
  // TEST-ONLY custom emoji DM (add-slack-custom-emoji-images 9.1); see FIXTURE_EMOJI_TEXT.
  if (scenario === 'source-formatting')
    out.push(
      msg(C.dm, 1700, U.ana, FIXTURE_EMOJI_TEXT, {
        reactions: [
          { name: 'chef-kiss', users: [U.ana, a.self] },
          { name: 'tada', users: [U.ana] },
        ],
      }),
    );
  if (scenario === 'chat-threads') {
    // TEST-ONLY multi-page native discussion corpus through the existing helper port.
    for (let i = 0; i < 125; i++) {
      const ago = 10 * DAY + i * 120,
        parent = ts(nowMs, ago),
        replies = i === 0 ? 122 : 3;
      out.push(
        msg(C.design, ago, U.ana, `Paged thread ${i}`, {
          threadTs: parent,
          replyCount: replies,
          subscribed: i % 2 === 0,
          lastRead: parent,
        }),
      );
      for (let j = 1; j <= replies; j++)
        out.push(
          msg(
            C.design,
            ago - j,
            U.dev,
            `Paged reply ${i} ${j}${j === 1 ? (i % 3 === 0 ? ' <!channel>' : i % 3 === 1 ? ' <!here>' : ' <!everyone>') : ''}`,
            { threadTs: parent },
          ),
        );
    }
    for (let i = 0; i < 10; i++) {
      const ago = 20 * DAY + i * 120,
        parent = ts(nowMs, ago);
      out.push(
        msg(C.design, ago, U.ana, `Unrelated subscribed ${i}`, { threadTs: parent, replyCount: 1, subscribed: true }),
        msg(C.design, ago - 1, U.dev, 'Unrelated reply', { threadTs: parent }),
      );
    }
  }
  if (scenario === 'inbox-conversations') {
    // TEST-ONLY reviewed 2/2/3 native originals, plus a long reply window and >50 groups.
    for (let i = 0; i < 3; i++) {
      const ago = 8000 + i * 300,
        parent = ts(nowMs, ago),
        replies = [2, 2, 3][i];
      out.push(msg(C.design, ago, U.ana, `Inbox original ${i + 1}`, { threadTs: parent, replyCount: replies }));
      for (let j = 1; j <= replies; j++)
        out.push(msg(C.design, ago - j * 20, U.dev, `Inbox reply ${i + 1}.${j}`, { threadTs: parent }));
    }
    const parent = ts(nowMs, 12000);
    out.push(msg(C.design, 12000, U.ana, 'Inbox long original', { threadTs: parent, replyCount: 120 }));
    for (let i = 1; i <= 120; i++)
      out.push(msg(C.design, 12000 - i, U.dev, `Inbox long reply ${i}`, { threadTs: parent }));
    for (let i = 1; i <= 55; i++) out.push(msg(`DINBOX${i}`, 1000 + i, U.ana, `Inbox DM ${i}`));
  }
  if (scenario === 'recent-rail') {
    for (let i = 1; i <= 20; i++) out.push(msg(`CRAIL${i}`, 400 + i, U.dev, `Recent channel message ${i}`));
    for (let i = 1; i <= 20; i++) out.push(msg(`DRECENT${i}`, 300 + i, `URECENT${i}`, `Recent message ${i}`));
    // One channel is active between the newest DMs, so Recent ranks channels and DMs together.
    out.push(msg('CRAIL1', 305, U.dev, 'Recent channel message between DMs', { micros: 500 }));
    if (syncs > 1) out.push(msg('DRECENT20', 1, 'URECENT20', 'New message promotes an older DM', { micros: syncs }));
  }
  if (scenario === 'ws03-threads') {
    // TEST-ONLY WS-03 Threads membership corpus; see FIXTURE_WS03.
    const W = FIXTURE_WS03,
      at = (ago) => ts(nowMs, ago);
    const mention = `<@${a.self}>`;
    const r2 = at(5 * 3600),
      r3 = at(4 * 3600),
      r4 = at(3 * 3600);
    out.push(
      msg(W.channel, 6 * 3600, a.self, W.unanswered),
      msg(W.channel, 5 * 3600, a.self, W.answered, { threadTs: r2, replyCount: 1, lastRead: r2 }),
      msg(W.channel, 5 * 3600 - 600, U.ana, W.answer, { threadTs: r2 }),
      msg(W.channel, 4 * 3600, U.dev, W.irrelevant, { threadTs: r3, replyCount: 2, lastRead: r3 }),
      msg(W.channel, 4 * 3600 - 300, U.priya, 'WS03 first note from Priya', { threadTs: r3 }),
      msg(W.channel, 4 * 3600 - 600, U.priya, 'WS03 second note from Priya', { threadTs: r3 }),
      msg(W.channel, 3 * 3600, U.ana, `${mention} ${W.mentioned}`, {
        threadTs: r4,
        replyCount: syncs >= 2 ? 2 : 1,
        lastRead: r4,
        subscribed: true,
        mentions: [a.self],
      }),
      msg(W.channel, 3 * 3600 - 300, U.dev, 'WS03 reply from Dev', { threadTs: r4 }),
    );
    if (syncs >= 2)
      out.push(msg(W.channel, 1800, U.ana, `${mention} ${W.lateMention}`, { threadTs: r4, mentions: [a.self] }));
  }
  return scenario === 'source-timelines'
    ? out.filter((row) => row.channel !== C.design || row.text.startsWith('The checklist is ready.'))
    : out;
}

/** A thread reply, not its parent. */
const isReply = (m) => !!m.threadTs && m.threadTs !== m.ts;

function catalog(a, scenario = 'default') {
  const C = FIXTURE_CONVERSATIONS,
    U = FIXTURE_USERS;
  return [
    ...(scenario === 'catalog-naming'
      ? [
          ...Array.from({ length: 55 }, (_, i) => ({
            id: `GCATALOG${i + 1}`,
            kind: 'mpim',
            name: `mpdm-fixture-${i + 1}`,
            members: [a.self, `UCATALOG${i + 1}`],
            starred: i === 0 ? 1 : 0,
          })),
          { id: 'DNATIVEONLY', kind: 'im', name: 'UNATIVEONLY', user: 'UNATIVEONLY' },
          { id: 'GPARTIAL', kind: 'mpim', name: 'mdmm-fixture-partial-1', members: [a.self, 'UCATALOG1', 'UMISSING'] },
          { id: 'GMISSING', kind: 'mpim', name: 'mpdm-fixture-missing-1', members: [a.self, 'UMISSING'] },
          { id: 'GUNKNOWN', kind: 'mpim', name: 'mpdm-fixture-unknown-1' },
          { id: 'GCUSTOM', kind: 'mpim', name: 'Custom Group', members: [a.self, 'UCATALOG1'] },
        ]
      : []),
    ...(scenario === 'inbox-conversations'
      ? Array.from({ length: 55 }, (_, i) => ({
          id: `DINBOX${i + 1}`,
          kind: 'im',
          name: '',
          user: U.ana,
          members: [a.self, U.ana],
        }))
      : []),
    ...(scenario === 'recent-rail'
      ? [
          ...Array.from({ length: 20 }, (_, i) => ({
            id: `DRECENT${i + 1}`,
            kind: 'im',
            name: `URECENT${i + 1}`,
            user: `URECENT${i + 1}`,
            members: [a.self, `URECENT${i + 1}`],
          })),
          ...Array.from({ length: 60 }, (_, i) => ({
            id: `CRAIL${i + 1}`,
            kind: 'channel',
            name: `rail-${String(i + 1).padStart(2, '0')}`,
            memberCount: 2,
          })),
        ]
      : []),
    ...(scenario === 'ws03-threads'
      ? [{ id: FIXTURE_WS03.channel, kind: 'channel', name: FIXTURE_WS03.name, priority: 0.5, memberCount: 5 }]
      : []),
    { id: C.dm, kind: 'im', name: '', user: U.ana, members: [a.self, U.ana] },
    { id: C.group, kind: 'mpim', name: 'mpdm-me--anna--dev-1', members: [a.self, U.ana, U.dev] },
    {
      id: C.design,
      kind: 'channel',
      name: scenario === 'source-timelines' ? 'release-planning' : 'design',
      starred: 1,
      priority: 0.9,
      memberCount: 12,
      ...(scenario === 'source-timelines' ? { members: [a.self, U.ana] } : {}),
    },
    { id: C.random, kind: 'channel', name: 'random', muted: 1, priority: 0.2, memberCount: 80 },
    {
      id: C.eng,
      kind: 'private',
      name: scenario === 'assistant-dock' ? 'finance-sync' : 'eng',
      ...(scenario === 'assistant-dock' ? { starred: 1 } : {}),
      priority: 0.7,
      memberCount: 9,
    },
    { id: C.announcements, kind: 'channel', name: 'announcements', priority: 0.1, memberCount: 300 },
  ];
}

function openStore(Database, dbPath, env) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const fresh = !existsSync(dbPath);
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  if (fresh) db.exec(readFileSync(SCHEMA_SQL, 'utf8'));
  db.exec(ERASURES_SQL);
  db.exec(REACTIONS_SQL);
  const scenario = env.SLACRAWL_STUB_SCENARIO ?? 'default';
  if (scenario === 'schema-drift') db.pragma('user_version = 99');
  if (scenario === 'ext-drift') db.prepare('UPDATE brief_ext SET version = 99 WHERE id = 1').run();
  return db;
}

function stateOf(dbPath) {
  try {
    return JSON.parse(readFileSync(join(dirname(dbPath), '.fixture-state.json'), 'utf8'));
  } catch {
    return { syncs: 0 };
  }
}
function saveState(dbPath, state) {
  writeFileSync(join(dirname(dbPath), '.fixture-state.json'), JSON.stringify(state));
}

function stamp(nowMs) {
  return new Date(nowMs).toISOString();
}
/** The conversation ids a SLACRAWL_STUB_REFUSE* knob names. */
function refused(env, key) {
  return new Set(
    (env[key] ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
  );
}
function refusalCode(env) {
  return env.SLACRAWL_STUB_REFUSE_CODE || 'restricted_action';
}

function writeUser(db, a, u, nowMs) {
  const raw = {
    id: u.id,
    team_id: u.homeTeam ?? a.team,
    is_app_user: false,
    profile: { email: u.email ?? '', phone: u.phone ?? '', real_name: u.real, display_name: u.display },
  };
  db.prepare(
    `INSERT OR REPLACE INTO users(id,workspace_id,name,real_name,display_name,title,is_bot,is_deleted,raw_json,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    u.id,
    a.team,
    u.name,
    u.real ?? null,
    u.display ?? null,
    u.title ?? null,
    u.bot ? 1 : 0,
    u.deleted ? 1 : 0,
    JSON.stringify(raw),
    stamp(nowMs),
  );
}

/** Like the fork's write gate (brief-v0.2.6): an erased identity is never stored again. */
function erased(db, channel, ts) {
  return !!db.prepare('SELECT 1 FROM brief_erasures WHERE channel_id=? AND ts=?').get(channel, ts);
}
const ERASURES_SQL = `CREATE TABLE IF NOT EXISTS brief_erasures (
  channel_id text not null, ts text not null, erased_at text not null, primary key (channel_id, ts))`;

function writeMessage(db, a, m, nowMs) {
  if (erased(db, m.channel, m.ts)) return;
  const raw = { type: 'message', ts: m.ts, text: m.text };
  if (m.botId) raw.bot_id = m.botId;
  // Slack's reactions as the fixture's `react` left them, else the corpus's (brief-v0.2.9).
  const held = heldReactions(db, m.channel, m.ts);
  if (held) {
    if (held.length) raw.reactions = held;
  } else if (m.reactions)
    raw.reactions = m.reactions.map((r) => ({ name: r.name, users: r.users, count: r.users.length }));
  if (m.lastRead) raw.last_read = m.lastRead;
  if (m.subscribed !== undefined) raw.subscribed = m.subscribed;
  // Like the real helper's upsert: a message it already holds is updated in place (it keeps its rowid), never replaced.
  db.prepare(
    `INSERT INTO messages(channel_id,ts,workspace_id,user_id,subtype,client_msg_id,thread_ts,parent_user_id,text,normalized_text,
    reply_count,latest_reply,edited_ts,deleted_ts,source_rank,source_name,raw_json,updated_at) VALUES(?,?,?,?,?,NULL,?,NULL,?,?,?,NULL,?,'',1,'api-user',?,?)
    ON CONFLICT(channel_id,ts) DO UPDATE SET workspace_id=excluded.workspace_id,user_id=excluded.user_id,subtype=excluded.subtype,thread_ts=excluded.thread_ts,
      text=excluded.text,normalized_text=excluded.normalized_text,reply_count=excluded.reply_count,edited_ts=excluded.edited_ts,raw_json=excluded.raw_json,
      updated_at=excluded.updated_at`,
  ).run(
    m.channel,
    m.ts,
    a.team,
    m.user ?? '',
    m.subtype ?? '',
    m.threadTs ?? '',
    m.text,
    m.text.toLowerCase(),
    m.replyCount ?? 0,
    m.edited ?? '',
    JSON.stringify(raw),
    stamp(nowMs),
  );
  for (const target of m.mentions ?? [])
    db.prepare(
      "INSERT OR REPLACE INTO message_mentions(channel_id,ts,mention_type,target_id,display_text,updated_at) VALUES(?,?,'user',?,NULL,?)",
    ).run(m.channel, m.ts, target, stamp(nowMs));
  for (const f of m.files ?? []) {
    const url = f.url === null ? null : `https://files.slack.com/files-pri/${a.team}-${f.id}/download/${f.name}`;
    db.prepare(
      `INSERT OR REPLACE INTO message_files(workspace_id,channel_id,ts,file_id,user_id,name,title,mimetype,mode,size,url_private,url_private_download,raw_json,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'{}',?)`,
    ).run(
      a.team,
      m.channel,
      m.ts,
      f.id,
      m.user ?? '',
      f.name,
      f.name,
      f.mime,
      f.mode ?? 'hosted',
      f.size,
      url,
      url,
      stamp(nowMs),
    );
  }
}

function writeChannel(db, a, c, nowMs) {
  const kind = c.kind === 'channel' ? 'public_channel' : c.kind === 'private' ? 'private_channel' : c.kind;
  const raw = {
    id: c.id,
    name: c.name,
    ...(c.kind === 'im' ? { is_im: true, user: c.user } : {}),
    ...(c.kind === 'mpim' ? { is_mpim: true, members: c.members } : {}),
  };
  db.prepare(
    `INSERT OR REPLACE INTO channels(id,workspace_id,name,kind,topic,purpose,is_private,is_archived,is_shared,is_general,raw_json,updated_at)
    VALUES(?,?,?,?,'','',?,0,0,0,?,?)`,
  ).run(c.id, a.team, c.name || c.id, kind, c.kind === 'channel' ? 0 : 1, JSON.stringify(raw), stamp(nowMs));
}

/** Runs one `slacrawl brief <command>`; returns the exit status. */
export async function runSlacrawlFixture(argv, env, io, Database, signal) {
  const emit = (event, fields = {}) => io.stdout.write(`${JSON.stringify({ event, ...fields })}\n`);
  const fail = (code, status) => {
    emit('error', { code });
    return status;
  };
  const scenario = env.SLACRAWL_STUB_SCENARIO ?? 'default';
  if (argv[0] !== 'brief') return fail('usage', 2);
  const command = argv[1];
  const flag = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i > 0 ? argv[i + 1] : undefined;
  };
  const a = account(env);
  const nowMs = fixtureNow(env);
  if (scenario === 'malformed') {
    io.stdout.write('panic: fixture malformed output\n');
    return 2;
  }
  if (scenario === 'stall') {
    emit('start', { command });
    await new Promise((res) => {
      if (signal.aborted) res();
      else signal.addEventListener('abort', res, { once: true });
    });
    return 143;
  }
  // `erase-message` (brief-v0.2.6, erase-helper-cached-records) is offline: no session, no Slack, one transaction.
  if (command === 'erase-message') {
    const dbPath = flag('db');
    const team = flag('team');
    const channel = flag('conversation');
    const ts = flag('ts');
    if (!dbPath || !team || !channel || !ts || !existsSync(dbPath)) return fail('usage', 2);
    const db = openStore(Database, dbPath, env);
    try {
      const self = db.prepare('SELECT team_id FROM brief_self WHERE id=1').get();
      if (self && self.team_id !== team) return fail('identity-mismatch', 1);
      const done = db.transaction(() => {
        const held = !!db.prepare('SELECT 1 FROM messages WHERE channel_id=? AND ts=?').get(channel, ts);
        for (const table of ['message_mentions', 'message_files', 'messages'])
          db.prepare(`DELETE FROM ${table} WHERE channel_id=? AND ts=?`).run(channel, ts);
        db.prepare('INSERT OR IGNORE INTO brief_erasures(channel_id,ts,erased_at) VALUES(?,?,?)').run(
          channel,
          ts,
          stamp(nowMs),
        );
        return held;
      })();
      emit('done', { erase: { erased: done, remaining: 0, checkpoint: 'truncated' } });
      return 0;
    } finally {
      db.close();
    }
  }
  // `emoji-fetch` (brief-v0.2.8) asks a public image host: it needs no session and gets none.
  if (command === 'emoji-fetch') {
    const dbPath = flag('db'),
      out = flag('out'),
      namesFile = flag('names-file'),
      yieldFile = flag('yield-file');
    if (!dbPath || !out || !namesFile || !yieldFile || !existsSync(dbPath)) return fail('usage', 2);
    if (env.SLACK_TOKEN || env.SLACK_COOKIE) return fail('usage', 2);
    const db = openStore(Database, dbPath, env);
    try {
      emit('start', { command, version: 'fixture', ext_version: 7 });
      let yielded = false;
      for (const name of JSON.parse(readFileSync(namesFile, 'utf8'))) {
        if (existsSync(yieldFile)) {
          yielded = true;
          break;
        }
        const row = db.prepare('SELECT url FROM brief_emoji WHERE name=?').get(name);
        const known = Object.values(FIXTURE_EMOJI).find((e) => e.url && e.url === row?.url);
        if (!row?.url) emit('emoji_image', { emoji_image: { name, outcome: 'not-listed' } });
        else if (env.SLACRAWL_STUB_EMOJI_FETCH === 'unreachable')
          emit('emoji_image', { emoji_image: { name, outcome: 'unreachable' } });
        else if (!known) emit('emoji_image', { emoji_image: { name, outcome: 'http-error' } });
        else {
          const file = createHash('sha256').update(row.url).digest('hex');
          writeFileSync(join(out, `${file}.part`), Buffer.from(known.base64, 'base64'), { mode: 0o600 });
          renameSync(join(out, `${file}.part`), join(out, file));
          emit('emoji_image', { emoji_image: { name, outcome: 'ok', file } });
        }
      }
      emit('done', { emoji_fetch: { yielded } });
      return 0;
    } finally {
      db.close();
    }
  }
  if (command !== 'init-store' && !(env.SLACK_TOKEN ?? '').startsWith('xoxc-fixture')) return fail('invalid-auth', 3);
  if (command !== 'init-store') emit('start', { command, version: 'fixture', ext_version: 7 });
  if (scenario === 'offline' && command !== 'init-store') return fail('offline', 5);
  if (scenario === 'invalid-auth' && command !== 'auth-test' && command !== 'init-store')
    return fail('invalid-auth', 3);

  if (command === 'auth-test') {
    const user = scenario === 'wrong-user' ? 'U9OTHER' : a.self;
    emit('done', {
      team_id: a.team,
      team: a.name,
      user_id: user,
      user: 'me',
      url: `https://${a.domain}.slack.com/`,
      enterprise_id: '',
    });
    return 0;
  }
  if (command === 'auth-signout') {
    emit('done', {});
    return 0;
  }

  const dbPath = flag('db');
  if (!dbPath) return fail('usage', 2);
  const db = openStore(Database, dbPath, env);
  try {
    if (command === 'init-store') {
      emit('done', { ext_version: 7 });
      return 0;
    }
    if (command === 'send' || command === 'send-status')
      return await runSlackSendFixture({ command, db, dbPath, account: a, env, io, nowMs, emit, fail });
    if (command === 'react' || command === 'reaction-status')
      return await runSlackReactionFixture({ command, db, dbPath, account: a, env, io, emit, fail });
    if (command === 'boot') {
      if (flag('yield-file') && existsSync(flag('yield-file'))) {
        emit('yielded', { workspace_id: a.team });
        return 0;
      }
      db.prepare(
        `INSERT OR REPLACE INTO brief_self(id,team_id,team_name,team_domain,team_url,enterprise_id,user_id,user_name,updated_at)
        VALUES(1,?,?,?,?,'',?,'me',?)`,
      ).run(a.team, a.name, a.domain, `https://${a.domain}.slack.com/`, a.self, stamp(nowMs));
      db.prepare('DELETE FROM brief_catalog').run();
      for (const c of catalog(a, scenario))
        db.prepare(
          `INSERT INTO brief_catalog(conversation_id,kind,name,user_id,is_member,is_archived,starred,muted,priority,member_count,updated_at)
          VALUES(?,?,?,?,1,0,?,?,?,?,?)`,
        ).run(
          c.id,
          c.kind,
          c.name,
          c.user ?? '',
          c.starred ?? 0,
          c.muted ?? 0,
          c.priority ?? null,
          c.memberCount ?? null,
          stamp(nowMs),
        );
      // Test-only native-store evidence: catalog-only members/profiles exist before any history walk.
      if (scenario === 'catalog-naming') {
        for (const c of catalog(a, scenario)) writeChannel(db, a, c, nowMs);
        for (const u of users(a, scenario)) writeUser(db, a, u, nowMs);
      }
      db.prepare('DELETE FROM brief_sections').run();
      db.prepare('DELETE FROM brief_section_members').run();
      db.prepare(
        "INSERT INTO brief_sections(section_id,name,emoji,type,position,updated_at) VALUES('S1','Projects','rocket','standard',0,?)",
      ).run(stamp(nowMs));
      db.prepare("INSERT INTO brief_section_members(section_id,conversation_id) VALUES('S1',?)").run(
        FIXTURE_CONVERSATIONS.design,
      );
      db.prepare("INSERT OR REPLACE INTO brief_prefs(key,value) VALUES('vip_users',?)").run(
        JSON.stringify([FIXTURE_USERS.priya]),
      );
      // Test knob: the conversations read fails, offline or otherwise.
      if (env.SLACRAWL_STUB_BOOT === 'offline') return fail('offline', 5);
      if (env.SLACRAWL_STUB_BOOT === 'fail') return fail('failed', 1);
      // brief-v0.2.7: the catalog's counts, before done (names and ids never ride a progress event). An older
      // helper (SLACRAWL_STUB_NO_PROGRESS=1) reports none.
      const quiet = env.SLACRAWL_STUB_NO_PROGRESS === '1';
      const listed = catalog(a, scenario);
      if (!quiet)
        emit('progress', {
          phase: 'catalog',
          channels: listed.filter((c) => c.kind !== 'im' && c.kind !== 'mpim').length,
          direct_messages: listed.filter((c) => c.kind === 'im' || c.kind === 'mpim').length,
        });
      emit('done', {
        boot: {
          team_id: a.team,
          user_id: a.self,
          conversations: catalog(a, scenario).length,
          starred: 1,
          muted: 1,
          sections: 1,
          vips: 1,
          mpdms_complete: true,
        },
      });
      return 0;
    }
    if (command === 'counts') {
      if (flag('yield-file') && existsSync(flag('yield-file'))) {
        emit('yielded', { workspace_id: a.team });
        return 0;
      }
      const state = stateOf(dbPath);
      db.prepare('DELETE FROM brief_counts').run();
      const all = corpus(nowMs, a, state.syncs + 1, scenario);
      for (const c of catalog(a, scenario)) {
        const latest =
          all
            .filter((m) => m.channel === c.id && !isReply(m))
            .map((m) => m.ts)
            .sort()
            .pop() ?? '0000000000.000000';
        const lastRead =
          c.id === FIXTURE_CONVERSATIONS.dm
            ? ts(nowMs, 2 * DAY + 300)
            : c.id === FIXTURE_CONVERSATIONS.design
              ? ts(nowMs, 2 * DAY)
              : latest;
        const kind = c.kind === 'private' ? 'channel' : c.kind;
        db.prepare(
          `INSERT INTO brief_counts(conversation_id,kind,last_read,latest,mention_count,has_unreads,updated_at) VALUES(?,?,?,?,?,?,?)`,
        ).run(
          c.id,
          kind,
          lastRead,
          latest,
          c.id === FIXTURE_CONVERSATIONS.random ? 1 : 0,
          latest > lastRead ? 1 : 0,
          stamp(nowMs),
        );
      }
      // client.counts' threads section: unread replies of followed threads, per conversation (none once read in Slack).
      db.prepare('DELETE FROM brief_thread_counts').run();
      db.prepare('DELETE FROM brief_thread_counts_by_channel').run();
      const unreadByChannel = new Map();
      if (env.SLACRAWL_STUB_THREADS_READ !== '1')
        for (const p of all.filter((m) => m.subscribed && m.threadTs === m.ts)) {
          const unread = all.filter(
            (m) => isReply(m) && m.channel === p.channel && m.threadTs === p.ts && m.ts > (p.lastRead ?? ''),
          ).length;
          if (unread) unreadByChannel.set(p.channel, (unreadByChannel.get(p.channel) ?? 0) + unread);
        }
      db.prepare('INSERT INTO brief_thread_counts(id,has_unreads,mention_count,updated_at) VALUES(1,?,0,?)').run(
        unreadByChannel.size ? 1 : 0,
        stamp(nowMs),
      );
      for (const [id, unread] of unreadByChannel)
        db.prepare(
          'INSERT INTO brief_thread_counts_by_channel(conversation_id,unread_count,mention_count,updated_at) VALUES(?,?,0,?)',
        ).run(id, unread, stamp(nowMs));
      if (env.SLACRAWL_STUB_NO_PROGRESS !== '1')
        emit('progress', { phase: 'counts', conversations: catalog(a, scenario).length, unread: 2 });
      emit('done', {
        counts: {
          conversations: catalog(a, scenario).length,
          unread: 2,
          threads_has_unreads: unreadByChannel.size > 0,
          thread_channels: unreadByChannel.size,
        },
      });
      return 0;
    }
    if (command === 'suggest') {
      if (flag('yield-file') && existsSync(flag('yield-file'))) {
        emit('yielded', { workspace_id: a.team });
        return 0;
      }
      // Test knobs: the suggestion search fails, or waits until it is cancelled.
      if (env.SLACRAWL_STUB_SUGGEST === 'fail') return fail('failed', 1);
      if (env.SLACRAWL_STUB_SUGGEST === 'hang')
        await new Promise((res) => {
          if (signal.aborted) res();
          else signal.addEventListener('abort', res, { once: true });
        });
      if (env.SLACRAWL_STUB_NO_PROGRESS !== '1')
        emit('progress', { phase: 'suggest', reached_ts: ts(nowMs, DAY).split('.')[0] });
      db.prepare('DELETE FROM brief_suggestions').run();
      const rows = [
        [FIXTURE_CONVERSATIONS.design, 6, 1],
        [FIXTURE_CONVERSATIONS.eng, 3, 2],
        [FIXTURE_CONVERSATIONS.random, 0, 1],
        [FIXTURE_CONVERSATIONS.dm, 9, 0],
      ];
      for (const [id, fromMe, mentions] of rows)
        db.prepare(
          'INSERT INTO brief_suggestions(conversation_id,from_me,mentions,last_ts,updated_at) VALUES(?,?,?,?,?)',
        ).run(id, fromMe, mentions, ts(nowMs, DAY), stamp(nowMs));
      if (env.SLACRAWL_STUB_NO_PROGRESS !== '1') emit('progress', { phase: 'suggest', suggested: rows.length });
      emit('done', { suggest: { from_me_total: 18, mentions_total: 4, conversations: rows.length } });
      return 0;
    }
    if (command === 'sync') {
      const file = flag('conversations-file');
      let targets;
      try {
        targets = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        return fail('usage', 2);
      }
      if (scenario === 'rate-paused') {
        emit('rate_limited', { method: 'conversations.history', wait_s: 60 });
        emit('rate_limited', { method: 'conversations.history', wait_s: 60 });
        return fail('rate-paused', 4);
      }
      const state = stateOf(dbPath);
      state.syncs += 1;
      // Counted when it starts, like a real walk that changes the workspace's history even if it is cut short.
      saveState(dbPath, state);
      const all = corpus(nowMs, a, state.syncs, scenario);
      const known = new Map(catalog(a, scenario).map((c) => [c.id, c]));
      const seen = new Set();
      // A long channel (#eng) is walked newest first in pages, a pause between them, each committed as it goes.
      const long = scenario === 'long-channel' || scenario === 'long-channel-stall' ? FIXTURE_CONVERSATIONS.eng : null;
      const pageMs = Number(env.SLACRAWL_STUB_PAGE_MS ?? '50');
      const see = (m) => {
        if (m.user) seen.add(m.user);
        if (m.botId) seen.add(m.botId);
        for (const x of m.mentions ?? []) seen.add(x);
      };
      const refusing = refused(env, 'SLACRAWL_STUB_REFUSE');
      const refusingAfterPage = refused(env, 'SLACRAWL_STUB_REFUSE_AFTER_PAGE');
      const refusingWalkThreads = refused(env, 'SLACRAWL_STUB_REFUSE_WALK_THREADS');
      for (const [i, t] of targets.entries()) {
        if (flag('yield-file') && existsSync(flag('yield-file'))) {
          emit('yielded', { workspace_id: a.team });
          return 0;
        }
        const c = known.get(t.id);
        if (!c) {
          emit('progress', {
            phase: 'conversation',
            conversation_id: t.id,
            done: i + 1,
            total: targets.length,
            unavailable: true,
          });
          continue;
        }
        // Slack refuses the conversation's own request: reported, and the walk goes on with the next one.
        if (refusing.has(t.id)) {
          emit('conversation_error', {
            conversation_id: t.id,
            code: refusalCode(env),
            done: i + 1,
            total: targets.length,
          });
          continue;
        }
        // [since, until): a walk continuing below what it committed names an exclusive upper bound.
        const inWalk = (ts) => (!t.since || ts >= t.since) && (!t.until || ts < t.until);
        // A reply comes with its thread, and a thread only with a parent inside the walk.
        const walked = all.filter(
          (m) => m.channel === t.id && (t.since ? m.ts >= t.since : true) && inWalk(isReply(m) ? m.threadTs : m.ts),
        );
        db.transaction(() => writeChannel(db, a, c, nowMs))();
        // Slack refuses the conversation's second history page: the first one is committed, then the refusal.
        if (refusingAfterPage.has(t.id)) {
          const page = new Set(
            walked
              .filter((m) => !isReply(m))
              .sort((x, y) => (x.ts < y.ts ? 1 : -1))
              .slice(0, 200)
              .map((m) => m.ts),
          );
          db.transaction(() => {
            for (const m of walked)
              if (page.has(isReply(m) ? m.threadTs : m.ts)) {
                writeMessage(db, a, m, nowMs);
                see(m);
              }
          })();
          emit('progress', { phase: 'page', conversation_id: t.id, messages: page.size });
          emit('conversation_error', {
            conversation_id: t.id,
            code: refusalCode(env),
            done: i + 1,
            total: targets.length,
          });
          continue;
        }
        // Slack refuses the replies of the walk's threads (fork brief-v0.2.4): each is reported, the walk goes on without them.
        const refusedThreads = refusingWalkThreads.has(t.id)
          ? [...new Set(walked.filter(isReply).map((m) => m.threadTs))].sort()
          : [];
        const mine = walked.filter((m) => !(isReply(m) && refusedThreads.includes(m.threadTs)));
        for (const thread of refusedThreads)
          emit('thread_error', {
            conversation_id: t.id,
            thread_ts: thread,
            code: refusalCode(env),
            done: i,
            total: targets.length,
          });
        if (t.id === long) {
          const parents = mine.filter((m) => !isReply(m)).sort((x, y) => (x.ts < y.ts ? 1 : -1));
          for (let p = 0; p * 200 < parents.length; p++) {
            const page = parents.slice(p * 200, p * 200 + 200);
            const tss = new Set(page.map((m) => m.ts));
            db.transaction(() => {
              for (const m of mine)
                if (tss.has(isReply(m) ? m.threadTs : m.ts)) {
                  writeMessage(db, a, m, nowMs);
                  see(m);
                }
            })();
            emit('progress', {
              phase: 'page',
              conversation_id: t.id,
              messages: Math.min(parents.length, (p + 1) * 200),
            });
            if (flag('yield-file') && existsSync(flag('yield-file'))) {
              emit('yielded', { workspace_id: a.team });
              return 0;
            }
            // The stall variant's first walk goes silent after two pages, as a request that never answers.
            if (scenario === 'long-channel-stall' && !t.until && p === 1) {
              // A timer keeps a spawned stub alive until Brief kills it.
              await new Promise((res) => {
                const keep = setInterval(() => {}, 1000);
                const end = () => {
                  clearInterval(keep);
                  res();
                };
                if (signal?.aborted) end();
                else signal?.addEventListener('abort', end, { once: true });
              });
              return 143;
            }
            await new Promise((res) => {
              const timer = setTimeout(res, pageMs);
              signal?.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  res();
                },
                { once: true },
              );
            });
            if (signal?.aborted) return 143;
          }
        } else {
          db.transaction(() => {
            for (const m of mine) {
              writeMessage(db, a, m, nowMs);
              see(m);
            }
          })();
        }
        for (const member of c.members ?? []) seen.add(member);
        if (c.user) seen.add(c.user);
        emit('progress', { phase: 'conversation', conversation_id: t.id, done: i + 1, total: targets.length });
      }
      seen.add(a.self);
      const people = users(a, scenario).filter((u) => seen.has(u.id));
      db.transaction(() =>
        people.forEach((u, i) => {
          writeUser(db, a, u, nowMs);
          emit('progress', { phase: 'users', done: i + 1, total: people.length });
        }),
      )();
      emit('done', { workspace_id: a.team, conversations: targets.length });
      return 0;
    }
    if (command === 'threads') {
      if (flag('yield-file') && existsSync(flag('yield-file'))) {
        emit('yielded', { workspace_id: a.team });
        return 0;
      }
      // The followed-threads view: threads the user follows, newest reply first, down to --until-ts.
      const until = flag('until-ts') ?? '';
      const all = corpus(nowMs, a, stateOf(dbPath).syncs + 1, scenario);
      const followed = all
        .filter((m) => m.subscribed && m.threadTs === m.ts)
        .map((p) => ({
          p,
          latest:
            all
              .filter((m) => isReply(m) && m.threadTs === p.ts && m.channel === p.channel)
              .map((m) => m.ts)
              .sort()
              .pop() ?? '',
        }))
        .filter((t) => t.latest && t.latest > until)
        .sort((x, y) => (x.latest < y.latest ? 1 : -1));
      // A view longer than the page cap stops after its newest threads, not reaching --until-ts.
      const cap = Number(env.SLACRAWL_STUB_THREAD_PAGE_CAP ?? '0');
      const listed = cap > 0 ? followed.slice(0, cap) : followed;
      for (const { p, latest } of listed)
        db.prepare(
          `INSERT INTO brief_threads(conversation_id,thread_ts,latest_reply,last_read,reply_count,subscribed,seen_at) VALUES(?,?,?,?,?,1,?)
          ON CONFLICT(conversation_id,thread_ts) DO UPDATE SET latest_reply=excluded.latest_reply,last_read=excluded.last_read,reply_count=excluded.reply_count,seen_at=excluded.seen_at`,
        ).run(p.channel, p.ts, latest, p.lastRead ?? '', p.replyCount ?? 0, stamp(nowMs));
      emit('progress', { phase: 'page', done: 1, threads: listed.length });
      emit('done', {
        threads: {
          pages: 1,
          threads: listed.length,
          newest_latest_reply: listed[0]?.latest ?? '',
          reached: listed.length === followed.length,
        },
      });
      return 0;
    }
    if (command === 'replies') {
      if (flag('yield-file') && existsSync(flag('yield-file'))) {
        emit('yielded', { workspace_id: a.team });
        return 0;
      }
      let threads;
      try {
        threads = JSON.parse(readFileSync(flag('threads-file'), 'utf8'));
      } catch {
        return fail('usage', 2);
      }
      const all = corpus(nowMs, a, stateOf(dbPath).syncs + 1, scenario);
      const known = new Map(catalog(a, scenario).map((c) => [c.id, c]));
      let read = 0,
        unavailable = 0,
        failed = 0,
        messages = 0;
      const seen = new Set([a.self]);
      const refusing = new Set([
        ...refused(env, 'SLACRAWL_STUB_REFUSE'),
        ...refused(env, 'SLACRAWL_STUB_REFUSE_THREADS'),
      ]);
      db.transaction(() => {
        threads.forEach((t, i) => {
          const c = known.get(t.conversation);
          if (!c) {
            unavailable++;
            emit('progress', {
              phase: 'thread',
              conversation_id: t.conversation,
              done: i + 1,
              total: threads.length,
              unavailable: true,
            });
            return;
          }
          if (refusing.has(t.conversation)) {
            failed++;
            emit('thread_error', {
              conversation_id: t.conversation,
              thread_ts: t.thread_ts,
              code: refusalCode(env),
              done: i + 1,
              total: threads.length,
            });
            return;
          }
          writeChannel(db, a, c, nowMs);
          for (const m of all) {
            // Like conversations.replies: the thread's parent always comes back, whatever `since` is.
            if (
              m.channel !== t.conversation ||
              m.threadTs !== t.thread_ts ||
              (t.since && m.ts < t.since && m.ts !== t.thread_ts)
            )
              continue;
            writeMessage(db, a, m, nowMs);
            messages++;
            if (m.user) seen.add(m.user);
          }
          read++;
          emit('progress', { phase: 'thread', conversation_id: t.conversation, done: i + 1, total: threads.length });
        });
        for (const u of users(a, scenario).filter((x) => seen.has(x.id))) writeUser(db, a, u, nowMs);
      })();
      emit('done', { workspace_id: a.team, replies: { threads: read, unavailable, failed, messages } });
      return 0;
    }
    if (command === 'sweep') {
      if (flag('yield-file') && existsSync(flag('yield-file'))) {
        emit('yielded', { workspace_id: a.team });
        return 0;
      }
      let list;
      try {
        list = JSON.parse(readFileSync(flag('conversations-file'), 'utf8'));
      } catch {
        return fail('usage', 2);
      }
      const all = corpus(nowMs, a, stateOf(dbPath).syncs + 1, scenario);
      const result = { conversations: list.length, ok: 0, unsupported: 0, errors: 0, hits: 0, pages: 0 };
      db.transaction(() => {
        for (const item of list) {
          if (item.conversation === FIXTURE_SWEEP_UNSUPPORTED) {
            db.prepare(
              `INSERT INTO brief_sweep_state(conversation_id,status,error_code,newest_hit_ts,pages,swept_at) VALUES(?,'unsupported','scope-ignored','',1,?)
              ON CONFLICT(conversation_id) DO UPDATE SET status='unsupported',error_code='scope-ignored',pages=1,swept_at=excluded.swept_at`,
            ).run(item.conversation, stamp(nowMs));
            result.unsupported++;
            result.pages++;
            emit('progress', {
              phase: 'conversation',
              conversation_id: item.conversation,
              status: 'unsupported',
              hits: 0,
              discarded: 1,
              pages: 1,
              reason: 'scope-ignored',
            });
            continue;
          }
          const hits = all.filter(
            (m) => m.channel === item.conversation && isReply(m) && (!item.after_ts || m.ts > item.after_ts),
          );
          for (const h of hits)
            db.prepare(
              `INSERT INTO brief_sweep_hits(conversation_id,reply_ts,thread_ts,seen_at) VALUES(?,?,?,?)
              ON CONFLICT(conversation_id,reply_ts) DO UPDATE SET thread_ts=excluded.thread_ts,seen_at=excluded.seen_at`,
            ).run(item.conversation, h.ts, h.threadTs, stamp(nowMs));
          const newest =
            hits
              .map((h) => h.ts)
              .sort()
              .pop() ?? '';
          db.prepare(
            `INSERT INTO brief_sweep_state(conversation_id,status,error_code,newest_hit_ts,pages,swept_at) VALUES(?,'ok','',?,1,?)
            ON CONFLICT(conversation_id) DO UPDATE SET status='ok',error_code='',pages=1,swept_at=excluded.swept_at,
              newest_hit_ts=CASE WHEN excluded.newest_hit_ts>brief_sweep_state.newest_hit_ts THEN excluded.newest_hit_ts ELSE brief_sweep_state.newest_hit_ts END`,
          ).run(item.conversation, newest, stamp(nowMs));
          result.ok++;
          result.hits += hits.length;
          result.pages++;
          emit('progress', {
            phase: 'conversation',
            conversation_id: item.conversation,
            status: 'ok',
            hits: hits.length,
            discarded: 0,
            pages: 1,
          });
        }
      })();
      emit('done', { sweep: result });
      return 0;
    }
    if (command === 'emoji') {
      // Test knob: Slack refuses the emoji list.
      if (env.SLACRAWL_STUB_EMOJI === 'fail') return fail('failed', 1);
      if (env.SLACRAWL_STUB_EMOJI === 'rate-paused') return fail('rate-paused', 4);
      const listed = Object.entries(FIXTURE_EMOJI);
      db.transaction(() => {
        db.prepare('DELETE FROM brief_emoji WHERE team_id=?').run(a.team);
        for (const [name, e] of listed)
          db.prepare('INSERT INTO brief_emoji(team_id,name,url,alias_for,updated_at) VALUES(?,?,?,?,?)').run(
            a.team,
            name,
            e.url ?? null,
            e.alias ?? null,
            stamp(nowMs),
          );
      })();
      emit('progress', { phase: 'emoji', listed: listed.length });
      emit('done', { emoji: { listed: listed.length } });
      return 0;
    }
    if (command === 'files-fetch') {
      const id = flag('file'),
        out = flag('output');
      if (!id || !out) return fail('usage', 2);
      const row = db.prepare('SELECT name, url_private_download u FROM message_files WHERE file_id=?').get(id);
      if (scenario === 'file-gone' || !row || !row.u || id === 'F3GONE') return fail('file-gone', 1);
      const bytes = Buffer.from(`fixture bytes of ${row.name}\n`);
      writeFileSync(out, bytes, { mode: 0o600 });
      emit('done', { file: { file_id: id, size: bytes.length, sha256: 'fixture' } });
      return 0;
    }
    return fail('usage', 2);
  } finally {
    db.close();
  }
}

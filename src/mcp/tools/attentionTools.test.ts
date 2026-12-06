/**
 * Ask's attention filters (add-ask-attention-filters, brief-mcp-tools
 * "Attention filters", "Slack reply chains", the amended "Inbox presentation
 * does not narrow Ask records", "Listing continuations preserve scope" and
 * "Optional filters accept absence"): every scenario of the spec delta,
 * through the tool handlers over one profile with Gmail, Slack and Notes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { open, type Db } from '../../db/index';
import { indexAll, seedRecord, startChatUnreadAt } from '../../db/rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { projectionStatus } from '../../db/source/sourceProjection';
import { runRagSearch } from '../../db/rag/search';
import { listInboxFeed } from '../../db/inbox/inboxFeed';
import { inboxAccountCounts } from '../../db/inbox/inboxMembership';
import { setRecordRead } from '../../db/inbox/recordReadState';
import { ragIndexing } from '../../db/rag/indexer';
import { setSlackThreadState } from '../../db/slack/slackConversations';
import {
  applySlackCounts,
  catalogEntry,
  party,
  slackHarness,
  slackMessage,
  slackTs,
  ME,
  TEAM,
  type SlackHarness,
  type SlackPayload,
} from '../../db/testing/slack';
import { listRecordsTool } from './listRecords';
import { countRecordsTool } from './counts';
import { findPeopleTool } from './people';
import { getRecords } from './getRecord';
import { search } from './search';
import { withoutNulls } from './scope';
import { fakeRetrieval, TEST_NOW, toolDeps } from './testing';
import type { ToolOutcome } from './types';

let db: Db;
beforeEach(async () => {
  db = open(':memory:');
  await stepContactProjection(db, 'US');
});
afterEach(() => db.close());

const S = Math.floor(TEST_NOW / 1000);
/** Minutes before the test clock (Tuesday 2026-09-22, 10:00 in New York). */
const ago = (minutes: number) => slackTs(S - minutes * 60);
const at = (minutes: number) => TEST_NOW - minutes * 60_000;
const ANA = party('U1ANA', 'Ana Costa');
/** Ask's default unread window starts at local midnight 30 days before the test clock's day (2026-08-23 in New York). */
const DEFAULT_FROM = Date.parse('2026-08-23T04:00:00Z');
const DEV = party('U2DEV', 'Dev Patel');

interface Profile {
  t: SlackHarness;
  slack: Record<string, string>;
}

/**
 * Slack: a DM with Ana read up to between its messages; #design read to now,
 * with a followed thread read to its first reply, a direct mention, an
 * @channel announcement, a top-level message and a reply whose parent is
 * older than the window; muted #random read a week ago, with a mention this
 * week and one two weeks ago. Gmail: unread, read, sent, filed and a message
 * read in Gmail but marked unread in Brief. A note, which has no Inbox.
 */
async function profile(): Promise<Profile> {
  const t = slackHarness(
    [
      catalogEntry('D1', 'im', { name: 'Ana Costa' }),
      catalogEntry('C1', 'channel', { name: 'design' }),
      catalogEntry('C2', 'channel', { name: 'random', muted: true }),
    ],
    db,
  );
  const card: SlackPayload = {
    source: 'slack',
    type: 'profile',
    nativeKey: 'profile:U1ANA',
    teamId: TEAM,
    userId: 'U1ANA',
    handle: ANA.value,
    realName: 'Ana Costa',
    displayName: null,
    jobTitle: null,
    email: 'ana@example.test',
    phone: null,
    bot: false,
    deactivated: false,
    external: false,
    self: false,
    context: 'work',
    title: 'Ana Costa',
    timestamp: null,
    body: '',
    bodyFormat: 'text',
    bodyStatus: 'source-empty',
  } as SlackPayload;
  const m = {
    dmOld: slackMessage({
      conversation: 'D1',
      kind: 'im',
      name: 'Ana Costa',
      ts: ago(600),
      from: ANA,
      to: [ME],
      body: 'Old note',
    }),
    dmNew: slackMessage({
      conversation: 'D1',
      kind: 'im',
      name: 'Ana Costa',
      ts: ago(300),
      from: ANA,
      to: [ME],
      body: 'Can we talk tomorrow',
    }),
    dmNewer: slackMessage({
      conversation: 'D1',
      kind: 'im',
      name: 'Ana Costa',
      ts: ago(280),
      from: ANA,
      to: [ME],
      body: 'Ping me',
    }),
    parent: slackMessage({
      conversation: 'C1',
      name: '#design',
      ts: ago(900),
      from: DEV,
      threadTs: ago(900),
      replyCount: 2,
      body: 'New onboarding mockups',
    }),
    reply1: slackMessage({
      conversation: 'C1',
      name: '#design',
      ts: ago(800),
      from: ANA,
      threadTs: ago(900),
      body: 'Spec attached quokka',
    }),
    reply2: slackMessage({
      conversation: 'C1',
      name: '#design',
      ts: ago(200),
      from: DEV,
      threadTs: ago(900),
      body: 'Updated the flow',
    }),
    orphan: slackMessage({
      conversation: 'C1',
      name: '#design',
      ts: ago(400),
      from: DEV,
      threadTs: ago(60 * 24 * 60),
      body: 'Late reply to an old thread',
    }),
    mention: slackMessage({
      conversation: 'C1',
      name: '#design',
      ts: ago(100),
      from: DEV,
      body: 'hi <@U0ME> look',
      mentionsSelf: true,
    }),
    channel: slackMessage({
      conversation: 'C1',
      name: '#design',
      ts: ago(120),
      from: DEV,
      body: '<!channel> deploy at 5',
    }),
    top: slackMessage({ conversation: 'C1', name: '#design', ts: ago(50), from: DEV, body: 'Lunch?' }),
    mutedMention: slackMessage({
      conversation: 'C2',
      name: '#random',
      ts: ago(150),
      from: ANA,
      body: 'ping <@U0ME>',
      mentionsSelf: true,
    }),
    oldMention: slackMessage({
      conversation: 'C2',
      name: '#random',
      ts: ago(14 * 24 * 60),
      from: ANA,
      body: 'old ping <@U0ME>',
      mentionsSelf: true,
    }),
  };
  t.send([card, ...Object.values(m)]);
  applySlackCounts(
    db,
    t.account,
    [
      { conversationId: 'D1', lastRead: ago(450), latest: ago(280), mentionCount: 0 },
      { conversationId: 'C1', lastRead: slackTs(S), latest: ago(50), mentionCount: 1 },
      { conversationId: 'C2', lastRead: ago(7 * 24 * 60), latest: ago(150), mentionCount: 1 },
    ],
    TEST_NOW,
  );
  setSlackThreadState(db, t.account, 'C1', ago(900), true, ago(800));
  const mail = (key: string, minutes: number, labels: string[], sender = 'bob@example.test') =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        p.timestamp = at(minutes);
        p.title = key;
        if (p.source === 'gmail') {
          p.labels = labels;
          p.participants = [{ role: 'sender', kind: 'email', value: sender }];
        }
      },
    });
  mail('unread', 250, ['INBOX', 'UNREAD'], 'ana@example.test');
  mail('read', 260, ['INBOX']);
  mail('sent', 270, ['SENT']);
  mail('filed', 275, ['Project', 'UNREAD']);
  mail('marked', 290, ['INBOX']);
  setRecordRead(db, 'gmail:marked', false, TEST_NOW);
  seedRecord(db, 'apple-notes', 'note');
  await indexAll(db);
  for (
    let i = 0;
    i < 40 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  return { t, slack: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, t.record(v.nativeKey).id])) };
}

const data = (out: ToolOutcome): Record<string, unknown> => {
  if (!out.ok) throw new Error(out.error);
  return out.data;
};
const ids = (out: ToolOutcome): string[] => (data(out).records as { id: string }[]).map((r) => r.id);
const groups = (out: ToolOutcome) => data(out).groups as Array<Record<string, unknown> & { count: number }>;

describe('Attention filters', () => {
  // Value: protects=scenario "What's unread in Slack"; fails_when=read Slack messages are listed or unread ones are missing; why_new=unread is new; seam=list_records -> unreadInboxWalks per account
  it('lists the Slack messages Inbox shows as unread, newest first, and no read one', async () => {
    const { slack } = await profile();
    const out = await listRecordsTool(toolDeps(db), { sources: ['slack'], unread: true });
    expect(ids(out)).toEqual([slack.mutedMention, slack.reply2, slack.dmNewer, slack.dmNew]);
    // Exactly the Inbox page's Slack rows under its Unread filter.
    const feed = listInboxFeed(db, { limit: 1000, unread: true }, TEST_NOW).rows.map((r) => r.id);
    expect(ids(out).sort()).toEqual(feed.filter((id) => Object.values(slack).includes(id)).sort());
    expect(data(out).scope).toEqual({
      sources: ['slack'],
      inbox: true,
      unread: true,
      from: DEFAULT_FROM,
      allDayFrom: Date.parse('2026-08-23T00:00:00Z'),
      window: { from: '2026-08-23', default: true, days: 30 },
    });
    expect(data(out).windowNote).toMatch(/only the last 30 days were included.*another period.*pass from\/to/);
  });

  // Value: protects=scenario "Read choice in Brief wins" and that nothing is written; fails_when=the provider flag is read alone, or the read writes read state or a label; why_new=unread is new; seam=record_read_state
  it('lists a Gmail message the user marked unread in Brief, and writes nothing', async () => {
    await profile();
    const before = {
      state: db.prepare('SELECT * FROM record_read_state ORDER BY record_id').all(),
      labels: db.prepare('SELECT * FROM gmail_message_labels ORDER BY 1,2').all(),
    };
    const out = await listRecordsTool(toolDeps(db), { sources: ['gmail'], unread: true });
    expect(ids(out)).toEqual(['gmail:unread', 'gmail:marked']);
    await countRecordsTool(toolDeps(db), { groupBy: 'source', unread: true });
    expect({
      state: db.prepare('SELECT * FROM record_read_state ORDER BY record_id').all(),
      labels: db.prepare('SELECT * FROM gmail_message_labels ORDER BY 1,2').all(),
    }).toEqual(before);
    // And the other way: a message unread in Gmail that the user opened in Brief is not unread.
    setRecordRead(db, 'gmail:unread', true, TEST_NOW);
    expect(ids(await listRecordsTool(toolDeps(db), { sources: ['gmail'], unread: true }))).toEqual(['gmail:marked']);
  });

  // Value: protects=scenario "Inbox count by source"; fails_when=counts differ from Inbox or a source without an Inbox gets a group; why_new=inbox is new; seam=count_records -> inboxMemberSql
  it('counts the Inbox items each Inbox source holds, and nothing for a source without an Inbox', async () => {
    await profile();
    const out = await countRecordsTool(toolDeps(db), { groupBy: 'source', inbox: true });
    const bySource = Object.fromEntries(groups(out).map((g) => [g.source, g.count]));
    const inbox = Object.fromEntries(inboxAccountCounts(db, {}).map((c) => [c.source, c.count]));
    expect(bySource).toEqual(inbox);
    expect(bySource).toEqual({ gmail: 3, slack: 8 });
    expect(bySource).not.toHaveProperty('apple-notes');
  });

  // Value: protects=scenario "Sent mail is not in the Inbox" and the amended "Explicit Inbox filter": only with inbox are sent and filed mail left out; fails_when=inbox does not narrow, or the default narrows; why_new=inbox is new; seam=list_records
  it('leaves sent and filed Gmail out under inbox, and lists them without it', async () => {
    await profile();
    expect(ids(await listRecordsTool(toolDeps(db), { sources: ['gmail'], inbox: true }))).toEqual([
      'gmail:unread',
      'gmail:read',
      'gmail:marked',
    ]);
    expect(ids(await listRecordsTool(toolDeps(db), { sources: ['gmail'] }))).toEqual([
      'gmail:unread',
      'gmail:read',
      'gmail:sent',
      'gmail:filed',
      'gmail:marked',
    ]);
  });

  // Value: protects=scenario "Mentions this week": direct mentions this week, muted channels included, no @channel and nothing older; fails_when=mentions read text, skip muted channels or ignore the bounds; why_new=mentionsMe is new; seam=list_records -> mentionsMeSql
  it("lists this week's direct mentions, in muted channels too, and no @channel announcement", async () => {
    const { slack } = await profile();
    const out = await listRecordsTool(toolDeps(db), { mentionsMe: true, from: '2026-09-21', to: '2026-09-28' });
    expect(ids(out)).toEqual([slack.mention, slack.mutedMention]);
    expect(ids(await listRecordsTool(toolDeps(db), { mentionsMe: true }))).toEqual([
      slack.mention,
      slack.mutedMention,
      slack.oldMention,
    ]);
    expect(data(out).scope).toMatchObject({ mentionsMe: true });
  });

  // Value: protects=scenario "Mentions with no mention source"; fails_when=a source without mentions guesses some; why_new=mentionsMe is new; seam=count_records
  it('counts no mention in a source that reports none', async () => {
    await profile();
    expect(
      data(await countRecordsTool(toolDeps(db), { groupBy: 'source', mentionsMe: true, sources: ['gmail'] })).total,
    ).toBe(0);
    expect(data(await countRecordsTool(toolDeps(db), { groupBy: 'source', mentionsMe: true })).total).toBe(3);
  });

  // Value: protects=scenario "Indexing": unread lists what is indexed and says it may be incomplete; fails_when=the note is missing; why_new=unread is new; seam=ragIndexing
  it('lists the unread records indexed so far, with a note while indexing', async () => {
    await profile();
    seedRecord(db, 'gmail', 'late', {
      edit: (p) => {
        p.timestamp = at(1);
        if (p.source === 'gmail') p.labels = ['INBOX', 'UNREAD'];
      },
    });
    expect(ragIndexing(db)).toBe(true);
    const out = await listRecordsTool(toolDeps(db), { sources: ['gmail'], unread: true });
    expect(ids(out)).toEqual(['gmail:unread', 'gmail:marked']);
    expect(data(out)).toMatchObject({ indexing: true, incomplete: expect.stringMatching(/may be incomplete/) });
    expect(data(await countRecordsTool(toolDeps(db), { groupBy: 'source', unread: true }))).toMatchObject({
      indexing: true,
    });
  });

  // Value: protects=scenario "Unread from a person": unread combines with a Contact across sources; fails_when=the filters do not combine or a source drops out; why_new=unread is new; seam=list_records
  it("lists a person's unread Inbox items across her sources, newest first", async () => {
    const { slack } = await profile();
    const people = data(await findPeopleTool(toolDeps(db), { query: 'Ana Costa' })).people as Array<{
      contactId: string;
    }>;
    expect(people).toHaveLength(1);
    const out = await listRecordsTool(toolDeps(db), { contactId: people[0]!.contactId, role: 'sender', unread: true });
    expect(ids(out)).toEqual([slack.mutedMention, 'gmail:unread', slack.dmNewer, slack.dmNew]);
  });

  // Value: protects=scenario "Unread by conversation"; fails_when=unread does not group by thread or orders wrong; why_new=unread is new; seam=count_records groupBy thread
  it('counts unread Slack items by conversation, the most unread first', async () => {
    await profile();
    const out = await countRecordsTool(toolDeps(db), { groupBy: 'thread', sources: ['slack'], unread: true });
    const counted = groups(out).map((g) => [g.name, g.count]);
    expect(counted[0]).toEqual(['Ana Costa', 2]);
    expect(counted.slice(1)).toEqual(
      expect.arrayContaining([
        ['#design', 1],
        ['#random', 1],
      ]),
    );
    expect(counted).toHaveLength(3);
    expect(data(out).total).toBe(4);
  });
});

describe("Ask's default unread window", () => {
  /** The profile plus unread Inbox mail older than the default window: 60 and 120 days old. */
  async function withBacklog(): Promise<Profile> {
    const p = await profile();
    for (const [key, days] of [
      ['old', 60],
      ['older', 120],
    ] as const)
      seedRecord(db, 'gmail', key, {
        edit: (m) => {
          m.timestamp = TEST_NOW - days * 86_400_000;
          m.title = key;
          if (m.source === 'gmail') m.labels = ['INBOX', 'UNREAD'];
        },
      });
    await indexAll(db);
    return p;
  }

  // Value: protects=the owner's decision (2026-10-04): unread without dates means the last 30 days, said so in the result for the model to tell the user; fails_when=the backlog comes back, or the default is silent; why_new=the default is new; seam=resolveToolScope -> windowFields
  it('lists and counts only the last 30 days by default, and says so', async () => {
    await withBacklog();
    const listed = await listRecordsTool(toolDeps(db), { sources: ['gmail'], unread: true });
    expect(ids(listed)).toEqual(['gmail:unread', 'gmail:marked']);
    expect(data(listed).scope).toMatchObject({
      window: { from: '2026-08-23', default: true, days: 30 },
      from: DEFAULT_FROM,
    });
    expect(data(listed).windowNote).toMatch(/last 30 days \(since 2026-08-23\).*user can ask for another period/);
    const counted = await countRecordsTool(toolDeps(db), { groupBy: 'source', sources: ['gmail'], unread: true });
    expect(data(counted)).toMatchObject({
      total: 2,
      scope: { window: { from: '2026-08-23', default: true, days: 30 } },
      windowNote: expect.stringContaining('last 30 days'),
    });
  });

  // Value: protects=a period the user names replaces the default entirely, from or to alone included; fails_when=the default still narrows a named period or is reported for it; why_new=the default is new; seam=resolveToolScope
  it('replaces the default with the period the user names, from or to alone', async () => {
    await withBacklog();
    // "What's unread since June?"
    const sinceJune = await listRecordsTool(toolDeps(db), { sources: ['gmail'], unread: true, from: '2026-06-01' });
    expect(ids(sinceJune)).toEqual(['gmail:unread', 'gmail:marked', 'gmail:old']);
    expect(data(sinceJune).scope).not.toHaveProperty('window');
    expect(data(sinceJune)).not.toHaveProperty('windowNote');
    expect(data(sinceJune).scope).toMatchObject({ from: Date.parse('2026-06-01T04:00:00Z') });
    // to alone: everything unread before it, however old.
    expect(ids(await listRecordsTool(toolDeps(db), { sources: ['gmail'], unread: true, to: '2026-08-01' }))).toEqual([
      'gmail:old',
      'gmail:older',
    ]);
    const counted = await countRecordsTool(toolDeps(db), {
      groupBy: 'source',
      sources: ['gmail'],
      unread: true,
      from: '2026-01-01',
    });
    expect(data(counted).total).toBe(4);
    expect(data(counted)).not.toHaveProperty('windowNote');
  });

  // Value: protects=a cursor binds the resolved default window (still reported on later pages), and a named period after it is a changed filter; fails_when=page two widens to the backlog; why_new=the default is new; seam=_cursor.ts defaultWindow
  it('keeps the resolved window across the cursor', async () => {
    await withBacklog();
    const first = await listRecordsTool(toolDeps(db), { sources: ['gmail'], unread: true, limit: 1 });
    expect(ids(first)).toEqual(['gmail:unread']);
    const cursor = data(first).nextCursor as string;
    const second = await listRecordsTool(toolDeps(db), { cursor });
    expect(ids(second)).toEqual(['gmail:marked']);
    expect(data(second).nextCursor).toBeNull();
    expect(data(second)).toMatchObject({
      scope: { window: { default: true, days: 30 } },
      windowNote: expect.any(String),
    });
    expect(ids(await listRecordsTool(toolDeps(db), { cursor, unread: true }))).toEqual(['gmail:marked']);
    expect(await listRecordsTool(toolDeps(db), { cursor, from: '2026-06-01' })).toEqual({
      ok: false,
      error: expect.stringContaining('filters differ'),
    });
  });

  // Value: protects=Ask's `unread` follows the Inbox rule, now durable for Messages/WhatsApp (D11): an unopened WhatsApp message older than 7 days but after its account's start is unread inside the 30-day default; fails_when=Ask's reads bind a rolling `now − 7 d` again; why_new=durable unread; seam=list_records/count_records -> unreadInboxWalks
  it('unread:true counts a 10-day-old unopened WhatsApp message inside the 30-day default', async () => {
    await withBacklog();
    const message = seedRecord(db, 'whatsapp', 'ten-days', {
      edit: (m) => {
        m.timestamp = TEST_NOW - 10 * 86_400_000;
        m.title = 'ten-days';
        if (m.source === 'whatsapp') m.direction = 'incoming';
      },
    });
    // Connected 12 days ago: the start is 19 days back, before the message.
    startChatUnreadAt(db, message.account_id, TEST_NOW - 19 * 86_400_000);
    await indexAll(db);
    const listed = await listRecordsTool(toolDeps(db), { sources: ['whatsapp'], unread: true });
    expect(ids(listed)).toEqual([message.id]);
    expect(data(listed).scope).toMatchObject({ window: { default: true, days: 30 } });
    const counted = await countRecordsTool(toolDeps(db), { groupBy: 'source', sources: ['whatsapp'], unread: true });
    expect(data(counted).total).toBe(1);
  });

  // Value: protects=only unread has a default: inbox and mentionsMe keep every date; fails_when=the window leaks into other filters; why_new=the default is new; seam=resolveToolScope
  it('gives inbox and mentionsMe no default window', async () => {
    const { slack } = await withBacklog();
    expect(ids(await listRecordsTool(toolDeps(db), { sources: ['gmail'], inbox: true }))).toEqual([
      'gmail:unread',
      'gmail:read',
      'gmail:marked',
      'gmail:old',
      'gmail:older',
    ]);
    const mentions = await listRecordsTool(toolDeps(db), { mentionsMe: true });
    expect(ids(mentions)).toContain(slack.oldMention);
    expect(data(mentions)).not.toHaveProperty('windowNote');
  });
});

describe('Slack reply chains', () => {
  // Value: protects=scenario "Summarize a Slack thread": a reply found by search carries a replyThreadId that lists the chain whole and nothing else of #design; fails_when=search omits the ID or the chain scope leaks other messages; why_new=replyThreadId is new; seam=search -> list_records
  it('reads a thread found by search: its parent and replies, whole, and no other #design message', async () => {
    const { slack } = await profile();
    const engine = fakeRetrieval((r) =>
      runRagSearch(db, r.query, r.k ?? 8, 'lexical', null, undefined, false, r.scope),
    );
    const found = await search(toolDeps(db, engine), { query: 'quokka', people: false });
    const hit = (data(found).records as Array<{ id: string; replyThreadId?: string }>)[0]!;
    expect(hit.id).toBe(slack.reply1);
    expect(hit.replyThreadId).toMatch(/^rt:/);
    const out = await listRecordsTool(toolDeps(db), { replyThreadId: hit.replyThreadId, whole: true });
    expect(ids(out)).toEqual([slack.reply2, slack.reply1, slack.parent]);
    expect(
      (data(out).records as Array<{ text: string; replyThreadId: string }>).map((r) => [r.text, r.replyThreadId]),
    ).toEqual([
      ['Updated the flow', hit.replyThreadId],
      ['Spec attached quokka', hit.replyThreadId],
      ['New onboarding mockups', hit.replyThreadId],
    ]);
    expect(
      data(await countRecordsTool(toolDeps(db), { groupBy: 'source', replyThreadId: hit.replyThreadId })).total,
    ).toBe(3);
    // It combines with other filters: the chain's unread reply.
    expect(ids(await listRecordsTool(toolDeps(db), { replyThreadId: hit.replyThreadId, unread: true }))).toEqual([
      slack.reply2,
    ]);
  });

  // Value: protects=scenario "Parent outside the window"; fails_when=a chain needs its parent's record; why_new=replyThreadId is new; seam=reply_thread_key
  it('lists only the imported replies of a chain whose parent is older than the window', async () => {
    const { slack } = await profile();
    const read = data(await getRecords(toolDeps(db), { ids: [slack.orphan!] })).records as Array<{
      replyThreadId: string;
    }>;
    expect(ids(await listRecordsTool(toolDeps(db), { replyThreadId: read[0]!.replyThreadId }))).toEqual([slack.orphan]);
  });

  // Value: protects=scenario "Unknown chain": an ID Brief did not issue is an error naming replyThreadId and reads nothing; fails_when=it silently lists everything; why_new=replyThreadId is new; seam=resolveToolScope
  it('refuses a replyThreadId Brief did not issue, naming the argument', async () => {
    await profile();
    for (const out of [
      await listRecordsTool(toolDeps(db), { replyThreadId: 'rt:0000000000000000' }),
      await countRecordsTool(toolDeps(db), { groupBy: 'source', replyThreadId: 'rt:0000000000000000' }),
    ])
      expect(out).toEqual({ ok: false, error: expect.stringMatching(/^replyThreadId: .*Slack record/) });
  });
});

describe('Optional filters and continuations', () => {
  // Value: protects=scenario "Null filters": null, false and placeholders are not filters, and the result says which were ignored; fails_when=false narrows or a placeholder selects a chain; why_new=the flags are new; seam=dropPlaceholders
  it('lists Gmail unscoped with null, false and placeholder filters', async () => {
    await profile();
    const out = await listRecordsTool(
      toolDeps(db),
      withoutNulls({
        sources: ['gmail' as const],
        contactId: null,
        threadId: null,
        replyThreadId: null,
        mediaKind: null,
        unread: false,
        inbox: false,
        mentionsMe: null,
      }),
    );
    expect(ids(out)).toEqual(['gmail:unread', 'gmail:read', 'gmail:sent', 'gmail:filed', 'gmail:marked']);
    expect(data(out)).toMatchObject({ scope: { sources: ['gmail'] }, ignored: ['inbox', 'unread'] });
    const placeholder = await listRecordsTool(toolDeps(db), { sources: ['gmail'], replyThreadId: 'none' });
    expect(ids(placeholder)).toHaveLength(5);
    expect(data(placeholder).ignored).toEqual(['replyThreadId']);
  });

  // Value: protects=scenario "Unread continuation" and "Old cursor": a cursor keeps unread, an explicit false conflicts, and a cursor from before the filters is refused; fails_when=a continuation silently broadens; why_new=cursor version 3; seam=_cursor.ts
  it('continues unread with the cursor alone, refuses unread: false with it, and refuses a pre-change cursor', async () => {
    const { slack } = await profile();
    const first = await listRecordsTool(toolDeps(db), { sources: ['slack'], unread: true, limit: 2 });
    expect(ids(first)).toEqual([slack.mutedMention, slack.reply2]);
    const cursor = data(first).nextCursor as string;
    expect(ids(await listRecordsTool(toolDeps(db), { cursor }))).toEqual([slack.dmNewer, slack.dmNew]);
    expect(ids(await listRecordsTool(toolDeps(db), { cursor, unread: true, inbox: true }))).toEqual([
      slack.dmNewer,
      slack.dmNew,
    ]);
    expect(await listRecordsTool(toolDeps(db), { cursor, unread: false })).toEqual({
      ok: false,
      error: expect.stringMatching(/filters differ.*start again without one/),
    });
    expect(await listRecordsTool(toolDeps(db), { cursor, mentionsMe: true })).toEqual({
      ok: false,
      error: expect.stringContaining('filters differ'),
    });
    // A cursor without the filters continues with false given for them.
    const plain = await listRecordsTool(toolDeps(db), { sources: ['gmail'], limit: 2 });
    expect(
      ids(
        await listRecordsTool(toolDeps(db), {
          cursor: data(plain).nextCursor as string,
          unread: false,
          mentionsMe: false,
        }),
      ),
    ).toEqual(['gmail:sent', 'gmail:filed', 'gmail:marked']);
    // A version 2 cursor (before the attention filters) is refused with the restart instruction.
    const body = Buffer.from(JSON.stringify({ v: 2, t: at(200), i: slack.reply2, s: { sources: ['slack'] } })).toString(
      'base64url',
    );
    const v2 = `br1.${body}.${createHash('sha256').update(body).digest('base64url').slice(0, 22)}`;
    expect(await listRecordsTool(toolDeps(db), { cursor: v2 })).toEqual({
      ok: false,
      error: expect.stringContaining('start again without one'),
    });
  });
});

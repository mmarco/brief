import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { inboxFilterCounts } from './inboxFilterCounts';
import { listInboxConversations } from './inboxConversations';
import { listInboxStarred } from './inboxStarred';
import { listInboxDrafts, listInboxSent } from './inboxOutbox';
import { INBOX_GROUP_SOURCES, type InboxSourceChoice } from '../../shared/web/inboxConversations';
import type { InboxFilterAccountCount } from '../../shared/web/inboxConversations';
import { countChatThreads } from '../chat/chatThreads';
import { inboxAccountCounts } from './inboxMembership';
import { setRecordRead } from './recordReadState';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { commitTeamsPage, teamsRecordId, teamsTestMessage } from '../testing/teams';
import { setMessageStar } from '../stars/messageStars';
import { getTeamsDraft, saveTeamsDraft } from '../teams/teamsDrafts';

const threadCounts = vi.hoisted(() => vi.fn());
vi.mock('../chat/chatThreads', async (actual) => {
  const real = await actual<typeof import('../chat/chatThreads')>();
  threadCounts.mockImplementation(real.countChatThreads);
  return { ...real, countChatThreads: threadCounts };
});

let db: Db;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  db = open(':memory:');
  threadCounts.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});
const NOW = 1_800_000_000_000;

it('sums per group exactly as per source, drops deleting accounts, and agrees with every list', () => {
  const mail = (key: string, labels: string[], account = 'gmail') =>
    seedRecord(db, 'gmail', key, {
      accountKey: account,
      edit: (p) => {
        if (p.source === 'gmail') {
          p.labels = labels;
          p.threadId = `t-${key}`;
        }
      },
    });
  mail('u', ['INBOX', 'UNREAD']);
  mail('s', ['INBOX', 'STARRED']);
  mail('d', ['DRAFT']);
  mail('x', ['SENT']);
  // Pending deletion: held by no list, so by no count either.
  const gone = mail('g', ['INBOX', 'UNREAD']).id;
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(gone);
  const other = mail('o', ['INBOX', 'UNREAD', 'STARRED'], 'gmail-2').account_id;
  for (const key of ['w1', 'w2'])
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.timestamp = NOW - 60_000;
          p.direction = key === 'w2' ? 'outgoing' : 'incoming';
        }
      },
    });
  seedRecord(db, 'apple-mail', 'a', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.mailboxKey = 'imap://acct/INBOX';
        p.flagged = true;
      }
    },
  });
  // A Slack thread whose reply is past the thread's read point: one Threads destination with a new reply.
  const root = '1799999100.000001';
  const slack = slackHarness([catalogEntry('C1', 'channel', { lastRead: '1800000000.000000' })], db);
  slack.send([
    slackMessage({
      conversation: 'C1',
      ts: root,
      threadTs: root,
      replyCount: 1,
      from: party('U1'),
      mentionsSelf: true,
    }),
    slackMessage({ conversation: 'C1', ts: '1799999101.000001', threadTs: root, from: party('U2') }),
  ]);
  db.prepare(
    'INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read) VALUES(?,?,?,1,?)',
  ).run(slack.account, 'C1', root, root);
  const rows = inboxFilterCounts(db, NOW);
  const slackRow = rows.find((r) => r.accountId === slack.account)!;
  expect(slackRow.threadsWithNewReplies).toBe(1);
  expect(slackRow.threadsWithNewReplies).toBe(
    countChatThreads(db, { scope: { sources: ['slack'], accountIds: [slack.account] }, unreadReplies: true }),
  );
  const sum = (choice: InboxSourceChoice, key: keyof Omit<InboxFilterAccountCount, 'accountId' | 'source'>) =>
    rows
      .filter(
        (r) =>
          choice.kind === 'all' || (choice.kind === 'group' && INBOX_GROUP_SOURCES[choice.group].includes(r.source)),
      )
      .reduce((n, r) => n + r[key], 0);
  for (const key of ['all', 'unread', 'threadsWithNewReplies', 'starred', 'drafts', 'sent'] as const)
    expect(sum({ kind: 'group', group: 'email' }, key) + sum({ kind: 'group', group: 'messaging' }, key)).toBe(
      sum({ kind: 'all' }, key),
    );
  const all = { kind: 'all' } as const;
  expect(sum(all, 'unread')).toBe(listInboxConversations(db, { limit: 50, unread: true }, NOW).messageCount);
  expect(sum(all, 'all')).toBe(listInboxConversations(db, { limit: 50 }, NOW).messageCount);
  expect(sum(all, 'starred')).toBe(listInboxStarred(db, { choice: all }, NOW).conversationCount);
  expect(sum(all, 'drafts')).toBe(listInboxDrafts(db, { choice: all }).total);
  expect(sum(all, 'sent')).toBe(listInboxSent(db, { choice: all }).total);
  // The corpus is not empty in any unit the lists can show, so the equalities above are not 0 = 0.
  expect([sum(all, 'unread'), sum(all, 'starred'), sum(all, 'drafts'), sum(all, 'sent')].every((n) => n > 0)).toBe(
    true,
  );
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(other);
  expect(inboxFilterCounts(db, NOW).some((r) => r.accountId === other)).toBe(false);
});

it('issues no thread-count read for mail or WhatsApp accounts (K19), one per Slack or Messages account', () => {
  seedRecord(db, 'gmail', 'g');
  seedRecord(db, 'apple-mail', 'a');
  seedRecord(db, 'whatsapp', 'w');
  const rows = inboxFilterCounts(db, NOW);
  expect(rows.map((r) => r.source).sort()).toEqual(['apple-mail', 'gmail', 'whatsapp']);
  expect(rows.every((r) => r.threadsWithNewReplies === 0)).toBe(true);
  expect(threadCounts).not.toHaveBeenCalled();
  const messages = seedRecord(db, 'imessage', 'i').account_id;
  inboxFilterCounts(db, NOW);
  expect(threadCounts).toHaveBeenCalledTimes(1);
  expect(threadCounts.mock.calls[0]![1]).toEqual({
    scope: { sources: ['imessage'], accountIds: [messages] },
    unreadReplies: true,
  });
});

it("counts each account's Inbox and unread members exactly as inboxAccountCounts does, local read choices and pending deletions included", () => {
  const mail = (key: string, labels: string[], account = 'gmail') =>
    seedRecord(db, 'gmail', key, {
      accountKey: account,
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = NOW;
          p.labels = labels;
        }
      },
    }).id;
  mail('unread', ['INBOX', 'UNREAD']);
  mail('read', ['INBOX']);
  // The user's choice in Brief wins over Gmail's label, both ways.
  setRecordRead(db, mail('chosen-read', ['INBOX', 'UNREAD']), true, NOW);
  setRecordRead(db, mail('chosen-unread', ['INBOX']), false, NOW);
  mail('archived', ['UNREAD']);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(mail('gone', ['INBOX', 'UNREAD']));
  mail('other', ['INBOX', 'UNREAD'], 'gmail-2');
  for (const [key, direction] of [
    ['wi', 'incoming'],
    ['wo', 'outgoing'],
    ['wd', 'incoming'],
  ] as const)
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.timestamp = NOW - 60_000;
          p.direction = direction;
        }
      },
    });
  db.prepare("UPDATE source_records SET state='deleted' WHERE id='whatsapp:wd'").run();
  // Slack, where the held rule adds `system=0` (8.4 review M2): a direct message is a member, a system message in the
  // same conversation is not, nor is a record pending deletion.
  const slack = slackHarness([catalogEntry('D1', 'im', { lastRead: '1000000000.000000' })], db);
  slack.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1799999200.000001', from: party('U1') }),
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1799999201.000001', from: party('U1'), system: true }),
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1799999202.000001', from: party('U1') }),
  ]);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(
    slack.record('message:D1:1799999202.000001').id,
  );
  // Apple Mail and iMessage count unread through listWhere with the same held rule.
  seedRecord(db, 'apple-mail', 'am', {
    edit: (p) => {
      if (p.source === 'apple-mail') p.mailboxKey = 'imap://acct/INBOX';
    },
  });
  seedRecord(db, 'imessage', 'im', {
    edit: (p) => {
      if (p.source === 'imessage') p.timestamp = NOW - 60_000;
    },
  });
  const rows = inboxFilterCounts(db, NOW);
  const expected = (unread: boolean) => new Map(inboxAccountCounts(db, { unread }).map((c) => [c.accountId, c.count]));
  const all = expected(false),
    unread = expected(true);
  expect(rows.map((r) => [r.accountId, r.all, r.unread])).toEqual(
    rows.map((r) => [r.accountId, all.get(r.accountId), unread.get(r.accountId)]),
  );
  expect(rows.filter((r) => r.source === 'gmail').map((r) => [r.all, r.unread])).toEqual(
    expect.arrayContaining([
      [4, 2],
      [1, 1],
    ]),
  );
  expect(rows.find((r) => r.source === 'whatsapp')!.all).toBe(1);
  // Not 0 = 0 for the sources added for M2.
  expect(rows.find((r) => r.source === 'slack')).toMatchObject({ all: 1, unread: 1 });
  expect(rows.find((r) => r.source === 'apple-mail')!.all).toBe(1);
  expect(rows.find((r) => r.source === 'imessage')!.all).toBe(1);
});

// Value: protects=the one-list held check counts exactly the rows the per-row EXISTS holds, even for a message row
// without a record id (the column is a nullable rowid-table key), which no record can hold; fails_when=the NOT IN form
// lacks `m.record_id IS NOT NULL`, so such a row counts on an account with no deleted records; why_new=8.4 review M3
it('never counts a message row without a record id, as inboxAccountCounts does not', () => {
  const member = seedRecord(db, 'gmail', 'member', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.timestamp = NOW;
        p.labels = ['INBOX', 'UNREAD'];
      }
    },
  });
  db.exec('CREATE TEMP TABLE orphan AS SELECT * FROM gmail_messages');
  db.exec('UPDATE orphan SET record_id=NULL');
  db.exec('INSERT INTO gmail_messages SELECT * FROM orphan');
  expect(db.prepare('SELECT count(*) FROM gmail_messages WHERE record_id IS NULL').pluck().get()).toBe(1);
  const row = inboxFilterCounts(db, NOW).find((r) => r.accountId === member.account_id)!;
  const expected = (unread: boolean) =>
    inboxAccountCounts(db, { unread }).find((c) => c.accountId === member.account_id)!.count;
  expect([row.all, row.unread]).toEqual([expected(false), expected(true)]);
  expect([row.all, row.unread]).toEqual([1, 1]);
});

// Value: protects=the sidebar and source menu count a Teams account by the shared rules in every view; fails_when=Teams is
// not counted, its Threads count is skipped or a view's list disagrees with its count; why_new=unify-teams-shared-surfaces
// 5.4; seam=none
it('counts a Teams account in All, Unread, Starred, Threads, Drafts and Sent', () => {
  const key = 'tenant:alex@example.org';
  const account = commitTeamsPage(db, key, {
    conversations: [
      { kind: 'direct', id: 'dm', name: 'Mina Torres' },
      { kind: 'channel', id: 'general', teamId: 'team', name: 'General' },
    ],
    messages: [
      teamsTestMessage('dm', 'hello', NOW - 5000, { read: false }),
      teamsTestMessage('dm', 'answer', NOW - 4000, { own: true }),
      teamsTestMessage('general', 'post', NOW - 3000, { mentionsSelf: true, read: true }),
      teamsTestMessage('general', 'reply', NOW - 2000, { parent: 'post', read: false }),
    ],
  });
  setMessageStar(db, teamsRecordId(db, key, 'dm', 'hello'), true, false, NOW);
  saveTeamsDraft(db, { ...getTeamsDraft(db, { account: key, conversation: 'dm', root: null }), body: 'Later' });
  const row = inboxFilterCounts(db, NOW).find((r) => r.accountId === account)!;
  expect(row).toEqual({
    accountId: account,
    source: 'teams',
    all: 3,
    unread: 2,
    threadsWithNewReplies: 1,
    starred: 1,
    drafts: 1,
    sent: 1,
  });
  const teams: InboxSourceChoice = { kind: 'source', source: 'teams', accountId: null };
  expect(listInboxDrafts(db, { choice: teams }).total).toBe(row.drafts);
  expect(listInboxSent(db, { choice: teams }).total).toBe(row.sent);
  expect(countChatThreads(db, { scope: { sources: ['teams'], accountIds: [account] }, unreadReplies: true })).toBe(1);
  // Slack alone lists no Teams conversation.
  expect(listInboxDrafts(db, { choice: { kind: 'source', source: 'slack', accountId: null } }).total).toBe(0);
  expect(listInboxConversations(db, { limit: 25, source: 'slack' }, NOW).rows).toEqual([]);
});

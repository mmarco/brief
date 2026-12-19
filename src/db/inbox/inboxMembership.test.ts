import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { inboxAccountCounts, isInboxRecord } from './inboxMembership';
import { listInboxSource } from '../source/sourceInspection';
import { INBOX_GROUP_SOURCES } from '../../shared/web/inboxConversations';
import type { OutlookMailFolderRef } from '../../source/payloads/outlook-mail';
import { commitTeamsPage, teamsRecordId, teamsTestMessage } from '../testing/teams';
import { inboxListGeneration } from './inboxAttention';
import { listInboxConversations } from './inboxConversations';

const OUTLOOK_FOLDERS: Record<string, OutlookMailFolderRef> = {
  inbox: { id: 'f-inbox', role: 'inbox', name: 'Inbox', held: true },
  archive: { id: 'f-archive', role: 'archive', name: 'Archive', held: true },
  clients: { id: 'f-clients', role: null, name: 'Clients', held: true },
  sent: { id: 'f-sent', role: 'sentitems', name: 'Sent Items', held: true },
  drafts: { id: 'f-drafts', role: 'drafts', name: 'Drafts', held: true },
  // A folder under Deleted Items: Brief does not hold it (OUTLOOK_EXCLUDED_ROLES).
  deletedChild: { id: 'f-old', role: null, name: 'Old', held: false },
};

describe('Inbox membership from committed source facts', () => {
  let db: Db;
  beforeEach(() => {
    db = open(':memory:');
  });
  afterEach(() => db.close());

  it('uses Gmail INBOX independently of a user label or SENT, and excludes DRAFT', () => {
    const inbox = seedRecord(db, 'gmail', 'inbox', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX', 'Project'];
      },
    });
    const skipped = seedRecord(db, 'gmail', 'skipped', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['Project'];
      },
    });
    const self = seedRecord(db, 'gmail', 'self', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX', 'SENT'];
      },
    });
    const draft = seedRecord(db, 'gmail', 'draft', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX', 'DRAFT'];
      },
    });
    expect([inbox, skipped, self, draft].map((r) => isInboxRecord(db, r.id))).toEqual([true, false, true, false]);
  });

  it('requires the exact Apple Mail Inbox folder, regardless of context or read state', () => {
    const folders: Array<[string, boolean]> = [
      ['imap://ACCOUNT/INBOX', true],
      ['imap://ACCOUNT/Inbox', true],
      ['local://ACCOUNT/Inbox', true],
      ['imap://ACCOUNT/%49n%62o%78', true],
      ['IMAP://ACCOUNT/%69%4E%42%4F%58', true],
      ['imap://ACCOUNT/Sent', false],
      ['imap://ACCOUNT/Drafts', false],
      ['imap://ACCOUNT/Archive', false],
      ['imap://ACCOUNT/Projects', false],
      ['imap://ACCOUNT/INBOX/Subfolder', false],
      ['imap://ACCOUNT/Inbox%2FSubfolder', false],
      ['imap://ACCOUNT/%49nbox%2fSubfolder', false],
      ['other://ACCOUNT/Inbox', false],
      ['imapx://ACCOUNT/Inbox', false],
      ['imap:/ACCOUNT/Inbox', false],
      ['imap://ACCOUNT', false],
      ['imap:///INBOX', false],
      ['inbox', false],
    ];
    const records = folders.map(([folder], i) =>
      seedRecord(db, 'apple-mail', `folder-${i}`, {
        edit: (p) => {
          if (p.source === 'apple-mail') {
            p.mailboxKey = folder;
            p.context = i % 2 ? 'ambiguous' : 'personal';
            p.read = i % 2 === 0;
          }
        },
      }),
    );
    const expected = folders.filter(([, eligible]) => eligible).length;
    expect(records.map((r) => isInboxRecord(db, r.id))).toEqual(folders.map(([, eligible]) => eligible));
    expect(
      listInboxSource(db, { source: 'apple-mail', accountId: records[0]!.account_id, limit: 50 }).rows,
    ).toHaveLength(expected);
    expect(inboxAccountCounts(db)).toEqual([
      { source: 'apple-mail', accountId: records[0]!.account_id, count: expected },
    ]);
  });

  it('keeps only incoming chats; a group message deleted at source no longer qualifies', () => {
    const incoming = seedRecord(db, 'imessage', 'incoming');
    const outgoing = seedRecord(db, 'imessage', 'outgoing', {
      edit: (p) => {
        if (p.source === 'imessage') p.direction = 'outgoing';
      },
    });
    const deleted = seedRecord(db, 'whatsapp', 'deleted', {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.body = '';
          p.bodyStatus = 'source-empty';
          p.deleted = { at: 101, reason: 'sender-deleted' };
          p.chat.kind = 'group';
        }
      },
    });
    const reply = seedRecord(db, 'whatsapp', 'reply', {
      edit: (p) => {
        if (p.source === 'whatsapp') p.direction = 'outgoing';
      },
    });
    expect([incoming, outgoing, deleted, reply].map((r) => isInboxRecord(db, r.id))).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it('keeps last committed membership when disconnected and hides a pending deletion', () => {
    const kept = seedRecord(db, 'gmail', 'kept');
    const id = kept.account_id;
    db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(id);
    expect(isInboxRecord(db, kept.id)).toBe(true);
    expect(inboxAccountCounts(db)).toEqual([{ source: 'gmail', accountId: id, count: 1 }]);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(id);
    expect(isInboxRecord(db, kept.id)).toBe(false);
    expect(inboxAccountCounts(db)).toEqual([]);
  });

  it('counts eligible rows per account, including a visible account with zero', () => {
    const first = seedRecord(db, 'gmail', 'first');
    seedRecord(db, 'gmail', 'filed', {
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['Project'];
      },
    });
    const second = seedRecord(db, 'gmail', 'second-filed', {
      accountKey: 'other@example.test',
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['Project'];
      },
    });
    const counts = inboxAccountCounts(db);
    expect(counts).toEqual(
      expect.arrayContaining([
        { source: 'gmail', accountId: first.account_id, count: 1 },
        { source: 'gmail', accountId: second.account_id, count: 0 },
      ]),
    );
    for (const row of counts) {
      expect(listInboxSource(db, { source: row.source, accountId: row.accountId, limit: 50 }).rows).toHaveLength(
        row.count,
      );
    }
    expect(isInboxRecord(db, second.id)).toBe(false);
    db.prepare("UPDATE source_connections SET phase='disconnecting' WHERE account_id=?").run(first.account_id);
    expect(inboxAccountCounts(db)).toEqual([{ source: 'gmail', accountId: second.account_id, count: 0 }]);
  });

  // Value: protects=Outlook Mail's Inbox is its Inbox folder only (Focused and Other alike), never another folder, a draft or a folder Brief does not hold, and a recorded move moves the same record; fails_when=INBOX_WHERE['outlook-mail'] reads another column, drops held or the draft rule; why_new=add-microsoft-outlook-mail 7.1; seam=none
  it("follows Outlook's Inbox folder, Focused and Other alike, and a recorded move", () => {
    const outlook = (key: string, folder: OutlookMailFolderRef, revision = 1, isDraft = false) =>
      seedRecord(db, 'outlook-mail', key, {
        folder,
        revision,
        edit: (p) => {
          if (p.source === 'outlook-mail') p.isDraft = isDraft;
        },
      });
    const focused = outlook('focused', OUTLOOK_FOLDERS.inbox!);
    const other = outlook('other', OUTLOOK_FOLDERS.inbox!);
    const archived = outlook('archived', OUTLOOK_FOLDERS.archive!);
    const filed = outlook('filed', OUTLOOK_FOLDERS.clients!);
    const sent = outlook('sent', OUTLOOK_FOLDERS.sent!);
    const draft = outlook('draft', OUTLOOK_FOLDERS.drafts!, 1, true);
    const deleted = outlook('deleted', OUTLOOK_FOLDERS.deletedChild!);
    expect([focused, other, archived, filed, sent, draft, deleted].map((r) => isInboxRecord(db, r.id))).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
    const account = focused.account_id;
    expect(inboxAccountCounts(db)).toEqual([{ source: 'outlook-mail', accountId: account, count: 2 }]);
    // Archived in Outlook: the next check rewrites its folder, and the same record leaves Inbox.
    outlook('focused', OUTLOOK_FOLDERS.archive!, 2);
    expect(isInboxRecord(db, focused.id)).toBe(false);
    expect(inboxAccountCounts(db)).toEqual([{ source: 'outlook-mail', accountId: account, count: 1 }]);
    // Moved back: it returns, still one record.
    outlook('focused', OUTLOOK_FOLDERS.inbox!, 3);
    expect(isInboxRecord(db, focused.id)).toBe(true);
    expect(inboxAccountCounts(db)).toEqual([{ source: 'outlook-mail', accountId: account, count: 2 }]);
    expect(db.prepare("SELECT count(*) n FROM source_records WHERE id='outlook-mail:focused'").get()).toEqual({ n: 1 });
  });

  // Value: protects=Outlook Mail counts into Email only, never Messaging; fails_when=Outlook is left out of the Email group or its account counts; why_new=add-microsoft-outlook-mail 7.1; seam=none
  it('counts Outlook Mail into Email only', () => {
    seedRecord(db, 'gmail', 'g');
    seedRecord(db, 'outlook-mail', 'o1', { folder: OUTLOOK_FOLDERS.inbox! });
    seedRecord(db, 'outlook-mail', 'o2', { folder: OUTLOOK_FOLDERS.inbox! });
    seedRecord(db, 'imessage', 'm');
    const counts = inboxAccountCounts(db);
    const sum = (group: 'email' | 'messaging') =>
      counts.filter((c) => INBOX_GROUP_SOURCES[group].includes(c.source)).reduce((n, c) => n + c.count, 0);
    expect(counts.find((c) => c.source === 'outlook-mail')?.count).toBe(2);
    expect(INBOX_GROUP_SOURCES.email).toEqual(['gmail', 'apple-mail', 'outlook-mail']);
    expect(INBOX_GROUP_SOURCES.messaging).toEqual(['imessage', 'whatsapp', 'slack', 'teams']);
    expect([sum('email'), sum('messaging')]).toEqual([3, 1]);
  });

  // Value: protects=the inbox-membership delta for Teams: chats are in, a channel message only by verified mention,
  // participation or a Brief follow, an unfollowed discussion stays out and an own message is never received;
  // fails_when=INBOX_WHERE.teams admits every channel post, ignores the follow overrides, admits own messages, or differs
  // from Slack's rule (a reply in a followed discussion, whatever its time);
  // why_new=unify-teams-shared-surfaces 5.1; seam=none
  it('admits Teams chats and only eligible channel discussions', () => {
    const key = 'tenant:alex@example.org';
    const at = 1_800_000_000_000;
    const own = { own: true };
    const account = commitTeamsPage(db, key, {
      conversations: [
        { kind: 'direct', id: 'dm', name: 'Mina Torres' },
        { kind: 'channel', id: 'general', teamId: 'team', name: 'General' },
      ],
      messages: [
        teamsTestMessage('dm', 'chat-in', at),
        teamsTestMessage('dm', 'chat-own', at + 1, own),
        // An ordinary channel post: nobody mentions the user and the user takes no part.
        teamsTestMessage('general', 'plain', at + 2),
        teamsTestMessage('general', 'mention', at + 3, { mentionsSelf: true }),
        // A discussion the user started, and one the user replied in.
        teamsTestMessage('general', 'started', at + 4, own),
        teamsTestMessage('general', 'started-reply', at + 5, { parent: 'started' }),
        teamsTestMessage('general', 'joined', at + 6),
        teamsTestMessage('general', 'joined-own', at + 7, { ...own, parent: 'joined' }),
        teamsTestMessage('general', 'joined-reply', at + 8, { parent: 'joined' }),
        // A mention, then an unfollow in Brief, then a reply without a mention.
        teamsTestMessage('general', 'unfollowed', at + 9, { mentionsSelf: true }),
        teamsTestMessage('general', 'unfollowed-reply', at + 10, { parent: 'unfollowed' }),
        // A discussion the user follows in Brief only.
        teamsTestMessage('general', 'followed', at + 11),
        teamsTestMessage('general', 'followed-reply', at + 12, { parent: 'followed' }),
        // A reply that arrived before the user replied: the user follows the discussion now, as Slack's subscription
        // is read from the latest facts.
        teamsTestMessage('general', 'late-joined', at + 13),
        teamsTestMessage('general', 'late-joined-early', at + 14, { parent: 'late-joined' }),
        teamsTestMessage('general', 'late-joined-own', at + 15, { ...own, parent: 'late-joined' }),
        // A reply that mentions the user, and a later reply of that discussion without a mention.
        teamsTestMessage('general', 'mention-root', at + 16),
        teamsTestMessage('general', 'mention-reply', at + 17, { parent: 'mention-root', mentionsSelf: true }),
        teamsTestMessage('general', 'after-mention', at + 18, { parent: 'mention-root' }),
      ],
    });
    const follow = db.prepare("INSERT INTO chat_follow_overrides VALUES(?,'teams','general',?,?,1)");
    follow.run(account, 'unfollowed', 0);
    follow.run(account, 'followed', 1);
    const member = (message: string) =>
      isInboxRecord(db, teamsRecordId(db, key, message.startsWith('chat') ? 'dm' : 'general', message));
    expect(
      Object.fromEntries(
        [
          'chat-in',
          'chat-own',
          'plain',
          'mention',
          'started',
          'started-reply',
          'joined',
          'joined-own',
          'joined-reply',
          'unfollowed',
          'unfollowed-reply',
          'followed',
          'followed-reply',
          'late-joined',
          'late-joined-early',
          'mention-root',
          'mention-reply',
          'after-mention',
        ].map((message) => [message, member(message)]),
      ),
    ).toEqual({
      'chat-in': true,
      'chat-own': false,
      plain: false,
      mention: true,
      started: false,
      'started-reply': true,
      joined: false,
      'joined-own': false,
      'joined-reply': true,
      // A message that mentions the user stays in, as a Slack mention does. Only the later reply loses the
      // discussion's reason.
      unfollowed: true,
      'unfollowed-reply': false,
      // Slack's rule: a reply in a followed discussion, never the root post that was not a reason itself.
      followed: false,
      'followed-reply': true,
      'late-joined': false,
      'late-joined-early': true,
      'mention-root': false,
      'mention-reply': true,
      'after-mention': true,
    });
    expect(inboxAccountCounts(db)).toEqual([{ source: 'teams', accountId: account, count: 9 }]);
    expect(listInboxSource(db, { source: 'teams', accountId: account, limit: 50 }).rows).toHaveLength(9);
  });

  // Review D3: three Teams inputs change Inbox membership or attention without a record change. Each one moves the
  // account's Inbox generation and refuses a cursor issued before it, as the Slack conversation triggers do.
  it.each([
    [
      'a Teams follow override is written',
      "INSERT INTO chat_follow_overrides VALUES(@account,'teams','general','plain',1,1)",
    ],
    [
      'a Teams follow override is deleted',
      "DELETE FROM chat_follow_overrides WHERE account_id=@account AND source='teams'",
    ],
    [
      'a Teams follow override changes',
      "UPDATE chat_follow_overrides SET followed=0 WHERE account_id=@account AND source='teams'",
    ],
    [
      'a Teams conversation rule is written',
      "INSERT INTO teams_conversation_attention VALUES(@account,'general','always',1)",
    ],
    [
      'a Teams conversation rule changes',
      "UPDATE teams_conversation_attention SET attention='never' WHERE account_id=@account",
    ],
    ['a Teams conversation rule is deleted', 'DELETE FROM teams_conversation_attention WHERE account_id=@account'],
    [
      'a Teams conversation loses access',
      "UPDATE teams_conversations SET accessible=0 WHERE account_id=@account AND conversation='general'",
    ],
  ])('moves the Teams Inbox generation and refuses an older cursor when %s', (_name, change) => {
    const key = 'tenant:alex@example.org';
    const at = 1_800_000_000_000;
    const now = at + 60_000;
    const account = commitTeamsPage(db, key, {
      conversations: [
        { kind: 'direct', id: 'dm', name: 'Mina Torres' },
        { kind: 'group', id: 'team-chat', name: 'Team chat' },
        { kind: 'channel', id: 'general', teamId: 'team', name: 'General' },
      ],
      messages: [
        teamsTestMessage('dm', 'chat-in', at),
        teamsTestMessage('team-chat', 'group-in', at + 1),
        teamsTestMessage('general', 'plain', at + 2),
      ],
    });
    // The rows that the update and delete cases change.
    db.prepare("INSERT INTO chat_follow_overrides VALUES(?,'teams','general','other',1,1)").run(account);
    db.prepare("INSERT INTO teams_conversation_attention VALUES(?,'dm','priorities',1)").run(account);
    const generation = () => inboxListGeneration(db, { source: 'teams', accountId: account }, now);
    const before = generation();
    const page = listInboxConversations(db, { limit: 1 }, now);
    expect(page.nextCursor).not.toBeNull();
    db.prepare(change).run({ account });
    expect(generation()).not.toBe(before);
    expect(() => listInboxConversations(db, { limit: 1, cursor: page.nextCursor! }, now)).toThrow(
      'inbox-conversations-changed',
    );
  });
});

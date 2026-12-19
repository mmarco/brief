/**
 * The Inbox rules as Ask's record reads take them (add-ask-attention-filters,
 * D1): `inboxMemberSql` is Inbox membership over a rag document, and
 * the unread reads (`unreadInboxWalks`, `unreadMemberSql`) are exactly what Inbox's Unread filter lists. Both reuse
 * the one owner of each rule (INBOX_WHERE, listWhere), so these tests compare
 * them with the Inbox page's own reads on the same profile.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord, startChatUnreadAt } from '../rag/testing';
import { listInboxFeed } from './inboxFeed';
import {
  inboxMemberSql,
  isInboxRecord,
  unreadInboxWalks,
  unreadMemberSql,
  visibleInboxAccounts,
} from './inboxMembership';
import { listRecords } from '../recordListing';
import { countRecords } from '../recordCounts';
import { readStateParams } from './recordReadState';
import { setRecordRead } from './recordReadState';
import { CHAT_UNREAD_SEED_MS } from './chatUnreadStarts';
import { setSlackThreadState } from '../slack/slackConversations';
import { applySlackCounts, catalogEntry, ME, party, slackHarness, slackMessage, slackTs } from '../testing/slack';

const NOW = Date.UTC(2026, 9, 1, 12);
const S = Math.floor(NOW / 1000);
const at = (minutes: number) => NOW - minutes * 60_000;
const ANA = party('U1ANA', 'Anna');

let db: Db;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  db = open(':memory:');
});
afterEach(() => {
  vi.useRealTimers();
  db.close();
});

/** Every Inbox source with members and non-members, a source without an Inbox, and Slack with read points. */
function profile(): { slack: Record<string, string> } {
  seedRecord(db, 'gmail', 'inbox', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.timestamp = at(1);
        p.labels = ['INBOX', 'UNREAD'];
      }
    },
  });
  seedRecord(db, 'gmail', 'read', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.timestamp = at(2);
        p.labels = ['INBOX'];
      }
    },
  });
  seedRecord(db, 'gmail', 'sent', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.timestamp = at(3);
        p.labels = ['SENT'];
      }
    },
  });
  seedRecord(db, 'gmail', 'filed', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.timestamp = at(4);
        p.labels = ['Project', 'UNREAD'];
      }
    },
  });
  seedRecord(db, 'gmail', 'draft', {
    edit: (p) => {
      if (p.source === 'gmail') {
        p.timestamp = at(5);
        p.labels = ['INBOX', 'DRAFT', 'UNREAD'];
      }
    },
  });
  seedRecord(db, 'apple-mail', 'inbox', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.timestamp = at(1);
        p.mailboxKey = 'imap://ACCOUNT/INBOX';
        p.read = false;
      }
    },
  });
  seedRecord(db, 'apple-mail', 'archive', {
    edit: (p) => {
      if (p.source === 'apple-mail') {
        p.timestamp = at(2);
        p.mailboxKey = 'imap://ACCOUNT/Archive';
        p.read = false;
      }
    },
  });
  seedRecord(db, 'imessage', 'in', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.timestamp = at(1);
        p.direction = 'incoming';
      }
    },
  });
  seedRecord(db, 'imessage', 'out', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.timestamp = at(2);
        p.direction = 'outgoing';
      }
    },
  });
  const old = seedRecord(db, 'imessage', 'old', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.timestamp = NOW - 2 * CHAT_UNREAD_SEED_MS;
        p.direction = 'incoming';
      }
    },
  });
  // Connected at NOW: the old message is from before the account's unread start.
  startChatUnreadAt(db, old.account_id, NOW - CHAT_UNREAD_SEED_MS);
  seedRecord(db, 'whatsapp', 'in', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.timestamp = at(1);
        p.direction = 'incoming';
      }
    },
  });
  seedRecord(db, 'whatsapp', 'out', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.timestamp = at(2);
        p.direction = 'outgoing';
      }
    },
  });
  seedRecord(db, 'apple-notes', 'note');
  const t = slackHarness(
    [
      catalogEntry('D1', 'im'),
      catalogEntry('C1', 'channel', { name: 'eng' }),
      catalogEntry('C2', 'channel', { name: 'random' }),
    ],
    db,
  );
  const m = {
    dmOld: slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 900), from: ANA, to: [ANA] }),
    dmNew: slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 300), from: ANA, to: [ANA] }),
    dmMine: slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 250), from: ME, to: [ANA] }),
    parent: slackMessage({
      conversation: 'C1',
      ts: slackTs(S - 800),
      from: ANA,
      threadTs: slackTs(S - 800),
      replyCount: 2,
    }),
    replyOld: slackMessage({ conversation: 'C1', ts: slackTs(S - 700), from: ANA, threadTs: slackTs(S - 800) }),
    reply: slackMessage({ conversation: 'C1', ts: slackTs(S - 200), from: ANA, threadTs: slackTs(S - 800) }),
    mention: slackMessage({ conversation: 'C2', ts: slackTs(S - 100), from: ANA, mentionsSelf: true }),
    chatter: slackMessage({ conversation: 'C2', ts: slackTs(S - 50), from: ANA }),
  };
  t.send(Object.values(m));
  applySlackCounts(
    db,
    t.account,
    [
      { conversationId: 'D1', lastRead: slackTs(S - 600), latest: slackTs(S - 250), mentionCount: 0 },
      { conversationId: 'C1', lastRead: slackTs(S), latest: slackTs(S - 200), mentionCount: 0 },
      { conversationId: 'C2', lastRead: slackTs(S - 150), latest: slackTs(S - 50), mentionCount: 1 },
    ],
    NOW,
  );
  setSlackThreadState(db, t.account, 'C1', slackTs(S - 800), true, slackTs(S - 700));
  return { slack: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, t.record(v.nativeKey).id])) };
}

const kindOf = (id: string) => db.prepare('SELECT kind FROM source_records WHERE id=?').pluck().get(id) as string;
const unreadFeed = () =>
  listInboxFeed(db, { limit: 1000, unread: true }, NOW)
    .rows.map((r) => r.id)
    .sort();

describe('Inbox membership over rag documents', () => {
  // Value: protects=Ask's inbox filter is the Inbox page's membership for every source and matches nothing elsewhere; fails_when=a second copy of the rule drifts or a source arm is missing; why_new=the builder is new; seam=inboxMemberSql vs isInboxRecord and listInboxFeed
  it('holds exactly the records Inbox holds, per source, and nothing of a source without an Inbox', async () => {
    profile();
    await indexAll(db);
    const members = (
      db.prepare(`SELECT d.record_id FROM rag_documents d WHERE ${inboxMemberSql('d')} ORDER BY 1`).all() as {
        record_id: string;
      }[]
    ).map((r) => r.record_id);
    const all = (db.prepare('SELECT record_id FROM rag_documents ORDER BY 1').all() as { record_id: string }[]).map(
      (r) => r.record_id,
    );
    expect(members).toEqual(all.filter((id) => isInboxRecord(db, id)));
    expect(members).toEqual(
      listInboxFeed(db, { limit: 1000 }, NOW)
        .rows.map((r) => r.id)
        .sort(),
    );
    expect(members).not.toContain('apple-notes:note');
    for (const source of ['gmail', 'apple-mail', 'imessage', 'whatsapp', 'slack'])
      expect(
        members.some((id) => kindOf(id) === source),
        source,
      ).toBe(true);
    expect(members).not.toEqual(
      expect.arrayContaining([
        'gmail:sent',
        'gmail:filed',
        'gmail:draft',
        'apple-mail:archive',
        'imessage:out',
        'whatsapp:out',
      ]),
    );
  });
});

/** Every unread ID each way Ask reads them, which must all be Inbox's. */
function unreadEachWay(): Record<string, string[]> {
  const walks = visibleInboxAccounts(db).flatMap((account) =>
    unreadInboxWalks(account.source).flatMap((walk) =>
      (
        db
          .prepare(
            `SELECT m.record_id FROM ${walk.table} m${walk.index ? ` INDEXED BY ${walk.index}` : ''} WHERE ${walk.where}`,
          )
          .all(readStateParams(account.id)) as { record_id: string }[]
      ).map((r) => r.record_id),
    ),
  );
  const perRow = (
    db.prepare(`SELECT d.record_id FROM rag_documents d WHERE ${unreadMemberSql('d')}`).all() as { record_id: string }[]
  ).map((r) => r.record_id);
  const listed: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const page = listRecords(db, { unread: true, limit: 3, ...(cursor ? { cursor } : {}) });
    listed.push(...page.records.map((r) => r.recordId));
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return { walks: [...new Set(walks)].sort(), perRow: perRow.sort(), listed: listed.sort() };
}

describe('unread for Ask', () => {
  // Value: protects=Ask's unread filter (the per-account walks, the per-row test and the paged listing) is exactly Inbox's Unread rows, Slack's per-thread read points included; fails_when=a walk or the per-row test differs from listWhere's rule; why_new=the reads are new; seam=unreadInboxWalks, unreadMemberSql, listRecords vs listInboxFeed({unread: true})
  it('equals the rows Inbox lists under its Unread filter, every way Ask reads it', async () => {
    const { slack } = profile();
    await indexAll(db);
    const feed = unreadFeed();
    expect(unreadEachWay()).toEqual({ walks: feed, perRow: feed, listed: feed });
    // Slack: the DM after its read point, the reply after its followed thread's read point though the channel is read, and the mention.
    expect(feed).toEqual(expect.arrayContaining([slack.dmNew, slack.reply, slack.mention]));
    expect(feed).not.toContain(slack.dmOld);
    expect(feed).not.toContain(slack.replyOld);
    expect(feed).not.toContain(slack.dmMine);
    expect(countRecords(db, { unread: true }, 'source', 20, 'UTC').total).toBe(feed.length);
    // The walks order and page by the source row's timestamp, which must be its document's for every Inbox source.
    for (const table of [
      'gmail_messages',
      'apple_mail_messages',
      'imessage_messages',
      'whatsapp_messages',
      'slack_messages',
    ])
      expect(
        db
          .prepare(
            `SELECT count(*) FROM ${table} m JOIN rag_documents d ON d.record_id=m.record_id WHERE m.timestamp IS NOT d.timestamp`,
          )
          .pluck()
          .get(),
        table,
      ).toBe(0);
  });

  // Value: protects=Ask's dated unread read (its 30-day default) bounds Slack's candidates by the date and still returns exactly Inbox's unread rows inside the range; fails_when=the bounded candidates drop a row the rule keeps (a reply in a followed thread, a DM after its read point) or keep one outside the range; why_new=the candidates' date bound is new; seam=listRecords/countRecords with from vs listInboxFeed({unread: true})
  it('under a date bound, equals the Inbox unread rows inside the range, Slack bounded by the date too', async () => {
    const { slack } = profile();
    await indexAll(db);
    const from = (S - 450) * 1000;
    const stamp = db.prepare('SELECT timestamp FROM rag_documents WHERE record_id=?').pluck();
    const inRange = unreadFeed().filter((id) => (stamp.get(id) as number) >= from);
    expect(inRange).toEqual(expect.arrayContaining([slack.dmNew, slack.reply, slack.mention]));
    const listed: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = listRecords(db, {
        unread: true,
        from,
        allDayFrom: from,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      listed.push(...page.records.map((r) => r.recordId));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(listed.sort()).toEqual(inRange);
    expect(countRecords(db, { unread: true, from, allDayFrom: from }, 'source', 20, 'UTC').total).toBe(inRange.length);
    expect(
      listRecords(db, { unread: true, sources: ['slack'], from, allDayFrom: from, limit: 50 })
        .records.map((r) => r.recordId)
        .sort(),
    ).toEqual(inRange.filter((id) => kindOf(id) === 'slack'));
  });

  // Value: protects=the user's read choice in Brief wins over the provider in Ask's unread filter, both ways; fails_when=only provider state or only its candidates are read; why_new=the reads are new; seam=record_read_state
  it("follows Brief's own read choice both ways, as Inbox does", async () => {
    const { slack } = profile();
    await indexAll(db);
    setRecordRead(db, 'gmail:inbox', true, NOW);
    setRecordRead(db, 'gmail:read', false, NOW);
    setRecordRead(db, 'imessage:old', false, NOW);
    setRecordRead(db, slack.dmNew!, true, NOW);
    setRecordRead(db, slack.dmOld!, false, NOW);
    // Filed mail marked unread in Brief is still no Inbox item.
    setRecordRead(db, 'gmail:filed', false, NOW);
    const feed = unreadFeed();
    expect(unreadEachWay()).toEqual({ walks: feed, perRow: feed, listed: feed });
    expect(feed).toEqual(expect.arrayContaining(['gmail:read', 'imessage:old', slack.dmOld]));
    for (const id of ['gmail:inbox', slack.dmNew, 'gmail:filed']) expect(feed).not.toContain(id);
  });

  // Value: protects=Gmail's unread copy on the message row follows every label write (migration 059 triggers), so the rule and its index never drift from the UNREAD label; fails_when=a revision that drops or adds UNREAD leaves provider_unread stale; why_new=the column is new; seam=gmailRepository.write -> triggers
  it("keeps Gmail's unread and Inbox copies in step with its labels across revisions", () => {
    profile();
    const copy = (id: string) =>
      db.prepare('SELECT provider_unread || provider_inbox FROM gmail_messages WHERE record_id=?').pluck().get(id);
    // unread, then Inbox
    expect([copy('gmail:inbox'), copy('gmail:read'), copy('gmail:draft'), copy('gmail:filed')]).toEqual([
      '11',
      '01',
      '10',
      '10',
    ]);
    seedRecord(db, 'gmail', 'inbox', {
      revision: 2,
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX'];
      },
    });
    seedRecord(db, 'gmail', 'read', {
      revision: 2,
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['Archive', 'UNREAD'];
      },
    });
    seedRecord(db, 'gmail', 'draft', {
      revision: 2,
      edit: (p) => {
        if (p.source === 'gmail') p.labels = ['INBOX', 'UNREAD'];
      },
    });
    expect([copy('gmail:inbox'), copy('gmail:read'), copy('gmail:draft')]).toEqual(['01', '10', '11']);
    db.prepare("DELETE FROM gmail_message_labels WHERE record_id='gmail:read' AND label='UNREAD'").run();
    expect(copy('gmail:read')).toBe('00');
    const label = (name: string) =>
      `EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=m.record_id AND l.label='${name}')`;
    expect(
      db
        .prepare(
          `SELECT count(*) FROM gmail_messages m WHERE m.provider_unread <> ${label('UNREAD')} OR m.provider_inbox <> (${label('INBOX')} AND NOT ${label('DRAFT')})`,
        )
        .pluck()
        .get(),
    ).toBe(0);
  });
});

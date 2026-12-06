/**
 * Inbox's Unread filter (inbox-unread-filter): the rows the list draws unread,
 * no others, in every scope, counted the same way and paged exactly, with
 * Brief's own read choice winning over the provider.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord, startChatUnreadAt } from '../rag/testing';
import { listInboxFeed } from './inboxFeed';
import { inboxAccountCounts } from './inboxMembership';
import { listInboxSource } from '../source/sourceInspection';
import { setRecordRead } from './recordReadState';
import { CHAT_UNREAD_SEED_MS } from './chatUnreadStarts';
import { setSlackThreadState } from '../slack/slackConversations';
import {
  applySlackCounts,
  catalogEntry,
  party,
  slackHarness,
  slackMessage,
  slackTs,
  type SlackHarness,
} from '../testing/slack';
import type { InboxSource, InspectionItem } from '../../shared/web/sourceInspection';

const NOW = Date.UTC(2026, 9, 1, 12);
const S = Math.floor(NOW / 1000);
const at = (minutes: number) => NOW - minutes * 60_000;
const ANA = party('U1ANA', 'Anna');
const DAY = 86_400_000;
/** A chat account connected at NOW: its unread start (complete-uat-ws02 D1). */
const START = NOW - CHAT_UNREAD_SEED_MS;

describe('Inbox Unread filter', () => {
  let db: Db;
  beforeEach(() => {
    db = open(':memory:');
  });
  afterEach(() => db.close());

  const accountOf = (id: string) =>
    db.prepare('SELECT account_id FROM source_records WHERE id=?').pluck().get(id) as string;
  const list = (source: InboxSource, accountId: string, unread: boolean) =>
    listInboxSource(db, { source, accountId, limit: 50, ...(unread ? { unread: true } : {}) }, NOW).rows.map(
      (r) => r.id,
    );
  const unreadCount = (accountId: string) =>
    inboxAccountCounts(db, { unread: true }).find((c) => c.accountId === accountId)?.count;
  /** Every chat account in the profile, connected at NOW. */
  const connectChatsAtNow = () => {
    for (const id of db
      .prepare("SELECT id FROM source_accounts WHERE source IN ('imessage','whatsapp')")
      .pluck()
      .all() as string[])
      startChatUnreadAt(db, id, START);
  };
  const incoming = (source: 'imessage' | 'whatsapp', key: string, timestamp: number) =>
    seedRecord(db, source, key, {
      edit: (p) => {
        if (p.source === source) {
          p.timestamp = timestamp;
          p.direction = 'incoming';
        }
      },
    });
  const pages = (
    read: (cursor: string | undefined) => { rows: InspectionItem[]; nextCursor: string | null },
  ): string[] => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 200; i++) {
      const page = read(cursor);
      seen.push(...page.rows.map((r) => r.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return seen;
  };

  /** One Slack workspace in the same profile: a DM read up to one point, a channel thread followed with its own read point. */
  function slack(): { t: SlackHarness; dmNew: string; dmOld: string; reply: string; replyOld: string } {
    const t = slackHarness([catalogEntry('D1', 'im'), catalogEntry('C1', 'channel', { name: 'eng' })], db);
    const m = {
      dmOld: slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 900), from: ANA, to: [ANA] }),
      dmNew: slackMessage({ conversation: 'D1', kind: 'im', ts: slackTs(S - 300), from: ANA, to: [ANA] }),
      parent: slackMessage({
        conversation: 'C1',
        ts: slackTs(S - 800),
        from: ANA,
        threadTs: slackTs(S - 800),
        replyCount: 2,
      }),
      replyOld: slackMessage({ conversation: 'C1', ts: slackTs(S - 700), from: ANA, threadTs: slackTs(S - 800) }),
      reply: slackMessage({ conversation: 'C1', ts: slackTs(S - 200), from: ANA, threadTs: slackTs(S - 800) }),
    };
    t.send(Object.values(m));
    // The DM is read up to between its two messages; the channel is read to now, its thread only to the older reply.
    applySlackCounts(
      db,
      t.account,
      [
        { conversationId: 'D1', lastRead: slackTs(S - 600), latest: slackTs(S - 300), mentionCount: 0 },
        { conversationId: 'C1', lastRead: slackTs(S), latest: slackTs(S - 200), mentionCount: 0 },
      ],
      NOW,
    );
    setSlackThreadState(db, t.account, 'C1', slackTs(S - 800), true, slackTs(S - 700));
    return {
      t,
      dmNew: t.record(m.dmNew.nativeKey).id,
      dmOld: t.record(m.dmOld.nativeKey).id,
      reply: t.record(m.reply.nativeKey).id,
      replyOld: t.record(m.replyOld.nativeKey).id,
    };
  }

  // Value: protects=each source's own unread rule decides the filter, before Inbox paging, with matching counts; fails_when=the filter reads a second copy of the rule or ignores a source; why_new=the filter is new; seam=none
  it("lists and counts only unread Inbox items in every source, by each source's own state", () => {
    const g1 = seedRecord(db, 'gmail', 'g1', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = at(1);
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
    seedRecord(db, 'gmail', 'g2', {
      edit: (p) => {
        if (p.source === 'gmail') p.timestamp = at(2);
      },
    });
    // Unread but filed away: not an Inbox item, so not an unread one either.
    seedRecord(db, 'gmail', 'g3', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = at(3);
          p.labels = ['Project', 'UNREAD'];
        }
      },
    });
    const a1 = seedRecord(db, 'apple-mail', 'a1', {
      edit: (p) => {
        if (p.source === 'apple-mail') {
          p.timestamp = at(1);
          p.mailboxKey = 'imap://ACCOUNT/INBOX';
          p.read = false;
        }
      },
    });
    seedRecord(db, 'apple-mail', 'a2', {
      edit: (p) => {
        if (p.source === 'apple-mail') {
          p.timestamp = at(2);
          p.mailboxKey = 'imap://ACCOUNT/INBOX';
          p.read = true;
        }
      },
    });
    const i1 = seedRecord(db, 'imessage', 'i1', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.timestamp = at(1);
          p.direction = 'incoming';
        }
      },
    });
    seedRecord(db, 'imessage', 'i2', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.timestamp = NOW - CHAT_UNREAD_SEED_MS - 1;
          p.direction = 'incoming';
        }
      },
    });
    const w1 = seedRecord(db, 'whatsapp', 'w1', {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.timestamp = at(1);
          p.direction = 'incoming';
        }
      },
    });
    seedRecord(db, 'whatsapp', 'w2', {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.timestamp = NOW - CHAT_UNREAD_SEED_MS - 1;
          p.direction = 'incoming';
        }
      },
    });
    connectChatsAtNow();
    const s = slack();

    expect(list('gmail', g1.account_id, true)).toEqual([g1.id]);
    expect(list('apple-mail', a1.account_id, true)).toEqual([a1.id]);
    expect(list('imessage', i1.account_id, true)).toEqual([i1.id]);
    expect(list('whatsapp', w1.account_id, true)).toEqual([w1.id]);
    // Slack: the DM after its read point, and the reply after its thread's (older) read point, though the channel is read.
    expect(list('slack', s.t.account, true)).toEqual([s.reply, s.dmNew]);
    const counts = Object.fromEntries(inboxAccountCounts(db, { unread: true }).map((c) => [c.source, c.count]));
    expect(counts).toEqual({ gmail: 1, 'apple-mail': 1, imessage: 1, whatsapp: 1, slack: 2 });
    // Without the filter the counts stay the eligible ones.
    expect(Object.fromEntries(inboxAccountCounts(db, {}).map((c) => [c.source, c.count]))).toEqual({
      gmail: 2,
      'apple-mail': 2,
      imessage: 2,
      whatsapp: 2,
      slack: 4,
    });
    // All sources: every account's unread items, newest first.
    const feed = listInboxFeed(db, { limit: 50, unread: true }, NOW).rows.map((r) => r.id);
    expect(feed).toEqual(
      listInboxFeed(db, { limit: 50 }, NOW)
        .rows.filter((r) => r.unread)
        .map((r) => r.id),
    );
    expect([...feed].sort()).toEqual([s.reply, s.dmNew, g1.id, a1.id, i1.id, w1.id].sort());
  });

  // Value: protects=the user's choice in Brief wins in the filter and the count, both ways, for mail, chats and Slack; fails_when=the filter reads only the provider (or only its candidates) and misses a marked-unread old row; why_new=the filter is new; seam=none
  it("lets Brief's own read choice win in the filter and its count, either way", () => {
    const g1 = seedRecord(db, 'gmail', 'g1', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = at(1);
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
    const g2 = seedRecord(db, 'gmail', 'g2', {
      edit: (p) => {
        if (p.source === 'gmail') p.timestamp = at(2);
      },
    });
    const i1 = seedRecord(db, 'imessage', 'i1', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.timestamp = at(1);
          p.direction = 'incoming';
        }
      },
    });
    const old = seedRecord(db, 'imessage', 'old', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.timestamp = NOW - 30 * CHAT_UNREAD_SEED_MS;
          p.direction = 'incoming';
        }
      },
    });
    connectChatsAtNow();
    const s = slack();
    setRecordRead(db, g1.id, true, NOW);
    setRecordRead(db, g2.id, false, NOW);
    setRecordRead(db, i1.id, true, NOW);
    // Far before the account's start, and outside every index the filter reads first: the choice alone makes it unread.
    setRecordRead(db, old.id, false, NOW);
    setRecordRead(db, s.dmNew, true, NOW);
    setRecordRead(db, s.dmOld, false, NOW);
    expect(list('gmail', g1.account_id, true)).toEqual([g2.id]);
    expect(list('imessage', i1.account_id, true)).toEqual([old.id]);
    expect(list('slack', s.t.account, true)).toEqual([s.reply, s.dmOld]);
    expect([unreadCount(g1.account_id), unreadCount(i1.account_id), unreadCount(s.t.account)]).toEqual([1, 1, 2]);
  });

  // Value: protects=Slack's unread follows last_read per conversation and per thread, and moves when Slack reports a new read point; fails_when=the filter's index read skips thread read points or reads the chat unread start; why_new=the filter is new; seam=none
  it('reads Slack unread from last_read, per conversation and per followed thread', () => {
    const s = slack();
    expect(list('slack', s.t.account, true)).toEqual([s.reply, s.dmNew]);
    // Read in Slack: the next counts read moves the DM's read point past its newest message.
    applySlackCounts(
      db,
      s.t.account,
      [{ conversationId: 'D1', lastRead: slackTs(S - 300), latest: slackTs(S - 300), mentionCount: 0 }],
      NOW,
    );
    setSlackThreadState(db, s.t.account, 'C1', slackTs(S - 800), true, slackTs(S - 200));
    expect(list('slack', s.t.account, true)).toEqual([]);
    expect(unreadCount(s.t.account)).toBe(0);
    // Unknown read points read as read, whatever their age.
    applySlackCounts(
      db,
      s.t.account,
      [{ conversationId: 'D1', lastRead: '', latest: slackTs(S - 300), mentionCount: 0 }],
      NOW,
    );
    expect(list('slack', s.t.account, true)).toEqual([]);
  });

  // Value: protects=the filter's index-first read (candidates) never drops or adds a row the rule decides; fails_when=a candidate set is narrower than the rule (a reply, a marked-unread row, the start's edge); why_new=the candidates are new; seam=none
  it('holds exactly the rows the unfiltered list draws unread, in every account', () => {
    for (let i = 0; i < 12; i++) {
      seedRecord(db, 'gmail', `g${i}`, {
        edit: (p) => {
          if (p.source === 'gmail') {
            p.timestamp = at(i);
            p.labels = i % 3 ? ['INBOX'] : ['INBOX', 'UNREAD'];
          }
        },
      });
      seedRecord(db, 'whatsapp', `w${i}`, {
        edit: (p) => {
          if (p.source === 'whatsapp') {
            p.timestamp = NOW - (i * CHAT_UNREAD_SEED_MS) / 4;
            p.direction = i % 5 ? 'incoming' : 'outgoing';
          }
        },
      });
      seedRecord(db, 'imessage', `i${i}`, {
        edit: (p) => {
          if (p.source === 'imessage') {
            p.timestamp = NOW - CHAT_UNREAD_SEED_MS + (i - 6);
            p.direction = 'incoming';
          }
        },
      });
    }
    setRecordRead(db, 'gmail:g0', true, NOW);
    setRecordRead(db, 'gmail:g1', false, NOW);
    setRecordRead(db, 'whatsapp:w11', false, NOW);
    setRecordRead(db, 'imessage:i8', true, NOW);
    connectChatsAtNow();
    const s = slack();
    for (const [source, account] of [
      ['gmail', accountOf('gmail:g0')],
      ['whatsapp', accountOf('whatsapp:w0')],
      ['imessage', accountOf('imessage:i0')],
      ['slack', s.t.account],
    ] as const) {
      const flagged = listInboxSource(db, { source, accountId: account, limit: 50 }, NOW)
        .rows.filter((r) => r.unread)
        .map((r) => r.id);
      expect(flagged.length).toBeGreaterThan(0);
      expect(list(source, account, true)).toEqual(flagged);
      expect(unreadCount(account)).toBe(flagged.length);
    }
  });

  // Value: protects=sparse unread rows page exactly once, newest first, in one account and in All sources; fails_when=the filter runs after LIMIT, or a cursor skips an unread row between read ones; why_new=the filter is new; seam=none
  it('pages sparse unread rows exactly once, newest first, in one account and across accounts', () => {
    const unread: string[] = [];
    for (let i = 0; i < 60; i++) {
      const marked = i % 13 === 4;
      const g = seedRecord(db, 'gmail', `g${i}`, {
        edit: (p) => {
          if (p.source === 'gmail') {
            p.timestamp = at(2 * i);
            p.labels = marked ? ['INBOX', 'UNREAD'] : ['INBOX'];
          }
        },
      });
      // Chat messages from before the account's start, read by default; a few marked unread in Brief.
      const w = seedRecord(db, 'whatsapp', `w${i}`, {
        edit: (p) => {
          if (p.source === 'whatsapp') {
            p.timestamp = NOW - CHAT_UNREAD_SEED_MS - (2 * i + 1) * 60_000;
            p.direction = 'incoming';
          }
        },
      });
      if (i % 11 === 3) setRecordRead(db, w.id, false, NOW);
      if (marked) unread.push(g.id);
      if (i % 11 === 3) unread.push(w.id);
    }
    connectChatsAtNow();
    const gmail = accountOf('gmail:g0');
    for (const limit of [1, 2, 3])
      expect(
        pages((cursor) =>
          listInboxSource(
            db,
            { source: 'gmail', accountId: gmail, limit, unread: true, ...(cursor ? { cursor } : {}) },
            NOW,
          ),
        ),
      ).toEqual(unread.filter((id) => id.startsWith('gmail:')));
    const byTime = (id: string) =>
      id.startsWith('gmail:') ? 2 * Number(id.slice(7)) : CHAT_UNREAD_SEED_MS / 60_000 + 2 * Number(id.slice(10)) + 1;
    const merged = [...unread].sort((x, y) => byTime(x) - byTime(y));
    for (const limit of [1, 2, 5])
      expect(pages((cursor) => listInboxFeed(db, { limit, unread: true, ...(cursor ? { cursor } : {}) }, NOW))).toEqual(
        merged,
      );
    expect(inboxAccountCounts(db, { unread: true }).reduce((sum, c) => sum + c.count, 0)).toBe(unread.length);
  });

  // Value: protects=REV-35 in Inbox Unread and its counts: an unopened chat message after the start is still listed and counted 30 days on; fails_when=the list or the counts read `now` again; why_new=durable unread replaces the 7-day window; seam=injected now
  it('an unopened message after the start stays unread when 30 days pass', () => {
    const i1 = incoming('imessage', 'i1', NOW - 60_000);
    const w1 = incoming('whatsapp', 'w1', NOW - 60_000);
    connectChatsAtNow();
    for (const now of [NOW, NOW + 8 * DAY, NOW + 30 * DAY]) {
      expect(
        listInboxSource(db, { source: 'imessage', accountId: i1.account_id, limit: 50, unread: true }, now).rows.map(
          (r) => r.id,
        ),
      ).toEqual([i1.id]);
      expect(
        listInboxFeed(db, { limit: 50, unread: true }, now)
          .rows.map((r) => r.id)
          .sort(),
      ).toEqual([i1.id, w1.id].sort());
      expect([unreadCount(i1.account_id), unreadCount(w1.account_id)]).toEqual([1, 1]);
    }
  });

  // Value: protects=D2 in Inbox Unread: incoming history dated before the start, imported after it was recorded, is neither listed nor counted; fails_when=the candidates or counts admit rows before the start; why_new=Review Focus "Older-history imports"; seam=none
  it('a message dated before the start reads read even when imported later', () => {
    const w0 = incoming('whatsapp', 'w0', NOW - 60_000);
    connectChatsAtNow();
    incoming('whatsapp', 'older-1', START - 1);
    incoming('whatsapp', 'older-2', START - 30 * DAY);
    const edge = incoming('whatsapp', 'edge', START);
    expect(list('whatsapp', w0.account_id, true)).toEqual([w0.id, edge.id]);
    expect(unreadCount(w0.account_id)).toBe(2);
  });

  // Value: protects=Brief's choice wins on both sides of the start in the filter and its counts; fails_when=a choice before the start is missed (outside the candidates) or one after it ignored; why_new=durable unread; seam=none
  it('a Brief choice wins on both sides of the start', () => {
    const after = incoming('imessage', 'after', NOW - 60_000);
    const before = incoming('imessage', 'before', START - DAY);
    connectChatsAtNow();
    expect(list('imessage', after.account_id, true)).toEqual([after.id]);
    setRecordRead(db, after.id, true, NOW);
    setRecordRead(db, before.id, false, NOW);
    expect(list('imessage', after.account_id, true)).toEqual([before.id]);
    expect(unreadCount(after.account_id)).toBe(1);
  });

  // Value: protects=the other sources keep their provider state with the start in place and time passing; fails_when=the chat start leaks into mail or Slack; why_new=durable unread; seam=none
  it('Gmail/Outlook/Slack/Apple Mail unread is unchanged', () => {
    const g1 = seedRecord(db, 'gmail', 'g1', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = NOW - 400 * DAY;
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
    const a1 = seedRecord(db, 'apple-mail', 'a1', {
      edit: (p) => {
        if (p.source === 'apple-mail') {
          p.timestamp = NOW - 400 * DAY;
          p.mailboxKey = 'imap://ACCOUNT/INBOX';
          p.read = false;
        }
      },
    });
    const o1 = seedRecord(db, 'outlook-mail', 'o1', {
      edit: (p) => {
        if (p.source === 'outlook-mail') {
          p.timestamp = NOW - 400 * DAY;
          p.isRead = false;
        }
      },
    });
    incoming('imessage', 'i1', NOW - 60_000);
    connectChatsAtNow();
    const s = slack();
    for (const now of [NOW, NOW + 30 * DAY]) {
      const at = (source: InboxSource, accountId: string) =>
        listInboxSource(db, { source, accountId, limit: 50, unread: true }, now).rows.map((r) => r.id);
      expect(at('gmail', g1.account_id)).toEqual([g1.id]);
      expect(at('apple-mail', a1.account_id)).toEqual([a1.id]);
      expect(at('outlook-mail', o1.account_id)).toEqual([o1.id]);
      expect(at('slack', s.t.account)).toEqual([s.reply, s.dmNew]);
    }
  });

  // Value: protects=the Effects constraint: listing and counting under the rule write no Brief choice; fails_when=a read writes record_read_state; why_new=durable unread; seam=none
  it('the rule writes no record_read_state row', () => {
    const i1 = incoming('imessage', 'i1', NOW - 60_000);
    incoming('whatsapp', 'w1', START - 1);
    connectChatsAtNow();
    list('imessage', i1.account_id, true);
    listInboxFeed(db, { limit: 50, unread: true }, NOW + 30 * DAY);
    inboxAccountCounts(db, { unread: true });
    expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
  });
});

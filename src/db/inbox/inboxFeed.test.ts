/** Inbox's All sources feed: mail and chats from every account, merged newest first, paged exactly. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { listInboxFeed, type InboxFeedRequest } from './inboxFeed';
import { listInboxSource, listInboxSourceRows, listInspectedContent } from '../source/sourceInspection';
import { INBOX_FEED_SOURCES, type InspectionItem, type InspectionPage } from '../../shared/web/sourceInspection';
import { MIN_TIMESTAMP, timestampCursorOf } from '../source/inspectionHelpers';
import {
  decorateAttentionRows,
  setMessageAttention,
  unwrapAttentionCursor,
  wrapAttentionCursor,
} from './inboxAttention';
import { setRecordRead } from './recordReadState';
import { encodeCursor } from '../_cursor';
import { createRetentionFixture } from '../../index/testing/retainedSourceFixture';
import type { SourcePayload } from '../../source/contract';

/**
 * The feed before refactoring-roadmap-2026-10 R3, kept as the oracle: every
 * account's own Inbox list page after the shared cursor, merged.
 */
function oracleFeed(db: Db, request: InboxFeedRequest, now: number): InspectionPage {
  const rowsOf = (r: InboxFeedRequest): InspectionPage => {
    const accounts = db
      .prepare(
        `SELECT id,source FROM source_accounts WHERE source IN (${INBOX_FEED_SOURCES.map(() => '?').join(',')}) ORDER BY source,id`,
      )
      .all(...INBOX_FEED_SOURCES) as Array<{ id: string; source: (typeof INBOX_FEED_SOURCES)[number] }>;
    const rows: InspectionItem[] = [];
    let more = false;
    for (const account of accounts) {
      const page = listInboxSourceRows(
        db,
        {
          source: account.source,
          accountId: account.id,
          limit: r.limit,
          ...(r.mode ? { mode: r.mode } : {}),
          ...(r.bucket ? { bucket: r.bucket } : {}),
          ...(r.cursor ? { cursor: r.cursor } : {}),
          ...(r.unread ? { unread: true } : {}),
        },
        now,
        false,
      );
      rows.push(...page.rows);
      if (page.nextCursor) more = true;
    }
    rows.sort((a, b) => {
      const at = a.timestamp ?? MIN_TIMESTAMP,
        bt = b.timestamp ?? MIN_TIMESTAMP;
      return at !== bt ? bt - at : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
    const kept = rows.slice(0, r.limit),
      last = kept.at(-1);
    return {
      rows: r.mode === 'prioritized' ? decorateAttentionRows(db, kept) : kept,
      nextCursor: (more || rows.length > r.limit) && last ? timestampCursorOf(last) : null,
    };
  };
  return db.transaction(() => {
    if (request.mode !== 'prioritized') return rowsOf(request);
    const cursor = unwrapAttentionCursor(db, request),
      raw = { ...request };
    delete raw.cursor;
    if (cursor !== undefined) raw.cursor = cursor;
    const result = rowsOf(raw);
    return { ...result, nextCursor: wrapAttentionCursor(db, request, result.nextCursor) };
  })();
}

describe('listInboxFeed', () => {
  let db: Db;
  beforeEach(() => {
    db = open(':memory:');
  });
  afterEach(() => db.close());
  const NOW = Date.UTC(2026, 9, 1, 12);
  const at = (minutes: number) => NOW - minutes * 60_000;

  function seed(): void {
    seedRecord(db, 'gmail', 'g1', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = at(1);
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
    seedRecord(db, 'gmail', 'g2', {
      accountKey: 'work@example.com',
      edit: (p) => {
        if (p.source === 'gmail') p.timestamp = at(4);
      },
    });
    seedRecord(db, 'imessage', 'm1', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.timestamp = at(2);
          p.direction = 'incoming';
        }
      },
    });
    seedRecord(db, 'whatsapp', 'w1', {
      edit: (p) => {
        if (p.source === 'whatsapp') p.timestamp = at(3);
      },
    });
    seedRecord(db, 'apple-mail', 'a1', {
      edit: (p) => {
        if (p.source === 'apple-mail') {
          p.timestamp = at(5);
          p.mailboxKey = 'imap://ACCOUNT/INBOX';
        }
      },
    });
    // Neither a calendar nor a note belongs in the feed.
    seedRecord(db, 'google-calendar', 'c1');
    seedRecord(db, 'apple-notes', 'n1');
  }
  const all = (limit: number): InspectionItem[] => {
    const rows: InspectionItem[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page = listInboxFeed(db, { limit, ...(cursor ? { cursor } : {}) }, NOW);
      rows.push(...page.rows);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return rows;
  };

  it('merges every account of mail and chats newest first, and leaves out calendars and notes', () => {
    seed();
    const page = listInboxFeed(db, { limit: 50 }, NOW);
    expect(page.rows.map((r) => r.id)).toEqual(['gmail:g1', 'imessage:m1', 'whatsapp:w1', 'gmail:g2', 'apple-mail:a1']);
    expect(page.nextCursor).toBeNull();
    // Each row keeps its own source's reading: read state and its person.
    expect(page.rows[0]).toMatchObject({ source: 'gmail', unread: true });
    expect(page.rows[1]).toMatchObject({ source: 'imessage', unread: true });
  });

  it('pages across sources without losing or repeating a record', () => {
    seed();
    for (const limit of [1, 2, 3])
      expect(all(limit).map((r) => r.id)).toEqual([
        'gmail:g1',
        'imessage:m1',
        'whatsapp:w1',
        'gmail:g2',
        'apple-mail:a1',
      ]);
  });

  it('filters before cursor paging while Content retains sent and source-filed messages', () => {
    seed();
    seedRecord(db, 'gmail', 'filed', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = at(1.5);
          p.labels = ['Project'];
        }
      },
    });
    seedRecord(db, 'gmail', 'draft', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = at(2.5);
          p.labels = ['INBOX', 'DRAFT'];
        }
      },
    });
    seedRecord(db, 'apple-mail', 'sent', {
      edit: (p) => {
        if (p.source === 'apple-mail') {
          p.timestamp = at(3.5);
          p.mailboxKey = 'imap://ACCOUNT/Sent';
        }
      },
    });
    seedRecord(db, 'imessage', 'sent', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.timestamp = at(3.75);
          p.direction = 'outgoing';
        }
      },
    });
    seedRecord(db, 'whatsapp', 'sent', {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.timestamp = at(3.8);
          p.direction = 'outgoing';
        }
      },
    });
    for (const limit of [1, 2, 3])
      expect(all(limit).map((r) => r.id)).toEqual([
        'gmail:g1',
        'imessage:m1',
        'whatsapp:w1',
        'gmail:g2',
        'apple-mail:a1',
      ]);
    const gmail = db.prepare("SELECT account_id FROM source_records WHERE id='gmail:g1'").pluck().get() as string;
    expect(listInboxSource(db, { source: 'gmail', accountId: gmail, limit: 50 }, NOW).rows.map((r) => r.id)).toEqual([
      'gmail:g1',
    ]);
    expect(
      listInspectedContent(db, { source: 'gmail', accountId: gmail, limit: 50 }, NOW).rows.map((r) => r.id),
    ).toContain('gmail:filed');
  });

  it('uses newly committed Gmail labels and Apple Mail folders without changing record identity', () => {
    seed();
    db.prepare("DELETE FROM gmail_message_labels WHERE record_id='gmail:g1' AND label='INBOX'").run();
    db.prepare(
      "UPDATE apple_mail_messages SET mailbox_key='imap://ACCOUNT/Archive' WHERE record_id='apple-mail:a1'",
    ).run();
    expect(all(2).map((r) => r.id)).toEqual(['imessage:m1', 'whatsapp:w1', 'gmail:g2']);
    db.prepare("INSERT INTO gmail_message_labels(record_id,label) VALUES('gmail:g1','INBOX')").run();
    db.prepare(
      "UPDATE apple_mail_messages SET mailbox_key='imap://ACCOUNT/INBOX' WHERE record_id='apple-mail:a1'",
    ).run();
    expect(all(2).map((r) => r.id)).toEqual(['gmail:g1', 'imessage:m1', 'whatsapp:w1', 'gmail:g2', 'apple-mail:a1']);
  });

  // Value: protects=an account whose deletion is pending adds nothing to All sources; fails_when=the feed reads every account without the per-account hide; why_new=only Content's single-account list tested the hide; seam=none
  it('leaves out an account whose deletion is pending, while its other accounts stay', () => {
    seed();
    const work = db.prepare("SELECT account_id FROM source_records WHERE id='gmail:g2'").pluck().get() as string;
    db.prepare(
      "INSERT INTO source_connections(account_id,connection_operation_id,phase) VALUES(?,?,'deleting') ON CONFLICT(account_id) DO UPDATE SET phase='deleting'",
    ).run(work, 'op-delete');
    expect(all(2).map((r) => r.id)).toEqual(['gmail:g1', 'imessage:m1', 'whatsapp:w1', 'apple-mail:a1']);
  });

  // Value: protects=the per-account id walks and the unread walks list exactly what each source's own Inbox list did, page by page; fails_when=a walk drops a member, misorders a tie or an undated row, or the merge loses the next page; why_new=R3 replaced the merged per-source pages with id walks; seam=none
  it("returns every page of every filter as each account's own list did", () => {
    seed();
    // Ties across accounts and sources, undated mail, unread and read choices, chats outside the unread window.
    for (let i = 0; i < 12; i++)
      seedRecord(db, i % 2 ? 'gmail' : 'whatsapp', `tie-${i}`, {
        ...(i % 4 === 1 ? { accountKey: 'work@example.com' } : {}),
        edit: (p) => {
          if (p.source === 'gmail') {
            p.timestamp = i % 3 ? at(7) : null;
            p.labels = i % 5 ? ['INBOX', 'UNREAD'] : ['INBOX'];
          }
          if (p.source === 'whatsapp') {
            p.timestamp = i % 3 ? at(7) : NOW - 8 * 86_400_000;
            p.direction = 'incoming';
          }
        },
      });
    for (let i = 0; i < 5; i++)
      seedRecord(db, 'slack', `s-${i}`, {
        edit: (p) => {
          if (p.source === 'slack' && p.type === 'message') {
            p.timestamp = at(6 + i);
            p.mentionsSelf = i % 2 === 0;
          }
        },
      });
    setRecordRead(db, 'gmail:g1', true, NOW);
    setRecordRead(db, 'gmail:g2', false, NOW);
    setRecordRead(db, 'whatsapp:tie-4', false, NOW);
    setRecordRead(db, 'gmail:tie-1', true, NOW);
    setMessageAttention(db, 'mentions', 'slack', 'never');
    const requests: Array<Omit<InboxFeedRequest, 'limit' | 'cursor'>> = [
      {},
      { unread: true },
      { mode: 'prioritized', bucket: 'attention' },
      { mode: 'prioritized', bucket: 'muted' },
      { mode: 'prioritized', bucket: 'attention', unread: true },
    ];
    for (const request of requests)
      for (const limit of [1, 3, 50]) {
        let ours: string | undefined, theirs: string | undefined;
        let pages = 0;
        do {
          const expected = oracleFeed(db, { ...request, limit, ...(theirs ? { cursor: theirs } : {}) }, NOW);
          const actual = listInboxFeed(db, { ...request, limit, ...(ours ? { cursor: ours } : {}) }, NOW);
          expect(actual, `${JSON.stringify(request)} limit ${limit} page ${pages + 1}`).toEqual(expected);
          ours = actual.nextCursor ?? undefined;
          theirs = expected.nextCursor ?? undefined;
          pages++;
        } while (ours && pages < 60);
        expect(pages).toBeGreaterThan(0);
      }
  });

  // Value: protects=retain-deleted-source-records: a mail message retained Deleted at source keeps its typed rows, yet the
  // All-sources feed and its Unread view list current Inbox members only, exactly as each account's own Inbox list does;
  // fails_when=the feed's id walks select the retained row and hydration (active) drops it (source-registry-inconsistent),
  // or the feed differs from the per-account lists; why_new=fix round 2 of task 3; seam=RetentionFixture
  it.each(['gmail', 'apple-mail', 'outlook-mail'] as const)(
    'lists a %s message deleted at source in neither the feed nor its Unread view, as each account list does',
    (source) => {
      const h = createRetentionFixture(source, { now: () => NOW });
      try {
        h.deliver('a', 'gone');
        h.deliver('b', 'kept');
        const unread = (key: string, minutes: number): SourcePayload => {
          const p = h.payload(key);
          return (
            p.source === 'gmail'
              ? { ...p, labels: ['INBOX', 'UNREAD'], timestamp: at(minutes) }
              : p.source === 'apple-mail'
                ? { ...p, mailboxKey: 'imap://ACCOUNT/INBOX', read: false, timestamp: at(minutes) }
                : { ...p, isRead: false, timestamp: at(minutes) }
          ) as SourcePayload;
        };
        h.send([
          { type: 'upsert', payload: unread('a', 1) },
          { type: 'upsert', payload: unread('b', 2) },
        ]);
        h.proveDeletion('a');
        const kept = h.recordId('b');
        for (const request of [{}, { unread: true }]) {
          const actual = listInboxFeed(h.db, { ...request, limit: 50 }, NOW);
          expect(
            actual.rows.map((r) => r.id),
            JSON.stringify(request),
          ).toEqual([kept]);
          expect(actual).toEqual(oracleFeed(h.db, { ...request, limit: 50 }, NOW));
        }
      } finally {
        h.close();
      }
    },
  );

  // Value: protects=a feed page larger than 50 rows of one account reads every kept row (hydrated in chunks of 50) as the old merge did; fails_when=a chunk is skipped, cut or repeated past the first 50 ids; why_new=no other fixture keeps more than 50 rows of one account; seam=none
  it('reads pages larger than 50 rows of one account as the old merge did', () => {
    seed();
    for (let i = 0; i < 130; i++)
      seedRecord(db, 'gmail', `bulk-${String(i).padStart(3, '0')}`, {
        edit: (p) => {
          if (p.source === 'gmail') {
            p.timestamp = i % 17 === 0 ? null : at(10 + Math.floor(i / 2));
            p.labels = i % 3 ? ['INBOX', 'UNREAD'] : ['INBOX'];
          }
        },
      });
    for (const request of [{}, { unread: true }] as Array<Omit<InboxFeedRequest, 'limit' | 'cursor'>>)
      for (const limit of [51, 120, 1000]) {
        let ours: string | undefined, theirs: string | undefined;
        let pages = 0,
          rows = 0;
        do {
          const expected = oracleFeed(db, { ...request, limit, ...(theirs ? { cursor: theirs } : {}) }, NOW);
          const actual = listInboxFeed(db, { ...request, limit, ...(ours ? { cursor: ours } : {}) }, NOW);
          expect(actual, `${JSON.stringify(request)} limit ${limit} page ${pages + 1}`).toEqual(expected);
          ours = actual.nextCursor ?? undefined;
          theirs = expected.nextCursor ?? undefined;
          rows += actual.rows.length;
          pages++;
        } while (ours && pages < 10);
        expect(rows).toBeGreaterThan(80);
      }
  });

  it('refuses a malformed cursor and reads an empty feed with no accounts', () => {
    expect(listInboxFeed(db, { limit: 50 }, NOW)).toEqual({ rows: [], nextCursor: null });
    expect(() => listInboxFeed(db, { limit: 50, cursor: 'nope' }, NOW)).toThrow();
  });

  it('stops below the undated cursor while preserving its id tie for Standard and Unread', () => {
    seedRecord(db, 'gmail', 'undated', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = null;
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
    for (const unread of [false, true]) {
      const request = { mode: 'standard' as const, limit: 50, unread };
      expect(listInboxFeed(db, { ...request, cursor: encodeCursor(MIN_TIMESTAMP - 1, 'zz') }, NOW)).toEqual({
        rows: [],
        nextCursor: null,
      });
      expect(
        listInboxFeed(db, { ...request, cursor: encodeCursor(MIN_TIMESTAMP, 'zz') }, NOW).rows.map((r) => r.id),
      ).toEqual(['gmail:undated']);
    }
  });
});

/** Inbox read state: the provider's flag, each chat account's fixed unread start, and the user's choice in Brief winning. */
import { observeChatRead } from './chatReadObservations';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS, open, type Db } from '../index';
import { seedRecord, startChatUnreadAt } from '../rag/testing';
import { listInspectedContent } from '../source/sourceInspection';
import { readStateParams, setRecordRead, UNREAD_SQL } from './recordReadState';
import { CHAT_UNREAD_SEED_MS } from './chatUnreadStarts';
import { inboxAccountCounts } from './inboxMembership';

describe('Inbox read state', () => {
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
  const NOW = Date.UTC(2026, 9, 1, 12);
  const row = (source: 'gmail' | 'imessage' | 'apple-mail', accountId: string, id: string, now = NOW) =>
    listInspectedContent(db, { source, accountId, limit: 50 }, now).rows.find((r) => r.id === id);
  /** The account's unread start, as if it was connected at NOW. */
  const START = NOW - CHAT_UNREAD_SEED_MS;
  const DAY = 86_400_000;
  const chat = (source: 'imessage' | 'whatsapp', key: string, timestamp: number, direction = 'incoming') =>
    seedRecord(db, source, key, {
      edit: (p) => {
        if (p.source === source) {
          p.direction = direction as 'incoming' | 'outgoing';
          p.timestamp = timestamp;
        }
      },
    });

  it('rolls back an interrupted observation and forgets it when the stored record retires', () => {
    const held = chat('whatsapp', 'retired', NOW);
    const count = () => db.prepare('SELECT count(*) FROM chat_read_observations').pluck().get();
    const write = () => observeChatRead(db, held.account_id, held.id, true, NOW);
    expect(() =>
      db.transaction(() => {
        write();
        throw Error('interrupt');
      })(),
    ).toThrow('interrupt');
    expect(count()).toBe(0);
    expect(write()).toBe(true);
    expect(write()).toBe(false);
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(held.id);
    expect(count()).toBe(0);
    expect(write()).toBe(false);
  });

  it.each(['imessage', 'whatsapp'] as const)('uses verified %s flags on either side of the start', (source) => {
    const recent = chat(source, 'recent', NOW);
    const old = chat(source, 'old', START - 1);
    const id = recent.account_id;
    startChatUnreadAt(db, id, START);
    const unread = () =>
      listInspectedContent(db, { source, accountId: id, limit: 50 }, NOW)
        .rows.filter((r) => r.unread)
        .map((r) => r.id);
    expect(unread()).toEqual(source === 'whatsapp' ? [] : [recent.id]);
    expect(observeChatRead(db, 'another', recent.id, true, NOW)).toBe(false);
    expect(observeChatRead(db, id, recent.id, true, NOW)).toBe(true);
    expect(observeChatRead(db, id, recent.id, false, NOW - 1)).toBe(false);
    expect(observeChatRead(db, id, old.id, false, NOW)).toBe(true);
    expect(unread()).toEqual([old.id]);
    expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
    expect(inboxAccountCounts(db, { unread: true }).find((a) => a.accountId === id)?.count).toBe(1);
    setRecordRead(db, old.id, true, NOW);
    setRecordRead(db, recent.id, false, NOW);
    expect(unread()).toEqual([recent.id]);
  });

  it('reads Gmail unread by its UNREAD label until the user opens it in Brief', () => {
    const fresh = seedRecord(db, 'gmail', 'u1', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = NOW;
          p.labels = ['INBOX', 'UNREAD'];
        }
      },
    });
    const seen = seedRecord(db, 'gmail', 'r1', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = NOW;
          p.labels = ['INBOX'];
        }
      },
    });
    expect(row('gmail', fresh.account_id, fresh.id)?.unread).toBe(true);
    expect(row('gmail', seen.account_id, seen.id)?.unread).toBe(false);
    expect(setRecordRead(db, fresh.id, true, NOW)).toBe(true);
    expect(row('gmail', fresh.account_id, fresh.id)?.unread).toBe(false);
    // Mark as unread wins over a provider that says read.
    setRecordRead(db, seen.id, false, NOW);
    expect(row('gmail', seen.account_id, seen.id)?.unread).toBe(true);
  });

  // Value: protects=Apple Mail rows follow Mail's own read flag until the user chooses in Brief; fails_when=the read column is dropped or inverted in appleMailInspection; why_new=only Gmail's label and chats were tested; seam=none
  it("reads Apple Mail unread by Mail's own read flag, and the user's choice wins", () => {
    const fresh = seedRecord(db, 'apple-mail', 'am1', {
      edit: (p) => {
        if (p.source === 'apple-mail') p.timestamp = NOW;
      },
    });
    const seen = seedRecord(db, 'apple-mail', 'am2', {
      edit: (p) => {
        if (p.source === 'apple-mail') p.timestamp = NOW;
      },
    });
    db.prepare('UPDATE apple_mail_messages SET read=? WHERE record_id=?').run(0, fresh.id);
    db.prepare('UPDATE apple_mail_messages SET read=? WHERE record_id=?').run(1, seen.id);
    expect(row('apple-mail', fresh.account_id, fresh.id)?.unread).toBe(true);
    expect(row('apple-mail', seen.account_id, seen.id)?.unread).toBe(false);
    setRecordRead(db, fresh.id, true, NOW);
    expect(row('apple-mail', fresh.account_id, fresh.id)?.unread).toBe(false);
  });

  it('expires an unopened message after 30 local dates', () => {
    const recent = chat('imessage', 'm1', NOW - 60_000);
    const sent = chat('imessage', 'm3', NOW - 60_000, 'outgoing');
    startChatUnreadAt(db, recent.account_id, START);
    for (const now of [NOW, NOW + 8 * DAY, NOW + 30 * DAY]) {
      expect(row('imessage', recent.account_id, recent.id, now)?.unread).toBe(now < NOW + 30 * DAY);
      expect(row('imessage', sent.account_id, sent.id, now)?.unread).toBe(false);
    }
  });

  // Value: protects=D2: the boundary is the message timestamp, so older history imported after connect reads read; fails_when=the rule keys on arrival, or the bound is exclusive at the start; why_new=Review Focus "Older-history imports"; seam=none
  it('a message dated before the start reads read even when imported later', () => {
    const first = chat('whatsapp', 'w0', NOW - 60_000);
    startChatUnreadAt(db, first.account_id, START);
    // Imported after the start was recorded, dated before it, at it and after it.
    const before = chat('whatsapp', 'w1', START - 1);
    const at = chat('whatsapp', 'w2', START);
    const after = chat('whatsapp', 'w3', START + 1);
    const unread = (id: string) =>
      listInspectedContent(
        db,
        { source: 'whatsapp', accountId: first.account_id, limit: 50 },
        NOW + 30 * DAY,
      ).rows.find((r) => r.id === id)?.unread;
    expect([unread(before.id), unread(at.id), unread(after.id)]).toEqual([false, false, false]);
  });

  // Value: protects=Outlook Mail reads unread by Outlook's read flag, the user's choice wins both ways, and a message Brief does not hold (held=0) is never unread; fails_when=PROVIDER_UNREAD_SQL['outlook-mail'] reads another column or drops held; why_new=add-microsoft-outlook-mail 7.1; seam=none
  it("reads Outlook Mail unread by Outlook's read flag, the user's choice wins, and never a message Brief does not hold", () => {
    const outlook = (key: string, isRead: boolean, held = true) =>
      seedRecord(db, 'outlook-mail', key, {
        folder: held
          ? { id: 'f-inbox', role: 'inbox', name: 'Inbox', held: true }
          : { id: 'f-old', role: null, name: 'Old', held: false },
        edit: (p) => {
          if (p.source === 'outlook-mail') {
            p.timestamp = NOW;
            p.isRead = isRead;
          }
        },
      });
    const fresh = outlook('o1', false);
    const seen = outlook('o2', true);
    const hidden = outlook('o3', false, false);
    const account = fresh.account_id;
    const unread = (id: string) =>
      db
        .prepare(`SELECT ${UNREAD_SQL['outlook-mail']} FROM outlook_mail_messages m WHERE m.record_id=@id`)
        .pluck()
        .get({ ...readStateParams(account), id });
    const unreadCount = () => inboxAccountCounts(db, { unread: true }).find((c) => c.accountId === account)?.count;
    expect([unread(fresh.id), unread(seen.id), unread(hidden.id)]).toEqual([1, 0, 0]);
    expect(unreadCount()).toBe(1);
    setRecordRead(db, fresh.id, true, NOW);
    setRecordRead(db, seen.id, false, NOW);
    expect([unread(fresh.id), unread(seen.id)]).toEqual([0, 1]);
    expect(unreadCount()).toBe(1);
    // A choice on a message Brief does not hold never makes it an unread Inbox item.
    setRecordRead(db, hidden.id, false, NOW);
    expect(unreadCount()).toBe(1);
  });

  it('marks only a live record, and a deleted record takes its choice with it', () => {
    expect(setRecordRead(db, 'gmail:missing', true, NOW)).toBe(false);
    const mail = seedRecord(db, 'gmail', 'd1', {
      edit: (p) => {
        if (p.source === 'gmail') p.timestamp = NOW;
      },
    });
    setRecordRead(db, mail.id, true, NOW);
    expect(db.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(mail.id)).toBe(1);
    db.prepare('DELETE FROM source_records WHERE id=?').run(mail.id);
    expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
  });

  // Value: protects=the one SQL rule (UNREAD_SQL) lets the user's choice win both ways on both sides of the start; fails_when=the CASE falls through to the start when a choice exists; why_new=durable unread; seam=none
  it('a Brief choice wins on both sides of the start', () => {
    const recent = chat('whatsapp', 'w1', NOW - 60_000);
    const old = chat('whatsapp', 'w2', START - 1);
    startChatUnreadAt(db, recent.account_id, START);
    observeChatRead(db, recent.account_id, recent.id, false, NOW);
    const unread = (id: string, now = NOW) =>
      listInspectedContent(db, { source: 'whatsapp', accountId: recent.account_id, limit: 50 }, now).rows.find(
        (r) => r.id === id,
      )?.unread;
    expect([unread(recent.id), unread(old.id)]).toEqual([true, false]);
    setRecordRead(db, recent.id, true, NOW);
    setRecordRead(db, old.id, false, NOW);
    expect([unread(recent.id), unread(old.id)]).toEqual([false, true]);
    expect([unread(recent.id, NOW + 30 * DAY), unread(old.id, NOW + 30 * DAY)]).toEqual([false, false]);
  });

  it('expires old mail without applying the iMessage start', () => {
    const gmail = seedRecord(db, 'gmail', 'g1', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.labels = ['INBOX', 'UNREAD'];
          p.timestamp = NOW - 400 * DAY;
        }
      },
    });
    const apple = seedRecord(db, 'apple-mail', 'am1', {
      edit: (p) => {
        if (p.source === 'apple-mail') p.timestamp = NOW;
      },
    });
    db.prepare('UPDATE apple_mail_messages SET read=0 WHERE record_id=?').run(apple.id);
    for (const now of [NOW, NOW + 30 * DAY]) {
      expect(row('gmail', gmail.account_id, gmail.id, now)?.unread).toBe(false);
      expect(row('apple-mail', apple.account_id, apple.id, now)?.unread).toBe(now === NOW);
    }
    // No start is recorded for a mail account, and none is needed.
    expect(
      db
        .prepare('SELECT count(*) FROM chat_unread_starts WHERE account_id IN (?,?)')
        .pluck()
        .get(gmail.account_id, apple.account_id),
    ).toBe(0);
    for (const source of ['gmail', 'apple-mail', 'outlook-mail', 'slack'] as const)
      expect(UNREAD_SQL[source]).not.toContain('chat_unread_starts');
  });

  // Value: protects=the Effects constraint: the rule is a read, never a Brief choice or a choice revision; fails_when=reading writes record_read_state; why_new=durable unread; seam=none
  it('the rule writes no record_read_state row', () => {
    const recent = chat('imessage', 'm1', NOW - 60_000);
    chat('imessage', 'm2', START - 1);
    startChatUnreadAt(db, recent.account_id, START);
    row('imessage', recent.account_id, recent.id);
    inboxAccountCounts(db, { unread: true });
    expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
  });
});

it('053 is a new table only, with foreign keys on', () => {
  const migration = MIGRATIONS.find((m) => m.version === 53);
  expect(migration).toMatchObject({ version: 53, name: '053_record_read_state' });
  expect(migration).not.toHaveProperty('foreignKeysOff');
  expect(migration).not.toHaveProperty('precheck');
});
